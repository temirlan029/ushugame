import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function normalizeUrl(value) {
  const raw = (value ?? '').trim();
  if (!raw) return '';
  return raw.replace(/\/+$/, '');
}

export const config = {
  token: (process.env.DISCORD_TOKEN ?? '').trim(),
  clientId: (process.env.DISCORD_CLIENT_ID ?? '').trim(),
  clientSecret: (process.env.DISCORD_CLIENT_SECRET ?? '').trim(),
  guildId: (process.env.DISCORD_GUILD_ID ?? '').trim(),
  port: Number(process.env.PORT ?? 3000),
  publicUrl: normalizeUrl(process.env.PUBLIC_URL),
  // Сессии входа на сайте: Postgres по DATABASE_URL, иначе SQLite-файл.
  databaseUrl: (process.env.DATABASE_URL ?? '').trim(),
  sessionsDb: (process.env.SESSIONS_DB ?? '').trim() || path.join(PROJECT_ROOT, 'data', 'sessions.db'),
};

/** Базовый адрес сайта: PUBLIC_URL, а если он не задан — http://localhost:<порт>. */
export function publicBaseUrl(port = config.port) {
  return config.publicUrl || `http://localhost:${port}`;
}

export function requireBotConfig() {
  const missing = [];
  if (!config.token) missing.push('DISCORD_TOKEN');
  if (!config.clientId) missing.push('DISCORD_CLIENT_ID');
  if (missing.length > 0) {
    throw new Error(
      `Не заполнены переменные окружения: ${missing.join(', ')}. Скопируйте .env.example в .env и заполните значения.`,
    );
  }
}
