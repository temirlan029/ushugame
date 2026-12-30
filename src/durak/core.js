// Ядро игры «Дурак» (подкидной и переводной, колода 36 карт, 2–6 игроков).
// Чистые функции без привязки к Discord/Express: состояние игры — обычный объект,
// который меняется на месте, а вызывающий код (бот/сайт) рассылает обновления.
//
// Правила (кратко):
//  • Колода 36 карт (6–туз), козырь — последняя карта колоды (лежит под колодой).
//  • Каждому по 6 карт. Первым атакует игрок с младшим козырем (если козырей нет — случайный).
//  • Атакующий кладёт карту (или подкидывает карты того же достоинства, что уже на столе),
//    защищающийся бьёт её старшей картой той же масти или козырем, либо берёт.
//  • «Бито» — все карты на столе побиты, они уходят в отбой.
//  • Если защищающийся берёт, атакующий может подкинуть ещё карты (до 6 на столе), затем защищающийся забирает всё.
//  • После хода игроки добирают карты до 6: атакующий первым, защищающийся последним.
//  • Вышедшие из игры (без карт при пустой колоде) выбывают. Последний игрок с картами — «дурак».
//  • Переводной вариант (allowTransfer): защищающийся может перевести атаку на следующего игрока
//    картой того же достоинства, пока на столе нет побитых карт и у следующего хватает карт.

import { randomUUID } from 'node:crypto';
import { GameError } from '../game/core.js';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const HAND_SIZE = 6;
export const MAX_TABLE = 6;
export const DECK_SIZE = 36;

/** s — пики, c — трефы, d — бубны, h — червы. */
export const SUITS = ['s', 'c', 'd', 'h'];
export const SUIT_SYMBOL = { s: '♠', c: '♣', d: '♦', h: '♥' };
export const SUIT_NAME = { s: 'пики', c: 'трефы', d: 'бубны', h: 'червы' };
export const SUIT_IS_RED = { s: false, c: false, d: true, h: true };
export const RANKS = [6, 7, 8, 9, 10, 11, 12, 13, 14];
export const RANK_LABEL = {
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'В',
  12: 'Д',
  13: 'К',
  14: 'Т',
};

// ─────────────────────────── карты ───────────────────────────

export function makeDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) deck.push(`${rank}${suit}`);
  }
  return deck;
}

/** Разбирает id карты вида «6s», «14h» в { rank, suit }. */
export function parseCard(cardId) {
  if (typeof cardId !== 'string' || cardId.length < 2) {
    throw new GameError('Некорректная карта.', 'BAD_CARD');
  }
  const suit = cardId.slice(-1);
  const rank = Number(cardId.slice(0, -1));
  if (!SUITS.includes(suit) || !RANKS.includes(rank)) {
    throw new GameError('Некорректная карта.', 'BAD_CARD');
  }
  return { rank, suit };
}

/** Короткая подпись карты: «6♥», «Т♠». */
export function cardLabel(cardId) {
  const { rank, suit } = parseCard(cardId);
  return `${RANK_LABEL[rank]}${SUIT_SYMBOL[suit]}`;
}

function shuffle(list, rng = Math.random) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Сортировка руки: сначала обычные масти, козыри в конце; внутри масти — по возрастанию. */
export function sortHand(hand, trump = null) {
  const suitOrder = SUITS.filter((s) => s !== trump).concat(trump ? [trump] : []);
  return [...hand].sort((a, b) => {
    const ca = parseCard(a);
    const cb = parseCard(b);
    const sa = suitOrder.indexOf(ca.suit);
    const sb = suitOrder.indexOf(cb.suit);
    if (sa !== sb) return sa - sb;
    return ca.rank - cb.rank;
  });
}

/** Бьёт ли карта defense карту attack при козыре trump. */
export function beats(defenseCardId, attackCardId, trump) {
  const def = parseCard(defenseCardId);
  const att = parseCard(attackCardId);
  if (def.suit === att.suit) return def.rank > att.rank;
  if (def.suit === trump && att.suit !== trump) return true;
  return false;
}

// ─────────────────────────── служебные помощники ───────────────────────────

function addFeed(game, type, text, now = Date.now()) {
  const seq = game.feedSeq ?? 0;
  game.feedSeq = seq + 1;
  game.feed.push({ id: `${now}-${seq}`, type, text, at: now });
  if (game.feed.length > 80) game.feed.splice(0, game.feed.length - 80);
}

function touch(game, now = Date.now()) {
  game.updatedAt = now;
}

function getPlayer(game, userId) {
  return game.players.find((player) => player.id === userId) ?? null;
}

function playerName(game, userId) {
  return getPlayer(game, userId)?.name ?? 'Игрок';
}

function requireHost(game, userId) {
  if (game.hostId !== userId) {
    throw new GameError('Это может сделать только ведущий лобби.', 'NOT_HOST');
  }
}

function requireStatus(game, ...statuses) {
  if (!statuses.includes(game.status)) {
    if (game.status === 'finished') throw new GameError('Игра уже завершена.', 'ALREADY_FINISHED');
    if (game.status === 'playing') throw new GameError('Игра уже идёт.', 'ALREADY_STARTED');
    throw new GameError('Сейчас это действие недоступно.', 'BAD_STATUS');
  }
}

function assertHasCard(player, cardId) {
  if (typeof cardId !== 'string' || !player.hand.includes(cardId)) {
    throw new GameError('Этой карты нет у вас на руке.', 'NO_CARD');
  }
}

function removeFromHand(player, cardId) {
  const index = player.hand.indexOf(cardId);
  if (index < 0) throw new GameError('Этой карты нет у вас на руке.', 'NO_CARD');
  player.hand.splice(index, 1);
}

/** Активные игроки — те, у кого на руках есть карты. */
function isActive(player) {
  return player.hand.length > 0;
}

/** Следующий после fromId игрок с картами (по часовой стрелке, с учётом выбывших). */
function nextActivePlayer(game, fromId) {
  const n = game.players.length;
  const index = game.players.findIndex((p) => p.id === fromId);
  if (index < 0) return null;
  for (let step = 1; step <= n; step++) {
    const candidate = game.players[(index + step) % n];
    if (isActive(candidate)) return candidate;
  }
  return null;
}

function makePlayer(user) {
  return {
    id: user.id,
    name: user.name || 'Игрок',
    avatar: user.avatar ?? null,
    hand: [],
    out: false,
    joinedAt: Date.now(),
  };
}

/** Достоинства всех карт на столе (и атак, и защит). */
function tableRanks(game) {
  const ranks = new Set();
  for (const pair of game.table) {
    ranks.add(parseCard(pair.attack).rank);
    if (pair.defense) ranks.add(parseCard(pair.defense).rank);
  }
  return ranks;
}

function canAttackerAdd(game) {
  if (game.table.length >= MAX_TABLE) return false;
  const attacker = getPlayer(game, game.attackerId);
  if (!attacker || attacker.hand.length === 0) return false;
  if (game.table.length === 0) return true;
  const ranks = tableRanks(game);
  return attacker.hand.some((cardId) => ranks.has(parseCard(cardId).rank));
}

// ─────────────────────────── лобби ───────────────────────────

export function createGame({
  id = randomUUID(),
  guildId = null,
  channelId = null,
  guildName = '',
  channelName = '',
  host,
  allowTransfer = false,
  now = Date.now(),
}) {
  if (!host?.id) throw new GameError('Не указан ведущий игры.', 'BAD_HOST');
  const game = {
    id,
    kind: 'durak',
    source: guildId ? 'discord' : 'web',
    guildId,
    channelId,
    guildName: guildName ?? '',
    channelName: channelName ?? '',
    hostId: host.id,
    allowTransfer: Boolean(allowTransfer),
    status: 'lobby',
    players: [{ ...makePlayer(host), joinedAt: now }],
    deck: [],
    trump: null,
    trumpCard: null,
    table: [],
    discard: [],
    attackerId: null,
    defenderId: null,
    phase: null,
    loserId: null,
    winners: [],
    endReason: null,
    feed: [],
    feedSeq: 0,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    updatedAt: now,
  };
  addFeed(
    game,
    'lobby',
    allowTransfer
      ? `Лобби «Дурак» создано (переводной вариант). Ждём игроков: нужно от ${MIN_PLAYERS} до ${MAX_PLAYERS}.`
      : `Лобби «Дурак» создано (подкидной). Ждём игроков: нужно от ${MIN_PLAYERS} до ${MAX_PLAYERS}.`,
    now,
  );
  return game;
}

export function joinGame(game, user, { now = Date.now() } = {}) {
  requireStatus(game, 'lobby');
  if (!user?.id) throw new GameError('Не указан игрок.', 'BAD_PLAYER');
  const existing = getPlayer(game, user.id);
  if (existing) {
    existing.name = user.name || existing.name;
    existing.avatar = user.avatar ?? existing.avatar;
    return { player: existing, rejoined: true };
  }
  if (game.players.length >= MAX_PLAYERS) {
    throw new GameError(`В лобби уже максимум игроков (${MAX_PLAYERS}).`, 'LOBBY_FULL');
  }
  const player = { ...makePlayer(user), joinedAt: now };
  game.players.push(player);
  addFeed(game, 'join', `${player.name} присоединяется к лобби.`, now);
  touch(game, now);
  return { player, rejoined: false };
}

export function leaveGame(game, userId, { now = Date.now() } = {}) {
  requireStatus(game, 'lobby');
  const index = game.players.findIndex((p) => p.id === userId);
  if (index < 0) throw new GameError('Вы не в этом лобби.', 'NOT_IN_GAME');
  const [removed] = game.players.splice(index, 1);
  addFeed(game, 'leave', `${removed.name} покидает лобби.`, now);
  if (game.players.length === 0) {
    game.status = 'finished';
    game.endReason = 'empty';
    game.finishedAt = now;
    touch(game, now);
    return { closed: true, newHostId: null };
  }
  let newHostId = game.hostId;
  if (game.hostId === userId) {
    game.hostId = game.players[0].id;
    newHostId = game.hostId;
    addFeed(game, 'host', `Новый ведущий лобби — ${game.players[0].name}.`, now);
  }
  touch(game, now);
  return { closed: false, newHostId };
}

/** Включить/выключить переводной вариант (только ведущий, только в лобби). */
export function setTransfer(game, userId, allowTransfer, { now = Date.now() } = {}) {
  requireHost(game, userId);
  requireStatus(game, 'lobby');
  game.allowTransfer = Boolean(allowTransfer);
  addFeed(
    game,
    'rules',
    game.allowTransfer
      ? 'Включён переводной вариант: защищающийся может перевести атаку на следующего игрока.'
      : 'Включён подкидной вариант: перевод карт запрещён.',
    now,
  );
  touch(game, now);
  return game.allowTransfer;
}

// ─────────────────────────── начало игры ───────────────────────────

export function startGame(game, userId, { rng = Math.random, now = Date.now() } = {}) {
  requireHost(game, userId);
  requireStatus(game, 'lobby');
  if (game.players.length < MIN_PLAYERS) {
    throw new GameError('Для игры нужно хотя бы 2 игрока.', 'NOT_ENOUGH_PLAYERS');
  }
  if (game.players.length > MAX_PLAYERS) {
    throw new GameError(`В игре может быть не больше ${MAX_PLAYERS} игроков.`, 'TOO_MANY_PLAYERS');
  }

  const deck = shuffle(makeDeck(), rng);
  for (const player of game.players) {
    player.hand = [];
    player.out = false;
  }
  for (let round = 0; round < HAND_SIZE; round++) {
    for (const player of game.players) player.hand.push(deck.shift());
  }
  game.deck = deck;
  if (deck.length > 0) {
    game.trumpCard = deck[deck.length - 1];
    game.trump = parseCard(game.trumpCard).suit;
  } else {
    // На 6 игроков колода из 36 карт раздаётся целиком: козырной карты и козыря нет.
    game.trumpCard = null;
    game.trump = null;
  }
  game.table = [];
  game.discard = [];

  // Первым ходит игрок с младшим козырем; если козырей ни у кого нет — случайный.
  let first = null;
  let lowest = Infinity;
  for (const player of game.players) {
    for (const cardId of player.hand) {
      const card = parseCard(cardId);
      if (card.suit === game.trump && card.rank < lowest) {
        lowest = card.rank;
        first = player.id;
      }
    }
  }
  if (!first) {
    const index = Math.min(game.players.length - 1, Math.floor(rng() * game.players.length));
    first = game.players[index].id;
  }

  game.status = 'playing';
  game.startedAt = now;
  game.finishedAt = null;
  game.endReason = null;
  game.loserId = null;
  game.winners = [];
  game.attackerId = first;
  game.defenderId = nextActivePlayer(game, first).id;
  game.phase = 'attack';
  for (const player of game.players) player.hand = sortHand(player.hand, game.trump);

  const trumpText = game.trump
    ? `Козырь — ${SUIT_SYMBOL[game.trump]} ${SUIT_NAME[game.trump]} (${cardLabel(game.trumpCard)}).`
    : 'Козыря нет — колода раздана целиком.';
  addFeed(game, 'start', `Игра началась! ${trumpText} Первым ходит ${playerName(game, first)}.`, now);
  touch(game, now);
  return game;
}

// ─────────────────────────── ходы ───────────────────────────

/** Можно ли перевести атаку картой cardId; возвращает текст ошибки или null. */
function translateProblem(game, player, cardId) {
  if (!game.allowTransfer) return 'Перевод карт выключен в этом лобби (вариант «подкидной»).';
  if (game.table.length === 0) return 'На столе нет карт для перевода.';
  if (game.table.some((pair) => pair.defense)) {
    return 'Перевести можно только непобитые карты, пока вы не начали отбиваться.';
  }
  if (game.table.length >= MAX_TABLE) return 'На столе уже максимум карт (6) — перевести нельзя.';
  const attackRank = parseCard(game.table[0].attack).rank;
  const card = parseCard(cardId);
  if (card.rank !== attackRank) return 'Перевести можно только картой того же достоинства, что и карта атаки.';
  const target = nextActivePlayer(game, player.id);
  if (!target || target.id === game.attackerId) {
    return 'Переводить некому: следующего игрока за столом нет.';
  }
  if (target.hand.length < game.table.length + 1) {
    return 'Нельзя перевести: у следующего игрока меньше карт, чем нужно будет отбить.';
  }
  return null;
}

function actAttack(game, player, cardId, now) {
  if (game.phase !== 'attack') throw new GameError('Сейчас нельзя атаковать.', 'BAD_PHASE');
  if (game.attackerId !== player.id) throw new GameError('Сейчас ходит другой игрок.', 'NOT_YOUR_TURN');
  if (game.table.length >= MAX_TABLE) {
    throw new GameError(`На столе уже максимум карт (${MAX_TABLE}).`, 'TABLE_FULL');
  }
  assertHasCard(player, cardId);
  if (game.table.length > 0) {
    const ranks = tableRanks(game);
    if (!ranks.has(parseCard(cardId).rank)) {
      throw new GameError('Подкидывать можно только карты того же достоинства, что уже есть на столе.', 'BAD_RANK');
    }
  }
  removeFromHand(player, cardId);
  game.table.push({ attack: cardId, defense: null });
  game.phase = 'defend';
  addFeed(
    game,
    'attack',
    `${player.name} ${game.table.length === 1 ? 'ходит' : 'подкидывает'}: ${cardLabel(cardId)}.`,
    now,
  );
  return { ok: true };
}

function actDefend(game, player, cardId, now) {
  if (game.phase !== 'defend') throw new GameError('Сейчас нечего бить.', 'BAD_PHASE');
  if (game.defenderId !== player.id) throw new GameError('Сейчас отбивается другой игрок.', 'NOT_YOUR_TURN');
  assertHasCard(player, cardId);
  const target = game.table.find((pair) => !pair.defense);
  if (!target) throw new GameError('На столе нечего бить.', 'BAD_PHASE');
  if (!beats(cardId, target.attack, game.trump)) {
    throw new GameError('Эта карта не бьёт карту соперника.', 'CANT_BEAT');
  }
  removeFromHand(player, cardId);
  target.defense = cardId;
  addFeed(game, 'defend', `${player.name} бьёт ${cardLabel(target.attack)} картой ${cardLabel(cardId)}.`, now);

  // После перевода на столе может быть несколько непобитых карт — отбиваем по очереди.
  if (game.table.some((pair) => !pair.defense)) {
    return { ok: true };
  }
  // Все карты побиты: атакующий может подкинуть ещё или сказать «бито».
  if (canAttackerAdd(game)) {
    game.phase = 'attack';
    return { ok: true };
  }
  finishBout(game, { defended: true, now });
  return { ok: true, boutEnded: true };
}

function actTake(game, player, now) {
  if (game.phase !== 'defend') throw new GameError('Сейчас нельзя взять карты.', 'BAD_PHASE');
  if (game.defenderId !== player.id) throw new GameError('Сейчас отбивается другой игрок.', 'NOT_YOUR_TURN');
  game.phase = 'throw';
  addFeed(game, 'take', `${player.name} решает взять карты.`, now);
  if (!canAttackerAdd(game)) {
    finishBout(game, { defended: false, now });
    return { ok: true, boutEnded: true };
  }
  return { ok: true };
}

function actThrow(game, player, cardId, now) {
  if (game.phase !== 'throw') throw new GameError('Сейчас нельзя подкидывать карты.', 'BAD_PHASE');
  if (game.attackerId !== player.id) throw new GameError('Сейчас ходит другой игрок.', 'NOT_YOUR_TURN');
  if (game.table.length >= MAX_TABLE) {
    throw new GameError(`На столе уже максимум карт (${MAX_TABLE}).`, 'TABLE_FULL');
  }
  assertHasCard(player, cardId);
  const ranks = tableRanks(game);
  if (!ranks.has(parseCard(cardId).rank)) {
    throw new GameError('Подкидывать можно только карты того же достоинства, что уже есть на столе.', 'BAD_RANK');
  }
  removeFromHand(player, cardId);
  game.table.push({ attack: cardId, defense: null });
  addFeed(game, 'throw', `${player.name} подкидывает: ${cardLabel(cardId)}.`, now);
  if (!canAttackerAdd(game)) {
    finishBout(game, { defended: false, now });
    return { ok: true, boutEnded: true };
  }
  return { ok: true };
}

function actPass(game, player, now) {
  if (game.phase !== 'throw') throw new GameError('Сейчас нечего заканчивать.', 'BAD_PHASE');
  if (game.attackerId !== player.id) throw new GameError('Сейчас ходит другой игрок.', 'NOT_YOUR_TURN');
  finishBout(game, { defended: false, now });
  return { ok: true, boutEnded: true };
}

function actBito(game, player, now) {
  if (game.phase !== 'attack') throw new GameError('Сейчас нельзя сказать «бито».', 'BAD_PHASE');
  if (game.attackerId !== player.id) throw new GameError('Сейчас ходит другой игрок.', 'NOT_YOUR_TURN');
  if (game.table.length === 0) throw new GameError('Сначала нужно сходить картой.', 'BAD_PHASE');
  if (game.table.some((pair) => !pair.defense)) {
    throw new GameError('Не все карты на столе побиты.', 'BAD_PHASE');
  }
  finishBout(game, { defended: true, now });
  return { ok: true, boutEnded: true };
}

function actTranslate(game, player, cardId, now) {
  if (game.phase !== 'defend') throw new GameError('Сейчас нельзя переводить.', 'BAD_PHASE');
  if (game.defenderId !== player.id) throw new GameError('Сейчас отбивается другой игрок.', 'NOT_YOUR_TURN');
  assertHasCard(player, cardId);
  const problem = translateProblem(game, player, cardId);
  if (problem) throw new GameError(problem, 'CANT_TRANSLATE');
  const target = nextActivePlayer(game, player.id);
  removeFromHand(player, cardId);
  game.table.push({ attack: cardId, defense: null });
  addFeed(game, 'translate', `${player.name} переводит на ${target.name}: ${cardLabel(cardId)}.`, now);
  game.attackerId = player.id;
  game.defenderId = target.id;
  return { ok: true };
}

/**
 * Выполняет действие игрока.
 * @param {object} game
 * @param {string} userId
 * @param {{ type: 'attack'|'defend'|'translate'|'take'|'bito'|'throw'|'pass', cardId?: string }} action
 */
export function performAction(game, userId, action, { now = Date.now() } = {}) {
  requireStatus(game, 'playing');
  const player = getPlayer(game, userId);
  if (!player) throw new GameError('Вы не участвуете в этой игре.', 'NOT_IN_GAME');
  if (!action || typeof action !== 'object') throw new GameError('Некорректное действие.', 'BAD_ACTION');

  let result;
  switch (action.type) {
    case 'attack':
      result = actAttack(game, player, action.cardId, now);
      break;
    case 'defend':
      result = actDefend(game, player, action.cardId, now);
      break;
    case 'translate':
      result = actTranslate(game, player, action.cardId, now);
      break;
    case 'take':
      result = actTake(game, player, now);
      break;
    case 'bito':
      result = actBito(game, player, now);
      break;
    case 'throw':
      result = actThrow(game, player, action.cardId, now);
      break;
    case 'pass':
      result = actPass(game, player, now);
      break;
    default:
      throw new GameError('Неизвестное действие.', 'BAD_ACTION');
  }
  touch(game, now);
  return result;
}

/** Порядок добора карт: атакующий, затем остальные по кругу, защищающийся последним. */
function drawOrder(game, attackerId, defenderId) {
  const n = game.players.length;
  const startIndex = game.players.findIndex((p) => p.id === attackerId);
  const order = [];
  for (let step = 0; step < n; step++) {
    const player = game.players[(startIndex + step) % n];
    if (player.id === defenderId) continue;
    if (player.out) continue;
    order.push(player);
  }
  const defender = getPlayer(game, defenderId);
  if (defender && !defender.out) order.push(defender);
  return order;
}

/** Завершает текущий ход (бой): отбой или взятие, добор карт, смена ролей или конец игры. */
function finishBout(game, { defended, now }) {
  const attacker = getPlayer(game, game.attackerId);
  const defender = getPlayer(game, game.defenderId);
  const cards = [];
  for (const pair of game.table) {
    cards.push(pair.attack);
    if (pair.defense) cards.push(pair.defense);
  }
  const labels = cards.map(cardLabel).join(' ');

  if (defended) {
    game.discard.push(...cards);
    addFeed(game, 'bito', `Бито! Карты в отбой: ${labels}.`, now);
  } else {
    defender.hand.push(...cards);
    addFeed(game, 'take', `${defender.name} забирает карты (${cards.length} шт.): ${labels}.`, now);
  }
  game.table = [];

  // Добор до 6 карт: атакующий первым, защищающийся последним.
  for (const player of drawOrder(game, attacker?.id, defender?.id)) {
    while (player.hand.length < HAND_SIZE && game.deck.length > 0) {
      player.hand.push(game.deck.shift());
    }
  }

  // У кого не осталось карт при пустой колоде — тот выходит из игры.
  for (const player of game.players) {
    if (!player.out && player.hand.length === 0) {
      player.out = true;
      addFeed(game, 'out', `${player.name} выходит из игры — карт больше нет.`, now);
    }
  }
  for (const player of game.players) {
    player.hand = sortHand(player.hand, game.trump);
  }

  const remaining = game.players.filter((player) => player.hand.length > 0);
  if (remaining.length <= 1) {
    if (remaining.length === 1) {
      const loser = remaining[0];
      game.loserId = loser.id;
      game.winners = game.players.filter((player) => player.id !== loser.id).map((player) => player.id);
      game.endReason = 'durak';
      addFeed(game, 'finish', `🏆 Дурак — ${loser.name}! Остальные вышли из игры.`, now);
    } else {
      game.loserId = null;
      game.winners = game.players.map((player) => player.id);
      game.endReason = 'draw';
      addFeed(game, 'finish', '🤝 Ничья: карты закончились у всех одновременно.', now);
    }
    game.status = 'finished';
    game.finishedAt = now;
    game.phase = null;
    game.attackerId = null;
    game.defenderId = null;
    game.trumpCard = null;
    touch(game, now);
    return;
  }

  // Следующий ход: отбившийся становится атакующим; если взял — атакует следующий за ним.
  let nextAttacker = null;
  if (defended) {
    nextAttacker =
      remaining.find((player) => player.id === defender.id) ?? nextActivePlayer(game, defender.id);
  } else {
    nextAttacker = nextActivePlayer(game, defender.id);
  }
  const nextDefender = nextActivePlayer(game, nextAttacker.id);
  game.attackerId = nextAttacker.id;
  game.defenderId = nextDefender.id;
  game.phase = 'attack';
  addFeed(game, 'bout', `Ходит ${nextAttacker.name}, отбивается ${nextDefender.name}.`, now);
}

export function abortGame(game, userId, { now = Date.now() } = {}) {
  requireHost(game, userId);
  if (game.status === 'finished') throw new GameError('Игра уже завершена.', 'ALREADY_FINISHED');
  game.status = 'finished';
  game.endReason = 'aborted';
  game.finishedAt = now;
  game.phase = null;
  addFeed(game, 'finish', 'Игра прервана ведущим.', now);
  touch(game, now);
  return game;
}

// ─────────────────────────── состояние для клиентов ───────────────────────────

/**
 * Приватное состояние игрока: только его карты и доступные ему действия.
 * Никогда не должно попадать в публичное зеркало/SSE-событие `state`.
 */
export function getPrivateState(game, userId) {
  const player = getPlayer(game, userId);
  const result = { viewerId: userId, inGame: Boolean(player), hand: [], actions: [] };
  if (!player) return result;
  result.hand = sortHand(player.hand, game.trump);
  if (game.status !== 'playing') return result;

  const actions = [];
  const isAttacker = game.attackerId === userId;
  const isDefender = game.defenderId === userId;

  if (game.phase === 'attack' && isAttacker) {
    const ranks = tableRanks(game);
    if (game.table.length < MAX_TABLE) {
      for (const cardId of result.hand) {
        if (game.table.length === 0 || ranks.has(parseCard(cardId).rank)) {
          actions.push({ type: 'attack', cardId });
        }
      }
    }
    if (game.table.length > 0 && game.table.every((pair) => pair.defense)) {
      actions.push({ type: 'bito' });
    }
  } else if (game.phase === 'defend' && isDefender) {
    const target = game.table.find((pair) => !pair.defense);
    if (target) {
      for (const cardId of result.hand) {
        if (beats(cardId, target.attack, game.trump)) actions.push({ type: 'defend', cardId });
      }
    }
    for (const cardId of result.hand) {
      if (!translateProblem(game, player, cardId)) actions.push({ type: 'translate', cardId });
    }
    actions.push({ type: 'take' });
  } else if (game.phase === 'throw' && isAttacker) {
    const ranks = tableRanks(game);
    if (game.table.length < MAX_TABLE) {
      for (const cardId of result.hand) {
        if (ranks.has(parseCard(cardId).rank)) actions.push({ type: 'throw', cardId });
      }
    }
    actions.push({ type: 'pass' });
  }
  result.actions = actions;
  return result;
}

/**
 * Публичное состояние: всё, что можно показывать кому угодно (зеркало, зрители).
 * Чужие карты, колода и порядок карт сюда не попадают.
 */
export function getPublicState(game) {
  return {
    id: game.id,
    kind: 'durak',
    source: game.source,
    guildId: game.guildId,
    guildName: game.guildName,
    channelName: game.channelName,
    status: game.status,
    allowTransfer: game.allowTransfer,
    hostId: game.hostId,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    players: game.players.map((player) => ({
      id: player.id,
      name: player.name,
      avatar: player.avatar ?? null,
      cardCount: player.hand.length,
      out: Boolean(player.out),
    })),
    deckCount: game.deck.length,
    trump: game.trump,
    trumpCard: game.deck.length > 0 ? game.deck[game.deck.length - 1] : null,
    table: game.table.map((pair) => ({ attack: pair.attack, defense: pair.defense })),
    discardCount: game.discard.length,
    attackerId: game.attackerId,
    defenderId: game.defenderId,
    phase: game.phase,
    turnPlayerId: game.phase === 'defend' ? game.defenderId : game.phase ? game.attackerId : null,
    loserId: game.loserId,
    winners: [...game.winners],
    endReason: game.endReason,
    feed: game.feed.slice(-40).map((item) => ({ ...item })),
    createdAt: game.createdAt,
    startedAt: game.startedAt,
    finishedAt: game.finishedAt,
    updatedAt: game.updatedAt,
  };
}
