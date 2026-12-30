// Представления Discord: эмбеды, кнопки и выпадающие списки.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import {
  CARD_CATEGORIES,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PHASE_TITLES,
  RULES_TEXT,
} from '../game/content.js';
import { alivePlayers, getCapacity, getPrivateState } from '../game/core.js';
import { config } from '../config.js';

const COLORS = {
  lobby: 0xf1c40f,
  reveal: 0xe67e22,
  voting: 0xe74c3c,
  finished: 0x2ecc71,
  neutral: 0x95a5a6,
};

const CATEGORY_COLORS = {
  profession: 0xf39c12,
  health: 0xe74c3c,
  hobby: 0x3498db,
  phobia: 0x9b59b6,
  baggage: 0x1abc9c,
  secret: 0x7f8c8d,
};

export const IDS = {
  join: (gameId) => `bk:join:${gameId}`,
  leave: (gameId) => `bk:leave:${gameId}`,
  rules: (gameId) => `bk:rules:${gameId}`,
  capMinus: (gameId) => `bk:cap-:${gameId}`,
  capPlus: (gameId) => `bk:cap+:${gameId}`,
  start: (gameId) => `bk:start:${gameId}`,
  sheet: (gameId) => `bk:sheet:${gameId}`,
  reveal: (gameId) => `bk:reveal:${gameId}`,
  vote: (gameId) => `bk:vote:${gameId}`,
  advance: (gameId) => `bk:advance:${gameId}`,
  resolve: (gameId) => `bk:resolve:${gameId}`,
  abort: (gameId) => `bk:abort:${gameId}`,
  abortYes: (gameId) => `bk:abort-yes:${gameId}`,
  cancel: 'bk:cancel',
  selectReveal: (gameId) => `bk:sel-reveal:${gameId}`,
  selectVote: (gameId) => `bk:sel-vote:${gameId}`,
};

const mention = (id) => `<@${id}>`;
const truncate = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

function plural(count, forms) {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

function footer(game, extra = '') {
  const host = game.players.find((player) => player.id === game.hostId);
  const parts = [`Ведущий: ${host?.name ?? '—'}`];
  if (extra) parts.push(extra);
  if (config.publicUrl) parts.push(`🌐 ${config.publicUrl}`);
  return { text: parts.join(' · ') };
}

function linkButton() {
  if (!config.publicUrl) return null;
  return new ButtonBuilder()
    .setLabel('Смотреть на сайте')
    .setEmoji('🌐')
    .setStyle(ButtonStyle.Link)
    .setURL(config.publicUrl);
}

// ─────────────────────────── правила ───────────────────────────

export function buildRulesEmbed() {
  return new EmbedBuilder()
    .setTitle('📖 Правила «Бункера»')
    .setColor(COLORS.lobby)
    .setDescription(RULES_TEXT)
    .setFooter({ text: 'Карты видны только владельцу · Голоса тайные до конца голосования' });
}

// ─────────────────────────── лобби ───────────────────────────

function buildLobbyView(game) {
  const capacity = getCapacity(game);
  const count = game.players.length;
  const maxCapacity = Math.max(1, count - 1);

  const embed = new EmbedBuilder()
    .setTitle('☢️ БУНКЕР · Лобби')
    .setColor(COLORS.lobby)
    .setDescription(
      [
        'Случилась катастрофа — но мест в бункере хватит не всем.',
        '',
        'Нажмите **«Войти»**, чтобы участвовать. Когда все будут готовы, ведущий начнёт игру.',
      ].join('\n'),
    )
    .addFields(
      {
        name: `👥 Игроки (${count}/${MAX_PLAYERS})`,
        value:
          count > 0
            ? game.players
                .map((player, index) => `${index + 1}. ${mention(player.id)}${player.id === game.hostId ? ' 👑' : ''}`)
                .join('\n')
            : '—',
      },
      {
        name: '⚙️ Настройки',
        value: [
          `**Мест в бункере:** ${capacity}`,
          'Ведущий может изменить число мест кнопками ➖ / ➕.',
          `Для старта нужно минимум ${MIN_PLAYERS} ${plural(MIN_PLAYERS, ['игрок', 'игрока', 'игроков'])}.`,
        ].join('\n'),
      },
    )
    .setFooter(footer(game, 'Игра «Бункер»'));

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(IDS.join(game.id))
      .setLabel('Войти')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(IDS.leave(game.id))
      .setLabel('Выйти')
      .setEmoji('🚪')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(IDS.rules(game.id))
      .setLabel('Правила')
      .setEmoji('📖')
      .setStyle(ButtonStyle.Secondary),
  );

  const row2Buttons = [
    new ButtonBuilder()
      .setCustomId(IDS.capMinus(game.id))
      .setLabel('Место')
      .setEmoji('➖')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(capacity <= 1),
    new ButtonBuilder()
      .setCustomId(IDS.capPlus(game.id))
      .setLabel('Место')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(count < 2 || capacity >= maxCapacity),
    new ButtonBuilder()
      .setCustomId(IDS.start(game.id))
      .setLabel('Начать игру')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Primary),
  ];
  const link = linkButton();
  if (link) row2Buttons.push(link);
  const row2 = new ActionRowBuilder().addComponents(...row2Buttons);

  return { embeds: [embed], components: [row1, row2] };
}

// ─────────────────────────── активная игра ───────────────────────────

function buildActiveView(game) {
  const alive = alivePlayers(game);
  const exiled = game.players.filter((player) => !player.alive);
  const capacity = getCapacity(game);
  const isReveal = game.status === 'reveal';
  const isVoting = game.status === 'voting';
  const voting = game.voting;

  const embed = new EmbedBuilder()
    .setTitle(`☢️ БУНКЕР · Раунд ${game.round} · ${PHASE_TITLES[game.status]}`)
    .setColor(isVoting ? COLORS.voting : COLORS.reveal)
    .setDescription(
      isReveal
        ? 'Каждый выживший раскрывает по одной карте. Нажмите **«Раскрыть карту»** — её увидят все.'
        : 'Идёт голосование. Нажмите **«Голосовать»**, чтобы выбрать, кого изгнать. Голос можно менять до конца голосования.',
    )
    .addFields(
      {
        name: '☄️ Катастрофа',
        value: `**${game.catastrophe.title}**\n${game.catastrophe.description}`,
      },
      {
        name: '🏠 Бункер',
        value: [
          `**Мест:** ${capacity}`,
          `**Запасы:** ${game.bunker.supplies}`,
          `**Оснащение:** ${game.bunker.features.join(' · ')}`,
        ].join('\n'),
      },
    );

  if (game.currentEvent) {
    embed.addFields({ name: '📰 Событие раунда', value: game.currentEvent });
  }

  const aliveLines = alive.map((player) => {
    const revealed = player.cards
      ? CARD_CATEGORIES.filter((category) => player.cards[category.key].revealed).length
      : 0;
    const mark = isReveal
      ? player.revealedThisRound
        ? '✅'
        : '⏳'
      : voting?.votes[player.id]
        ? '🗳️'
        : '⏳';
    return `${mark} ${mention(player.id)} — раскрыто ${revealed}/6`;
  });
  embed.addFields({ name: `👥 В бункере (${alive.length})`, value: aliveLines.join('\n') || '—' });

  if (exiled.length > 0) {
    embed.addFields({
      name: `💀 Изгнаны (${exiled.length})`,
      value: exiled
        .map((player) => `${player.name} — раунд ${player.exiledRound}`)
        .join('\n'),
    });
  }

  if (isVoting && voting) {
    const votedCount = alive.filter((player) => voting.votes[player.id]).length;
    const lines = [];
    if (voting.isRevote && voting.candidates) {
      lines.push(`**Переголосование!** Кандидаты: ${voting.candidates.map(mention).join(', ')}`);
    }
    lines.push(`Проголосовало: **${votedCount} из ${alive.length}**`);
    if (votedCount === 0) lines.push('Ждём первый голос…');
    embed.addFields({ name: '🗳️ Голосование', value: lines.join('\n') });
  }

  embed.setFooter(footer(game));

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(IDS.sheet(game.id))
      .setLabel('Моя карта')
      .setEmoji('🃏')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(IDS.reveal(game.id))
      .setLabel('Раскрыть карту')
      .setEmoji('🔓')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!isReveal),
    new ButtonBuilder()
      .setCustomId(IDS.vote(game.id))
      .setLabel('Голосовать')
      .setEmoji('🗳️')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!isVoting),
    new ButtonBuilder()
      .setCustomId(IDS.rules(game.id))
      .setLabel('Правила')
      .setEmoji('📖')
      .setStyle(ButtonStyle.Secondary),
  );

  const row2Buttons = [
    new ButtonBuilder()
      .setCustomId(isVoting ? IDS.resolve(game.id) : IDS.advance(game.id))
      .setLabel(isVoting ? 'Завершить голосование' : 'К голосованию')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(IDS.abort(game.id))
      .setLabel('Прервать игру')
      .setEmoji('🛑')
      .setStyle(ButtonStyle.Danger),
  ];
  const link = linkButton();
  if (link) row2Buttons.push(link);
  const row2 = new ActionRowBuilder().addComponents(...row2Buttons);

  return { embeds: [embed], components: [row1, row2] };
}

// ─────────────────────────── завершённая игра ───────────────────────────

function buildFinishedView(game) {
  const link = linkButton();

  if (game.endReason === 'empty') {
    const embed = new EmbedBuilder()
      .setTitle('☢️ БУНКЕР · Лобби закрыто')
      .setColor(COLORS.neutral)
      .setDescription('Все игроки вышли — лобби закрыто. Создайте новое командой `/бункер`.');
    return { embeds: [embed], components: [] };
  }

  const exiled = game.players.filter((player) => !player.alive);

  if (game.endReason === 'aborted') {
    const survivors = alivePlayers(game);
    const embed = new EmbedBuilder()
      .setTitle('☢️ БУНКЕР · Игра прервана')
      .setColor(COLORS.neutral)
      .setDescription('Ведущий прервал игру. Создайте новое лобби командой `/бункер`.')
      .setFooter(footer(game, `Раунд ${game.round}`));
    if (game.catastrophe) {
      embed.addFields(
        { name: '☄️ Катастрофа', value: `**${game.catastrophe.title}**\n${game.catastrophe.description}` },
        {
          name: `👥 Оставались в бункере (${survivors.length})`,
          value: survivors.map((player) => mention(player.id)).join(', ') || '—',
        },
      );
      if (exiled.length > 0) {
        embed.addFields({
          name: `💀 Изгнаны (${exiled.length})`,
          value: exiled.map((player) => `${player.name} — раунд ${player.exiledRound}`).join('\n'),
        });
      }
    }
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(IDS.sheet(game.id))
        .setLabel('Моя карта')
        .setEmoji('🃏')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(IDS.rules(game.id))
        .setLabel('Правила')
        .setEmoji('📖')
        .setStyle(ButtonStyle.Secondary),
    );
    if (link) row.addComponents(link);
    return { embeds: [embed], components: [row] };
  }

  // Победа выживших
  const winners = game.players.filter((player) => game.winners.includes(player.id));
  const embed = new EmbedBuilder()
    .setTitle('☢️ БУНКЕР · Победа! 🎉')
    .setColor(COLORS.finished)
    .setDescription(
      [
        `В бункере остались: ${winners.map((player) => mention(player.id)).join(', ')}.`,
        `Они пережили катастрофу «${game.catastrophe.title}»!`,
      ].join('\n'),
    )
    .addFields(
      {
        name: `🏆 Выжившие (${winners.length})`,
        value: winners.map((player) => `• ${player.name}`).join('\n'),
      },
      {
        name: '☄️ Катастрофа',
        value: `**${game.catastrophe.title}**\n${game.catastrophe.description}`,
      },
      {
        name: '🏠 Бункер',
        value: [
          `**Мест:** ${game.capacity}`,
          `**Запасы:** ${game.bunker.supplies}`,
          `**Оснащение:** ${game.bunker.features.join(' · ')}`,
        ].join('\n'),
      },
    )
    .setFooter(footer(game, `Игра длилась раундов: ${game.round}`));

  if (exiled.length > 0) {
    embed.addFields({
      name: `💀 Изгнаны (${exiled.length})`,
      value: exiled.map((player) => `${player.name} — раунд ${player.exiledRound}`).join('\n'),
    });
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(IDS.sheet(game.id))
      .setLabel('Моя карта')
      .setEmoji('🃏')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(IDS.rules(game.id))
      .setLabel('Правила')
      .setEmoji('📖')
      .setStyle(ButtonStyle.Secondary),
  );
  if (link) row.addComponents(link);

  return { embeds: [embed], components: [row] };
}

/** Главное сообщение игры (лобби / активная игра / финал). */
export function buildMainView(game) {
  if (game.status === 'lobby') return buildLobbyView(game);
  if (game.status === 'finished') return buildFinishedView(game);
  return buildActiveView(game);
}

// ─────────────────────────── личная карточка игрока ───────────────────────────

export function buildSheetEmbed(game, userId) {
  const priv = getPrivateState(game, userId);
  if (!priv.inGame) return null;

  const embed = new EmbedBuilder()
    .setTitle('🃏 Ваши карты')
    .setColor(COLORS[game.status] ?? COLORS.lobby);

  if (!priv.alive) {
    embed.setDescription(
      `💀 Вы изгнаны из бункера в раунде ${priv.exiledRound}. Все ваши карты раскрыты, вы наблюдаете за игрой.`,
    );
  } else if (game.status === 'reveal') {
    embed.setDescription(
      priv.canReveal
        ? 'Выберите одну карту, чтобы раскрыть её в этом раунде. Она останется открытой навсегда.'
        : 'В этом раунде вы уже раскрыли карту (или раскрывать больше нечего). Дождитесь голосования.',
    );
  } else if (game.status === 'voting') {
    embed.setDescription('Идёт голосование. Ваши карты:');
  } else {
    embed.setDescription('Ваши карты:');
  }

  for (const card of priv.cards) {
    embed.addFields({
      name: `${card.emoji} ${card.label}`,
      value: `${card.value}\n${card.revealed ? '✅ *раскрыта для всех*' : '🔒 *скрыта от других*'}`,
      inline: true,
    });
  }
  embed.setFooter({ text: 'Эта информация видна только вам' });
  return { embed, priv };
}

export function buildRevealSelectRow(game, priv) {
  const options = priv.cards
    .filter((card) => !card.revealed)
    .map((card) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(truncate(`${card.label}: ${card.value}`, 100))
        .setValue(card.key)
        .setDescription('Карта останется раскрытой навсегда')
        .setEmoji(card.emoji),
    );
  if (options.length === 0) return null;

  const select = new StringSelectMenuBuilder()
    .setCustomId(IDS.selectReveal(game.id))
    .setPlaceholder('Выберите карту для раскрытия')
    .addOptions(options);
  return new ActionRowBuilder().addComponents(select);
}

export function buildVoteSelectRow(game, priv) {
  if (!priv.candidates || priv.candidates.length === 0) return null;
  const options = priv.candidates.map((candidate) => {
    const player = game.players.find((item) => item.id === candidate.id);
    const revealed = player?.cards
      ? CARD_CATEGORIES.filter((category) => player.cards[category.key].revealed).length
      : 0;
    const option = new StringSelectMenuOptionBuilder()
      .setLabel(truncate(candidate.name, 100))
      .setValue(candidate.id)
      .setDescription(`Раскрыто карт: ${revealed}/${CARD_CATEGORIES.length}`);
    if (candidate.id === priv.myVote) option.setDefault(true);
    return option;
  });

  const select = new StringSelectMenuBuilder()
    .setCustomId(IDS.selectVote(game.id))
    .setPlaceholder(priv.isRevote ? 'Переголосование: выберите кандидата' : 'Выберите, кого изгнать')
    .addOptions(options);
  return new ActionRowBuilder().addComponents(select);
}

// ─────────────────────────── публичные анонсы ───────────────────────────

export function buildRevealAnnouncement(game, result) {
  return new EmbedBuilder()
    .setColor(CATEGORY_COLORS[result.card.key] ?? COLORS.reveal)
    .setDescription(
      `🔓 ${mention(result.playerId)} раскрывает карту\n**${result.card.emoji} ${result.card.label}:** ${result.card.value}`,
    )
    .setFooter({ text: `Раунд ${game.round}` });
}

/** Эмбеды, которые бот отправляет в чат после подведения итогов голосования. */
export function buildVoteResultEmbeds(game, result) {
  const embeds = [];

  const lines = result.tally
    .filter((row) => row.count > 0)
    .map(
      (row) =>
        `**${row.name}** — ${row.count} ${plural(row.count, ['голос', 'голоса', 'голосов'])}${
          row.voters.length ? ` *(${row.voters.join(', ')})*` : ''
        }`,
    );
  const abstained = result.totalVoters - result.votedCount;
  if (abstained > 0) lines.push(`*Воздержались: ${abstained}*`);

  let outcome = '';
  let color = COLORS.voting;
  let title = `🗳️ Итоги голосования · Раунд ${result.round}`;

  if (result.type === 'revote') {
    outcome = `⚖️ **Ничья** между ${result.tied.map((player) => player.name).join(' и ')}. Объявляется переголосование! Голосовать могут все, кто в бункере, — только за кандидатов.`;
    color = COLORS.reveal;
  } else if (result.type === 'noexile') {
    title = `🗳️ Итоги голосования · Раунд ${result.round}`;
    outcome = '🤝 **Ничья!** В этом раунде никто не покидает бункер.';
    color = COLORS.neutral;
  } else {
    outcome = result.byChance
      ? `🎲 Переголосование снова не выявило лидера — жребий выбрал **${result.exiled.name}**.`
      : `💀 **${result.exiled.name}** изгнан(а) из бункера!`;
  }

  if (result.nextRound) {
    outcome += `\n\n📰 **Раунд ${result.nextRound}.** Событие: «${result.event}».`;
  } else if (result.finished) {
    outcome += `\n\n🎉 В бункере остались: ${result.winners.map((player) => mention(player.id)).join(', ')}.`;
  }

  const voteEmbed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription([...lines, '', outcome].join('\n'))
    .setFooter(footer(game));
  embeds.push(voteEmbed);

  if (result.type === 'exiled') {
    const cardsEmbed = new EmbedBuilder()
      .setTitle(`🎒 Карты игрока ${result.exiled.name}`)
      .setColor(COLORS.neutral);
    for (const card of result.exiled.cards) {
      cardsEmbed.addFields({ name: `${card.emoji} ${card.label}`, value: card.value, inline: true });
    }
    cardsEmbed.setFooter({ text: `Изгнан(а) в раунде ${result.round}` });
    embeds.push(cardsEmbed);
  }

  if (result.finished) {
    const winners = result.winners
      .map((winner) => game.players.find((player) => player.id === winner.id))
      .filter(Boolean);
    const victoryEmbed = new EmbedBuilder()
      .setTitle('🎉 Победа!')
      .setColor(COLORS.finished)
      .setDescription(
        [
          `${winners.map((player) => mention(player.id)).join(', ')} ${
            winners.length === 1 ? 'пережил(а)' : 'пережили'
          } катастрофу «${game.catastrophe.title}» и ${winners.length === 1 ? 'остаётся' : 'остаются'} в бункере!`,
          '',
          'Полные карты всех игроков теперь раскрыты.',
        ].join('\n'),
      );
    if (config.publicUrl) victoryEmbed.setFooter({ text: `Сайт-зеркало: ${config.publicUrl}` });
    embeds.push(victoryEmbed);
  }

  return embeds;
}

export function buildAbortConfirmRow(gameId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(IDS.abortYes(gameId))
      .setLabel('Да, прервать')
      .setEmoji('🛑')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(IDS.cancel)
      .setLabel('Отмена')
      .setStyle(ButtonStyle.Secondary),
  );
}
