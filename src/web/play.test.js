// Тесты игры в браузере: OAuth-вход через Discord (заглушка), лобби, приватные карты,
// раскрытие, голосование, панель ведущего, проверка членства на сервере и SSE.

import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../bot/store.js';
import { startWebServer } from './server.js';
import { createGame } from '../game/core.js';
import { normalizeDiscordUser, discordAvatarUrl } from './auth.js';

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

const DISABLED_AUTH = {
  enabled: false,
  authorizeUrl() {
    throw new Error('not configured');
  },
  async exchange() {
    throw new Error('not configured');
  },
};

async function login(baseUrl, auth, code, next = '/') {
  auth.currentCode = code;
  let res = await fetch(`${baseUrl}/auth/discord?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const authorizeLocation = res.headers.get('location');
  assert.ok(authorizeLocation.startsWith('/auth/discord/callback?'));
  res = await fetch(new URL(authorizeLocation, baseUrl), { redirect: 'manual' });
  assert.equal(res.status, 302);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'ожидалась cookie сессии');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  return { cookie: setCookie.split(';')[0], location: res.headers.get('location') };
}

async function getJson(baseUrl, path, cookie) {
  const res = await fetch(baseUrl + path, {
    headers: cookie ? { Cookie: cookie } : {},
    cache: 'no-store',
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // ignore
  }
  return { status: res.status, json, headers: res.headers };
}

async function post(baseUrl, path, cookie, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    if (typeof body === 'string') {
      payload = body;
    } else {
      payload = JSON.stringify(body);
    }
    headers['Content-Type'] = 'application/json';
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
  // Незавершённое чтение сохраняем на reader, чтобы не потерять следующий чанк,
  // когда сработал таймаут (иначе «зависший» reader.read() заберёт данные у следующего вызова).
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

// ─────────────────────────── auth.js ───────────────────────────

test('auth: профиль Discord нормализуется, аватар строится по правилам Discord', () => {
  const withAvatar = normalizeDiscordUser({
    id: '123456789012345678',
    username: 'anya_user',
    global_name: 'Аня',
    avatar: 'abc123',
  });
  assert.deepEqual(withAvatar, {
    id: '123456789012345678',
    name: 'Аня',
    username: 'anya_user',
    avatar: 'https://cdn.discordapp.com/avatars/123456789012345678/abc123.png?size=128',
  });
  const withoutGlobal = normalizeDiscordUser({ id: '42', username: 'boris', global_name: null, avatar: null });
  assert.equal(withoutGlobal.name, 'boris');
  assert.match(withoutGlobal.avatar, /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
  assert.equal(discordAvatarUrl({ id: '42', avatar: null }), withoutGlobal.avatar);
  assert.throws(() => normalizeDiscordUser({}));
});

// ─────────────────────────── вход через Discord ───────────────────────────

test('вход через Discord: state, cookie, /api/me, выход и защита от открытого редиректа', async (t) => {
  const store = new SessionStore();
  const auth = makeAuth();
  const web = await startWebServer({ store, port: 0, auth, clientSecret: '' });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  t.after(() => web.close());

  // без настройки входа
  let res = await fetch(`${baseUrl}/api/me`);
  assert.deepEqual(await res.json(), { configured: true, user: null });

  // обычный вход с возвратом на страницу игры
  const { cookie, location } = await login(baseUrl, auth, 'anya', '/#/game/abc');
  assert.equal(location, '/#/game/abc');
  res = await fetch(`${baseUrl}/api/me`, { headers: { Cookie: cookie } });
  assert.deepEqual(await res.json(), {
    configured: true,
    user: { id: 'u1', name: 'Аня', avatar: 'https://cdn.example/anya.png' },
  });

  // state одноразовый: повторное использование того же адреса не даёт войти
  const fresh = await fetch(`${baseUrl}/auth/discord?next=%2F`, { redirect: 'manual' });
  const callbackUrl = new URL(fresh.headers.get('location'), baseUrl);
  res = await fetch(callbackUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  res = await fetch(callbackUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/?auth=state');
  assert.equal(res.headers.get('set-cookie'), null);

  // пользователь отказал в доступе
  const deniedStart = await fetch(`${baseUrl}/auth/discord?next=${encodeURIComponent('/#/game/abc')}`, {
    redirect: 'manual',
  });
  const deniedUrl = new URL(deniedStart.headers.get('location'), baseUrl);
  deniedUrl.searchParams.delete('code');
  deniedUrl.searchParams.set('error', 'access_denied');
  res = await fetch(deniedUrl, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?auth=denied#/game/abc');

  // Discord не выдал токен
  const failStart = await fetch(`${baseUrl}/auth/discord?next=${encodeURIComponent('/#/game/abc')}`, {
    redirect: 'manual',
  });
  const failUrl = new URL(failStart.headers.get('location'), baseUrl);
  failUrl.searchParams.set('code', 'bad-code');
  res = await fetch(failUrl, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?auth=failed#/game/abc');
  assert.equal(res.headers.get('set-cookie'), null);

  // открытый редирект не проходит: next=//evil.example превращается в '/'
  const evil = await login(baseUrl, auth, 'boris', '//evil.example/steal');
  assert.equal(evil.location, '/');

  // выход: cookie очищается, серверная сессия удаляется
  res = await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  res = await fetch(`${baseUrl}/api/me`, { headers: { Cookie: cookie } });
  assert.equal((await res.json()).user, null);
});

test('вход не настроен: сайт работает как зеркало, действия недоступны', async (t) => {
  const store = new SessionStore();
  const web = await startWebServer({ store, port: 0, auth: DISABLED_AUTH });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  t.after(() => web.close());

  let res = await fetch(`${baseUrl}/api/me`);
  assert.deepEqual(await res.json(), { configured: false, user: null });

  res = await fetch(`${baseUrl}/auth/discord`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/?auth=unconfigured');

  const create = await post(baseUrl, '/api/games', null, {});
  assert.equal(create.status, 401);
  assert.equal(create.json.error, 'unauthorized');

  res = await fetch(`${baseUrl}/api/games`, { method: 'POST', headers: { Origin: 'https://evil.example', Cookie: 'x=y' } });
  // запрос с чужого Origin отклоняется ещё до проверки входа
  const created = await post(baseUrl, '/api/games', null, {}, { Origin: 'https://evil.example' });
  assert.equal(created.status, 403);
  assert.equal(created.json.error, 'bad_origin');
});

// ─────────────────────────── полная партия в браузере ───────────────────────────

test('партия в браузере: лобби → раскрытие → голосование → победа', async (t) => {
  const store = new SessionStore();
  const auth = makeAuth();
  const web = await startWebServer({ store, port: 0, auth, clientSecret: '' });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  t.after(() => web.close());

  const anya = (await login(baseUrl, auth, 'anya')).cookie;
  const boris = (await login(baseUrl, auth, 'boris')).cookie;
  const vera = (await login(baseUrl, auth, 'vera')).cookie;
  const gosha = (await login(baseUrl, auth, 'gosha')).cookie;

  // ── создание лобби в браузере ──
  assert.equal((await post(baseUrl, '/api/games', null, {})).status, 401);
  const created = await post(baseUrl, '/api/games', anya, {});
  assert.equal(created.status, 201);
  const id = created.json.id;
  assert.ok(id);
  const gamePath = `/api/games/${id}`;

  let pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.source, 'web');
  assert.equal(pub.guildId, null);
  assert.equal(pub.status, 'lobby');
  assert.equal(pub.hostId, 'u1');
  assert.equal(pub.playerCount, 1);
  assert.equal(pub.capacity, 1);
  let summary = (await getJson(baseUrl, '/api/games')).json.games.find((g) => g.id === id);
  assert.equal(summary.source, 'web');
  assert.equal(summary.hostName, 'Аня');

  // ── вход игроков ──
  assert.equal((await post(baseUrl, `${gamePath}/join`, boris, {})).status, 200);
  assert.equal((await post(baseUrl, `${gamePath}/join`, vera, {})).status, 200);
  let again = await post(baseUrl, `${gamePath}/join`, boris, {});
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'ALREADY_JOINED');
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.playerCount, 3);
  assert.equal(pub.capacity, 2, 'по умолчанию max(2, ceil(3/3)) = 2');

  // ── вместимость меняет только ведущий ──
  let out = await post(baseUrl, `${gamePath}/capacity`, boris, { delta: 1 });
  assert.equal(out.status, 403);
  assert.equal(out.json.error, 'NOT_HOST');
  out = await post(baseUrl, `${gamePath}/capacity`, anya, { delta: -1 });
  assert.equal(out.status, 200);
  assert.equal(out.json.capacity, 1);
  out = await post(baseUrl, `${gamePath}/capacity`, anya, { delta: 1 });
  assert.equal(out.json.capacity, 2);
  out = await post(baseUrl, `${gamePath}/capacity`, anya, { delta: 1 });
  assert.equal(out.json.capacity, 2, 'выше «игроков − 1» не поднять');
  out = await post(baseUrl, `${gamePath}/capacity`, anya, { delta: 5 });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'BAD_DELTA');

  // ── старт ──
  out = await post(baseUrl, `${gamePath}/start`, boris, {});
  assert.equal(out.status, 403);
  assert.equal(out.json.error, 'NOT_HOST');
  out = await post(baseUrl, `${gamePath}/start`, anya, {});
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'reveal');
  assert.equal(pub.round, 1);
  assert.equal(pub.capacity, 2);
  assert.ok(pub.catastrophe.title);
  assert.equal(pub.bunker.features.length, 3);
  assert.equal(pub.voting, null);

  // ── приватные карты: только владельцу ──
  assert.equal((await getJson(baseUrl, `${gamePath}/private`)).status, 401);
  const anyaPriv = (await getJson(baseUrl, `${gamePath}/private`, anya)).json;
  assert.equal(anyaPriv.viewerId, 'u1');
  assert.equal(anyaPriv.inGame, true);
  assert.equal(anyaPriv.isHost, true);
  assert.equal(anyaPriv.alive, true);
  assert.equal(anyaPriv.canReveal, true);
  assert.equal(anyaPriv.canVote, false);
  assert.equal(anyaPriv.cards.length, 6);
  assert.ok(anyaPriv.cards.every((card) => card.value && card.revealed === false));
  const goshaPriv = (await getJson(baseUrl, `${gamePath}/private`, gosha)).json;
  assert.equal(goshaPriv.inGame, false);
  assert.equal('cards' in goshaPriv, false);

  // ── утечки: в публичном состоянии нет ни одной скрытой карты ──
  const allHands = {};
  for (const [code, cookie] of [
    ['anya', anya],
    ['boris', boris],
    ['vera', vera],
  ]) {
    allHands[code] = (await getJson(baseUrl, `${gamePath}/private`, cookie)).json;
  }
  const allHidden = () =>
    Object.values(allHands).flatMap((priv) => priv.cards.filter((c) => !c.revealed).map((c) => c.value));
  const assertNoHiddenLeak = (publicJson) => {
    const text = JSON.stringify(publicJson);
    for (const value of new Set(allHidden())) {
      // значение могло совпасть с текстом катастрофы/события — такие совпадения пропускаем,
      // но в списке карт и голосовании скрытых значений быть не должно
      if (publicJson.players.some((p) => p.cards.some((c) => c.value === value))) {
        assert.fail(`утечка скрытой карты в players: ${value}`);
      }
      if (value.length >= 12) assert.ok(!text.includes(value), `утечка скрытой карты: ${value}`);
    }
    assert.equal(JSON.stringify(publicJson).includes('"cards":[') && JSON.stringify(publicJson).includes('"revealed":false'), false);
  };
  assertNoHiddenLeak(pub);

  // ── раскрытие карт ──
  async function revealWith(code, cookie, cardKey) {
    const priv = (await getJson(baseUrl, `${gamePath}/private`, cookie)).json;
    return post(baseUrl, `${gamePath}/reveal`, cookie, { cardKey: cardKey ?? priv.cards.find((c) => !c.revealed).key });
  }
  // чужой игрок не может раскрыть карту за другого — действие всегда от имени сессии
  out = await post(baseUrl, `${gamePath}/reveal`, gosha, { cardKey: 'profession' });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NOT_IN_GAME');
  out = await post(baseUrl, `${gamePath}/reveal`, boris, { cardKey: 'nope' });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NO_CARD');

  const borisFirst = allHands.boris.cards[0];
  out = await post(baseUrl, `${gamePath}/reveal`, boris, { cardKey: borisFirst.key });
  assert.equal(out.status, 200);
  assert.equal(out.json.autoVoting, false);
  allHands.boris.cards[0].revealed = true;

  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'reveal');
  const pubBoris = pub.players.find((p) => p.id === 'u2');
  assert.equal(pubBoris.revealedThisRound, true);
  assert.equal(pubBoris.revealedCount, 1);
  assert.equal(pubBoris.cards.length, 1);
  assert.equal(pubBoris.cards[0].value, borisFirst.value);
  assert.ok(pub.players.find((p) => p.id === 'u1').cards.length === 0);
  assertNoHiddenLeak(pub);

  // повторно в том же раунде нельзя
  out = await post(baseUrl, `${gamePath}/reveal`, boris, { cardKey: allHands.boris.cards[1].key });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'ALREADY_REVEALED');
  const borisPriv = (await getJson(baseUrl, `${gamePath}/private`, boris)).json;
  assert.equal(borisPriv.canReveal, false);
  assert.equal(borisPriv.cards.filter((c) => c.revealed).length, 1);

  out = await revealWith('anya', anya);
  assert.equal(out.status, 200);
  assert.equal(out.json.autoVoting, false);
  allHands.anya.cards.find((c) => c.key === (out.cardKey ?? allHands.anya.cards[0].key));
  // отметим раскрытую карту Ани по публичному состоянию
  pub = (await getJson(baseUrl, gamePath)).json;
  for (const card of allHands.anya.cards) {
    if (pub.players.find((p) => p.id === 'u1').cards.some((c) => c.key === card.key)) card.revealed = true;
  }

  out = await revealWith('vera', vera);
  assert.equal(out.status, 200);
  assert.equal(out.json.autoVoting, true, 'последний игрок запускает голосование');
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'voting');
  assert.equal(pub.voting.round, 1);
  assert.equal(pub.voting.votedCount, 0);
  assert.equal(pub.voting.totalVoters, 3);
  assert.equal('votes' in pub.voting, false);
  for (const card of allHands.vera.cards) {
    if (pub.players.find((p) => p.id === 'u3').cards.some((c) => c.key === card.key)) card.revealed = true;
  }
  allHands.vera.cards.find((c) => !c.revealed) && (allHands.vera.cards.find((c) => !c.revealed).revealed = true);
  assertNoHiddenLeak(pub);

  // ── голосование ──
  const anyaVotePriv = (await getJson(baseUrl, `${gamePath}/private`, anya)).json;
  assert.equal(anyaVotePriv.canVote, true);
  assert.deepEqual(anyaVotePriv.candidates.map((c) => c.id).sort(), ['u2', 'u3']);
  assert.equal(anyaVotePriv.myVote, null);

  out = await post(baseUrl, `${gamePath}/resolve`, anya, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NO_VOTES');
  out = await post(baseUrl, `${gamePath}/vote`, gosha, { targetId: 'u1' });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NOT_ALIVE');
  out = await post(baseUrl, `${gamePath}/vote`, anya, { targetId: 'u1' });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'SELF_VOTE');

  out = await post(baseUrl, `${gamePath}/vote`, boris, { targetId: 'u3' });
  assert.equal(out.status, 200);
  assert.equal(out.json.finished, false);
  out = await post(baseUrl, `${gamePath}/vote`, anya, { targetId: 'u3' });
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'voting');
  assert.equal(pub.voting.votedCount, 2);
  assert.equal(pub.players.find((p) => p.id === 'u2').voted, true);
  assert.equal(pub.players.find((p) => p.id === 'u3').voted, false);
  assert.equal(JSON.stringify(pub).includes('"votes"'), false, 'выбор голосующих не попадает в публичное состояние');

  // голос можно изменить
  out = await post(baseUrl, `${gamePath}/vote`, boris, { targetId: 'u1' });
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.voting.votedCount, 2);
  assert.equal((await getJson(baseUrl, `${gamePath}/private`, boris)).json.myVote, 'u1');

  // решающий голос Веры подводит итоги: Аня — 2 голоса, Вера — 1 → Аня изгнана, выживших 2 = мест 2 → победа
  out = await post(baseUrl, `${gamePath}/vote`, vera, { targetId: 'u1' });
  assert.equal(out.status, 200);
  assert.equal(out.json.finished, true);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'finished');
  assert.equal(pub.endReason, 'survivors');
  assert.equal(pub.round, 1);
  assert.deepEqual(pub.winners.map((w) => w.id).sort(), ['u2', 'u3']);
  assert.deepEqual(pub.winners.map((w) => w.name).sort(), ['Борис', 'Вера']);
  assert.equal(pub.lastVoteResult.type, 'exiled');
  assert.equal(pub.lastVoteResult.exiled.id, 'u1');
  assert.equal(pub.lastVoteResult.votedCount, 3);
  const pubAnya = pub.players.find((p) => p.id === 'u1');
  assert.equal(pubAnya.alive, false);
  assert.equal(pubAnya.exiledRound, 1);
  assert.equal(pubAnya.cards.length, 6, 'карты изгнанного раскрыты');
  // после победы все карты раскрыты
  assert.ok(pub.players.every((p) => p.cards.length === 6));

  const anyaEnd = (await getJson(baseUrl, `${gamePath}/private`, anya)).json;
  assert.equal(anyaEnd.alive, false);
  assert.equal(anyaEnd.canReveal, false);
  assert.equal(anyaEnd.canVote, false);
  assert.equal(anyaEnd.cards.every((c) => c.revealed), true);

  // после завершения действия недоступны, но можно создать новое лобби
  out = await post(baseUrl, `${gamePath}/vote`, boris, { targetId: 'u3' });
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'WRONG_PHASE');
  const second = await post(baseUrl, '/api/games', anya, {});
  assert.equal(second.status, 201);
  assert.notEqual(second.json.id, id);
  pub = (await getJson(baseUrl, `/api/games/${second.json.id}`)).json;
  assert.equal(pub.source, 'web');
  assert.equal(pub.status, 'lobby');
});

// ─────────────────────────── выход из лобби и передача роли ведущего ───────────────────────────

test('лобби в браузере: выход, передача роли ведущего, закрытие пустого лобби', async (t) => {
  const store = new SessionStore();
  const auth = makeAuth();
  const web = await startWebServer({ store, port: 0, auth, clientSecret: '' });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  t.after(() => web.close());

  const anya = (await login(baseUrl, auth, 'anya')).cookie;
  const boris = (await login(baseUrl, auth, 'boris')).cookie;
  const id = (await post(baseUrl, '/api/games', anya, {})).json.id;
  const gamePath = `/api/games/${id}`;
  await post(baseUrl, `${gamePath}/join`, boris, {});

  // нельзя выйти из игры, которая уже началась (лобби ещё не начато — можно)
  let out = await post(baseUrl, `${gamePath}/leave`, anya, {});
  assert.equal(out.status, 200);
  assert.equal(out.json.newHostId, 'u2');
  let pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.hostId, 'u2');
  assert.equal(pub.playerCount, 1);

  // гость не может выйти за другого
  out = await post(baseUrl, `${gamePath}/leave`, anya, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NOT_IN_GAME');

  out = await post(baseUrl, `${gamePath}/leave`, boris, {});
  assert.equal(out.status, 200);
  assert.equal(out.json.closed, true);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'finished');
  assert.equal(pub.endReason, 'empty');
  assert.equal(store.getActiveByChannel(`web:${id}`), null);

  // в закрытом лобби присоединиться уже нельзя
  out = await post(baseUrl, `/api/games/${id}/join`, anya, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'WRONG_PHASE');
});

// ─────────────────────────── игра из Discord + SSE ───────────────────────────

test('игра из Discord на сайте: членство на сервере, панель ведущего, приватные события SSE', async (t) => {
  const store = new SessionStore();
  const auth = makeAuth();
  const channel = {
    id: 'c1',
    sent: [],
    async send(payload) {
      this.sent.push(payload);
      return { id: `m${this.sent.length}` };
    },
  };
  const message = {
    edits: [],
    async edit(payload) {
      this.edits.push(payload);
      return this;
    },
  };
  const game = createGame({
    id: 'guild-game',
    guildId: 'g1',
    channelId: 'c1',
    guildName: 'Сервер',
    channelName: 'бункер',
    host: { id: 'u1', name: 'Аня', avatar: 'https://cdn.example/anya.png' },
  });
  store.add({ game, channelId: 'c1', channel, message });

  const members = {
    u1: { name: 'Аня', avatar: 'https://cdn.example/anya.png' },
    u2: { name: 'Борис (ник)', avatar: 'https://cdn.example/boris.png' },
    u4: { name: 'Гоша', avatar: null },
  };
  const resolveMember = async (guildId, userId) => (guildId === 'g1' ? members[userId] ?? null : null);

  const web = await startWebServer({ store, port: 0, auth, clientSecret: '', resolveMember });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  const controllers = [];
  t.after(async () => {
    for (const controller of controllers) controller.abort();
    await web.close();
  });

  const anya = (await login(baseUrl, auth, 'anya')).cookie;
  const boris = (await login(baseUrl, auth, 'boris')).cookie;
  const vera = (await login(baseUrl, auth, 'vera')).cookie;
  const gosha = (await login(baseUrl, auth, 'gosha')).cookie;
  const gamePath = `/api/games/${game.id}`;
  let pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.source, 'discord');
  assert.equal(pub.guildName, 'Сервер');

  // ведущий уже в игре; чужая для сервера Вера войти не может; Борис входит с ником сервера
  let out = await post(baseUrl, `${gamePath}/join`, anya, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'ALREADY_JOINED');
  out = await post(baseUrl, `${gamePath}/join`, vera, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'NOT_IN_GUILD');
  assert.match(out.json.message, /не состоите на сервере/);
  out = await post(baseUrl, `${gamePath}/join`, boris, {});
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.players.find((p) => p.id === 'u2').name, 'Борис (ник)');
  assert.equal(pub.players.find((p) => p.id === 'u2').avatar, 'https://cdn.example/boris.png');
  out = await post(baseUrl, `${gamePath}/join`, gosha, {});
  assert.equal(out.status, 200);
  assert.ok(message.edits.length >= 2, 'главное сообщение в Discord обновляется при входах через сайт');

  // до старта нельзя перейти к голосованию; старт — только ведущий
  out = await post(baseUrl, `${gamePath}/advance`, anya, {});
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'WRONG_PHASE');
  out = await post(baseUrl, `${gamePath}/start`, vera, {});
  assert.equal(out.status, 403);
  // ведущий уменьшает число мест до 1, чтобы игра продолжилась после первого изгнания
  out = await post(baseUrl, `${gamePath}/capacity`, anya, { delta: -1 });
  assert.equal(out.status, 200);
  assert.equal(out.json.capacity, 1);
  out = await post(baseUrl, `${gamePath}/start`, anya, {});
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'reveal');
  assert.equal(pub.capacity, 1);
  assert.equal(channel.sent.length, 1);
  assert.match(channel.sent[0].content, /Игра началась/);
  assert.match(channel.sent[0].content, /<@u1>/);
  assert.ok(message.edits.at(-1).embeds?.length === 1, 'главное сообщение обновлено');

  // ── SSE: приватные события получает только владелец сессии ──
  async function openSse(cookie) {
    const controller = new AbortController();
    controllers.push(controller);
    const res = await fetch(`${baseUrl}${gamePath}/events`, {
      headers: cookie ? { Cookie: cookie } : {},
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type').split(';')[0], 'text/event-stream');
    return { res, reader: res.body.getReader(), controller };
  }
  const sseBoris = await openSse(boris);
  const sseAnon = await openSse(null);
  const borisInitial = parseSse(await readSseFor(sseBoris.reader));
  const anonInitial = parseSse(await readSseFor(sseAnon.reader));

  assert.ok(anonInitial.some((e) => e.event === 'state'));
  assert.equal(anonInitial.some((e) => e.event === 'private'), false, 'без входа приватных событий нет');

  const borisPrivate = borisInitial.find((e) => e.event === 'private');
  assert.ok(borisPrivate, 'игрок с сессией получает своё приватное состояние');
  assert.equal(borisPrivate.data.viewerId, 'u2');
  assert.equal(borisPrivate.data.inGame, true);
  assert.equal(borisPrivate.data.cards.length, 6);
  assert.equal(borisPrivate.data.canReveal, true);

  // приватное событие не содержит карт других игроков, а публичное — вообще никаких скрытых карт
  const otherHidden = ['u1', 'u4'].flatMap((pid) =>
    Object.values(game.players.find((p) => p.id === pid).cards).map((c) => c.value),
  );
  for (const value of new Set(otherHidden)) {
    if (value.length >= 12) assert.ok(!JSON.stringify(borisPrivate.data).includes(value), 'чужая карта в private');
  }
  const ownHidden = Object.values(game.players.find((p) => p.id === 'u2').cards).map((c) => c.value);
  const anonStateText = JSON.stringify(anonInitial.filter((e) => e.event === 'state').map((e) => e.data));
  for (const value of new Set([...otherHidden, ...ownHidden])) {
    if (value.length >= 12) assert.ok(!anonStateText.includes(value), 'скрытая карта в публичном SSE');
  }

  // ── ведущий запускает голосование из браузера → SSE обновляет всех ──
  out = await post(baseUrl, `${gamePath}/advance`, boris, {});
  assert.equal(out.status, 403);
  assert.equal(out.json.error, 'NOT_HOST');
  out = await post(baseUrl, `${gamePath}/advance`, anya, {});
  assert.equal(out.status, 200);
  assert.match(channel.sent.at(-1), /Ведущий запустил голосование/);

  const borisVoting = parseSse(await readSseFor(sseBoris.reader));
  const anonVoting = parseSse(await readSseFor(sseAnon.reader));
  const stateEvent = borisVoting.find((e) => e.event === 'state');
  assert.equal(stateEvent.data.status, 'voting');
  const privateVoting = borisVoting.find((e) => e.event === 'private');
  assert.equal(privateVoting.data.canVote, true);
  assert.deepEqual(privateVoting.data.candidates.map((c) => c.id).sort(), ['u1', 'u4']);
  assert.equal(privateVoting.data.myVote, null);
  assert.equal(anonVoting.some((e) => e.event === 'private'), false);
  for (const value of new Set([...otherHidden, ...ownHidden])) {
    if (value.length >= 12) {
      assert.ok(!JSON.stringify(anonVoting.filter((e) => e.event === 'state')).includes(value), 'скрытая карта в SSE голосования');
    }
  }

  // Борис голосует с сайта, ведущий досрочно завершает голосование (одного голоса достаточно)
  out = await post(baseUrl, `${gamePath}/vote`, boris, { targetId: 'u1' });
  assert.equal(out.status, 200);
  out = await post(baseUrl, `${gamePath}/resolve`, boris, {});
  assert.equal(out.status, 403);
  out = await post(baseUrl, `${gamePath}/resolve`, anya, {});
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'reveal');
  assert.equal(pub.round, 2);
  assert.equal(pub.players.find((p) => p.id === 'u1').alive, false);
  assert.equal(pub.players.find((p) => p.id === 'u1').cards.length, 6);
  assert.ok(channel.sent.some((payload) => Array.isArray(payload.embeds) && payload.embeds.length >= 2), 'итоги голосования отправлены в канал');

  // «убитый» хост остаётся ведущим и может прервать игру
  out = await post(baseUrl, `${gamePath}/abort`, anya, {});
  assert.equal(out.status, 200);
  pub = (await getJson(baseUrl, gamePath)).json;
  assert.equal(pub.status, 'finished');
  assert.equal(pub.endReason, 'aborted');
  assert.match(channel.sent.at(-1), /Игра прервана ведущим/);

  // после прерывания скрытые карты выживших не попадают в публичное состояние
  const survivorHidden = game.players
    .filter((p) => p.alive)
    .flatMap((p) => Object.values(p.cards).filter((c) => !c.revealed).map((c) => c.value));
  const pubText = JSON.stringify(pub);
  for (const value of new Set(survivorHidden)) {
    if (value.length >= 12) assert.ok(!pubText.includes(value), 'скрытая карта после прерывания');
  }

  // выход из аккаунта при открытом SSE: сервер перестаёт слать приватные события
  // (сначала вычитываем накопившиеся события, пока Борис ещё в системе)
  while ((await readSseFor(sseBoris.reader, 150)).length > 0) {
    // drain
  }
  await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { Cookie: boris } });
  store.touch(game.id); // имитируем обновление игры, чтобы разослать событие
  const afterLogout = parseSse(await readSseFor(sseBoris.reader));
  assert.ok(afterLogout.some((e) => e.event === 'state'));
  assert.equal(afterLogout.some((e) => e.event === 'private'), false, 'после выхода private не отправляется');
});

test('API отклоняет некорректный JSON и запросы с чужого Origin', async (t) => {
  const store = new SessionStore();
  const auth = makeAuth();
  const web = await startWebServer({ store, port: 0, auth, clientSecret: '' });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  t.after(() => web.close());
  const anya = (await login(baseUrl, auth, 'anya')).cookie;

  let out = await post(baseUrl, '/api/games', anya, '{broken json');
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'bad_request');

  out = await post(baseUrl, '/api/games', anya, {}, { Origin: 'https://evil.example' });
  assert.equal(out.status, 403);
  assert.equal(out.json.error, 'bad_origin');

  out = await post(baseUrl, '/api/games', anya, {}, { Origin: `http://127.0.0.1:${web.port}` });
  assert.equal(out.status, 201, 'свой Origin пропускается');

  out = await post(baseUrl, '/api/games/does-not-exist/join', anya, {});
  assert.equal(out.status, 404);
});
