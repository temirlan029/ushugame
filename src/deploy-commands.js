// Регистрация слэш-команд в Discord: npm run deploy
import { REST, Routes } from 'discord.js';
import { config, requireBotConfig } from './config.js';
import { commandData } from './bot/commands.js';

async function main() {
  requireBotConfig();
  const rest = new REST({ version: '10' }).setToken(config.token);

  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), {
      body: commandData,
    });
    console.log(`✅ Команды зарегистрированы на сервере ${config.guildId} — они появятся сразу.`);
  } else {
    await rest.put(Routes.applicationCommands(config.clientId), { body: commandData });
    console.log('✅ Глобальные команды зарегистрированы. Discord может применять их до часа.');
    console.log('   Совет: укажите DISCORD_GUILD_ID в .env, чтобы команды появлялись мгновенно.');
  }
}

main().catch((error) => {
  console.error('❌ Не удалось зарегистрировать команды:', error.message ?? error);
  if (error.code === 50001 || error.code === 10004) {
    console.error(
      `   Бот не состоит на сервере ${config.guildId} (или у него нет доступа). Добавьте бота на сервер по ссылке-приглашению из README и повторите запуск.`,
    );
  }
  process.exitCode = 1;
});
