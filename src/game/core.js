// Чистая игровая логика «Бункера». Никаких зависимостей от Discord:
// её используют и бот (src/bot), и сайт-зеркало (src/web).

import { randomUUID } from 'node:crypto';
import {
  CARD_CATEGORIES,
  CATEGORY_BY_KEY,
  DECKS,
  CATASTROPHES,
  BUNKER_SUPPLIES,
  BUNKER_FEATURES,
  EVENTS,
  MIN_PLAYERS,
  MAX_PLAYERS,
} from './content.js';

export class GameError extends Error {
  constructor(message, code = 'GAME_ERROR') {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

// ─────────────────────────── вспомогательное ───────────────────────────

function shuffle(list, rng = Math.random) {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function pick(list, rng = Math.random) {
  return list[Math.floor(rng() * list.length)];
}

function sample(list, count, rng = Math.random) {
  return shuffle(list, rng).slice(0, count);
}

function touch(game, now = Date.now()) {
  game.version += 1;
  game.updatedAt = now;
}

function addFeed(game, type, text, extra = {}, now = Date.now()) {
  game.feedSeq += 1;
  const entry = {
    id: game.feedSeq,
    round: game.round,
    type,
    text,
    ts: now,
    ...extra,
  };
  game.feed.push(entry);
  return entry;
}

function getPlayer(game, userId) {
  return game.players.find((player) => player.id === userId) ?? null;
}

function requireHost(game, userId) {
  if (game.hostId !== userId) {
    throw new GameError('Это может сделать только ведущий игры.', 'NOT_HOST');
  }
}

function requireStatus(game, ...statuses) {
  if (!statuses.includes(game.status)) {
    throw new GameError('Сейчас это действие недоступно.', 'WRONG_PHASE');
  }
}

export function alivePlayers(game) {
  return game.players.filter((player) => player.alive);
}

export function hasUnrevealedCards(player) {
  if (!player.cards) return false;
  return CARD_CATEGORIES.some((category) => !player.cards[category.key].revealed);
}

/** Все карты игрока (по умолчанию — только уже раскрытые). */
export function cardsArray(player, { includeHidden = false } = {}) {
  if (!player.cards) return [];
  const cards = [];
  for (const category of CARD_CATEGORIES) {
    const card = player.cards[category.key];
    if (!includeHidden && !card.revealed) continue;
    cards.push({
      key: category.key,
      label: category.label,
      emoji: category.emoji,
      value: card.value,
      revealed: Boolean(card.revealed),
    });
  }
  return cards;
}

/** Сколько мест в бункере: в лобби считается динамически, в игре — зафиксировано. */
export function getCapacity(game) {
  if (game.capacity != null) return game.capacity;
  const count = game.players.length;
  if (count <= 1) return 1;
  const maxCapacity = count - 1;
  const base = game.capacityOverride ?? Math.max(2, Math.ceil(count / 3));
  return Math.min(Math.max(1, base), maxCapacity);
}

// ─────────────────────────── лобби ───────────────────────────

export function createGame({
  id = randomUUID(),
  guildId,
  channelId,
  guildName = '',
  channelName = '',
  host,
  now = Date.now(),
}) {
  if (!host?.id || !host?.name) {
    throw new GameError('Не переданы данные ведущего.', 'BAD_HOST');
  }
  const game = {
    id,
    source: guildId ? 'discord' : 'web',
    guildId: guildId ?? null,
    channelId,
    guildName,
    channelName,
    hostId: host.id,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    status: 'lobby',
    endReason: null,
    round: 0,
    capacity: null,
    capacityOverride: null,
    players: [
      {
        id: host.id,
        name: host.name,
        avatar: host.avatar ?? null,
        joinedAt: now,
        alive: true,
        exiledRound: null,
        revealedThisRound: false,
        cards: null,
      },
    ],
    catastrophe: null,
    bunker: null,
    currentEvent: null,
    voting: null,
    lastVoteResult: null,
    winners: [],
    feed: [],
    feedSeq: 0,
    version: 0,
  };
  addFeed(game, 'lobby', `Создано лобби. Ведущий — ${host.name}.`, {}, now);
  touch(game, now);
  return game;
}

export function joinGame(game, user, { now = Date.now() } = {}) {
  requireStatus(game, 'lobby');
  const name = user.name || 'Игрок';
  if (getPlayer(game, user.id)) {
    throw new GameError('Вы уже в лобби.', 'ALREADY_JOINED');
  }
  if (game.players.length >= MAX_PLAYERS) {
    throw new GameError(`Лобби заполнено: максимум ${MAX_PLAYERS} игроков.`, 'FULL');
  }
  game.players.push({
    id: user.id,
    name,
    avatar: user.avatar ?? null,
    joinedAt: now,
    alive: true,
    exiledRound: null,
    revealedThisRound: false,
    cards: null,
  });
  addFeed(game, 'join', `${name} присоединяется к игре.`, { playerId: user.id }, now);
  touch(game, now);
  return game;
}

export function leaveGame(game, userId, { now = Date.now() } = {}) {
  requireStatus(game, 'lobby');
  const player = getPlayer(game, userId);
  if (!player) {
    throw new GameError('Вас нет в этом лобби.', 'NOT_IN_GAME');
  }
  game.players = game.players.filter((item) => item.id !== userId);

  if (game.players.length === 0) {
    game.status = 'finished';
    game.endReason = 'empty';
    game.finishedAt = now;
    addFeed(game, 'finish', 'Лобби закрыто: все игроки вышли.', {}, now);
    touch(game, now);
    return { closed: true, newHostId: null };
  }

  let newHostId = null;
  if (game.hostId === userId) {
    newHostId = game.players[0].id;
    game.hostId = newHostId;
    addFeed(game, 'leave', `${player.name} покидает лобби. Новый ведущий — ${game.players[0].name}.`, { playerId: userId }, now);
  } else {
    addFeed(game, 'leave', `${player.name} покидает лобби.`, { playerId: userId }, now);
  }
  game.capacityOverride = null;
  touch(game, now);
  return { closed: false, newHostId };
}

export function adjustCapacity(game, userId, delta, { now = Date.now() } = {}) {
  requireHost(game, userId);
  requireStatus(game, 'lobby');
  const count = game.players.length;
  if (count < 2) {
    throw new GameError('Нужно хотя бы 2 игрока, чтобы менять число мест.', 'TOO_FEW_PLAYERS');
  }
  if (delta !== 1 && delta !== -1) {
    throw new GameError('Некорректное изменение.', 'BAD_DELTA');
  }
  const current = getCapacity(game);
  const maxCapacity = count - 1;
  const next = Math.min(Math.max(1, current + delta), maxCapacity);
  if (next !== current) {
    game.capacityOverride = next;
    touch(game, now);
  }
  return next;
}

// ─────────────────────────── старт игры ───────────────────────────

export function startGame(game, userId, { rng = Math.random, now = Date.now() } = {}) {
  requireHost(game, userId);
  requireStatus(game, 'lobby');
  const count = game.players.length;
  if (count < MIN_PLAYERS) {
    throw new GameError(`Нужно минимум ${MIN_PLAYERS} игрока, чтобы начать игру.`, 'TOO_FEW_PLAYERS');
  }
  if (count > MAX_PLAYERS) {
    throw new GameError(`Слишком много игроков: максимум ${MAX_PLAYERS}.`, 'TOO_MANY_PLAYERS');
  }

  game.capacity = getCapacity(game);
  game.capacityOverride = null;

  // Каждый игрок получает по одной уникальной карте из каждой колоды.
  for (const category of CARD_CATEGORIES) {
    const values = shuffle(DECKS[category.key], rng);
    game.players.forEach((player, index) => {
      if (!player.cards) player.cards = {};
      player.cards[category.key] = { value: values[index % values.length], revealed: false };
    });
  }

  game.catastrophe = pick(CATASTROPHES, rng);
  game.bunker = {
    supplies: pick(BUNKER_SUPPLIES, rng),
    features: sample(BUNKER_FEATURES, 3, rng),
  };
  game.status = 'reveal';
  game.endReason = null;
  game.round = 1;
  game.startedAt = now;
  game.finishedAt = null;
  game.currentEvent = null;
  game.voting = null;
  game.lastVoteResult = null;
  game.winners = [];
  for (const player of game.players) {
    player.alive = true;
    player.exiledRound = null;
    player.revealedThisRound = false;
  }

  addFeed(
    game,
    'start',
    `Игра началась! Катастрофа: «${game.catastrophe.title}». Мест в бункере: ${game.capacity} из ${count}.`,
    {},
    now,
  );
  addFeed(game, 'round', 'Раунд 1. Каждый выживший раскрывает одну карту.', {}, now);
  touch(game, now);
  return game;
}

// ─────────────────────────── раскрытие карт ───────────────────────────

function startVoting(game, now, note = 'Начинается голосование: кого изгнать из бункера?') {
  game.status = 'voting';
  game.voting = { round: game.round, candidates: null, isRevote: false, votes: {} };
  addFeed(game, 'phase', note, {}, now);
}

export function revealCard(game, userId, cardKey, { now = Date.now() } = {}) {
  requireStatus(game, 'reveal');
  const player = getPlayer(game, userId);
  if (!player) {
    throw new GameError('Вы не участвуете в этой игре.', 'NOT_IN_GAME');
  }
  if (!player.alive) {
    throw new GameError('Изгнанные игроки не раскрывают карты.', 'EXILED');
  }
  if (player.revealedThisRound) {
    throw new GameError('Вы уже раскрыли карту в этом раунде. Дождитесь голосования.', 'ALREADY_REVEALED');
  }
  const category = CATEGORY_BY_KEY[cardKey];
  const card = category ? player.cards?.[cardKey] : null;
  if (!card) {
    throw new GameError('Такой карты у вас нет.', 'NO_CARD');
  }
  if (card.revealed) {
    throw new GameError('Эта карта уже раскрыта.', 'ALREADY_REVEALED');
  }

  card.revealed = true;
  player.revealedThisRound = true;
  addFeed(
    game,
    'reveal',
    `${player.name} раскрывает карту «${category.label}»: ${card.value}.`,
    { playerId: player.id, cardKey },
    now,
  );

  const alive = alivePlayers(game);
  const allDone = alive.every((item) => item.revealedThisRound || !hasUnrevealedCards(item));
  let autoVoting = false;
  if (allDone) {
    startVoting(game, now, 'Все раскрыли карты — начинается голосование!');
    autoVoting = true;
  }
  touch(game, now);

  return {
    playerId: player.id,
    name: player.name,
    card: {
      key: category.key,
      label: category.label,
      emoji: category.emoji,
      value: card.value,
    },
    autoVoting,
  };
}

export function advanceToVoting(game, userId, { now = Date.now() } = {}) {
  requireHost(game, userId);
  requireStatus(game, 'reveal');
  startVoting(game, now, 'Ведущий запускает голосование: кого изгнать из бункера?');
  touch(game, now);
  return game.voting;
}

// ─────────────────────────── голосование ───────────────────────────

export function vote(game, voterId, targetId, { rng = Math.random, now = Date.now() } = {}) {
  requireStatus(game, 'voting');
  if (!game.voting) {
    throw new GameError('Голосование сейчас не идёт.', 'NO_VOTING');
  }
  const voter = getPlayer(game, voterId);
  if (!voter || !voter.alive) {
    throw new GameError('Голосовать могут только игроки в бункере.', 'NOT_ALIVE');
  }
  const target = getPlayer(game, targetId);
  if (!target || !target.alive) {
    throw new GameError('Этот игрок уже не в бункере.', 'TARGET_INVALID');
  }
  if (targetId === voterId) {
    throw new GameError('Нельзя голосовать за себя.', 'SELF_VOTE');
  }
  if (game.voting.candidates && !game.voting.candidates.includes(targetId)) {
    throw new GameError('В переголосовании можно выбрать только одного из кандидатов.', 'NOT_CANDIDATE');
  }

  game.voting.votes[voterId] = targetId;
  touch(game, now);

  const alive = alivePlayers(game);
  const votedCount = alive.filter((player) => game.voting.votes[player.id]).length;
  const allVoted = votedCount === alive.length;
  let result = null;
  if (allVoted) {
    result = resolveVoting(game, { rng, now });
  }
  return { votedCount, totalVoters: alive.length, allVoted, result };
}

function tallyVotes(game) {
  const alive = alivePlayers(game);
  const votes = game.voting.votes;
  const rows = alive.map((player) => ({
    id: player.id,
    name: player.name,
    count: 0,
    voters: [],
  }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const [voterId, targetId] of Object.entries(votes)) {
    const row = byId.get(targetId);
    const voter = byId.get(voterId);
    if (!row || !voter) continue;
    row.count += 1;
    row.voters.push(voter.name);
  }
  rows.sort((a, b) => b.count - a.count);
  return { rows, votedCount: Object.keys(votes).length, totalVoters: alive.length };
}

function tallyText(rows, round, votedCount, totalVoters) {
  const positive = rows.filter((row) => row.count > 0);
  let text = `Итоги голосования (раунд ${round}): ${positive.map((row) => `${row.name} — ${row.count}`).join(', ')}.`;
  const abstained = totalVoters - votedCount;
  if (abstained > 0) text += ` Воздержались: ${abstained}.`;
  return text;
}

function revealAllCards(player) {
  if (!player.cards) return;
  for (const category of CARD_CATEGORIES) {
    player.cards[category.key].revealed = true;
  }
}

function startNextRound(game, { rng = Math.random, now = Date.now() } = {}) {
  game.round += 1;
  game.status = 'reveal';
  game.voting = null;
  for (const player of game.players) {
    player.revealedThisRound = false;
  }
  game.currentEvent = pick(EVENTS, rng);
  addFeed(
    game,
    'round',
    `Раунд ${game.round}. Событие: «${game.currentEvent}». Каждый выживший раскрывает одну карту.`,
    {},
    now,
  );

  // Если у всех выживших уже раскрыты все карты — сразу переходим к голосованию.
  if (!alivePlayers(game).some((player) => hasUnrevealedCards(player))) {
    startVoting(game, now, 'Карты у выживших закончились — сразу переходим к голосованию.');
  }
}

function finishBySurvivors(game, now) {
  const alive = alivePlayers(game);
  game.status = 'finished';
  game.endReason = 'survivors';
  game.finishedAt = now;
  game.voting = null;
  game.winners = alive.map((player) => player.id);
  for (const player of game.players) revealAllCards(player);
  addFeed(
    game,
    'finish',
    `Игра окончена! В бункере остаются: ${alive.map((player) => player.name).join(', ')}. Поздравляем победителей!`,
    {},
    now,
  );
}

export function resolveVoting(game, { rng = Math.random, now = Date.now() } = {}) {
  requireStatus(game, 'voting');
  const currentVoting = game.voting;
  if (!currentVoting) {
    throw new GameError('Голосование сейчас не идёт.', 'NO_VOTING');
  }
  const { rows, votedCount, totalVoters } = tallyVotes(game);
  if (votedCount === 0) {
    throw new GameError('Ещё никто не проголосовал — нечего подводить.', 'NO_VOTES');
  }

  const round = currentVoting.round;
  const top = rows[0].count;
  const tiedIds = rows.filter((row) => row.count === top).map((row) => row.id);
  const tiedPlayers = tiedIds.map((id) => ({ id, name: getPlayer(game, id).name }));
  const base = { round, votedCount, totalVoters, tally: rows };
  const alive = alivePlayers(game);

  addFeed(game, 'vote', tallyText(rows, round, votedCount, totalVoters), {}, now);

  let exileId = null;
  let byChance = false;

  if (tiedIds.length === 1) {
    // ── единоличный лидер ──
    exileId = tiedIds[0];
  } else if (!currentVoting.isRevote) {
    // ── ничья: переголосование ──
    game.voting = { round, candidates: tiedIds, isRevote: true, votes: {} };
    addFeed(
      game,
      'revote',
      `Ничья между ${tiedPlayers.map((player) => player.name).join(' и ')}. Переголосование!`,
      {},
      now,
    );
    const result = { ...base, type: 'revote', tied: tiedPlayers, candidates: tiedIds };
    game.lastVoteResult = result;
    touch(game, now);
    return result;
  } else if (tiedIds.length === alive.length) {
    // ── переголосование снова поровну, и все выжившие — кандидаты (например, осталось двое):
    //    голосами ничью уже не разбить, поэтому решает жребий ──
    exileId = tiedIds[Math.floor(rng() * tiedIds.length)];
    byChance = true;
    addFeed(game, 'revote', 'Переголосование снова не выявило лидера — судьбу решает жребий!', {}, now);
  } else {
    // ── ничья в переголосовании: никто не выбывает ──
    game.voting = null;
    addFeed(game, 'noexile', 'Ничья! В этом раунде никто не покидает бункер.', {}, now);
    const result = { ...base, type: 'noexile', tied: tiedPlayers };
    startNextRound(game, { rng, now });
    result.nextRound = game.round;
    result.event = game.currentEvent;
    game.lastVoteResult = result;
    touch(game, now);
    return result;
  }

  // ── изгнание ──
  const exiled = getPlayer(game, exileId);
  exiled.alive = false;
  exiled.exiledRound = round;
  exiled.revealedThisRound = false;
  revealAllCards(exiled);
  game.voting = null;

  const cards = cardsArray(exiled, { includeHidden: true });
  addFeed(
    game,
    'exile',
    `${exiled.name} изгнан(а) из бункера. Все карты раскрыты: ${cards
      .map((card) => `${card.label} — ${card.value}`)
      .join('; ')}.`,
    { playerId: exiled.id },
    now,
  );

  const result = {
    ...base,
    type: 'exiled',
    tied: tiedPlayers,
    byChance,
    exiled: {
      id: exiled.id,
      name: exiled.name,
      avatar: exiled.avatar,
      cards,
    },
  };

  if (alivePlayers(game).length <= game.capacity) {
    finishBySurvivors(game, now);
    result.finished = true;
    result.endReason = 'survivors';
    result.winners = alivePlayers(game).map((player) => ({ id: player.id, name: player.name }));
  } else {
    startNextRound(game, { rng, now });
    result.nextRound = game.round;
    result.event = game.currentEvent;
  }

  game.lastVoteResult = result;
  touch(game, now);
  return result;
}

// ─────────────────────────── завершение / прерывание ───────────────────────────

export function abortGame(game, userId, { now = Date.now() } = {}) {
  requireHost(game, userId);
  if (game.status === 'finished') {
    throw new GameError('Игра уже завершена.', 'ALREADY_FINISHED');
  }
  game.status = 'finished';
  game.endReason = 'aborted';
  game.finishedAt = now;
  game.voting = null;
  game.winners = [];
  addFeed(game, 'finish', 'Игра прервана ведущим.', {}, now);
  touch(game, now);
  return game;
}

// ─────────────────────────── проекции для интерфейсов ───────────────────────────

/** Приватное состояние для конкретного игрока (для эфемерных сообщений бота). */
export function getPrivateState(game, userId) {
  const player = getPlayer(game, userId);
  const isHost = game.hostId === userId;
  if (!player) {
    return { inGame: false, isHost, status: game.status };
  }
  const cards = cardsArray(player, { includeHidden: true });
  const canReveal =
    game.status === 'reveal' && player.alive && !player.revealedThisRound && hasUnrevealedCards(player);
  const canVote = game.status === 'voting' && player.alive;
  const voting = game.voting;

  let candidates = [];
  if (canVote) {
    candidates = alivePlayers(game)
      .filter((item) => item.id !== userId)
      .filter((item) => !voting.candidates || voting.candidates.includes(item.id))
      .map((item) => ({ id: item.id, name: item.name, avatar: item.avatar }));
  }

  return {
    inGame: true,
    playerId: player.id,
    name: player.name,
    alive: player.alive,
    exiledRound: player.exiledRound,
    isHost,
    status: game.status,
    round: game.round,
    capacity: getCapacity(game),
    cards,
    canReveal,
    canVote,
    candidates,
    myVote: voting?.votes?.[userId] ?? null,
    isRevote: Boolean(voting?.isRevote),
  };
}

function publicPlayer(game, player) {
  return {
    id: player.id,
    name: player.name,
    avatar: player.avatar,
    isHost: game.hostId === player.id,
    alive: player.alive,
    exiledRound: player.exiledRound,
    revealedThisRound: Boolean(player.revealedThisRound),
    // Факт голосования публичен (кто уже сделал выбор), но сам выбор — нет.
    voted: Boolean(game.voting?.votes?.[player.id]),
    cardsDealt: Boolean(player.cards),
    revealedCount: player.cards ? cardsArray(player).length : 0,
    cards: cardsArray(player),
  };
}

/**
 * Публичное состояние игры для сайта-зеркала.
 * Скрытые карты и тайные голоса сюда не попадают.
 */
export function getPublicState(game) {
  const alive = alivePlayers(game);
  const voting = game.voting
    ? {
        round: game.voting.round,
        isRevote: game.voting.isRevote,
        candidates: game.voting.candidates ? [...game.voting.candidates] : null,
        votedCount: alive.filter((player) => game.voting.votes[player.id]).length,
        totalVoters: alive.length,
      }
    : null;

  return {
    id: game.id,
    source: game.source ?? (game.guildId ? 'discord' : 'web'),
    guildId: game.guildId,
    guildName: game.guildName,
    channelId: game.channelId,
    channelName: game.channelName,
    hostId: game.hostId,
    status: game.status,
    endReason: game.endReason,
    round: game.round,
    capacity: getCapacity(game),
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    playerCount: game.players.length,
    aliveCount: alive.length,
    createdAt: game.createdAt,
    startedAt: game.startedAt,
    finishedAt: game.finishedAt,
    updatedAt: game.updatedAt,
    version: game.version,
    catastrophe: game.catastrophe
      ? { title: game.catastrophe.title, description: game.catastrophe.description }
      : null,
    bunker: game.bunker
      ? { supplies: game.bunker.supplies, features: [...game.bunker.features] }
      : null,
    currentEvent: game.currentEvent,
    players: game.players.map((player) => publicPlayer(game, player)),
    voting,
    lastVoteResult: game.lastVoteResult,
    winners: game.winners
      .map((id) => getPlayer(game, id))
      .filter(Boolean)
      .map((player) => ({ id: player.id, name: player.name, avatar: player.avatar })),
    feed: game.feed.map((entry) => ({ ...entry })),
  };
}
