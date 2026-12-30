// Обработчики взаимодействий Discord: слэш-команда, кнопки и выпадающие списки.

import { MessageFlags } from 'discord.js';
import * as core from '../game/core.js';
import { GameError } from '../game/core.js';
import { config } from '../config.js';
import * as views from './views.js';
import { IDS } from './views.js';
import { handleDurakCommand } from '../durak/bot.js';

const EPHEMERAL = MessageFlags.Ephemeral;

function memberDisplayName(interaction) {
  const member = interaction.member;
  return (
    member?.displayName ||
    member?.nick ||
    interaction.user.globalName ||
    interaction.user.username ||
    'Игрок'
  );
}

function avatarOf(user) {
  try {
    return user.displayAvatarURL({ extension: 'png', size: 128 });
  } catch {
    return null;
  }
}

async function replyEphemeral(interaction, data) {
  const payload = typeof data === 'string' ? { content: data } : { ...data };
  if (interaction.deferred || interaction.replied) {
    return interaction.followUp({ ...payload, flags: EPHEMERAL });
  }
  return interaction.reply({ ...payload, flags: EPHEMERAL });
}

async function refreshMain(store, gameId) {
  const session = store.get(gameId);
  if (!session?.message) return;
  try {
    await session.message.edit(views.buildMainView(session.game));
  } catch (error) {
    console.error(`[bot] Не удалось обновить сообщение игры ${gameId}:`, error.message);
  }
}

async function sendToChannel(interaction, payload) {
  try {
    return await interaction.channel.send(payload);
  } catch (error) {
    console.error('[bot] Не удалось отправить сообщение в канал:', error.message);
    return null;
  }
}

async function handleError(interaction, error) {
  if (error instanceof GameError) {
    try {
      await replyEphemeral(interaction, `⚠️ ${error.message}`);
    } catch (replyError) {
      console.error('[bot] Не удалось отправить ошибку игроку:', replyError.message);
    }
    return;
  }
  console.error('[bot] Ошибка обработки взаимодействия:', error);
  try {
    await replyEphemeral(interaction, '💥 Что-то пошло не так. Попробуйте ещё раз.');
  } catch {
    // взаимодействие могло уже истечь — игнорируем
  }
}

// ─────────────────────────── слэш-команда ───────────────────────────

async function handleCommand(interaction, store) {
  if (!interaction.inGuild()) {
    await replyEphemeral(interaction, '⚠️ Игра работает только на сервере.');
    return;
  }
  const existing = store.getActiveByChannel(interaction.channelId);
  if (existing) {
    const link = existing.message?.url ? `\n${existing.message.url}` : '';
    await replyEphemeral(interaction, `⚠️ В этом канале уже идёт игра.${link}`);
    return;
  }

  const game = core.createGame({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    guildName: interaction.guild?.name ?? '',
    channelName: interaction.channel?.name ?? '',
    host: {
      id: interaction.user.id,
      name: memberDisplayName(interaction),
      avatar: avatarOf(interaction.user),
    },
  });

  await interaction.reply(views.buildMainView(game));
  const message = await interaction.fetchReply();
  store.add({ game, channelId: interaction.channelId, channel: interaction.channel ?? null, message });
}

// ─────────────────────────── кнопки ───────────────────────────

async function handleButton(interaction, store) {
  const [prefix, action, gameId] = interaction.customId.split(':');
  if (prefix !== 'bk') return;

  // Кнопки, не требующие активной игры
  if (action === 'rules') {
    await replyEphemeral(interaction, { embeds: [views.buildRulesEmbed()] });
    return;
  }
  if (action === 'cancel') {
    await interaction.update({ content: 'Отменено.', embeds: [], components: [] });
    return;
  }
  if (action === 'noop') {
    await replyEphemeral(interaction, 'Эта кнопка неактивна.');
    return;
  }

  const session = store.get(gameId);
  if (!session) {
    await replyEphemeral(interaction, '⚠️ Эта игра уже неактивна. Создайте новую командой `/бункер`.');
    return;
  }
  const game = session.game;

  switch (action) {
    case 'join': {
      core.joinGame(game, {
        id: interaction.user.id,
        name: memberDisplayName(interaction),
        avatar: avatarOf(interaction.user),
      });
      store.touch(gameId);
      await replyEphemeral(interaction, '✅ Вы вошли в лобби. Ждём остальных!');
      await refreshMain(store, gameId);
      return;
    }

    case 'leave': {
      const result = core.leaveGame(game, interaction.user.id);
      store.touch(gameId);
      if (result.closed) {
        await replyEphemeral(interaction, '🚪 Вы вышли. Лобби закрыто.');
      } else if (result.newHostId) {
        await replyEphemeral(interaction, `🚪 Вы вышли из лобби. Новый ведущий — <@${result.newHostId}>.`);
      } else {
        await replyEphemeral(interaction, '🚪 Вы вышли из лобби.');
      }
      await refreshMain(store, gameId);
      return;
    }

    case 'cap-':
    case 'cap+': {
      const delta = action === 'cap+' ? 1 : -1;
      const next = core.adjustCapacity(game, interaction.user.id, delta);
      store.touch(gameId);
      const count = game.players.length;
      await replyEphemeral(interaction, `⚙️ Мест в бункере: **${next}** (игроков: ${count}).`);
      await refreshMain(store, gameId);
      return;
    }

    case 'start': {
      core.startGame(game, interaction.user.id);
      store.touch(gameId);
      await replyEphemeral(interaction, '▶️ Игра началась! Ваши карты — по кнопке «🃏 Моя карта».');
      await refreshMain(store, gameId);
      const ids = game.players.map((player) => player.id);
      await sendToChannel(interaction, {
        content: [
          `🎲 Игра началась! ${ids.map((id) => `<@${id}>`).join(' ')}`,
          'Нажмите **«🃏 Моя карта»** в сообщении выше, чтобы увидеть свои карты. Их видите только вы.',
        ].join('\n'),
        allowedMentions: { users: ids },
      });
      return;
    }

    case 'sheet': {
      const sheet = views.buildSheetEmbed(game, interaction.user.id);
      if (!sheet) {
        const site = config.publicUrl ? ` Следить за игрой можно на сайте: ${config.publicUrl}` : '';
        await replyEphemeral(interaction, `🃏 Вы не участвуете в этой игре.${site}`);
        return;
      }
      const components = [];
      if (sheet.priv.canReveal) {
        const row = views.buildRevealSelectRow(game, sheet.priv);
        if (row) components.push(row);
      }
      if (sheet.priv.canVote) {
        const row = views.buildVoteSelectRow(game, sheet.priv);
        if (row) components.push(row);
      }
      await replyEphemeral(interaction, { embeds: [sheet.embed], components });
      return;
    }

    case 'reveal': {
      const priv = core.getPrivateState(game, interaction.user.id);
      if (!priv.inGame) {
        await replyEphemeral(interaction, '🃏 Вы не участвуете в этой игре.');
        return;
      }
      if (!priv.alive) {
        await replyEphemeral(interaction, '💀 Вы изгнаны и не можете раскрывать карты.');
        return;
      }
      if (game.status !== 'reveal') {
        await replyEphemeral(
          interaction,
          game.status === 'voting'
            ? '🗳️ Сейчас идёт голосование — раскрывать карты уже нельзя.'
            : 'Сейчас нельзя раскрывать карты.',
        );
        return;
      }
      if (!priv.canReveal) {
        await replyEphemeral(interaction, '✅ Вы уже раскрыли карту в этом раунде. Дождитесь голосования.');
        return;
      }
      const row = views.buildRevealSelectRow(game, priv);
      if (!row) {
        await replyEphemeral(interaction, 'У вас не осталось скрытых карт.');
        return;
      }
      await replyEphemeral(interaction, {
        content: '🔓 Выберите карту, которую хотите раскрыть. Она останется открытой навсегда, и её увидят все.',
        components: [row],
      });
      return;
    }

    case 'vote': {
      const priv = core.getPrivateState(game, interaction.user.id);
      if (!priv.inGame) {
        await replyEphemeral(interaction, '🃏 Вы не участвуете в этой игре.');
        return;
      }
      if (!priv.alive) {
        await replyEphemeral(interaction, '💀 Изгнанные игроки не голосуют.');
        return;
      }
      if (game.status !== 'voting') {
        await replyEphemeral(interaction, 'Сейчас нет голосования.');
        return;
      }
      const row = views.buildVoteSelectRow(game, priv);
      if (!row) {
        await replyEphemeral(interaction, 'Нет доступных кандидатов для голосования.');
        return;
      }
      let content;
      if (priv.myVote) {
        const target = game.players.find((player) => player.id === priv.myVote);
        content = `🗳️ Ваш голос: **${target?.name ?? 'игрок'}**. Можно изменить до конца голосования.`;
      } else if (priv.isRevote) {
        content = '⚖️ Переголосование! Выберите, кого изгнать, из кандидатов. Ваш голос тайный.';
      } else {
        content = '🗳️ Выберите, кого изгнать из бункера. Ваш голос будет тайным до конца голосования.';
      }
      await replyEphemeral(interaction, { content, components: [row], allowedMentions: { parse: [] } });
      return;
    }

    case 'advance': {
      core.advanceToVoting(game, interaction.user.id);
      store.touch(gameId);
      await replyEphemeral(interaction, '🗳️ Голосование началось!');
      await refreshMain(store, gameId);
      await sendToChannel(
        interaction,
        '🗳️ Ведущий запустил голосование. Нажмите **«Голосовать»** в сообщении игры, чтобы сделать выбор.',
      );
      return;
    }

    case 'resolve': {
      if (game.hostId !== interaction.user.id) {
        await replyEphemeral(interaction, '⚠️ Завершить голосование может только ведущий.');
        return;
      }
      const result = core.resolveVoting(game);
      store.touch(gameId);
      await replyEphemeral(interaction, '🗳️ Голосование завершено, подводим итоги…');
      await sendToChannel(interaction, { embeds: views.buildVoteResultEmbeds(game, result) });
      await refreshMain(store, gameId);
      return;
    }

    case 'abort': {
      if (game.hostId !== interaction.user.id) {
        await replyEphemeral(interaction, '⚠️ Прервать игру может только ведущий.');
        return;
      }
      if (game.status === 'finished') {
        await replyEphemeral(interaction, 'Игра уже завершена.');
        return;
      }
      await replyEphemeral(interaction, {
        content: '🛑 Точно прервать игру для всех участников?',
        components: [views.buildAbortConfirmRow(gameId)],
      });
      return;
    }

    case 'abort-yes': {
      core.abortGame(game, interaction.user.id);
      store.touch(gameId);
      await interaction.update({ content: '🛑 Игра прервана.', embeds: [], components: [] });
      await refreshMain(store, gameId);
      await sendToChannel(interaction, '🛑 Игра прервана ведущим. Новое лобби — командой `/бункер`.');
      return;
    }

    default:
      await replyEphemeral(interaction, 'Неизвестное действие.');
  }
}

// ─────────────────────────── выпадающие списки ───────────────────────────

async function handleSelect(interaction, store) {
  const [prefix, action, gameId] = interaction.customId.split(':');
  if (prefix !== 'bk') return;

  const session = store.get(gameId);
  if (!session) {
    await interaction.update({ content: '⚠️ Эта игра уже неактивна.', embeds: [], components: [] });
    return;
  }
  const game = session.game;

  if (action === 'sel-reveal') {
    const cardKey = interaction.values[0];
    let result;
    try {
      result = core.revealCard(game, interaction.user.id, cardKey);
    } catch (error) {
      if (error instanceof GameError) {
        await interaction.update({ content: `⚠️ ${error.message}`, embeds: [], components: [] });
        return;
      }
      throw error;
    }
    store.touch(gameId);
    await interaction.update({
      content: `✅ Вы раскрыли карту **${result.card.emoji} ${result.card.label}**: ${result.card.value}.`,
      embeds: [],
      components: [],
    });
    await sendToChannel(interaction, { embeds: [views.buildRevealAnnouncement(game, result)] });
    if (result.autoVoting) {
      await sendToChannel(
        interaction,
        '✅ Все раскрыли карты — начинается голосование! Нажмите **«🗳️ Голосовать»** в сообщении игры.',
      );
    }
    await refreshMain(store, gameId);
    return;
  }

  if (action === 'sel-vote') {
    const targetId = interaction.values[0];
    let outcome;
    try {
      outcome = core.vote(game, interaction.user.id, targetId);
    } catch (error) {
      if (error instanceof GameError) {
        await interaction.update({ content: `⚠️ ${error.message}`, embeds: [], components: [] });
        return;
      }
      throw error;
    }
    store.touch(gameId);

    if (outcome.result) {
      await interaction.update({
        content: '✅ Ваш голос учтён. Голосование завершено!',
        embeds: [],
        components: [],
      });
      await sendToChannel(interaction, { embeds: views.buildVoteResultEmbeds(game, outcome.result) });
      await refreshMain(store, gameId);
      return;
    }

    const priv = core.getPrivateState(game, interaction.user.id);
    const target = game.players.find((player) => player.id === targetId);
    const row = views.buildVoteSelectRow(game, priv);
    await interaction.update({
      content: `🗳️ Ваш голос: **${target?.name ?? 'игрок'}**. Проголосовало ${outcome.votedCount} из ${outcome.totalVoters}. Голос можно изменить до конца голосования.`,
      embeds: [],
      components: row ? [row] : [],
    });
    await refreshMain(store, gameId);
    return;
  }

  await interaction.reply({ content: 'Неизвестное действие.', flags: EPHEMERAL });
}

// ─────────────────────────── точка входа ───────────────────────────

export async function handleInteraction(interaction, store, durakStore = null) {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'бункер') await handleCommand(interaction, store);
      else if (interaction.commandName === 'дурак') await handleDurakCommand(interaction, durakStore);
      return;
    }
    if (interaction.isButton()) {
      await handleButton(interaction, store);
      return;
    }
    if (interaction.isStringSelectMenu()) {
      await handleSelect(interaction, store);
    }
  } catch (error) {
    await handleError(interaction, error);
  }
}
