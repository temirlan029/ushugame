// Тесты хранилищ сессий входа: память, SQLite-файл и (по желанию) Postgres.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../bot/store.js';
import { startWebServer } from './server.js';
import {
  MemorySessions,
  SqliteSessions,
  PostgresSessions,
  createSessionStore,
  SESSION_TTL_MS,
} from './sessions.js';

const ANYA = { id: 'u1', name: 'Аня', username: 'anya_user', avatar: 'https://cdn.discordapp.com/embed/avatars/0.png' };

function tempDbFile() {
  const dir = mkdtempSync(path.join(tmpdir(), 'bunker-sessions-'));
  return { dir, file: path.join(dir, 'sessions.db') };
}

test('сессии в памяти: create, get, destroy и истечение срока', async () => {
  let now = 1_000_000;
  const store = new MemorySessions({ now: () => now });
  const session = await store.create(ANYA);
  assert.ok(session.token);
  assert.equal(session.user.name, 'Аня');
  assert.equal(session.expiresAt, now + SESSION_TTL_MS);

  const found = await store.get(session.token);
  assert.equal(found.user.id, 'u1');
  assert.equal(await store.get('чужой-токен'), null);

  now += SESSION_TTL_MS + 1;
  assert.equal(await store.get(session.token), null, 'просроченная сессия не находится');
  await store.destroy(session.token);
});

test('SQLite: сессия переживает «перезапуск» (новое подключение к тому же файлу)', async () => {
  const { dir, file } = tempDbFile();
  try {
    const first = new SqliteSessions({ file });
    await first.init();
    const session = await first.create(ANYA);
    await first.close();

    // «Перезапуск сервера»: новое подключение к тому же файлу.
    const second = new SqliteSessions({ file });
    await second.init();
    const restored = await second.get(session.token);
    assert.ok(restored, 'сессия должна сохраниться после перезапуска');
    assert.equal(restored.user.id, 'u1');
    assert.equal(restored.user.name, 'Аня');
    assert.equal(restored.user.username, 'anya_user');
    assert.equal(restored.createdAt, session.createdAt);
    assert.equal(restored.expiresAt, session.expiresAt);

    await second.destroy(session.token);
    assert.equal(await second.get(session.token), null);
    await second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite: в базе хранится только хэш токена, срок действия проверяется', async () => {
  const { dir, file } = tempDbFile();
  try {
    let now = 5_000_000;
    const store = new SqliteSessions({ file, now: () => now });
    await store.init();
    const session = await store.create(ANYA);
    assert.equal(store.describe().startsWith('SQLite:'), true);
    assert.equal(store.persistent, true);

    const row = store.db.prepare('SELECT token_hash FROM web_sessions').get();
    assert.notEqual(row.token_hash, session.token, 'сырой токен в базе не хранится');
    assert.match(row.token_hash, /^[0-9a-f]{64}$/);

    now += SESSION_TTL_MS + 1;
    assert.equal(await store.get(session.token), null, 'просроченная сессия не отдаётся');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM web_sessions').get().n, 0, 'просроченная строка удаляется');
    await store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createSessionStore: без настроек — память, с путём — SQLite, с ошибкой — запасная память', async () => {
  const memory = await createSessionStore();
  assert.equal(memory.kind, 'memory');
  assert.equal(memory.persistent, false);

  const { dir, file } = tempDbFile();
  try {
    const sqlite = await createSessionStore({ sqlitePath: file });
    assert.equal(sqlite.kind, 'sqlite');
    const session = await sqlite.create(ANYA);
    await sqlite.close();

    const again = await createSessionStore({ sqlitePath: file });
    assert.ok(await again.get(session.token));
    await again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Недоступная база не должна ронять сайт: остаётся память.
  const { dir: badDir, file: badFile } = tempDbFile();
  try {
    // Путь к каталогу вместо файла — SQLite его открыть не сможет.
    const fallback = await createSessionStore({ sqlitePath: badDir });
    assert.equal(fallback.kind, 'memory');
    assert.equal(fallback.persistent, false);
  } finally {
    rmSync(badDir, { recursive: true, force: true });
    rmSync(badFile, { force: true });
  }
});

test('веб-сервер на SQLite: cookie работает после перезапуска сервера', async () => {
  const { dir, file } = tempDbFile();
  const auth = {
    enabled: true,
    authorizeUrl: (state) => `/auth/discord/callback?code=anya&state=${encodeURIComponent(state)}`,
    async exchange(code) {
      if (code !== 'anya') throw new Error('unknown code');
      return { ...ANYA };
    },
  };
  try {
    // Первый запуск: входим и получаем cookie.
    const first = await startWebServer({ store: new SessionStore(), port: 0, auth, sqlitePath: file });
    const base1 = `http://127.0.0.1:${first.port}`;
    let res = await fetch(`${base1}/auth/discord?next=%2F`, { redirect: 'manual' });
    res = await fetch(new URL(res.headers.get('location'), base1), { redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    assert.ok(setCookie, 'ожидалась cookie сессии');
    const cookie = setCookie.split(';')[0];
    res = await fetch(`${base1}/api/me`, { headers: { Cookie: cookie } });
    assert.equal((await res.json()).user.id, 'u1');
    await first.close();

    // «Перезапуск»: второй сервер на том же файле — cookie всё ещё действительна.
    const second = await startWebServer({ store: new SessionStore(), port: 0, auth, sqlitePath: file });
    const base2 = `http://127.0.0.1:${second.port}`;
    res = await fetch(`${base2}/api/me`, { headers: { Cookie: cookie } });
    const me = await res.json();
    assert.equal(me.user.id, 'u1', 'после перезапуска вход сохраняется');
    assert.equal(me.user.name, 'Аня');
    await second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Postgres: сессия переживает перезапуск (если задан TEST_DATABASE_URL)', async (t) => {
  const url = (process.env.TEST_DATABASE_URL ?? '').trim();
  if (!url) {
    t.skip('TEST_DATABASE_URL не задан');
    return;
  }
  const first = new PostgresSessions({ connectionString: url });
  await first.init();
  const session = await first.create(ANYA);
  await first.close();

  const second = new PostgresSessions({ connectionString: url });
  await second.init();
  const restored = await second.get(session.token);
  assert.ok(restored);
  assert.equal(restored.user.name, 'Аня');
  await second.destroy(session.token);
  assert.equal(await second.get(session.token), null);
  await second.close();
});
