// Тесты веб-части «Дурака»: API лобби и ходов, приватность рук, SSE, членство на сервере,
// команда /дурак и раздача статики.

import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../bot/store.js';
import { handleInteraction } from '../bot/handlers.js';
import { startWebServer } from '../web/server.js';
import { DurakStore } from './store.js';
import { createGame, getPrivateState } from './core.js';
import { buildDurakMessage } from './bot.js';

const USERS = {
  anya: { id: 'u1', name: 'Аня', username: 'anya', avatar: 'https://cdn.example/anya.png' },
  boris: { id: 'u2', name: 'Борис', username: 'boris', avatar: 'https://cdn.example/boris.png' },
  vera: { id: 'u3', name: 'Вера', username: 'vera', avatar: 'https://cdn.example/vera.png' },
  gosha: { id: 'u4', name: 'Гоша', username: 'gosha', avatar: 'https://cdn.example/gosha.png' },
};

function makeAuth() {
  const auth = {
    enabled: true,
    redirectUri: 'http://localhost/auth/discord/callback',
    currentCode: 'anya',
    authorizeUrl(state) {
      return `/auth/discord/callback?code=${encodeURIComponent(auth.currentCode)}&state=${encodeURIComponent(state)}`;
    },
    async exchange(code) {
      const user = USERS[code];
      if (!user) throw new Error('unknown code');
      return { ...user };
    },
  };
  return auth;
}

async function login(baseUrl, auth, code, next = '/') {
  auth.currentCode = code;
  let res = await fetch(`${baseUrl}/auth/discord?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const authorizeLocation = res.headers.get('location');
  res = await fetch(new URL(authorizeLocation, baseUrl), { redirect: 'manual' });
  assert.equal(res.status, 302);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'ожидалась cookie сессии');
  return { cookie: setCookie.split(';')[0], location: res.headers.get('location') };
}

async function getJson(baseUrl, path, cookie) {
  const res = await fetch(baseUrl + path, { headers: cookie ? { Cookie: cookie } : {}, cache: 'no-store' });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // ignore
  }
  return { status: res.status, json };
}

async function post(baseUrl, path, cookie, body) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + path, { method: 'POST', headers, body: payload });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // ignore
  }
  return { status: res.status, json };
}

function parseSse(text) {
  return text
    .split('\n\n')
    .filter((block) => block.includes('event:') && block.includes('data:'))
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
      return { event, data: dataLine ? JSON.parse(dataLine.slice(6)) : null };
    });
}

async function readSseFor(reader, ms = 350) {
  if (!reader._decoder) reader._decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!reader._pending) reader._pending = reader.read();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timeout: true }), Math.max(5, deadline - Date.now()));
    });
    const chunk = await Promise.race([reader._pending, timeout]);
    clearTimeout(timer);
    if (chunk.timeout) break;
    reader._pending = null;
    if (chunk.done) break;
    text += reader._decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

async function startTestServer({ resolveMember = null } = {}) {
  const store = new SessionStore();
  const durakStore = new DurakStore();
  const auth = makeAuth();
  const web = await startWebServer({ store, durakStore, port: 0, auth, clientSecret: '', resolveMember });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  return { store, durakStore, auth, web, baseUrl };
}

const COOKIE_BY_ID = { u1: 'anya', u2: 'boris', u3: 'vera', u4: 'gosha' };

// ─────────────────────────── API, приватность и SSE ───────────────────────────

test('Дурак: лобби, старт, ход, взятие, приватность рук и SSE', async () => {
  const { durakStore, auth, web, baseUrl } = await startTestServer();
  try {
    const anya = await login(baseUrl, auth, 'anya');
    const boris = await login(baseUrl, auth, 'boris');
    const vera = await login(baseUrl, auth, 'vera');
    const cookies = { u1: anya.cookie, u2: boris.cookie, u3: vera.cookie };

    // Создание лобби (переводной вариант).
    let res = await post(baseUrl, '/api/durak/games', anya.cookie, { allowTransfer: true });
    assert.equal(res.status, 201);
    const id = res.json.id;
    assert.ok(id);
    assert.equal((await post(baseUrl, '/api/durak/games', null, {})).status, 401);

    // Список лобби.
    let list = await getJson(baseUrl, '/api/durak/games');
    assert.equal(list.status, 200);
    assert.equal(list.json.games.length, 1);
    assert.equal(list.json.games[0].status, 'lobby');
    assert.equal(list.json.games[0].playerCount, 1);
    assert.equal(list.json.games[0].allowTransfer, true);
    assert.equal(list.json.games[0].hostName, 'Аня');

    // Присоединение игроков.
    assert.equal((await post(baseUrl, `/api/durak/games/${id}/join`, boris.cookie, {})).status, 200);
    assert.equal((await post(baseUrl, `/api/durak/games/${id}/join`, vera.cookie, {})).status, 200);
    let pub = (await getJson(baseUrl, `/api/durak/games/${id}`)).json;
    assert.equal(pub.players.length, 3);
    assert.ok(pub.players.every((p) => !('hand' in p)));

    // Старт не ведущим запрещён.
    res = await post(baseUrl, `/api/durak/games/${id}/start`, boris.cookie, {});
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'NOT_HOST');

    // Ведущий открывает SSE-поток и запускает игру.
    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/durak/games/${id}/events`, {
      headers: { Cookie: anya.cookie },
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
    const reader = sseRes.body.getReader();

    res = await post(baseUrl, `/api/durak/games/${id}/start`, anya.cookie, {});
    assert.equal(res.status, 200);
    let events = parseSse(await readSseFor(reader, 500));
    let state = events.filter((e) => e.event === 'state').at(-1)?.data;
    let priv = events.filter((e) => e.event === 'private').at(-1)?.data;
    assert.ok(state, 'должно прийти публичное состояние');
    assert.equal(state.status, 'playing');
    assert.equal(state.players.length, 3);
    assert.ok(state.players.every((p) => p.cardCount === 6 && !('hand' in p)));
    assert.equal(state.deckCount, 18);
    assert.ok(state.trump);
    assert.ok(priv, 'должно прийти приватное состояние');
    assert.equal(priv.viewerId, 'u1');
    assert.equal(priv.hand.length, 6);
    // Публичное состояние не содержит карт с руки Ани.
    const publicJson = JSON.stringify(state);
    for (const card of priv.hand) {
      assert.ok(!publicJson.includes(`"${card}"`), `публичное состояние не должно содержать карту ${card}`);
    }

    // Приватное состояние: только своя рука, чужие карты не видны.
    const anyaPriv = await getJson(baseUrl, `/api/durak/games/${id}/private`, anya.cookie);
    const borisPriv = await getJson(baseUrl, `/api/durak/games/${id}/private`, boris.cookie);
    assert.equal(anyaPriv.status, 200);
    assert.deepEqual(anyaPriv.json.hand, priv.hand);
    assert.equal(borisPriv.json.viewerId, 'u2');
    assert.notDeepEqual(borisPriv.json.hand, priv.hand);
    assert.equal((await getJson(baseUrl, `/api/durak/games/${id}/private`, null)).status, 401);

    // Ход атакующего (кто ходит первым — определяет сервер по младшему козырю).
    const game = durakStore.getGame(id);
    const attackerId = game.attackerId;
    const defenderId = game.defenderId;
    const attackerCookie = cookies[attackerId];
    const defenderCookie = cookies[defenderId];
    const attackerPriv = (await getJson(baseUrl, `/api/durak/games/${id}/private`, attackerCookie)).json;
    const attackAction = attackerPriv.actions.find((a) => a.type === 'attack');
    assert.ok(attackAction, 'у атакующего должно быть действие «атака»');

    // Защищающийся не может атаковать вместо атакующего.
    res = await post(baseUrl, `/api/durak/games/${id}/action`, defenderCookie, {
      type: 'attack',
      cardId: attackAction.cardId,
    });
    assert.equal(res.status, 400);

    res = await post(baseUrl, `/api/durak/games/${id}/action`, attackerCookie, {
      type: 'attack',
      cardId: attackAction.cardId,
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    events = parseSse(await readSseFor(reader, 500));
    state = events.filter((e) => e.event === 'state').at(-1).data;
    priv = events.filter((e) => e.event === 'private').at(-1)?.data;
    assert.equal(state.table.length, 1);
    assert.equal(state.table[0].attack, attackAction.cardId);
    assert.equal(state.phase, 'defend');
    assert.equal(state.defenderId, defenderId);
    // Приватное событие в SSE приходит только владельцу сессии (Аня), и это её рука.
    assert.ok(priv);
    assert.equal(priv.viewerId, 'u1');
    assert.equal(priv.hand.length, attackerId === 'u1' ? 5 : 6);
    assert.ok(!JSON.stringify(state).includes('"hand"'));

    // Защищающийся берёт карту. Если у атакующего есть что подкинуть — он говорит «хватит».
    res = await post(baseUrl, `/api/durak/games/${id}/action`, defenderCookie, { type: 'take' });
    assert.equal(res.status, 200);
    pub = (await getJson(baseUrl, `/api/durak/games/${id}`)).json;
    if (pub.phase === 'throw') {
      res = await post(baseUrl, `/api/durak/games/${id}/action`, attackerCookie, { type: 'pass' });
      assert.equal(res.status, 200);
      pub = (await getJson(baseUrl, `/api/durak/games/${id}`)).json;
    }
    assert.equal(pub.table.length, 0);
    const defender = pub.players.find((p) => p.id === defenderId);
    assert.equal(defender.cardCount, 7, 'защищающийся забрал карту и остался с 7 картами');
    assert.equal(pub.status, 'playing');

    // Прервать игру может только ведущий.
    res = await post(baseUrl, `/api/durak/games/${id}/abort`, boris.cookie, {});
    assert.equal(res.status, 403);
    res = await post(baseUrl, `/api/durak/games/${id}/abort`, anya.cookie, {});
    assert.equal(res.status, 200);
    pub = (await getJson(baseUrl, `/api/durak/games/${id}`)).json;
    assert.equal(pub.status, 'finished');
    assert.equal(pub.endReason, 'aborted');

    controller.abort();
  } finally {
    await web.close();
  }
});

test('Дурак: игра из Discord-канала — войти может только участник сервера', async () => {
  const resolveMember = async (guildId, userId) =>
    guildId === 'g1' && userId === 'u1' ? { name: 'Аня с сервера', avatar: 'https://cdn.example/srv.png' } : null;
  const { durakStore, auth, web, baseUrl } = await startTestServer({ resolveMember });
  try {
    const anya = await login(baseUrl, auth, 'anya');
    const boris = await login(baseUrl, auth, 'boris');

    const game = createGame({
      id: 'guild-game',
      guildId: 'g1',
      channelId: 'chan1',
      guildName: 'Сервер',
      channelName: 'игры',
      host: { id: 'u1', name: 'Аня', avatar: null },
    });
    durakStore.add({ game, channelId: 'chan1', channel: null, message: null });

    // Борис не на сервере — вход запрещён.
    let res = await post(baseUrl, '/api/durak/games/guild-game/join', boris.cookie, {});
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'NOT_IN_GUILD');

    // Аня на сервере — имя и аватар берутся из Discord-профиля участника.
    res = await post(baseUrl, '/api/durak/games/guild-game/join', anya.cookie, {});
    assert.equal(res.status, 200);
    const pub = (await getJson(baseUrl, '/api/durak/games/guild-game')).json;
    assert.equal(pub.source, 'discord');
    assert.equal(pub.players[0].name, 'Аня с сервера');
    assert.equal(pub.players[0].avatar, 'https://cdn.example/srv.png');

    // Обычное веб-лобби открыто всем вошедшим (без проверки сервера).
    res = await post(baseUrl, '/api/durak/games', boris.cookie, {});
    const webId = res.json.id;
    res = await post(baseUrl, `/api/durak/games/${webId}/join`, boris.cookie, {});
    assert.equal(res.status, 200);
    assert.equal((await post(baseUrl, `/api/durak/games/${webId}/join`, anya.cookie, {})).status, 200);
  } finally {
    await web.close();
  }
});

test('Дурак: выход из лобби, смена ведущего и закрытие с SSE-событием removed', async () => {
  const { auth, web, baseUrl } = await startTestServer();
  try {
    const anya = await login(baseUrl, auth, 'anya');
    const boris = await login(baseUrl, auth, 'boris');
    const res = await post(baseUrl, '/api/durak/games', anya.cookie, {});
    const id = res.json.id;
    await post(baseUrl, `/api/durak/games/${id}/join`, boris.cookie, {});

    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/durak/games/${id}/events`, {
      headers: { Cookie: boris.cookie },
      signal: controller.signal,
    });
    const reader = sseRes.body.getReader();
    const initial = parseSse(await readSseFor(reader, 350));
    assert.equal(initial.find((e) => e.event === 'state')?.data.players.length, 2);

    // Ведущий выходит — ведущим становится Борис, лобби остаётся.
    let leave = await post(baseUrl, `/api/durak/games/${id}/leave`, anya.cookie, {});
    assert.equal(leave.status, 200);
    assert.equal(leave.json.closed, false);
    assert.equal(leave.json.newHostId, 'u2');
    let events = parseSse(await readSseFor(reader, 450));
    let state = events.filter((e) => e.event === 'state').at(-1)?.data;
    assert.equal(state.hostId, 'u2');
    assert.equal(state.players.length, 1);

    // Последний игрок выходит — лобби закрывается, SSE получает removed.
    leave = await post(baseUrl, `/api/durak/games/${id}/leave`, boris.cookie, {});
    assert.equal(leave.json.closed, true);
    events = parseSse(await readSseFor(reader, 450));
    assert.ok(events.some((e) => e.event === 'removed' && e.data.id === id));
    assert.equal((await getJson(baseUrl, `/api/durak/games/${id}`)).status, 404);
    assert.equal((await getJson(baseUrl, `/api/durak/games/${id}/events`)).status, 404);
    controller.abort();
  } finally {
    await web.close();
  }
});

// ─────────────────────────── статика, здоровье, команда ───────────────────────────

test('Дурак: страница /durak/, статика и health', async () => {
  const { auth, web, baseUrl } = await startTestServer();
  try {
    const page = await fetch(`${baseUrl}/durak/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Дурак/);
    assert.match(html, /\/durak\/durak\.js/);
    assert.match(html, /\/durak\/durak\.css/);
    assert.match(html, /viewport-fit=cover/);

    for (const asset of ['/durak/durak.js', '/durak/durak.css']) {
      const res = await fetch(baseUrl + asset);
      assert.equal(res.status, 200, `${asset} должен отдаваться`);
      assert.ok((await res.text()).length > 500);
    }

    let health = (await getJson(baseUrl, '/api/health')).json;
    assert.equal(health.ok, true);
    assert.equal(health.durak, 0);

    const anya = await login(baseUrl, auth, 'anya');
    await post(baseUrl, '/api/durak/games', anya.cookie, {});
    health = (await getJson(baseUrl, '/api/health')).json;
    assert.equal(health.durak, 1);
  } finally {
    await web.close();
  }
});

test('Дурак: сообщение-лобби для Discord и слэш-команда /дурак', async () => {
  const store = new DurakStore();
  const baseUrl = 'https://example.test';

  // Заглушка взаимодействия Discord.
  function fakeInteraction({ channelId = 'chan1', allowTransfer = false } = {}) {
    const replies = [];
    const interaction = {
      commandName: 'дурак',
      replied: false,
      deferred: false,
      inGuild: () => true,
      guildId: 'g1',
      channelId,
      guild: { name: 'Сервер' },
      channel: { name: 'игры', send: async () => null },
      user: { id: 'u1', username: 'anya', globalName: 'Аня', displayAvatarURL: () => 'https://cdn.example/a.png' },
      member: { displayName: 'Аня' },
      options: { getBoolean: () => allowTransfer },
      async reply(payload) {
        interaction.replied = true;
        replies.push(payload);
        return payload;
      },
      async followUp(payload) {
        replies.push(payload);
        return payload;
      },
      async fetchReply() {
        return { id: 'msg1', url: 'https://discord.com/channels/g1/chan1/msg1', edit: async () => {} };
      },
      replies,
      isChatInputCommand: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
    };
    return interaction;
  }

  const interaction = fakeInteraction({ allowTransfer: true });
  await handleInteraction(interaction, new SessionStore(), store);
  assert.equal(interaction.replied, true);
  const session = store.getActiveByChannel('chan1');
  assert.ok(session, 'лобби должно появиться в канале');
  assert.equal(session.game.hostId, 'u1');
  assert.equal(session.game.allowTransfer, true);
  assert.equal(session.game.source, 'discord');

  // В сообщении — embed и кнопка-ссылка на сайт.
  const reply = interaction.replies[0];
  assert.equal(reply.embeds.length, 1);
  assert.equal(reply.components.length, 1);
  const embed = reply.embeds[0].toJSON();
  assert.match(embed.title, /Дурак/);
  assert.match(embed.description, /переводной/i);
  assert.match(embed.description, /Аня/);
  const button = reply.components[0].toJSON().components[0];
  // В тестовом окружении PUBLIC_URL не задан, поэтому ссылка ведёт на localhost с портом из .env/конфига.
  assert.match(button.url, /^https?:\/\/[^/]+\/durak\/#\/game\/[0-9a-f-]+$/);

  // Повторная команда в том же канале — предупреждение, новое лобби не создаётся.
  const second = fakeInteraction({ channelId: 'chan1' });
  await handleInteraction(second, new SessionStore(), store);
  assert.equal(second.replies.length, 1);
  assert.match(second.replies[0].content, /уже идёт/i);
  assert.equal(store.sessions.size, 1);

  // В процессе игры embed меняется на «Игра идёт», после завершения — итог.
  const game = session.game;
  const { startGame, abortGame, joinGame } = await import('./core.js');
  joinGame(game, { id: 'u2', name: 'Борис' });
  startGame(game, 'u1', { rng: () => 0.42 });
  assert.match(buildDurakMessage(game, baseUrl).embeds[0].toJSON().description, /Игра идёт/);
  abortGame(game, 'u1');
  assert.match(buildDurakMessage(game, baseUrl).embeds[0].toJSON().description, /прервана/i);

  // Проверка приватных действий из ядра на этой же партии не падает.
  const priv = getPrivateState(game, 'u1');
  assert.equal(priv.viewerId, 'u1');
});
