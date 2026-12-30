// Синхронизация Discord-сообщений с состоянием игры.
// Используется веб-сервером, когда игроки действуют через браузер: главное
// сообщение игры обновляется, а важные события дублируются в канал (если он есть).

import * as views from './views.js';

export async function refreshMain(store, gameId) {
  const session = store.get(gameId);
  if (!session?.message) return;
  try {
    await session.message.edit(views.buildMainView(session.game));
  } catch (error) {
    console.error(`[bot] Не удалось обновить сообщение игры ${gameId}:`, error.message);
  }
}

export async function sendToChannel(store, gameId, payload) {
  const session = store.get(gameId);
  if (!session?.channel) return null;
  try {
    return await session.channel.send(payload);
  } catch (error) {
    console.error('[bot] Не удалось отправить сообщение в канал:', error.message);
    return null;
  }
}
