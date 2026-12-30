// Интеграционный тест обработчиков бота: полный сценарий партии через «фальшивые» взаимодействия Discord.

import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from './store.js';
import { handleInteraction } from './handlers.js';
import * as core from '../game/core.js';

const EPHEMERAL = 64;

const guild = { id: 'g1', name: 'Тестовый сервер' };

function makeChannel() {
  return {
    id: 'c1',
    name: 'бункер',
    sent: [],
    async send(payload) {
      this.sent.push(payload);
      return { id: `sent-${this.sent.length}` };
    },
  };
}

class FakeMessage {
  constructor(payload) {
    this.payload = payload;
    this.edits = [];
    this.url = 'https://discord.com/channels/g1/c1/m1';
  }
  async edit(payload) {
    this.edits.push(payload);
    this.payload = payload;
    return this;
  }
}

const USERS = {
  u1: { id: 'u1', username: 'anya', globalName: 'Аня', displayName: 'Аня' },
  u2: { id: 'u2', username: 'boris', globalName: 'Борис', displayName: 'Борис' },
  u3: { id: 'u3', username: 'vera', globalName: 'Вера', displayName: 'Вера' },
  u4: { id: 'u4', username: 'gosha', globalName: 'Гоша', displayName: 'Гоша' },
  u9: { id: 'u9', username: 'petya', globalName: 'Петя', displayName: 'Петя' },
};

function makeInteraction(userId, channel, extra = {}) {
  const user = USERS[userId];
  const it = {
    kind: 'button',
    user: {
      id: user.id,
      username: user.username,
      globalName: user.globalName,
      displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
    },
    member: { displayName: user.displayName },
    guild,
    guildId: guild.id,
    channel,
    channelId: channel.id,
    replied: false,
    deferred: false,
    followUps: [],
    async reply(payload) {
      it.replied = true;
      it.replyPayload = payload;
      if (!it.message) it.message = new FakeMessage(payload);
      return it;
    },
    async fetchReply() {
      if (!it.message) it.message = new FakeMessage(it.replyPayload);
      return it.message;
    },
    async followUp(payload) {
      it.followUps.push(payload);
      return payload;
    },
    async update(payload) {
      it.updated = payload;
      return it;
    },
    isChatInputCommand: () => it.kind === 'command',
    isButton: () => it.kind === 'button',
    isStringSelectMenu: () => it.kind === 'select',
    inGuild: () => true,
    ...extra,
  };
  return it;
}

const contentOf = (payload) => (typeof payload === 'string' ? payload : String(payload.content ?? ''));
const embedsOf = (payload) => (typeof payload === 'string' ? [] : (payload.embeds ?? []));

test('полный сценарий партии через взаимодействия Discord', async () => {
  const store = new SessionStore();
  const channel = makeChannel();
  const send = async (it) => {
    await handleInteraction(it, store);
    return it;
  };
  const btn = (userId, customId) => makeInteraction(userId, channel, { customId });
  const select = (userId, customId, value) =>
    makeInteraction(userId, channel, { kind: 'select', customId, values: [value] });

  // ── создание лобби ──
  const hostCmd = await send(
    makeInteraction('u1', channel, { kind: 'command', commandName: 'бункер' }),
  );
  assert.match(hostCmd.replyPayload.embeds[0].data.title, /Лобби/);
  assert.equal(store.sessions.size, 1);

  const game = [...store.sessions.values()][0].game;
  const gameId = game.id;
  const mainMessage = store.get(gameId).message;
  assert.ok(mainMessage);

  const dupCmd = await send(
    makeInteraction('u2', channel, { kind: 'command', commandName: 'бункер' }),
  );
  assert.match(dupCmd.replyPayload.content, /уже идёт игра/);
  assert.equal(store.sessions.size, 1);

  // ── вход игроков ──
  for (const id of ['u2', 'u3', 'u4']) {
    const join = await send(btn(id, `bk:join:${gameId}`));
    assert.equal(join.replyPayload.flags, EPHEMERAL);
  }
  assert.equal(game.players.length, 4);
  assert.equal(mainMessage.edits.length, 3);
  assert.match(mainMessage.edits[2].embeds[0].data.fields[0].value, /<@u4>/);

  // ── вместимость меняет только ведущий ──
  const capByGuest = await send(btn('u2', `bk:cap+:${gameId}`));
  assert.match(capByGuest.replyPayload.content, /⚠️/);
  assert.equal(core.getCapacity(game), 2);
  const capUp = await send(btn('u1', `bk:cap+:${gameId}`));
  assert.match(capUp.replyPayload.content, /\*\*3\*\*/);
  assert.equal(core.getCapacity(game), 3);
  const capDown = await send(btn('u1', `bk:cap-:${gameId}`));
  assert.match(capDown.replyPayload.content, /\*\*2\*\*/);
  assert.equal(core.getCapacity(game), 2);

  // ── старт ──
  await send(btn('u1', `bk:start:${gameId}`));
  assert.equal(game.status, 'reveal');
  assert.ok(channel.sent.some((p) => contentOf(p).includes('Игра началась')));
  assert.match(mainMessage.edits.at(-1).embeds[0].data.title, /Раскрытие карт/);

  // ── личная карта ──
  const sheet = await send(btn('u2', `bk:sheet:${gameId}`));
  assert.equal(sheet.replyPayload.flags, EPHEMERAL);
  assert.equal(sheet.replyPayload.embeds[0].data.fields.length, 6);
  assert.ok(sheet.replyPayload.components.length >= 1, 'в фазе раскрытия должно быть меню выбора карты');
  const strangerSheet = await send(btn('u9', `bk:sheet:${gameId}`));
  assert.match(strangerSheet.replyPayload.content, /не участвуете/);

  // ── раскрытие карт всеми игроками ──
  for (const id of ['u1', 'u2', 'u3', 'u4']) {
    const open = await send(btn(id, `bk:reveal:${gameId}`));
    const selectId = open.replyPayload.components[0].toJSON().components[0].custom_id;
    const player = game.players.find((p) => p.id === id);
    const cardKey = Object.keys(player.cards).find((k) => !player.cards[k].revealed);
    const chosen = await send(select(id, selectId, cardKey));
    assert.match(chosen.updated.content, /Вы раскрыли карту/);
    assert.equal(chosen.updated.components.length, 0);
  }
  assert.equal(game.status, 'voting');
  assert.ok(channel.sent.some((p) => contentOf(p).includes('Все раскрыли карты')));
  assert.equal(
    channel.sent.filter((p) => embedsOf(p).length > 0).length,
    4,
    'должно быть 4 публичных анонса раскрытых карт',
  );

  // ── завершить голосование может только ведущий и только при наличии голосов ──
  const resolveByGuest = await send(btn('u2', `bk:resolve:${gameId}`));
  assert.match(resolveByGuest.replyPayload.content, /только ведущий/);
  assert.equal(game.status, 'voting');
  const resolveEmpty = await send(btn('u1', `bk:resolve:${gameId}`));
  assert.match(resolveEmpty.replyPayload.content, /⚠️/);
  assert.match(resolveEmpty.replyPayload.content, /никто не проголосовал/i);
  assert.equal(game.status, 'voting');

  // ── голосование: 3 голоса, затем решающий 4-й запускает итоги ──
  const voteSelectId = (await send(btn('u1', `bk:vote:${gameId}`))).replyPayload.components[0]
    .toJSON().components[0].custom_id;
  for (const [voter, target] of [
    ['u1', 'u4'],
    ['u2', 'u4'],
    ['u3', 'u4'],
  ]) {
    const openVote = await send(btn(voter, `bk:vote:${gameId}`));
    const selectId = openVote.replyPayload.components[0].toJSON().components[0].custom_id;
    const cast = await send(select(voter, selectId, target));
    assert.match(cast.updated.content, /Ваш голос/);
  }
  assert.equal(game.status, 'voting');
  const openLast = await send(btn('u4', `bk:vote:${gameId}`));
  const lastSelectId = openLast.replyPayload.components[0].toJSON().components[0].custom_id;
  const lastCast = await send(select('u4', lastSelectId, 'u1'));
  assert.match(lastCast.updated.content, /Голосование завершено/);
  assert.equal(game.status, 'reveal');
  assert.equal(game.round, 2);
  assert.equal(game.players.find((p) => p.id === 'u4').alive, false);
  const resultMsg = channel.sent.filter((p) => embedsOf(p).length > 0).at(-1);
  assert.equal(resultMsg.embeds.length, 2, 'итоги голосования + карты изгнанного');

  // ── второй раунд: голос можно изменить до конца голосования ──
  for (const id of ['u1', 'u2', 'u3']) {
    const open = await send(btn(id, `bk:reveal:${gameId}`));
    const selectId = open.replyPayload.components[0].toJSON().components[0].custom_id;
    const player = game.players.find((p) => p.id === id);
    const cardKey = Object.keys(player.cards).find((k) => !player.cards[k].revealed);
    await send(select(id, selectId, cardKey));
  }
  assert.equal(game.status, 'voting');
  const voteAgain = await send(btn('u1', `bk:vote:${gameId}`));
  assert.match(voteAgain.replyPayload.content, /Ваш голос/);
  const change = await send(select('u1', voteSelectId, 'u3'));
  assert.match(change.updated.content, /Вера/);
  assert.equal(game.voting.votes.u1, 'u3');

  // ── прерывание: подтверждение, отмена, запрет гостю, согласие ──
  const abortAsk = await send(btn('u1', `bk:abort:${gameId}`));
  const confirmJson = abortAsk.replyPayload.components[0].toJSON();
  const abortYesId = confirmJson.components[0].custom_id;
  const cancelId = confirmJson.components[1].custom_id;
  assert.equal(abortYesId, `bk:abort-yes:${gameId}`);
  const abortGuest = await send(btn('u2', `bk:abort:${gameId}`));
  assert.match(abortGuest.replyPayload.content, /только ведущий/);
  const cancel = await send(btn('u1', cancelId));
  assert.match(cancel.updated.content, /Отменено/);
  assert.equal(game.status, 'voting');
  const abortYes = await send(btn('u1', abortYesId));
  assert.equal(game.status, 'finished');
  assert.equal(game.endReason, 'aborted');
  assert.match(abortYes.updated.content, /прервана/);
  assert.equal(store.getActiveByChannel(channel.id), null);

  // ── правила, noop, личная карта после прерывания ──
  const rules = await send(btn('u3', `bk:rules:${gameId}`));
  assert.match(rules.replyPayload.embeds[0].data.title, /Правила/);
  const noop = await send(btn('u3', `bk:noop:${gameId}`));
  assert.match(noop.replyPayload.content, /неактивна/);
  const sheetAfterAbort = await send(btn('u2', `bk:sheet:${gameId}`));
  assert.equal(sheetAfterAbort.replyPayload.embeds[0].data.fields.length, 6);

  // ── новая игра в том же канале; передача роли ведущего и закрытие пустого лобби ──
  const newCmd = await send(
    makeInteraction('u2', channel, { kind: 'command', commandName: 'бункер' }),
  );
  assert.match(newCmd.replyPayload.embeds[0].data.title, /Лобби/);
  assert.equal(store.sessions.size, 2);
  const game2 = [...store.sessions.values()].find((s) => s.game.id !== gameId).game;
  await send(btn('u1', `bk:join:${game2.id}`));
  await send(btn('u3', `bk:join:${game2.id}`));
  const hostLeave = await send(btn('u2', `bk:leave:${game2.id}`));
  assert.match(hostLeave.replyPayload.content, /Новый ведущий/);
  assert.equal(game2.hostId, 'u1');
  const leave1 = await send(btn('u1', `bk:leave:${game2.id}`));
  assert.match(leave1.replyPayload.content, /Новый ведущий — <@u3>/);
  assert.equal(game2.hostId, 'u3');
  await send(btn('u3', `bk:leave:${game2.id}`));
  assert.equal(game2.status, 'finished');
  assert.equal(game2.endReason, 'empty');
  assert.equal(store.getActiveByChannel(channel.id), null);

  // ── устаревшая кнопка старой игры ──
  store.finishedTtlMs = 0;
  store.list(); // prune удалит завершённые
  const stale = await send(btn('u1', `bk:join:${gameId}`));
  assert.match(stale.replyPayload.content, /уже неактивна/);
});
