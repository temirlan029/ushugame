// Discord-часть «Дурака»: слэш-команда /дурак создаёт лобби и присылает ссылку на сайт.
// Сама игра идёт в браузере (удобно с телефона), а сообщение в канале обновляется
// и служит зеркалом: статус, игроки, итог партии.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';
import { config, publicBaseUrl } from '../config.js';
import { SUIT_SYMBOL, SUIT_NAME, cardLabel, createGame, getPublicState } from './core.js';

const EPHEMERAL = MessageFlags.Ephemeral;

export function durakLink(gameId, baseUrl = publicBaseUrl(config.port)) {
  return `${baseUrl}/durak/#/game/${encodeURIComponent(gameId)}`;
}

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

function rulesLine(game) {
  return game.allowTransfer
    ? 'Вариант: переводной — защищающийся может перевести атаку на следующего игрока.'
    : 'Вариант: подкидной — перевод карт запрещён.';
}

/** Собирает embed и кнопку-ссылку для сообщения в канале. */
export function buildDurakMessage(game, baseUrl = publicBaseUrl(config.port)) {
  const pub = getPublicState(game);
  const hostName = pub.players.find((p) => p.id === pub.hostId)?.name ?? '—';
  const embed = new EmbedBuilder()
    .setColor(game.allowTransfer ? 0x4ade80 : 0xf5b82e)
    .setTitle('🃏 Дурак — карточная игра')
    .setFooter({ text: 'Колода 36 карт · 2–6 игроков · играйте с телефона или компьютера' });

  let buttonLabel = 'Открыть лобби';
  if (pub.status === 'lobby') {
    const names = pub.players.map((p, i) => `${i + 1}. ${p.name}${p.id === pub.hostId ? ' 👑' : ''}`).join('\n');
    embed.setDescription(
      [
        `**Лобби открыто** · игроков: ${pub.players.length}/${pub.maxPlayers} (нужно от ${pub.minPlayers})`,
        rulesLine(game),
        '',
        names,
        '',
        'Нажмите кнопку ниже, войдите через Discord и присоединитесь к лобби. Ведущий запускает игру, когда все соберутся.',
      ].join('\n'),
    );
  } else if (pub.status === 'playing') {
    buttonLabel = 'Открыть игру';
    const attacker = pub.players.find((p) => p.id === pub.attackerId)?.name;
    const defender = pub.players.find((p) => p.id === pub.defenderId)?.name;
    const trump = pub.trump ? `${SUIT_SYMBOL[pub.trump]} ${SUIT_NAME[pub.trump]}` : '—';
    embed.setDescription(
      [
        '**Игра идёт**',
        rulesLine(game),
        `Козырь: ${trump} · в колоде карт: ${pub.deckCount} · в отбое: ${pub.discardCount}`,
        attacker && defender ? `Ходит **${attacker}**, отбивается **${defender}**.` : '',
        '',
        'Ходы делаются в браузере — откройте игру по кнопке ниже.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  } else {
    buttonLabel = 'Посмотреть итоги';
    let result = 'Игра завершена.';
    if (pub.endReason === 'durak') {
      const loser = pub.players.find((p) => p.id === pub.loserId)?.name ?? '—';
      result = `🏆 **Дурак — ${loser}!** Остальные вышли из игры.`;
    } else if (pub.endReason === 'draw') {
      result = '🤝 Ничья: карты закончились у всех одновременно.';
    } else if (pub.endReason === 'aborted') {
      result = '🛑 Игра прервана ведущим.';
    } else if (pub.endReason === 'empty') {
      result = '🚪 Лобби закрыто.';
    }
    embed.setDescription([`**Игра завершена**`, result, '', 'Хотите ещё партию? Создайте новое лобби командой `/дурак` или на сайте.'].join('\n'));
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(buttonLabel).setURL(durakLink(game.id, baseUrl)),
  );
  return { embeds: [embed], components: [row] };
}

/** Обновляет главное сообщение лобби в Discord (если игра создана из канала). */
export async function refreshDurakMain(store, gameId) {
  const session = store.get(gameId);
  if (!session?.message) return;
  try {
    await session.message.edit(buildDurakMessage(session.game));
  } catch (error) {
    console.error(`[durak] Не удалось обновить сообщение лобби ${gameId}:`, error.message);
  }
}

/** Отправляет сообщение в канал игры (если лобби создано из Discord). */
export async function sendDurakToChannel(store, gameId, payload) {
  const session = store.get(gameId);
  if (!session?.channel) return null;
  try {
    return await session.channel.send(payload);
  } catch (error) {
    console.error('[durak] Не удалось отправить сообщение в канал:', error.message);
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

/** Обработчик слэш-команды /дурак. */
export async function handleDurakCommand(interaction, store) {
  if (!store) {
    await replyEphemeral(interaction, '⚠️ Игра «Дурак» сейчас не подключена.');
    return;
  }
  if (!interaction.inGuild()) {
    await replyEphemeral(interaction, '⚠️ Команда работает только на сервере.');
    return;
  }
  const existing = store.getActiveByChannel(interaction.channelId);
  if (existing) {
    const url = existing.message?.url ? `\n${existing.message.url}` : `\n${durakLink(existing.game.id)}`;
    await replyEphemeral(interaction, `⚠️ В этом канале уже идёт игра в «Дурака».${url}`);
    return;
  }

  const allowTransfer = Boolean(interaction.options?.getBoolean?.('переводной'));
  const game = createGame({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    guildName: interaction.guild?.name ?? '',
    channelName: interaction.channel?.name ?? '',
    host: {
      id: interaction.user.id,
      name: memberDisplayName(interaction),
      avatar: avatarOf(interaction.user),
    },
    allowTransfer,
  });

  await interaction.reply(buildDurakMessage(game));
  const message = await interaction.fetchReply();
  store.add({ game, channelId: interaction.channelId, channel: interaction.channel ?? null, message });
}
