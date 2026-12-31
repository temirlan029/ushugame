// Точка входа: запускает Discord-бота и сайт (игра в браузере + зеркало) в одном процессе.
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { config, publicBaseUrl, requireBotConfig } from './config.js';
import { SessionStore } from './bot/store.js';
import { handleInteraction } from './bot/handlers.js';
import { DurakStore } from './durak/store.js';
import { startWebServer } from './web/server.js';

async function main() {
  requireBotConfig();

  const store = new SessionStore();
  const durakStore = new DurakStore();
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on(Events.InteractionCreate, (interaction) => {
    handleInteraction(interaction, store, durakStore).catch((error) => {
      console.error('[bot] Необработанная ошибка обработчика:', error);
    });
  });
  client.on(Events.Error, (error) => console.error('[discord] Ошибка клиента:', error));
  client.on(Events.Warn, (message) => console.warn('[discord]', message));

  await client.login(config.token);
  console.log(`🤖 Бот в сети: ${client.user.tag}`);

  // Для игр из Discord-каналов: войти на сайте может только участник этого сервера.
  // Заодно берём серверный ник и аватар, чтобы игрок выглядел одинаково в Discord и на сайте.
  async function resolveMember(guildId, userId) {
    try {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(userId);
      return {
        name: member.displayName || member.user.globalName || member.user.username,
        avatar: member.user.displayAvatarURL({ extension: 'png', size: 128 }),
      };
    } catch {
      return null;
    }
  }

  let web;
  try {
    web = await startWebServer({
      store,
      durakStore,
      port: config.port,
      publicUrl: config.publicUrl,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      databaseUrl: config.databaseUrl,
      sqlitePath: config.sessionsDb,
      resolveMember,
    });
  } catch (error) {
    console.error(`🌐 Не удалось запустить сайт на порту ${config.port}: ${error.message}`);
    client.destroy();
    process.exitCode = 1;
    return;
  }

  const siteUrl = publicBaseUrl(web.port);
  console.log(`🌐 Сайт (игра в браузере + зеркало): ${siteUrl}`);
  console.log(`   Сессии входа: ${web.sessions.describe()}`);
  if (web.authEnabled) {
    console.log(`   Вход через Discord включён. Redirect URL: ${web.redirectUri}`);
  } else {
    console.log(
      '   Вход через Discord не настроен: добавьте DISCORD_CLIENT_SECRET в .env и Redirect URL в Discord Developer Portal.',
    );
  }
  console.log('   Не забудьте выполнить «npm run deploy», если ещё не регистрировали команды.');

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n${signal}: завершаем работу…`);
    try {
      await web.close();
    } catch {
      // ignore
    }
    try {
      client.destroy();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('❌ Не удалось запустить бота:', error.message ?? error);
  process.exit(1);
});
