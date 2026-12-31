// Веб-сервер: игра в браузере (вход через Discord, лобби, карты, голосование,
// панель ведущего), публичное зеркало, API и SSE-поток состояния игры.

import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  GameError,
  getCapacity,
  getPrivateState,
  getPublicState,
  createGame,
  joinGame,
  leaveGame,
  adjustCapacity,
  startGame,
  revealCard,
  vote,
  advanceToVoting,
  resolveVoting,
  abortGame,
} from '../game/core.js';
import { config as appConfig } from '../config.js';
import { createDiscordAuth } from './auth.js';
import { createSessionStore, OAuthStates } from './sessions.js';
import { refreshMain, sendToChannel } from '../bot/sync.js';
import * as views from '../bot/views.js';
import { createDurakRouter } from '../durak/web.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const HEARTBEAT_MS = 20_000;
const SESSION_COOKIE = 'bk_sid';

function writeEvent(res, event, payload) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // соединение уже закрыто — обработчик close сам удалит подписчика
  }
}

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        result[name] = decodeURIComponent(value);
      } catch {
        result[name] = value;
      }
    }
  }
  return result;
}

function serializeCookie(name, value, { maxAgeMs, secure }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  parts.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Разрешаем возврат только на относительные пути этого же сайта. */
function safeNext(value) {
  if (typeof value !== 'string' || !value) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

function publicUser(user) {
  return { id: user.id, name: user.name, avatar: user.avatar ?? null };
}

function toSummary(pub) {
  return {
    id: pub.id,
    source: pub.source,
    guildName: pub.guildName,
    channelName: pub.channelName,
    status: pub.status,
    endReason: pub.endReason,
    round: pub.round,
    playerCount: pub.playerCount,
    aliveCount: pub.aliveCount,
    capacity: pub.capacity,
    hostName: pub.players.find((player) => player.id === pub.hostId)?.name ?? '',
    catastrophe: pub.catastrophe ? pub.catastrophe.title : null,
    winners: pub.winners,
    players: pub.players.slice(0, 6).map((player) => ({
      id: player.id,
      name: player.name,
      avatar: player.avatar,
      alive: player.alive,
    })),
    createdAt: pub.createdAt,
    startedAt: pub.startedAt,
    finishedAt: pub.finishedAt,
    updatedAt: pub.updatedAt,
  };
}

/**
 * Запускает HTTP-сервер.
 * @param {{
 *   store: import('../bot/store.js').SessionStore,
 *   durakStore?: import('../durak/store.js').DurakStore | null,
 *   port: number,
 *   host?: string,
 *   publicUrl?: string,
 *   clientId?: string,
 *   clientSecret?: string,
 *   auth?: { enabled: boolean, redirectUri?: string, authorizeUrl(state: string): string, exchange(code: string): Promise<object> },
 *   sessions?: import('./sessions.js').MemorySessions,
 *   databaseUrl?: string,
 *   sqlitePath?: string,
 *   resolveMember?: (guildId: string, userId: string) => Promise<{ name: string, avatar: string | null } | null> | null,
 * }} options
 */
export async function startWebServer({
  store,
  durakStore = null,
  port,
  host = '0.0.0.0',
  publicUrl = appConfig.publicUrl,
  clientId = appConfig.clientId,
  clientSecret = appConfig.clientSecret,
  auth: authOverride = null,
  sessions: sessionsOverride = null,
  databaseUrl = '',
  sqlitePath = '',
  resolveMember = null,
}) {
  const baseUrl = (publicUrl || `http://localhost:${port}`).replace(/\/+$/, '');
  const secureCookies = baseUrl.startsWith('https://');
  const redirectUri = `${baseUrl}/auth/discord/callback`;
  const auth =
    authOverride ??
    createDiscordAuth({ clientId, clientSecret, redirectUri });
  const ownsSessions = !sessionsOverride;
  const sessions = sessionsOverride ?? (await createSessionStore({ databaseUrl, sqlitePath }));
  const oauthStates = new OAuthStates();

  const app = express();
  app.disable('x-powered-by');

  const gameLink = (gameId) => `${baseUrl}/#/game/${encodeURIComponent(gameId)}`;

  async function currentSession(req) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    return token ? await sessions.get(token) : null;
  }

  async function requireUser(req, res) {
    const session = await currentSession(req);
    if (!session) {
      res.status(401).json({ error: 'unauthorized', message: 'Войдите через Discord, чтобы играть.' });
      return null;
    }
    return session.user;
  }

  function sendError(res, error) {
    if (error instanceof GameError) {
      const status = error.code === 'NOT_HOST' ? 403 : 400;
      res.status(status).json({ error: error.code, message: error.message });
      return;
    }
    console.error('[web] Ошибка обработки запроса:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal', message: 'Что-то пошло не так. Попробуйте ещё раз.' });
    }
  }

  /** Обёртка для действий с игрой: проверяет вход и наличие игры. */
  function withGame(handler) {
    return async (req, res) => {
      try {
        const user = await requireUser(req, res);
        if (!user) return;
        const game = store.getGame(req.params.id);
        if (!game) {
          res.status(404).json({ error: 'not_found', message: 'Игра не найдена или уже удалена.' });
          return;
        }
        await handler({ req, res, user, game });
      } catch (error) {
        sendError(res, error);
      }
    };
  }

  // ─────────────────────────── OAuth2: вход через Discord ───────────────────────────

  function redirectAuthError(res, next, code) {
    const raw = safeNext(next);
    const hashIndex = raw.indexOf('#');
    const pathPart = hashIndex >= 0 ? raw.slice(0, hashIndex) || '/' : raw;
    const hashPart = hashIndex >= 0 ? raw.slice(hashIndex) : '';
    const sep = pathPart.includes('?') ? '&' : '?';
    res.redirect(302, `${pathPart}${sep}auth=${encodeURIComponent(code)}${hashPart}`);
  }

  app.get('/auth/discord', (req, res) => {
    if (!auth.enabled) {
      res.redirect(302, '/?auth=unconfigured');
      return;
    }
    const state = oauthStates.create(safeNext(req.query.next));
    res.redirect(302, auth.authorizeUrl(state));
  });

  app.get('/auth/discord/callback', async (req, res) => {
    if (!auth.enabled) {
      res.redirect(302, '/?auth=unconfigured');
      return;
    }
    const stateData = oauthStates.consume(req.query.state);
    if (!stateData) {
      res.redirect(302, '/?auth=state');
      return;
    }
    if (req.query.error || typeof req.query.code !== 'string' || !req.query.code) {
      redirectAuthError(res, stateData.next, 'denied');
      return;
    }
    try {
      const user = await auth.exchange(req.query.code);
      const session = await sessions.create(user);
      res.setHeader(
        'Set-Cookie',
        serializeCookie(SESSION_COOKIE, session.token, { maxAgeMs: sessions.ttlMs, secure: secureCookies }),
      );
      res.redirect(302, stateData.next);
    } catch (error) {
      console.error('[web] Не удалось войти через Discord:', error.message ?? error);
      redirectAuthError(res, stateData.next, 'failed');
    }
  });

  app.post('/auth/logout', async (req, res) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) await sessions.destroy(token);
    res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAgeMs: 0, secure: secureCookies }));
    res.json({ ok: true });
  });

  app.get('/api/me', async (req, res) => {
    const session = await currentSession(req);
    res.set('Cache-Control', 'no-store');
    res.json({
      configured: Boolean(auth.enabled),
      user: session ? publicUser(session.user) : null,
    });
  });

  // ─────────────────────────── API игры ───────────────────────────

  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    // Защита от межсайтовых POST: если браузер прислал Origin, он должен совпадать с нашим хостом.
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) {
          res.status(403).json({ error: 'bad_origin', message: 'Запрос с другого сайта отклонён.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'bad_origin', message: 'Некорректный источник запроса.' });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  app.post('/api/games', async (req, res) => {
    try {
      const user = await requireUser(req, res);
      if (!user) return;
      const id = randomUUID();
      const game = createGame({
        id,
        guildId: null,
        channelId: `web:${id}`,
        guildName: '',
        channelName: '',
        host: { id: user.id, name: user.name, avatar: user.avatar },
      });
      store.add({ game, channelId: game.channelId, channel: null, message: null });
      res.status(201).json({ id: game.id });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post(
    '/api/games/:id/join',
    withGame(async ({ res, user, game }) => {
      let player = { id: user.id, name: user.name, avatar: user.avatar };
      if (game.guildId && resolveMember) {
        // Игра из Discord-канала: войти может только участник этого сервера.
        const member = await resolveMember(game.guildId, user.id);
        if (!member) {
          throw new GameError(
            'Вы не состоите на сервере, где идёт эта игра. Вступите в Discord-сервер и попробуйте снова.',
            'NOT_IN_GUILD',
          );
        }
        player = {
          id: user.id,
          name: member.name || user.name,
          avatar: member.avatar || user.avatar,
        };
      }
      joinGame(game, player);
      store.touch(game.id);
      await refreshMain(store, game.id);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/games/:id/leave',
    withGame(async ({ res, user, game }) => {
      const result = leaveGame(game, user.id);
      store.touch(game.id);
      await refreshMain(store, game.id);
      res.json({ ok: true, closed: Boolean(result.closed), newHostId: result.newHostId ?? null });
    }),
  );

  app.post(
    '/api/games/:id/capacity',
    withGame(async ({ req, res, user, game }) => {
      const delta = req.body?.delta;
      const next = adjustCapacity(game, user.id, delta);
      store.touch(game.id);
      await refreshMain(store, game.id);
      res.json({ ok: true, capacity: next, players: game.players.length });
    }),
  );

  app.post(
    '/api/games/:id/start',
    withGame(async ({ res, user, game }) => {
      startGame(game, user.id);
      store.touch(game.id);
      await refreshMain(store, game.id);
      const ids = game.players.map((player) => player.id);
      await sendToChannel(store, game.id, {
        content: [
          `🎲 Игра началась! ${ids.map((id) => `<@${id}>`).join(' ')}`,
          `Раскрывайте карты в Discord или в браузере: ${gameLink(game.id)}`,
        ].join('\n'),
        allowedMentions: { users: ids },
      });
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/games/:id/reveal',
    withGame(async ({ req, res, user, game }) => {
      const cardKey = req.body?.cardKey;
      if (typeof cardKey !== 'string' || !cardKey) {
        throw new GameError('Не выбрана карта для раскрытия.', 'BAD_CARD');
      }
      const result = revealCard(game, user.id, cardKey);
      store.touch(game.id);
      await sendToChannel(store, game.id, { embeds: [views.buildRevealAnnouncement(game, result)] });
      if (result.autoVoting) {
        await sendToChannel(
          store,
          game.id,
          `✅ Все раскрыли карты — начинается голосование! Голосуйте в Discord или в браузере: ${gameLink(game.id)}`,
        );
      }
      await refreshMain(store, game.id);
      res.json({ ok: true, autoVoting: result.autoVoting });
    }),
  );

  app.post(
    '/api/games/:id/vote',
    withGame(async ({ req, res, user, game }) => {
      const targetId = req.body?.targetId;
      if (typeof targetId !== 'string' || !targetId) {
        throw new GameError('Не выбран кандидат для голосования.', 'BAD_TARGET');
      }
      const outcome = vote(game, user.id, targetId);
      store.touch(game.id);
      if (outcome.result) {
        await sendToChannel(store, game.id, { embeds: views.buildVoteResultEmbeds(game, outcome.result) });
      }
      await refreshMain(store, game.id);
      res.json({ ok: true, finished: Boolean(outcome.result) });
    }),
  );

  app.post(
    '/api/games/:id/advance',
    withGame(async ({ res, user, game }) => {
      advanceToVoting(game, user.id);
      store.touch(game.id);
      await sendToChannel(
        store,
        game.id,
        `🗳️ Ведущий запустил голосование. Голосуйте в Discord или в браузере: ${gameLink(game.id)}`,
      );
      await refreshMain(store, game.id);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/games/:id/resolve',
    withGame(async ({ res, user, game }) => {
      // resolveVoting в ядре не проверяет ведущего (её вызывает и авто-подведение итогов),
      // поэтому право ведущего проверяем здесь, как и в Discord-обработчике.
      if (game.hostId !== user.id) {
        throw new GameError('Завершить голосование может только ведущий.', 'NOT_HOST');
      }
      const result = resolveVoting(game);
      store.touch(game.id);
      await sendToChannel(store, game.id, { embeds: views.buildVoteResultEmbeds(game, result) });
      await refreshMain(store, game.id);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/games/:id/abort',
    withGame(async ({ res, user, game }) => {
      abortGame(game, user.id);
      store.touch(game.id);
      await sendToChannel(
        store,
        game.id,
        `🛑 Игра прервана ведущим. Новое лобби — командой \`/бункер\` в Discord или на сайте: ${baseUrl}`,
      );
      await refreshMain(store, game.id);
      res.json({ ok: true });
    }),
  );

  // ─────────────────────────── публичное зеркало и SSE ───────────────────────────

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      games: store.sessions.size,
      durak: durakStore ? durakStore.sessions.size : 0,
      time: Date.now(),
    });
  });

  app.get('/api/games', (req, res) => {
    const games = store.list().map((session) => toSummary(getPublicState(session.game)));
    res.set('Cache-Control', 'no-store');
    res.json({ games, serverTime: Date.now() });
  });

  app.get('/api/games/:id', (req, res) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json(getPublicState(game));
  });

  // Приватное состояние игрока (его карты, доступные действия) — только по своей сессии.
  app.get('/api/games/:id/private', async (req, res) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const session = await currentSession(req);
    if (!session) {
      res.status(401).json({ error: 'unauthorized', message: 'Войдите через Discord, чтобы играть.' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ ...getPrivateState(game, session.user.id), viewerId: session.user.id });
  });

  // ── подписчики SSE: gameId -> Set<{ res, token }> ──
  const subscribers = new Map();

  async function privateEventFor(game, token) {
    if (!token) return null;
    const session = await sessions.get(token);
    if (!session) return null;
    return { ...getPrivateState(game, session.user.id), viewerId: session.user.id };
  }

  async function broadcast(game) {
    const set = subscribers.get(game.id);
    if (!set || set.size === 0) return;
    const state = getPublicState(game);
    for (const sub of set) {
      writeEvent(sub.res, 'state', state);
      const privateState = await privateEventFor(game, sub.token);
      if (privateState) writeEvent(sub.res, 'private', privateState);
    }
  }

  function broadcastRemoved(gameId) {
    const set = subscribers.get(gameId);
    if (!set) return;
    for (const sub of set) {
      writeEvent(sub.res, 'removed', { id: gameId });
      try {
        sub.res.end();
      } catch {
        // ignore
      }
    }
    subscribers.delete(gameId);
  }

  store.on('update', broadcast);
  store.on('remove', broadcastRemoved);

  app.get('/api/games/:id/events', async (req, res) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const session = await currentSession(req);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    });
    res.write('retry: 2500\n\n');
    writeEvent(res, 'state', getPublicState(game));
    if (session) {
      writeEvent(res, 'private', { ...getPrivateState(game, session.user.id), viewerId: session.user.id });
    }

    let set = subscribers.get(game.id);
    if (!set) {
      set = new Set();
      subscribers.set(game.id, set);
    }
    const sub = { res, token: session ? parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? null : null };
    set.add(sub);

    req.on('close', () => {
      set.delete(sub);
      if (set.size === 0) subscribers.delete(game.id);
    });
  });

  // ─────────────────────────── «Дурак»: API и SSE ───────────────────────────
  let durakApi = null;
  if (durakStore) {
    durakApi = createDurakRouter({ store: durakStore, sessions, baseUrl, resolveMember });
    app.use('/api/durak', durakApi.router);
  }

  // ─────────────────────────── статика и SPA ───────────────────────────
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'], maxAge: 0 }));

  // Всё остальное — на главную (hash-роутинг на клиенте).
  app.use((req, res) => {
    if (req.method === 'GET' && !req.path.startsWith('/api/')) {
      res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
      return;
    }
    res.status(404).json({ error: 'not_found' });
  });

  // Ошибки разбора JSON и прочие неожиданности.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
      res.status(400).json({ error: 'bad_request', message: 'Некорректный запрос.' });
      return;
    }
    console.error('[web] Необработанная ошибка:', error);
    res.status(500).json({ error: 'internal', message: 'Что-то пошло не так.' });
  });

  const heartbeat = setInterval(() => {
    for (const set of subscribers.values()) {
      for (const sub of set) {
        try {
          sub.res.write(': ping\n\n');
        } catch {
          // ignore
        }
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => {
      const actualPort = server.address().port;
      resolve({
        server,
        port: actualPort,
        authEnabled: Boolean(auth.enabled),
        redirectUri,
        sessions,
        sessionsKind: sessions.kind,
        sessionsPersistent: Boolean(sessions.persistent),
        close: async () => {
          clearInterval(heartbeat);
          durakApi?.close();
          if (ownsSessions) await sessions.close();
          for (const set of subscribers.values()) {
            for (const sub of set) {
              try {
                sub.res.end();
              } catch {
                // ignore
              }
            }
          }
          subscribers.clear();
          await new Promise((done) => server.close(() => done()));
        },
      });
    });
    server.once('error', (error) => {
      clearInterval(heartbeat);
      reject(error);
    });
  });
}
