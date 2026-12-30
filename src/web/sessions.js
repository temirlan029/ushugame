// Сессии входа на сайте (в памяти процесса) и одноразовые state-токены OAuth2.

import { randomBytes } from 'node:crypto';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;

export class WebSessions {
  constructor({ ttlMs = SESSION_TTL_MS, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    /** @type {Map<string, {token: string, user: object, createdAt: number, expiresAt: number}>} */
    this.sessions = new Map();
  }

  create(user) {
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const session = {
      token,
      user: { id: user.id, name: user.name, username: user.username ?? '', avatar: user.avatar ?? null },
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.sessions.set(token, session);
    return session;
  }

  get(token) {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(token);
      return null;
    }
    return session;
  }

  destroy(token) {
    if (token) this.sessions.delete(token);
  }

  prune() {
    const now = this.now();
    for (const [token, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(token);
    }
  }

  get size() {
    return this.sessions.size;
  }
}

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
