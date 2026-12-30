import { EventEmitter } from 'node:events';

/**
 * Хранилище партий в «Дурака» в памяти процесса (отдельно от «Бункера»).
 * Сессия = { game (ядро), channelId, channel (discord.js-канал | null), message (discord.js Message | null) }.
 *
 * События:
 *   'update' (game)   — состояние изменилось (сайт рассылает его по SSE)
 *   'remove' (gameId) — сессия удалена (истёк TTL после завершения)
 */
export class DurakStore extends EventEmitter {
  constructor({ finishedTtlMs = 60 * 60 * 1000 } = {}) {
    super();
    this.finishedTtlMs = finishedTtlMs;
    /** @type {Map<string, {game: object, channelId: string, channel: object | null, message: object | null}>} */
    this.sessions = new Map();
    /** @type {Map<string, string>} channelId -> gameId активной игры */
    this.byChannel = new Map();
  }

  add(session) {
    const { game } = session;
    this.sessions.set(game.id, session);
    if (game.status !== 'finished') this.byChannel.set(game.channelId, game.id);
    this.emit('update', game);
    return session;
  }

  get(gameId) {
    return this.sessions.get(gameId) ?? null;
  }

  getGame(gameId) {
    return this.sessions.get(gameId)?.game ?? null;
  }

  /** Активная (не завершённая) игра в канале, если есть. */
  getActiveByChannel(channelId) {
    const gameId = this.byChannel.get(channelId);
    if (!gameId) return null;
    const session = this.sessions.get(gameId) ?? null;
    if (!session || session.game.status === 'finished') {
      this.byChannel.delete(channelId);
      return null;
    }
    return session;
  }

  /** Вызывается после любого изменения игры в ядре. */
  touch(gameId) {
    const session = this.sessions.get(gameId);
    if (!session) return;
    if (session.game.status === 'finished') this.byChannel.delete(session.game.channelId);
    this.prune();
    this.emit('update', session.game);
  }

  /** Полностью удаляет сессию (например, когда опустело лобби). */
  remove(gameId) {
    const session = this.sessions.get(gameId);
    if (!session) return;
    this.sessions.delete(gameId);
    if (this.byChannel.get(session.game.channelId) === gameId) this.byChannel.delete(session.game.channelId);
    this.emit('remove', gameId);
  }

  /** Все неудалённые сессии (свежие сверху). */
  list() {
    this.prune();
    return [...this.sessions.values()].sort((a, b) => b.game.updatedAt - a.game.updatedAt);
  }

  /** Удаляет завершённые игры, которым больше finishedTtlMs. */
  prune(now = Date.now()) {
    for (const [gameId, session] of this.sessions) {
      const { game } = session;
      if (game.status !== 'finished') continue;
      const finishedAt = game.finishedAt ?? game.updatedAt;
      if (now - finishedAt > this.finishedTtlMs) {
        this.sessions.delete(gameId);
        if (this.byChannel.get(game.channelId) === gameId) this.byChannel.delete(game.channelId);
        this.emit('remove', gameId);
      }
    }
  }
}
