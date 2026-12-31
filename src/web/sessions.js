// Сессии входа на сайте и одноразовые state-токены OAuth2.
//
// Хранилища сессий:
//   - MemorySessions   — в памяти процесса (по умолчанию для тестов и как запасной вариант);
//   - SqliteSessions   — файл SQLite (встроенный node:sqlite, без внешних сервисов);
//   - PostgresSessions — Postgres по DATABASE_URL (Neon, Supabase, Render и т. п.).
//
// Cookie браузера хранит сам токен сессии, а в базе лежит только его SHA-256:
// утечка базы не даёт войти под чужим аккаунтом.

import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import { mkdirSync } from 'node:fs';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;

const TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    avatar TEXT,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
  )
`;

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function cleanUser(user) {
  return {
    id: String(user.id),
    name: String(user.name ?? '').slice(0, 64),
    username: String(user.username ?? '').slice(0, 64),
    avatar: user.avatar ?? null,
  };
}

function sessionFromRow(row, now) {
  if (Number(row.expires_at) <= now) return null;
  return {
    user: {
      id: row.user_id,
      name: row.name,
      username: row.username ?? '',
      avatar: row.avatar ?? null,
    },
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
  };
}

/** Сессии в памяти процесса. После перезапуска пропадают. */
export class MemorySessions {
  constructor({ ttlMs = SESSION_TTL_MS, now = () => Date.now() } = {}) {
    this.kind = 'memory';
    this.persistent = false;
    this.ttlMs = ttlMs;
    this.now = now;
    /** @type {Map<string, {user: object, createdAt: number, expiresAt: number}>} */
    this.sessions = new Map();
  }

  describe() {
    return 'в памяти процесса (после перезапуска придётся войти заново)';
  }

  async init() {}

  async create(user) {
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const session = {
      user: cleanUser(user),
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.sessions.set(hashToken(token), session);
    return { token, ...session };
  }

  async get(token) {
    if (!token) return null;
    const key = hashToken(token);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(key);
      return null;
    }
    return session;
  }

  async destroy(token) {
    if (token) this.sessions.delete(hashToken(token));
  }

  async prune() {
    const now = this.now();
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(key);
    }
  }

  async close() {}

  get size() {
    return this.sessions.size;
  }
}

/** Сессии в файле SQLite (node:sqlite). Переживают перезапуск процесса. */
export class SqliteSessions {
  constructor({ file, ttlMs = SESSION_TTL_MS, now = () => Date.now() } = {}) {
    if (!file) throw new Error('Не указан путь к файлу SQLite для сессий.');
    this.kind = 'sqlite';
    this.persistent = true;
    this.file = path.resolve(file);
    this.ttlMs = ttlMs;
    this.now = now;
    this.db = null;
    this.statements = null;
  }

  describe() {
    return `SQLite: ${this.file}`;
  }

  async init() {
    const { DatabaseSync } = await import('node:sqlite');
    mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(TABLE_SQL);
    this.db.exec('CREATE INDEX IF NOT EXISTS web_sessions_expires_idx ON web_sessions(expires_at)');
    this.statements = {
      insert: this.db.prepare(
        'INSERT INTO web_sessions (token_hash, user_id, name, username, avatar, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ),
      get: this.db.prepare('SELECT * FROM web_sessions WHERE token_hash = ?'),
      remove: this.db.prepare('DELETE FROM web_sessions WHERE token_hash = ?'),
      prune: this.db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?'),
    };
    this.statements.prune.run(this.now());
  }

  async create(user) {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const u = cleanUser(user);
    const expiresAt = now + this.ttlMs;
    this.statements.prune.run(now);
    this.statements.insert.run(hashToken(token), u.id, u.name, u.username, u.avatar, now, expiresAt);
    return { token, user: u, createdAt: now, expiresAt };
  }

  async get(token) {
    if (!token) return null;
    const key = hashToken(token);
    const row = this.statements.get.get(key);
    if (!row) return null;
    const session = sessionFromRow(row, this.now());
    if (!session) {
      this.statements.remove.run(key);
      return null;
    }
    return session;
  }

  async destroy(token) {
    if (token) this.statements.remove.run(hashToken(token));
  }

  async prune() {
    if (this.statements) this.statements.prune.run(this.now());
  }

  async close() {
    if (this.db) {
      try {
        this.db.close();
      } finally {
        this.db = null;
        this.statements = null;
      }
    }
  }
}

/** Сессии в Postgres по DATABASE_URL (Neon, Supabase, Render и т. п.). */
export class PostgresSessions {
  constructor({ connectionString, ttlMs = SESSION_TTL_MS, now = () => Date.now() } = {}) {
    if (!connectionString) throw new Error('Не указана строка подключения Postgres.');
    this.kind = 'postgres';
    this.persistent = true;
    this.connectionString = connectionString;
    this.ttlMs = ttlMs;
    this.now = now;
    this.pool = null;
  }

  describe() {
    return 'Postgres (DATABASE_URL)';
  }

  async init() {
    const { default: pg } = await import('pg');
    this.pool = new pg.Pool({
      connectionString: this.connectionString,
      max: 3,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 15_000,
    });
    // Ошибка простаивающего соединения не должна ронять процесс.
    this.pool.on('error', (error) => console.error('[web] Ошибка соединения с Postgres:', error.message ?? error));
    await this.pool.query(TABLE_SQL);
    await this.pool.query('CREATE INDEX IF NOT EXISTS web_sessions_expires_idx ON web_sessions(expires_at)');
    await this.pool.query('DELETE FROM web_sessions WHERE expires_at <= $1', [this.now()]);
  }

  async create(user) {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const u = cleanUser(user);
    const expiresAt = now + this.ttlMs;
    await this.pool.query('DELETE FROM web_sessions WHERE expires_at <= $1', [now]);
    await this.pool.query(
      'INSERT INTO web_sessions (token_hash, user_id, name, username, avatar, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [hashToken(token), u.id, u.name, u.username, u.avatar, now, expiresAt],
    );
    return { token, user: u, createdAt: now, expiresAt };
  }

  async get(token) {
    if (!token) return null;
    const key = hashToken(token);
    const { rows } = await this.pool.query('SELECT * FROM web_sessions WHERE token_hash = $1', [key]);
    const row = rows[0];
    if (!row) return null;
    const session = sessionFromRow(row, this.now());
    if (!session) {
      await this.pool.query('DELETE FROM web_sessions WHERE token_hash = $1', [key]);
      return null;
    }
    return session;
  }

  async destroy(token) {
    if (token) await this.pool.query('DELETE FROM web_sessions WHERE token_hash = $1', [hashToken(token)]);
  }

  async prune() {
    if (this.pool) await this.pool.query('DELETE FROM web_sessions WHERE expires_at <= $1', [this.now()]);
  }

  async close() {
    if (this.pool) {
      const pool = this.pool;
      this.pool = null;
      await pool.end().catch(() => {});
    }
  }
}

/**
 * Выбирает хранилище сессий:
 *   - задан databaseUrl → Postgres;
 *   - задан sqlitePath → SQLite;
 *   - ничего не задано → память.
 * Если база недоступна, пишет ошибку в лог и работает на памяти, чтобы сайт всё равно поднялся.
 */
export async function createSessionStore({
  databaseUrl = '',
  sqlitePath = '',
  ttlMs = SESSION_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const url = String(databaseUrl ?? '').trim();
  const file = String(sqlitePath ?? '').trim();

  if (url) {
    const store = new PostgresSessions({ connectionString: url, ttlMs, now });
    try {
      await store.init();
      return store;
    } catch (error) {
      await store.close();
      console.error(
        `[web] Не удалось подключиться к Postgres (${error.message ?? error}). Сессии будут храниться в памяти — после перезапуска придётся войти заново.`,
      );
      return new MemorySessions({ ttlMs, now });
    }
  }

  if (file) {
    const store = new SqliteSessions({ file, ttlMs, now });
    try {
      await store.init();
      return store;
    } catch (error) {
      await store.close();
      console.error(
        `[web] Не удалось открыть SQLite (${error.message ?? error}). Сессии будут храниться в памяти — после перезапуска придётся войти заново.`,
      );
      return new MemorySessions({ ttlMs, now });
    }
  }

  return new MemorySessions({ ttlMs, now });
}

/** Прежнее имя хранилища в памяти — оставлено для совместимости. */
export class WebSessions extends MemorySessions {}

/** Одноразовые state-параметры OAuth2: защита от CSRF и возврат на нужную страницу. */
export class OAuthStates {
  constructor({ ttlMs = STATE_TTL_MS, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.states = new Map();
  }

  create(next = '/') {
    this.prune();
    const state = randomBytes(18).toString('base64url');
    this.states.set(state, { next, expiresAt: this.now() + this.ttlMs });
    return state;
  }

  /** Достаёт и сразу удаляет state (повторно использовать нельзя). */
  consume(state) {
    if (typeof state !== 'string' || !state) return null;
    const entry = this.states.get(state);
    this.states.delete(state);
    if (!entry || entry.expiresAt <= this.now()) return null;
    return entry;
  }

  prune() {
    const now = this.now();
    for (const [state, entry] of this.states) {
      if (entry.expiresAt <= now) this.states.delete(state);
    }
  }
}
