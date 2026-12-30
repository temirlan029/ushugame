import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GameError,
  createGame,
  joinGame,
  leaveGame,
  adjustCapacity,
  getCapacity,
  startGame,
  revealCard,
  advanceToVoting,
  vote,
  resolveVoting,
  abortGame,
  getPrivateState,
  getPublicState,
  alivePlayers,
  cardsArray,
} from './core.js';
import { CARD_CATEGORIES, MIN_PLAYERS } from './content.js';

const user = (id, name = id.toUpperCase()) => ({ id, name, avatar: `https://cdn.example/${id}.png` });

function lobby(ids = ['a', 'b', 'c']) {
  const game = createGame({
    id: 'game-1',
    guildId: 'guild-1',
    channelId: 'chan-1',
    guildName: 'Тестовый сервер',
    channelName: 'бункер',
    host: user(ids[0]),
    now: 1000,
  });
  for (const id of ids.slice(1)) joinGame(game, user(id), { now: 1000 });
  return game;
}

function started(ids = ['a', 'b', 'c']) {
  const game = lobby(ids);
  startGame(game, ids[0], { rng: seeded(ids.length), now: 2000 });
  return game;
}

function seeded(seed) {
  let state = seed * 9973 + 17;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function unrevealedKey(player) {
  return CARD_CATEGORIES.find((category) => !player.cards[category.key].revealed).key;
}

function revealForEveryone(game, now = 3000) {
  for (const player of alivePlayers(game)) {
    if (game.status !== 'reveal') break;
    if (player.revealedThisRound) continue;
    revealCard(game, player.id, unrevealedKey(player), { now });
  }
}

function castVotes(game, pairs, now = 4000) {
  let last = null;
  for (const [voter, target] of pairs) {
    last = vote(game, voter, target, { now });
  }
  return last;
}

const expectError = (fn, code) => {
  assert.throws(fn, (error) => error instanceof GameError && (!code || error.code === code));
};

// ─────────────────────────── лобби ───────────────────────────

test('лобби: ведущий сразу в игре, остальные присоединяются, дубликат отклоняется', () => {
  const game = lobby(['a', 'b']);
  assert.equal(game.status, 'lobby');
  assert.equal(game.hostId, 'a');
  assert.deepEqual(game.players.map((p) => p.id), ['a', 'b']);
  expectError(() => joinGame(game, user('b')), 'ALREADY_JOINED');
  assert.equal(getCapacity(game), 1, 'на двоих — одно место');
  assert.equal(getCapacity(lobby(['a', 'b', 'c'])), 2, 'на троих — два места');
});

test('лобби: вместимость по умолчанию и ручная корректировка ведущим', () => {
  const game = lobby(['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(getCapacity(game), 2, 'ceil(6/3) = 2');
  expectError(() => adjustCapacity(game, 'b', 1), 'NOT_HOST');
  assert.equal(adjustCapacity(game, 'a', 1), 3);
  assert.equal(adjustCapacity(game, 'a', 1), 4);
  assert.equal(adjustCapacity(game, 'a', -1), 3);
  assert.equal(getCapacity(game), 3);
  // Новый игрок не сбрасывает выбор ведущего.
  joinGame(game, user('g'));
  assert.equal(getCapacity(game), 3);
});

test('лобби: если ведущий выходит, ведущим становится следующий игрок', () => {
  const game = lobby(['a', 'b', 'c']);
  const result = leaveGame(game, 'a');
  assert.equal(result.newHostId, 'b');
  assert.equal(game.hostId, 'b');
  assert.deepEqual(game.players.map((p) => p.id), ['b', 'c']);
  expectError(() => leaveGame(game, 'a'), 'NOT_IN_GAME');
});

test('лобби: если вышли все — лобби закрывается', () => {
  const game = lobby(['a']);
  const result = leaveGame(game, 'a');
  assert.equal(result.closed, true);
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'empty');
});

test('лобби: максимум 12 игроков', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
  const game = lobby(ids);
  expectError(() => joinGame(game, user('extra')), 'FULL');
});

// ─────────────────────────── старт игры ───────────────────────────

test('старт: только ведущий и только при достаточном числе игроков', () => {
  const small = lobby(['a', 'b']);
  expectError(() => startGame(small, 'a'), 'TOO_FEW_PLAYERS');
  const game = lobby(['a', 'b', 'c']);
  expectError(() => startGame(game, 'b'), 'NOT_HOST');
  startGame(game, 'a');
  assert.equal(game.status, 'reveal');
  assert.equal(game.round, 1);
  assert.equal(game.capacity, 2);
  expectError(() => startGame(game, 'a'), 'WRONG_PHASE');
});

test('старт: у каждого по 6 карт, внутри категории карты не повторяются', () => {
  const game = started(['a', 'b', 'c', 'd', 'e', 'f']);
  for (const player of game.players) {
    assert.equal(cardsArray(player, { includeHidden: true }).length, 6);
  }
  for (const category of CARD_CATEGORIES) {
    const values = game.players.map((p) => p.cards[category.key].value);
    assert.equal(new Set(values).size, values.length, `повтор в категории ${category.key}`);
  }
  assert.ok(game.catastrophe.title);
  assert.equal(game.bunker.features.length, 3);
  assert.equal(new Set(game.bunker.features).size, 3);
});

// ─────────────────────────── приватность ───────────────────────────

test('публичное состояние не раскрывает скрытые карты и тайные голоса', () => {
  const game = started(['a', 'b', 'c', 'd']);
  const secretValues = game.players.flatMap((player) =>
    Object.values(player.cards).map((card) => card.value),
  );
  let publicJson = JSON.stringify(getPublicState(game));
  for (const value of secretValues) {
    assert.ok(!publicJson.includes(value), `утечка карты: ${value}`);
  }
  assert.equal(getPublicState(game).players.every((p) => p.cards.length === 0), true);

  revealForEveryone(game);
  assert.equal(game.status, 'voting');
  vote(game, 'a', 'b', { now: 5000 });
  vote(game, 'b', 'c', { now: 5000 });
  publicJson = JSON.stringify(getPublicState(game));
  const pub = getPublicState(game);
  assert.deepEqual(pub.voting, {
    round: 1,
    isRevote: false,
    candidates: null,
    votedCount: 2,
    totalVoters: 4,
  });
  assert.ok(!('votes' in pub.voting));
  assert.ok(!publicJson.includes('"votes"'));
  // Голос a→b не должен быть виден: в публичном состоянии нет имён голосующих.
  const hiddenVotes = { voterId: 'a', targetId: 'b' };
  assert.ok(!publicJson.includes('voterId'));
  assert.ok(!JSON.stringify(hiddenVotes).includes('voters'));
});

test('приватное состояние: игрок видит свои карты, но не карты других', () => {
  const game = started(['a', 'b', 'c']);
  const priv = getPrivateState(game, 'a');
  assert.equal(priv.inGame, true);
  assert.equal(priv.cards.length, 6);
  assert.ok(priv.cards.every((card) => card.revealed === false));
  assert.equal(priv.canReveal, true);
  assert.equal(priv.canVote, false);
  assert.equal(getPrivateState(game, 'stranger').inGame, false);
});

// ─────────────────────────── раскрытие карт ───────────────────────────

test('раскрытие: одну карту за раунд, повторно нельзя, после всех — голосование', () => {
  const game = started(['a', 'b', 'c']);
  const keyA = unrevealedKey(game.players[0]);

  const first = revealCard(game, 'a', keyA, { now: 3000 });
  assert.equal(first.autoVoting, false);
  assert.equal(game.status, 'reveal');
  expectError(() => revealCard(game, 'a', unrevealedKey(game.players[0])), 'ALREADY_REVEALED');
  expectError(() => revealCard(game, 'b', 'nope'), 'NO_CARD');
  expectError(() => revealCard(game, 'stranger', keyA), 'NOT_IN_GAME');

  revealCard(game, 'b', unrevealedKey(game.players[1]), { now: 3000 });
  assert.equal(game.status, 'reveal');
  const last = revealCard(game, 'c', unrevealedKey(game.players[2]), { now: 3000 });
  assert.equal(last.autoVoting, true);
  assert.equal(game.status, 'voting');
  assert.equal(game.voting.votes && Object.keys(game.voting.votes).length, 0);
  assert.equal(getPrivateState(game, 'a').canReveal, false);
  assert.equal(getPrivateState(game, 'a').canVote, true);
  expectError(() => revealCard(game, 'a', keyA), 'WRONG_PHASE');
});

test('раскрытие: ведущий может досрочно запустить голосование', () => {
  const game = started(['a', 'b', 'c']);
  revealCard(game, 'a', unrevealedKey(game.players[0]));
  expectError(() => advanceToVoting(game, 'b'), 'NOT_HOST');
  advanceToVoting(game, 'a');
  assert.equal(game.status, 'voting');
  assert.equal(getPublicState(game).players.find((p) => p.id === 'a').cards.length, 1);
});

// ─────────────────────────── голосование ───────────────────────────

test('голосование: нельзя за себя и за изгнанного, голос можно менять', () => {
  const game = started(['a', 'b', 'c']);
  revealForEveryone(game);
  expectError(() => vote(game, 'a', 'a'), 'SELF_VOTE');
  expectError(() => vote(game, 'a', 'nobody'), 'TARGET_INVALID');
  expectError(() => vote(game, 'stranger', 'a'), 'NOT_ALIVE');

  const first = vote(game, 'a', 'b', { now: 5000 });
  assert.equal(first.votedCount, 1);
  assert.equal(first.result, null);
  const changed = vote(game, 'a', 'c', { now: 5000 });
  assert.equal(changed.votedCount, 1);
  assert.equal(game.voting.votes.a, 'c');
  const priv = getPrivateState(game, 'a');
  assert.equal(priv.myVote, 'c');
  assert.deepEqual(priv.candidates.map((c) => c.id).sort(), ['b', 'c']);
});

test('голосование: когда проголосовали все — изгнание, раскрытие карт и следующий раунд', () => {
  const game = started(['a', 'b', 'c', 'd', 'e', 'f']);
  revealForEveryone(game);
  const last = castVotes(game, [
    ['a', 'f'],
    ['b', 'f'],
    ['c', 'f'],
    ['d', 'a'],
    ['e', 'f'],
    ['f', 'a'],
  ]);
  const result = last.result;
  assert.equal(result.type, 'exiled');
  assert.equal(result.exiled.id, 'f');
  assert.equal(result.exiled.cards.length, 6);
  assert.equal(result.finished, undefined);
  assert.equal(result.nextRound, 2);
  assert.ok(result.event, 'в новом раунде должно быть событие');

  const f = game.players.find((p) => p.id === 'f');
  assert.equal(f.alive, false);
  assert.equal(f.exiledRound, 1);
  const pubF = getPublicState(game).players.find((p) => p.id === 'f');
  assert.equal(pubF.cards.length, 6, 'карты изгнанного раскрыты публично');
  assert.equal(pubF.cards.every((card) => card.revealed), true);

  assert.equal(game.status, 'reveal');
  assert.equal(game.round, 2);
  assert.equal(game.voting, null);
  assert.ok(game.currentEvent);
  assert.equal(alivePlayers(game).length, 5);
  assert.equal(alivePlayers(game).every((p) => p.revealedThisRound === false), true);
  assert.equal(getPrivateState(game, 'f').canReveal, false);
  assert.equal(getPrivateState(game, 'f').canVote, false);
});

test('голосование: ведущий может завершить досрочно, но не при нуле голосов', () => {
  const game = started(['a', 'b', 'c', 'd', 'e', 'f']);
  revealForEveryone(game);
  expectError(() => resolveVoting(game), 'NO_VOTES');
  vote(game, 'a', 'b', { now: 5000 });
  vote(game, 'c', 'b', { now: 5000 });
  const result = resolveVoting(game, { now: 5000 });
  assert.equal(result.type, 'exiled');
  assert.equal(result.exiled.id, 'b');
  assert.equal(result.votedCount, 2);
  assert.equal(result.totalVoters, 6);
  assert.equal(result.tally.find((row) => row.id === 'b').voters.length, 2);
});

test('ничья: переголосование только между кандидатами; повторная ничья — никто не выбывает', () => {
  const game = started(['a', 'b', 'c', 'd']);
  revealForEveryone(game);

  // a→b, b→a, c→a, d→b  =>  a:2, b:2
  const tie = castVotes(game, [
    ['a', 'b'],
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'b'],
  ]).result;
  assert.equal(tie.type, 'revote');
  assert.deepEqual(tie.candidates.sort(), ['a', 'b']);
  assert.equal(game.status, 'voting');
  assert.equal(game.voting.isRevote, true);
  assert.deepEqual(game.voting.votes, {});

  // В переголосовании нельзя голосовать за того, кто не кандидат.
  expectError(() => vote(game, 'c', 'd'), 'NOT_CANDIDATE');
  expectError(() => vote(game, 'a', 'a'), 'SELF_VOTE');
  assert.deepEqual(getPrivateState(game, 'a').candidates.map((c) => c.id), ['b']);

  // Повторная ничья 2:2 — никто не выбывает, начинается новый раунд.
  const again = castVotes(game, [
    ['a', 'b'],
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'b'],
  ]).result;
  assert.equal(again.type, 'noexile');
  assert.equal(again.nextRound, 2);
  assert.equal(game.status, 'reveal');
  assert.equal(game.round, 2);
  assert.equal(alivePlayers(game).length, 4);
  assert.equal(game.players.every((p) => p.alive), true);
});

test('ничья: решительное переголосование изгоняет победителя большинства', () => {
  const game = started(['a', 'b', 'c', 'd']);
  revealForEveryone(game);
  castVotes(game, [
    ['a', 'b'],
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'b'],
  ]);
  const result = castVotes(game, [
    ['a', 'b'],
    ['b', 'a'],
    ['c', 'a'],
    ['d', 'a'],
  ]).result;
  assert.equal(result.type, 'exiled');
  assert.equal(result.exiled.id, 'a');
  assert.equal(game.players.find((p) => p.id === 'a').alive, false);
  assert.equal(game.status, 'reveal');
  assert.equal(game.round, 2);
});

test('победа: когда в бункере остаётся ровно capacity игроков, игра завершается', () => {
  // 3 игрока, мест 2: одного изгоняем — двое побеждают.
  const game = started(['a', 'b', 'c']);
  revealForEveryone(game);
  const result = castVotes(game, [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'b'],
  ]).result;
  assert.equal(result.type, 'exiled');
  assert.equal(result.exiled.id, 'b');
  assert.equal(result.finished, true);
  assert.equal(result.endReason, 'survivors');
  assert.deepEqual(result.winners.map((w) => w.id).sort(), ['a', 'c']);
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'survivors');
  assert.equal(game.voting, null);

  const pub = getPublicState(game);
  assert.deepEqual(pub.winners.map((w) => w.id).sort(), ['a', 'c']);
  for (const player of pub.players) {
    assert.equal(player.cards.length, 6, 'в конце все карты раскрыты');
  }
  expectError(() => vote(game, 'a', 'c'), 'WRONG_PHASE');
  expectError(() => abortGame(game, 'a'), 'ALREADY_FINISHED');
});

test('игра на несколько раундов: событие каждого раунда и победа на последнем голосовании', () => {
  const game = started(['a', 'b', 'c', 'd', 'e', 'f']); // мест 2 → нужно 4 изгнания
  for (let round = 1; round <= 4; round += 1) {
    assert.equal(game.round, round);
    assert.equal(game.status, 'reveal');
    revealForEveryone(game, 5000 + round);
    assert.equal(game.status, 'voting');
    const alive = alivePlayers(game).map((p) => p.id);
    const target = alive[alive.length - 1];
    const pairs = alive.map((id) => [id, id === target ? alive[0] : target]);
    const result = castVotes(game, pairs, 5000 + round).result;
    assert.equal(result.type, 'exiled');
    assert.equal(result.exiled.id, target);
    if (round < 4) {
      assert.equal(result.finished, undefined);
      assert.equal(result.nextRound, round + 1);
    } else {
      assert.equal(result.finished, true);
      assert.equal(alivePlayers(game).length, 2);
      assert.deepEqual(game.winners.sort(), alive.slice(0, 2).sort());
    }
  }
  assert.equal(game.status, 'finished');
});

test('прерывание игры: только ведущий, скрытые карты остаются скрытыми', () => {
  const game = started(['a', 'b', 'c']);
  revealCard(game, 'a', unrevealedKey(game.players[0]));
  expectError(() => abortGame(game, 'b'), 'NOT_HOST');
  abortGame(game, 'a');
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'aborted');
  assert.deepEqual(game.winners, []);
  const pub = getPublicState(game);
  assert.equal(pub.players.find((p) => p.id === 'a').cards.length, 1);
  assert.equal(pub.players.find((p) => p.id === 'b').cards.length, 0);
  const hiddenB = game.players[1].cards.profession.value;
  // значение скрытой карты не должно встречаться в публичном состоянии (если оно не совпало с раскрытой)
  const revealedValues = new Set(pub.players.flatMap((p) => p.cards.map((c) => c.value)));
  if (!revealedValues.has(hiddenB)) {
    assert.ok(!JSON.stringify(pub).includes(hiddenB));
  }
});

test('крайний случай: если у выживших закончились карты, раунд не зависает', () => {
  // 9 игроков, мест 1 → 8 изгнаний. Карт всего 6, поэтому с 7-го раунда
  // раскрывать нечего и голосование должно начинаться сразу.
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
  const game = lobby(ids);
  for (let i = 0; i < 2; i += 1) adjustCapacity(game, 'a', -1);
  assert.equal(getCapacity(game), 1);
  startGame(game, 'a', { rng: seeded(9), now: 2000 });

  for (let round = 1; round <= 8; round += 1) {
    assert.equal(game.round, round);
    if (round <= 6) {
      assert.equal(game.status, 'reveal', `раунд ${round} должен начаться с раскрытия`);
      revealForEveryone(game, 5000 + round);
    } else {
      // 7-й и 8-й раунды: у всех выживших раскрыты все 6 карт — голосование стартует сразу.
      assert.equal(game.status, 'voting', `раунд ${round}: голосование должно начаться сразу`);
      assert.equal(game.voting.isRevote, false);
    }
    assert.equal(game.status, 'voting', `раунд ${round}: после раскрытия — голосование`);
    const alive = alivePlayers(game).map((p) => p.id);
    const target = alive[alive.length - 1];
    const pairs = alive.map((id) => [id, id === target ? alive[0] : target]);
    let result = castVotes(game, pairs, 5000 + round).result;
    if (round === 8) {
      // Осталось двое: 1:1 → переголосование → снова 1:1 → изгнание по жребию.
      assert.equal(result.type, 'revote');
      assert.deepEqual(result.candidates.sort(), alive.slice().sort());
      result = castVotes(game, pairs, 5000 + round).result;
      assert.equal(result.type, 'exiled');
      assert.equal(result.byChance, true);
      assert.ok(alive.includes(result.exiled.id));
    }
    assert.equal(result.type, 'exiled');
    if (round < 8) {
      assert.equal(result.byChance, false);
      assert.equal(result.nextRound, round + 1);
    } else {
      assert.equal(result.finished, true);
    }
  }
  assert.equal(game.status, 'finished');
  assert.equal(game.winners.length, 1);
});

test('MIN_PLAYERS из контента согласован с ядром', () => {
  assert.equal(MIN_PLAYERS, 3);
});
