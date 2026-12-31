// HTTP-часть «Дурака»: API лобби и ходов, приватное состояние игрока и SSE-поток
// (публичное состояние + приватное только для владельца сессии).

import express from 'express';
import { randomUUID } from 'node:crypto';
import { GameError } from '../game/core.js';
import {
  abortGame,
  createGame,
  getPrivateState,
  getPublicState,
  joinGame,
  leaveGame,
  performAction,
  setTransfer,
  startGame,
} from './core.js';
import { durakLink, refreshDurakMain, sendDurakToChannel } from './bot.js';

const SESSION_COOKIE = 'bk_sid';
const HEARTBEAT_MS = 20_000;

function writeEvent(res, event, payload) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // соединение уже закрыто — подписчик удалится по событию close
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

/** Короткая сводка для списка лобби на главной. */
function toSummary(pub) {
  return {
    id: pub.id,
    source: pub.source,
    guildName: pub.guildName,
    channelName: pub.channelName,
    status: pub.status,
    allowTransfer: pub.allowTransfer,
    playerCount: pub.players.length,
    maxPlayers: pub.maxPlayers,
    hostName: pub.players.find((player) => player.id === pub.hostId)?.name ?? '',
    players: pub.players.map((player) => ({
      id: player.id,
      name: player.name,
      avatar: player.avatar,
      cardCount: player.cardCount,
      out: player.out,
    })),
    trump: pub.trump,
    deckCount: pub.deckCount,
    discardCount: pub.discardCount,
    loserName: pub.players.find((player) => player.id === pub.loserId)?.name ?? null,
    endReason: pub.endReason,
    createdAt: pub.createdAt,
    startedAt: pub.startedAt,
    finishedAt: pub.finishedAt,
    updatedAt: pub.updatedAt,
  };
}

/**
 * Создаёт роутер для /api/durak.
 * @param {{
 *   store: import('./store.js').DurakStore,
 *   sessions: import('../web/sessions.js').MemorySessions,
 *   baseUrl: string,
 *   resolveMember?: (guildId: string, userId: string) => Promise<{ name: string, avatar: string | null } | null> | null,
 * }} options
 */
export function createDurakRouter({ store, sessions, baseUrl = '', resolveMember = null }) {
  const router = express.Router();
  const subscribers = new Map();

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
      const status = error.code === 'NOT_HOST' || error.code === 'NOT_IN_GUILD' ? 403 : 400;
      res.status(status).json({ error: error.code, message: error.message });
      return;
    }
    console.error('[durak] Ошибка обработки запроса:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal', message: 'Что-то пошло не так. Попробуйте ещё раз.' });
    }
  }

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

  /** Участник игры из сессии; для игр из Discord-канала — только участник этого сервера. */
  async function memberForGame(game, user) {
    let player = { id: user.id, name: user.name, avatar: user.avatar ?? null };
    if (game.guildId && resolveMember) {
      const member = await resolveMember(game.guildId, user.id);
      if (!member) {
        throw new GameError(
          'Вы не состоите на сервере, где идёт эта игра. Вступите в Discord-сервер и попробуйте снова.',
          'NOT_IN_GUILD',
        );
      }
      player = { id: user.id, name: member.name || user.name, avatar: member.avatar || user.avatar || null };
    }
    return player;
  }

  async function announceFinish(game) {
    await refreshDurakMain(store, game.id);
    if (!store.get(game.id)?.channel) return;
    const mentions = game.players.map((player) => `<@${player.id}>`).join(' ');
    let text;
    if (game.endReason === 'durak') {
      const loser = game.players.find((player) => player.id === game.loserId);
      text = `🏆 Партия в «Дурака» окончена! Дурак — **${loser?.name ?? '—'}**. ${mentions}\nСыграть ещё: \`/дурак\` или ${baseUrl}/durak/`;
    } else if (game.endReason === 'draw') {
      text = `🤝 Партия в «Дурака» окончена вничью — карты закончились у всех одновременно. ${mentions}\nСыграть ещё: \`/дурак\` или ${baseUrl}/durak/`;
    } else {
      text = `🛑 Игра в «Дурака» прервана. ${mentions}\nНовое лобби: \`/дурак\` или ${baseUrl}/durak/`;
    }
    await sendDurakToChannel(store, game.id, { content: text, allowedMentions: { users: game.players.map((p) => p.id) } });
  }

  // ─────────────────────────── лобби и ходы ───────────────────────────

  router.post('/games', async (req, res) => {
    try {
      const user = await requireUser(req, res);
      if (!user) return;
      const id = randomUUID();
      const game = createGame({
        id,
        guildId: null,
        channelId: `durak-web:${id}`,
        host: { id: user.id, name: user.name, avatar: user.avatar ?? null },
        allowTransfer: Boolean(req.body?.allowTransfer),
      });
      store.add({ game, channelId: game.channelId, channel: null, message: null });
      res.status(201).json({ id: game.id });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post(
    '/games/:id/join',
    withGame(async ({ res, user, game }) => {
      const player = await memberForGame(game, user);
      const outcome = joinGame(game, player);
      if (!outcome.rejoined) store.touch(game.id);
      await refreshDurakMain(store, game.id);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/games/:id/leave',
    withGame(async ({ res, user, game }) => {
      const result = leaveGame(game, user.id);
      if (result.closed) {
        store.remove(game.id);
      } else {
        store.touch(game.id);
        await refreshDurakMain(store, game.id);
      }
      res.json({ ok: true, closed: Boolean(result.closed), newHostId: result.newHostId ?? null });
    }),
  );

  router.post(
    '/games/:id/transfer',
    withGame(async ({ req, res, user, game }) => {
      const allowTransfer = setTransfer(game, user.id, Boolean(req.body?.allowTransfer));
      store.touch(game.id);
      await refreshDurakMain(store, game.id);
      res.json({ ok: true, allowTransfer });
    }),
  );

  router.post(
    '/games/:id/start',
    withGame(async ({ res, user, game }) => {
      startGame(game, user.id);
      store.touch(game.id);
      await refreshDurakMain(store, game.id);
      const ids = game.players.map((player) => player.id);
      await sendDurakToChannel(store, game.id, {
        content: [
          `🃏 Игра в «Дурака» началась! ${ids.map((id) => `<@${id}>`).join(' ')}`,
          `Козырь — ${game.trump === 's' ? '♠' : game.trump === 'c' ? '♣' : game.trump === 'd' ? '♦' : '♥'}. Ходы — в браузере: ${durakLink(game.id, baseUrl)}`,
        ].join('\n'),
        allowedMentions: { users: ids },
      });
      res.json({ ok: true });
    }),
  );

  router.post(
    '/games/:id/action',
    withGame(async ({ req, res, user, game }) => {
      const action = { type: req.body?.type, cardId: req.body?.cardId };
      if (typeof action.type !== 'string' || !action.type) {
        throw new GameError('Не указано действие.', 'BAD_ACTION');
      }
      const result = performAction(game, user.id, action);
      store.touch(game.id);
      if (game.status === 'finished') await announceFinish(game);
      res.json({ ok: true, boutEnded: Boolean(result.boutEnded), finished: game.status === 'finished' });
    }),
  );

  router.post(
    '/games/:id/abort',
    withGame(async ({ res, user, game }) => {
      abortGame(game, user.id);
      store.touch(game.id);
      await announceFinish(game);
      res.json({ ok: true });
    }),
  );

  // ─────────────────────────── публичные данные, приватность и SSE ───────────────────────────

  router.get('/games', (req, res) => {
    const games = store.list().map((session) => toSummary(getPublicState(session.game)));
    res.set('Cache-Control', 'no-store');
    res.json({ games, serverTime: Date.now() });
  });

  router.get('/games/:id', (req, res) => {
    const game = store.getGame(req.params.id);
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json(getPublicState(game));
  });

  router.get('/games/:id/private', async (req, res) => {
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

  router.get('/games/:id/events', async (req, res) => {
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

  router.use((req, res) => {
    res.status(404).json({ error: 'not_found' });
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

  function close() {
    clearInterval(heartbeat);
    store.off('update', broadcast);
    store.off('remove', broadcastRemoved);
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
  }

  return { router, close };
}
