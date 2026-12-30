import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './core.js';

function mulberry32(seed) {
  let a = seed;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lobby(count, { allowTransfer = false } = {}) {
  const game = core.createGame({ id: 'g1', host: { id: 'p1', name: 'Аня' }, allowTransfer });
  for (let i = 2; i <= count; i++) core.joinGame(game, { id: `p${i}`, name: `Игрок ${i}` });
  return game;
}

/** Детерминированная позиция для проверки правил (без случайной раздачи). */
function position({
  hands,
  deck = [],
  trump = 's',
  table = [],
  attacker = 'p1',
  defender = 'p2',
  phase = 'attack',
  allowTransfer = false,
  discard = [],
}) {
  const game = lobby(Object.keys(hands).length, { allowTransfer });
  core.startGame(game, 'p1', { rng: mulberry32(7) });
  for (const player of game.players) {
    player.hand = [...(hands[player.id] ?? [])];
    player.out = false;
  }
  game.deck = [...deck];
  game.discard = [...discard];
  game.trump = trump;
  game.trumpCard = deck.length > 0 ? deck[deck.length - 1] : null;
  game.table = table.map((pair) => ({ ...pair }));
  game.attackerId = attacker;
  game.defenderId = defender;
  game.phase = phase;
  game.status = 'playing';
  game.loserId = null;
  game.winners = [];
  game.endReason = null;
  game.finishedAt = null;
  game.feed = [];
  game.feedSeq = 0;
  return game;
}

// ─────────────────────────── колода и карты ───────────────────────────

test('колода: 36 уникальных карт, подписи и старшинство', () => {
  const deck = core.makeDeck();
  assert.equal(deck.length, 36);
  assert.equal(new Set(deck).size, 36);
  assert.equal(core.cardLabel('6s'), '6♠');
  assert.equal(core.cardLabel('14h'), 'Т♥');
  assert.equal(core.cardLabel('11d'), 'В♦');
  assert.equal(core.cardLabel('12c'), 'Д♣');
  assert.equal(core.cardLabel('13h'), 'К♥');

  // Старшая той же масти бьёт младшую.
  assert.equal(core.beats('7h', '6h', 's'), true);
  assert.equal(core.beats('6h', '7h', 's'), false);
  assert.equal(core.beats('7h', '7h', 's'), false);
  // Другая масть не бьёт, кроме козыря.
  assert.equal(core.beats('7c', '6h', 's'), false);
  assert.equal(core.beats('6s', '14h', 's'), true);
  // Козырь бьёт козырь только старшинством.
  assert.equal(core.beats('7s', '6s', 's'), true);
  assert.equal(core.beats('6s', '7s', 's'), false);
  // Старшая той же масти бьёт младшую при любом козыре.
  assert.equal(core.beats('7s', '6s', 'h'), true);
  // Козырь другой масти не помогает: 7♣ не бьёт 6♠ при козыре черви.
  assert.equal(core.beats('7c', '6s', 'h'), false);
});

test('сортировка руки: козыри в конце, внутри масти по возрастанию', () => {
  const sorted = core.sortHand(['7s', '6h', '14s', '6s', '10c'], 's');
  assert.deepEqual(sorted, ['10c', '6h', '6s', '7s', '14s']);
});

// ─────────────────────────── старт игры ───────────────────────────

test('раздача: по 6 карт, козырь — нижняя карта колоды, первым ходит младший козырь', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const game = lobby(2 + (seed % 5));
    core.startGame(game, 'p1', { rng: mulberry32(seed) });
    const n = game.players.length;
    assert.equal(game.status, 'playing');
    assert.equal(game.deck.length, 36 - 6 * n);
    for (const player of game.players) assert.equal(player.hand.length, 6);

    const all = [...game.players.flatMap((p) => p.hand), ...game.deck];
    assert.equal(new Set(all).size, 36, 'все карты колоды на месте и без дублей');
    if (game.deck.length > 0) {
      assert.equal(game.trump, core.parseCard(game.deck[game.deck.length - 1]).suit);
      assert.equal(game.trumpCard, game.deck[game.deck.length - 1]);
    } else {
      // На 6 игроков колода раздаётся целиком — козыря нет.
      assert.equal(game.trump, null);
      assert.equal(game.trumpCard, null);
    }

    // Первый атакующий — обладатель младшего козыря (если козыри на руках есть).
    let lowest = Infinity;
    let owner = null;
    for (const player of game.players) {
      for (const cardId of player.hand) {
        const card = core.parseCard(cardId);
        if (card.suit === game.trump && card.rank < lowest) {
          lowest = card.rank;
          owner = player.id;
        }
      }
    }
    if (owner) assert.equal(game.attackerId, owner);
    assert.notEqual(game.defenderId, game.attackerId);
    assert.equal(game.phase, 'attack');
    assert.equal(game.table.length, 0);
  }
});

test('лобби: вход, максимум 6 игроков, выход и смена ведущего', () => {
  const game = lobby(1);
  core.joinGame(game, { id: 'p1', name: 'Аня (обновлённая)' });
  assert.equal(game.players.length, 1);
  assert.equal(game.players[0].name, 'Аня (обновлённая)');

  for (let i = 2; i <= 6; i++) core.joinGame(game, { id: `p${i}`, name: `Игрок ${i}` });
  assert.throws(() => core.joinGame(game, { id: 'p7', name: 'Лишний' }), /максимум/i);

  // Ведущий выходит — ведущим становится следующий.
  const result = core.leaveGame(game, 'p1');
  assert.equal(result.closed, false);
  assert.equal(result.newHostId, 'p2');
  assert.equal(game.hostId, 'p2');

  // Остальные выходят по одному, последний закрывает лобби.
  for (const id of ['p2', 'p3', 'p4', 'p5']) core.leaveGame(game, id);
  const last = core.leaveGame(game, 'p6');
  assert.equal(last.closed, true);
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'empty');
});

test('старт: только ведущий, минимум 2 игрока; переводной режим переключает только ведущий в лобби', () => {
  const solo = lobby(1);
  assert.throws(() => core.startGame(solo, 'p1'), /хотя бы 2/i);

  const game = lobby(2, { allowTransfer: true });
  assert.throws(() => core.startGame(game, 'p2'), /ведущий/i);
  assert.throws(() => core.setTransfer(game, 'p2', false), /ведущий/i);
  assert.equal(core.setTransfer(game, 'p1', false), false);
  assert.equal(game.allowTransfer, false);

  core.startGame(game, 'p1', { rng: mulberry32(1) });
  assert.throws(() => core.joinGame(game, { id: 'p3', name: 'Опоздавший' }), /идёт/i);
  assert.throws(() => core.leaveGame(game, 'p1'), /идёт/i);
  assert.throws(() => core.setTransfer(game, 'p1', true), /идёт/i);
});

// ─────────────────────────── ходы ───────────────────────────

test('атака, защита козырем и «бито»: карты в отбой, защищающийся остаётся дураком', () => {
  const game = position({ hands: { p1: ['6h'], p2: ['7s', '8s'] }, trump: 's' });

  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  assert.equal(game.phase, 'defend');
  assert.deepEqual(game.table, [{ attack: '6h', defense: null }]);

  core.performAction(game, 'p2', { type: 'defend', cardId: '7s' });
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'durak');
  assert.equal(game.loserId, 'p2');
  assert.deepEqual(game.winners, ['p1']);
  assert.deepEqual(game.discard, ['6h', '7s']);
  assert.equal(game.players.find((p) => p.id === 'p1').out, true);
  assert.equal(game.players.find((p) => p.id === 'p2').out, false);
  assert.deepEqual(game.players.find((p) => p.id === 'p2').hand, ['8s']);
});

test('некорректная защита и чужие ходы отклоняются', () => {
  const game = position({ hands: { p1: ['10s', '7h', '10h'], p2: ['7c', '6s', '11s'] }, trump: 's' });
  core.performAction(game, 'p1', { type: 'attack', cardId: '10s' });

  // Козырь 10s: 7c — не та масть, 6s — младше, оба не бьют.
  assert.throws(() => core.performAction(game, 'p2', { type: 'defend', cardId: '7c' }), /не бьёт/i);
  assert.throws(() => core.performAction(game, 'p2', { type: 'defend', cardId: '6s' }), /не бьёт/i);
  assert.throws(() => core.performAction(game, 'p1', { type: 'defend', cardId: '7h' }), /другой игрок/i);
  assert.throws(() => core.performAction(game, 'p2', { type: 'attack', cardId: '11s' }), /нельзя атаковать/i);
  assert.throws(() => core.performAction(game, 'p1', { type: 'attack', cardId: '14s' }), /нельзя атаковать/i);

  // Старший козырь 11s бьёт 10s — всё корректно.
  core.performAction(game, 'p2', { type: 'defend', cardId: '11s' });
  assert.equal(game.table[0].defense, '11s');
});

test('подкидывание: только карты того же достоинства; после «бито» роли меняются', () => {
  // Козырь — пики; у p1 после атаки остаётся 9c и козырь 10s.
  const game = position({
    hands: { p1: ['6h', '9c', '10s'], p2: ['9h', '6c', '7d', '8d', '10c', '11c'] },
    deck: ['6s', '7s', '8s', '9s', '11s', '12s'],
    trump: 's',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'defend', cardId: '9h' });
  // Все карты побиты, у атакующего есть 9c (достоинство 9 есть на столе) — фаза атаки.
  assert.equal(game.phase, 'attack');

  const actions = core.getPrivateState(game, 'p1').actions;
  assert.deepEqual(
    actions.filter((a) => a.type === 'attack').map((a) => a.cardId),
    ['9c'],
  );
  assert.ok(actions.some((a) => a.type === 'bito'));

  // Чужое достоинство подкинуть нельзя.
  assert.throws(() => core.performAction(game, 'p1', { type: 'attack', cardId: '10s' }), /того же достоинства/i);

  // Подкидываем 9c, p2 бьёт 10c.
  core.performAction(game, 'p1', { type: 'attack', cardId: '9c' });
  assert.equal(game.phase, 'defend');
  core.performAction(game, 'p2', { type: 'defend', cardId: '10c' });
  assert.equal(game.phase, 'attack');

  // У p1 остался козырь 10s — достоинство 10 уже есть на столе (10c), его можно подкинуть.
  const actions2 = core.getPrivateState(game, 'p1').actions;
  assert.deepEqual(
    actions2.filter((a) => a.type === 'attack').map((a) => a.cardId),
    ['10s'],
  );

  core.performAction(game, 'p1', { type: 'bito' });
  assert.equal(game.status, 'playing');
  assert.deepEqual(game.discard, ['6h', '9h', '9c', '10c']);
  assert.equal(game.table.length, 0);

  // Добор: p1 (атакующий) первым берёт 5 карт из колоды, p2 (защищающийся) — последнюю.
  // У p2 после двух защит осталось 4 карты, поэтому он добирает только одну — до 5.
  assert.equal(game.players.find((p) => p.id === 'p1').hand.length, 6);
  assert.equal(game.players.find((p) => p.id === 'p2').hand.length, 5);
  assert.equal(game.deck.length, 0);
  assert.ok(game.players.find((p) => p.id === 'p2').hand.includes('12s'));
  // Отбившийся защищающийся становится атакующим.
  assert.equal(game.attackerId, 'p2');
  assert.equal(game.defenderId, 'p1');
  assert.equal(game.phase, 'attack');
});

test('защищающийся берёт: атакующий подкидывает по достоинству, затем «хватит»', () => {
  const game = position({
    hands: { p1: ['6h', '6c', '7d', '8d'], p2: ['7s', '9h'] },
    deck: ['10s', '11s', '12s', '13s', '14s', '6d'],
    trump: 's',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'take' });
  assert.equal(game.phase, 'throw');

  const throwActions = core.getPrivateState(game, 'p1').actions;
  assert.deepEqual(
    throwActions.filter((a) => a.type === 'throw').map((a) => a.cardId),
    ['6c'],
  );
  assert.ok(throwActions.some((a) => a.type === 'pass'));
  assert.throws(() => core.performAction(game, 'p1', { type: 'throw', cardId: '7d' }), /того же достоинства/i);

  core.performAction(game, 'p1', { type: 'throw', cardId: '6c' });
  // Подкидывать больше нечего (7d и 8d не совпадают по достоинству с 6) —
  // ход автоматически завершается взятием.
  assert.equal(game.phase, 'attack');
  const p2 = game.players.find((p) => p.id === 'p2');
  assert.ok(p2.hand.includes('6h') && p2.hand.includes('6c'));
  assert.equal(p2.hand.length, 6);
  assert.equal(game.discard.length, 0);
  // После взятия атакует следующий за защищающимся (в игре на двоих — снова p1).
  assert.equal(game.attackerId, 'p1');
  assert.equal(game.defenderId, 'p2');
});

test('«хватит» после взятия: защищающийся забирает всё, включая побитые карты', () => {
  const game = position({
    hands: { p1: ['6h', '6c', '7d', '9d'], p2: ['7h', '8h'] },
    deck: ['10s', '11s', '12s', '13s', '14s', '6d'],
    trump: 's',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'defend', cardId: '7h' });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6c' });
  core.performAction(game, 'p2', { type: 'take' });
  // У p1 остался 7d — достоинство 7 есть на столе, значит можно подкинуть или сказать «хватит».
  assert.equal(game.phase, 'throw');
  const throwActions = core.getPrivateState(game, 'p1').actions;
  assert.deepEqual(
    throwActions.filter((a) => a.type === 'throw').map((a) => a.cardId),
    ['7d'],
  );
  core.performAction(game, 'p1', { type: 'pass' });
  const p2 = game.players.find((p) => p.id === 'p2');
  // p2 забрал 6h, 7h, 6c и сохранил 8h.
  for (const card of ['6h', '7h', '6c', '8h']) assert.ok(p2.hand.includes(card), `у p2 должна быть ${card}`);
  assert.equal(p2.hand.length, 6);
  assert.equal(game.discard.length, 0);
  assert.equal(game.attackerId, 'p1');
  assert.equal(game.defenderId, 'p2');
});

test('лимит 6 карт на столе: на шестой карте подкидывать нельзя', () => {
  const fullTable = [
    { attack: '6h', defense: '7h' },
    { attack: '6c', defense: '7c' },
    { attack: '8d', defense: '9d' },
    { attack: '8c', defense: '9c' },
    { attack: '10d', defense: '11d' },
    { attack: '10c', defense: '11c' },
  ];
  const game = position({
    hands: { p1: ['6s', '8s'], p2: ['10h'] },
    table: fullTable,
    phase: 'attack',
  });
  assert.equal(core.getPrivateState(game, 'p1').actions.some((a) => a.type === 'attack'), false);
  assert.throws(() => core.performAction(game, 'p1', { type: 'attack', cardId: '6s' }), /максимум/i);
  // «Бито» на заполненном столе доступно.
  assert.ok(core.getPrivateState(game, 'p1').actions.some((a) => a.type === 'bito'));

  // После защиты последней (шестой) карты ход завершается автоматически: 12 карт в отбой.
  const game2 = position({
    hands: { p1: ['10s'], p2: ['11c'] },
    table: [
      { attack: '8d', defense: '9d' },
      { attack: '8c', defense: '9c' },
      { attack: '10d', defense: '11d' },
      { attack: '6h', defense: '7h' },
      { attack: '6c', defense: '7c' },
      { attack: '10c', defense: null },
    ],
    phase: 'defend',
    attacker: 'p1',
    defender: 'p2',
  });
  core.performAction(game2, 'p2', { type: 'defend', cardId: '11c' });
  assert.equal(game2.table.length, 0);
  assert.equal(game2.discard.length, 12);
});

// ─────────────────────────── переводной вариант ───────────────────────────

test('перевод: карта того же достоинства переводит атаку на следующего игрока', () => {
  const game = position({
    hands: { p1: ['6h', '9h', '10h'], p2: ['6c', '11h', '12h'], p3: ['7h', '7c', '8d', '9d', '10d'] },
    deck: ['6s', '7s', '8s', '9s'],
    trump: 's',
    allowTransfer: true,
    attacker: 'p1',
    defender: 'p2',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  const actions = core.getPrivateState(game, 'p2').actions;
  assert.ok(actions.some((a) => a.type === 'translate' && a.cardId === '6c'));
  assert.ok(!actions.some((a) => a.type === 'translate' && a.cardId === '11h'));
  assert.ok(actions.some((a) => a.type === 'take'));

  core.performAction(game, 'p2', { type: 'translate', cardId: '6c' });
  assert.equal(game.attackerId, 'p2');
  assert.equal(game.defenderId, 'p3');
  assert.equal(game.phase, 'defend');
  assert.deepEqual(game.table, [
    { attack: '6h', defense: null },
    { attack: '6c', defense: null },
  ]);

  // p3 отбивает обе карты по очереди.
  core.performAction(game, 'p3', { type: 'defend', cardId: '7h' });
  assert.equal(game.phase, 'defend');
  assert.deepEqual(game.table[1], { attack: '6c', defense: null });
  assert.throws(() => core.performAction(game, 'p3', { type: 'translate', cardId: '7c' }), /только непобитые/i);
  core.performAction(game, 'p3', { type: 'defend', cardId: '7c' });
  // У p2 (атакующего) остались 11h и 12h — достоинств 6/7 на столе нет, ход завершён.
  assert.equal(game.table.length, 0);
  assert.deepEqual(game.discard, ['6h', '7h', '6c', '7c']);
  // Отбившийся p3 стал атакующим.
  assert.equal(game.attackerId, 'p3');
  assert.equal(game.defenderId, 'p1');
  assert.equal(game.status, 'playing');
});

test('перевод: запрещён в подкидном режиме, без цели, при нехватке карт и после защиты', () => {
  // Подкидной режим.
  const noTransfer = position({
    hands: { p1: ['6h', '9h'], p2: ['6c', '8h'], p3: ['7h', '7c'] },
    allowTransfer: false,
  });
  core.performAction(noTransfer, 'p1', { type: 'attack', cardId: '6h' });
  assert.ok(!core.getPrivateState(noTransfer, 'p2').actions.some((a) => a.type === 'translate'));
  assert.throws(() => core.performAction(noTransfer, 'p2', { type: 'translate', cardId: '6c' }), /выключен/i);

  // У следующего игрока только одна карта — перевести на него две нельзя.
  const short = position({
    hands: { p1: ['6h', '9h'], p2: ['6c', '8h'], p3: ['7h'] },
    allowTransfer: true,
  });
  core.performAction(short, 'p1', { type: 'attack', cardId: '6h' });
  assert.ok(!core.getPrivateState(short, 'p2').actions.some((a) => a.type === 'translate'));
  assert.throws(() => core.performAction(short, 'p2', { type: 'translate', cardId: '6c' }), /меньше карт/i);

  // После того как защищающийся побил карту, переводить уже нельзя.
  const beaten = position({
    hands: { p1: ['6h', '9h'], p2: ['6c', '8h'], p3: ['7h', '7c', '8c'] },
    allowTransfer: true,
  });
  core.performAction(beaten, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(beaten, 'p2', { type: 'defend', cardId: '8h' });
  assert.ok(!core.getPrivateState(beaten, 'p2').actions.some((a) => a.type === 'translate'));

  // В игре на двоих переводить некому (следующий — сам атакующий).
  const two = position({
    hands: { p1: ['6h', '9h'], p2: ['6c', '8h'] },
    allowTransfer: true,
  });
  core.performAction(two, 'p1', { type: 'attack', cardId: '6h' });
  assert.ok(!core.getPrivateState(two, 'p2').actions.some((a) => a.type === 'translate'));
  assert.throws(() => core.performAction(two, 'p2', { type: 'translate', cardId: '6c' }), /некому/i);

  // Переводить можно только картой того же достоинства.
  const wrongRank = position({
    hands: { p1: ['6h', '9h'], p2: ['6c', '7c', '8h'], p3: ['7h', '7d', '8d'] },
    allowTransfer: true,
  });
  core.performAction(wrongRank, 'p1', { type: 'attack', cardId: '6h' });
  assert.throws(() => core.performAction(wrongRank, 'p2', { type: 'translate', cardId: '7c' }), /того же достоинства/i);
});

test('цепочка переводов: 6h → 6c → 6d, защищается первоначальный атакующий', () => {
  const game = position({
    hands: { p1: ['6h', '7s', '8s', '9s'], p2: ['6c', '10h', '11h'], p3: ['6d', '12h', '13h'], p4: ['7h', '8h'] },
    allowTransfer: true,
    trump: 's',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'translate', cardId: '6c' });
  assert.equal(game.attackerId, 'p2');
  assert.equal(game.defenderId, 'p3');

  // У p4 две карты, а на столе после перевода будет три — перевести на p4 нельзя.
  assert.ok(!core.getPrivateState(game, 'p3').actions.some((a) => a.type === 'translate'));
  assert.throws(() => core.performAction(game, 'p3', { type: 'translate', cardId: '6d' }), /меньше карт/i);

  // Если бы у p4 хватало карт, цепочка продолжилась бы; проверим на 3 игроках.
  const chain = position({
    hands: { p1: ['6h', '7s', '8s', '9s', '10h'], p2: ['6c', '13h', '12h'], p3: ['6d', '14h', '11h'] },
    allowTransfer: true,
    trump: 's',
  });
  core.performAction(chain, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(chain, 'p2', { type: 'translate', cardId: '6c' });
  // Теперь p3 может перевести на p1 (у p1 после атаки 4 карты, на столе станет 3).
  assert.ok(core.getPrivateState(chain, 'p3').actions.some((a) => a.type === 'translate' && a.cardId === '6d'));
  core.performAction(chain, 'p3', { type: 'translate', cardId: '6d' });
  assert.equal(chain.attackerId, 'p3');
  assert.equal(chain.defenderId, 'p1');
  assert.equal(chain.table.length, 3);

  // p1 отбивает три карты козырями 7s, 8s, 9s и становится атакующим.
  core.performAction(chain, 'p1', { type: 'defend', cardId: '7s' });
  core.performAction(chain, 'p1', { type: 'defend', cardId: '8s' });
  core.performAction(chain, 'p1', { type: 'defend', cardId: '9s' });
  assert.equal(chain.table.length, 0);
  assert.equal(chain.status, 'playing');
  assert.equal(chain.attackerId, 'p1');
  assert.equal(chain.defenderId, 'p2');
});

// ─────────────────────────── добор, выбывание, конец игры ───────────────────────────

test('порядок добора: атакующий первым, защищающийся последним', () => {
  const game = position({
    hands: { p1: ['6h'], p2: ['10h'], p3: ['10c'] },
    deck: ['6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '6d', '7d', '8d', '9d', '10d', '11d'],
    trump: 's',
    attacker: 'p1',
    defender: 'p2',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'defend', cardId: '10h' });
  // p2 отбился: ход завершён (у p1 нет карт), добор: p1 (атакующий) → p3 → p2 (защищающийся).
  assert.equal(game.deck.length, 0);
  const p1 = game.players.find((p) => p.id === 'p1');
  const p2 = game.players.find((p) => p.id === 'p2');
  const p3 = game.players.find((p) => p.id === 'p3');
  // p1 было 0 → получил первых 6 карт колоды: 6s..11s.
  assert.deepEqual(p1.hand, ['6s', '7s', '8s', '9s', '10s', '11s']);
  // p3 было 1 → получил 5 следующих: 12s, 13s, 14s, 6d, 7d.
  assert.deepEqual(core.sortHand(p3.hand, 's'), ['10c', '6d', '7d', '12s', '13s', '14s']);
  // p2 потратил 10h на защиту (0 карт) → добрал последние четыре: 8d..11d.
  assert.deepEqual(core.sortHand(p2.hand, 's'), ['8d', '9d', '10d', '11d']);
  // Последним в колоде был 11d — он достался защищающемуся p2, а не p1/p3.
  assert.ok(p2.hand.includes('11d'));
  assert.equal(p2.hand.length, 4);
  // Все трое с картами, игра продолжается; атакует отбившийся p2.
  assert.equal(game.attackerId, 'p2');
  assert.equal(game.defenderId, 'p3');
});

test('три игрока: двое выходят, последний остаётся дураком', () => {
  const game = position({
    hands: { p1: ['6h'], p2: ['7h', '8h'], p3: ['9h', '10h'] },
    trump: 's',
    attacker: 'p1',
    defender: 'p2',
  });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'defend', cardId: '7h' });
  // p1 остался без карт — вышел; ходит p2 на p3.
  assert.equal(game.status, 'playing');
  assert.equal(game.players.find((p) => p.id === 'p1').out, true);
  assert.equal(game.attackerId, 'p2');
  assert.equal(game.defenderId, 'p3');

  core.performAction(game, 'p2', { type: 'attack', cardId: '8h' });
  core.performAction(game, 'p3', { type: 'defend', cardId: '9h' });
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'durak');
  assert.equal(game.loserId, 'p3');
  assert.deepEqual([...game.winners].sort(), ['p1', 'p2']);
});

test('ничья: карты закончились у всех одновременно', () => {
  const game = position({ hands: { p1: ['6h'], p2: ['7h'] }, trump: 's' });
  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  core.performAction(game, 'p2', { type: 'defend', cardId: '7h' });
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'draw');
  assert.equal(game.loserId, null);
  assert.deepEqual([...game.winners].sort(), ['p1', 'p2']);
});

test('после конца игры ходы и прерывание недоступны; прервать может только ведущий', () => {
  const game = position({ hands: { p1: ['6h', '7h'], p2: ['8h', '9h'] }, trump: 's' });
  assert.throws(() => core.abortGame(game, 'p2'), /ведущий/i);
  core.abortGame(game, 'p1');
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'aborted');
  assert.throws(() => core.performAction(game, 'p1', { type: 'attack', cardId: '6h' }), /завершена/i);
  assert.throws(() => core.abortGame(game, 'p1'), /завершена/i);
});

// ─────────────────────────── приватность ───────────────────────────

test('приватность: публичное состояние не содержит рук и колоды, приватное — только своё', () => {
  const game = position({
    hands: { p1: ['6h', '7h', '8h'], p2: ['9h', '10h', '8d'], p3: ['12c', '13c', '14c'] },
    deck: ['6s', '7s', '8s', '7d'],
    trump: 'd',
    table: [{ attack: '6h', defense: null }],
    phase: 'defend',
    attacker: 'p1',
    defender: 'p2',
  });
  const pub = core.getPublicState(game);
  const json = JSON.stringify(pub);
  // 7d — открытый козырь под колодой, его видно всем; остальные карты колоды и рук — секрет.
  for (const secret of ['7h', '8h', '9h', '10h', '8d', '12c', '13c', '14c', '6s', '7s', '8s']) {
    assert.ok(!json.includes(`"${secret}"`), `публичное состояние не должно содержать ${secret}`);
  }
  assert.ok(!('hand' in pub.players[0]));
  assert.ok(!('deck' in pub));
  assert.equal(pub.players[0].cardCount, 3);
  assert.equal(pub.deckCount, 4);
  assert.equal(pub.trumpCard, '7d');

  const p1 = core.getPrivateState(game, 'p1');
  assert.deepEqual(p1.hand, ['6h', '7h', '8h']);
  assert.ok(!p1.hand.includes('9h'));
  assert.deepEqual(p1.actions, []);

  const p2 = core.getPrivateState(game, 'p2');
  assert.deepEqual(p2.hand, ['9h', '10h', '8d']);
  assert.deepEqual(
    p2.actions.filter((a) => a.type === 'defend').map((a) => a.cardId),
    ['9h', '10h', '8d'],
  );
  assert.ok(p2.actions.some((a) => a.type === 'take'));

  const stranger = core.getPrivateState(game, 'p9');
  assert.equal(stranger.inGame, false);
  assert.deepEqual(stranger.hand, []);
  assert.deepEqual(stranger.actions, []);
});

test('приватные действия: атака в начале хода и после защиты', () => {
  const game = position({ hands: { p1: ['6h', '7h', '8s'], p2: ['9h', '10s'] }, trump: 's' });
  const opening = core.getPrivateState(game, 'p1');
  assert.deepEqual(
    opening.actions.filter((a) => a.type === 'attack').map((a) => a.cardId),
    ['6h', '7h', '8s'],
  );
  assert.ok(!opening.actions.some((a) => a.type === 'bito'));
  assert.deepEqual(core.getPrivateState(game, 'p2').actions, []);

  core.performAction(game, 'p1', { type: 'attack', cardId: '6h' });
  // У атакующего сейчас нет действий, у защищающегося — защита/взятие.
  assert.deepEqual(core.getPrivateState(game, 'p1').actions, []);
  const defend = core.getPrivateState(game, 'p2');
  assert.deepEqual(
    defend.actions.filter((a) => a.type === 'defend').map((a) => a.cardId),
    ['9h', '10s'],
  );
});
