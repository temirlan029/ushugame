// Тесты веб-сервера: API, статика, SSE и отсутствие утечек скрытых карт.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, joinGame, startGame, revealCard, abortGame, alivePlayers } from '../game/core.js';
import { SessionStore } from '../bot/store.js';
import { startWebServer } from './server.js';

const user = (id, name) => ({ id, name, avatar: 'https://cdn.discordapp.com/embed/avatars/0.png' });

function makeStore() {
  const store = new SessionStore();
  const game = createGame({
    id: 'web-test',
    guildId: 'g1',
    channelId: 'c1',
    guildName: 'Тестовый сервер',
    channelName: 'бункер',
    host: user('u1', 'Аня'),
  });
  joinGame(game, user('u2', 'Борис'));
  joinGame(game, user('u3', 'Вера'));
  store.add({ game, channelId: 'c1', message: null });
  return { store, game };
}

test('веб-сервер: API, статика, SSE и приватность', async (t) => {
  const { store, game } = makeStore();
  const web = await startWebServer({ store, port: 0 });
  const baseUrl = `http://127.0.0.1:${web.port}`;
  const sseController = new AbortController();
  t.after(async () => {
    sseController.abort();
    await web.close();
  });

  // ── статика и health ──
  let res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);

  res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const indexHtml = await res.text();
  assert.ok(indexHtml.includes('Бункер') && indexHtml.includes('/app.js'));
  for (const asset of ['/styles.css', '/app.js']) {
    res = await fetch(baseUrl + asset);
    assert.equal(res.status, 200, asset);
  }

  // ── список игр ──
  res = await fetch(`${baseUrl}/api/games`);
  let data = await res.json();
  assert.equal(data.games.length, 1);
  assert.equal(data.games[0].status, 'lobby');
  assert.equal(data.games[0].playerCount, 3);
  assert.equal(data.games[0].hostName, 'Аня');
  assert.ok(!('cards' in data.games[0]));

  // ── SSE: начальное состояние ──
  res = await fetch(`${baseUrl}/api/games/web-test/events`, { signal: sseController.signal });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type').split(';')[0], 'text/event-stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function readUntil(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE timeout. Buffer tail: ' + buffer.slice(-300))), deadline - Date.now());
      });
      let chunk;
      try {
        chunk = await Promise.race([reader.read(), timeout]);
      } finally {
        clearTimeout(timer);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (predicate(buffer)) return;
    }
    throw new Error('SSE timeout. Buffer tail: ' + buffer.slice(-300));
  }
  const stateEvents = () =>
    buffer
      .split('\n\n')
      .filter((block) => block.startsWith('event: state'))
      .map((block) => JSON.parse(block.slice(block.indexOf('data: ') + 6)));
  await readUntil((text) => text.includes('event: state'));
  assert.equal(stateEvents().at(-1).status, 'lobby');
  assert.ok(stateEvents().at(-1).feed.length >= 3);

  // ── старт игры: обновление по SSE, скрытые карты не утекают ──
  startGame(game, 'u1');
  store.touch('web-test');
  await readUntil((text) => text.includes('"status":"reveal"'));
  let latest = stateEvents().at(-1);
  assert.equal(latest.status, 'reveal');
  assert.ok(latest.catastrophe?.title);
  const hiddenValues = game.players.flatMap((player) =>
    Object.values(player.cards).map((card) => card.value),
  );
  const aliveJson = JSON.stringify(latest);
  assert.equal(latest.players.every((player) => player.cards.length === 0), true);
  for (const value of new Set(hiddenValues)) {
    assert.ok(!aliveJson.includes(value), `утечка скрытой карты: ${value}`);
  }

  // ── раскрытие карты: она появляется в публичном состоянии, остальные скрыты ──
  const first = game.players[0];
  const cardKey = Object.keys(first.cards).find((key) => !first.cards[key].revealed);
  const revealedValue = first.cards[cardKey].value;
  revealCard(game, first.id, cardKey);
  store.touch('web-test');
  await readUntil((text) => text.includes(JSON.stringify(revealedValue).slice(1, -1)));
  latest = stateEvents().at(-1);
  assert.equal(latest.players.find((player) => player.id === first.id).cards.length, 1);
  assert.equal(latest.players.find((player) => player.id === first.id).cards[0].value, revealedValue);
  const remainingHidden = game.players.flatMap((player) =>
    Object.values(player.cards)
      .filter((card) => !card.revealed)
      .map((card) => card.value),
  );
  for (const value of new Set(remainingHidden)) {
    if (value === revealedValue) continue;
    assert.ok(!JSON.stringify(latest).includes(value), `утечка скрытой карты: ${value}`);
  }

  // ── голосование: публично только «кто проголосовал», без голосов ──
  for (const player of alivePlayers(game)) {
    if (game.status !== 'reveal') break;
    if (player.revealedThisRound) continue;
    const key = Object.keys(player.cards).find((k) => !player.cards[k].revealed);
    if (key) revealCard(game, player.id, key);
  }
  store.touch('web-test');
  await readUntil((text) => text.includes('"status":"voting"'));
  latest = stateEvents().at(-1);
  assert.ok(latest.voting);
  assert.equal(latest.voting.votedCount, 0);
  assert.equal('votes' in latest.voting, false);
  assert.equal(JSON.stringify(latest.voting).includes('"votes"'), false);

  res = await fetch(`${baseUrl}/api/games/web-test`);
  const one = await res.json();
  assert.equal(one.status, 'voting');
  assert.ok(!('votes' in one.voting));

  // ── 404 ──
  res = await fetch(`${baseUrl}/api/games/nope`);
  assert.equal(res.status, 404);
  res = await fetch(`${baseUrl}/api/games/nope/events`);
  assert.equal(res.status, 404);

  // ── завершение и удаление сессии: событие removed ──
  store.finishedTtlMs = 0;
  abortGame(game, 'u1');
  store.touch('web-test');
  store.prune(Date.now() + 10);
  await readUntil((text) => text.includes('event: removed'));
  res = await fetch(`${baseUrl}/api/games`);
  data = await res.json();
  assert.equal(data.games.length, 0);
});
