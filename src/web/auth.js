// OAuth2-вход через Discord: формирование ссылки авторизации и обмен кода на профиль.

const DISCORD_API = 'https://discord.com/api/v10';

export function discordAvatarUrl(user) {
  if (user.avatar) {
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
  }
  let index = 0;
  try {
    index = Number((BigInt(user.id) >> 22n) % 6n);
  } catch {
    index = 0;
  }
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/** Приводит ответ Discord /users/@me к тому виду, который хранит игра. */
export function normalizeDiscordUser(raw) {
  const id = String(raw?.id ?? '');
  if (!id) throw new Error('Discord не вернул идентификатор пользователя.');
  const username = String(raw.username ?? '');
  const globalName = raw.global_name ? String(raw.global_name) : '';
  return {
    id,
    name: (globalName || username || 'Игрок').slice(0, 64),
    username,
    avatar: discordAvatarUrl({ ...raw, id }),
  };
}

/**
 * @param {{ clientId: string, clientSecret: string, redirectUri: string, fetchImpl?: typeof fetch }} options
 */
export function createDiscordAuth({ clientId, clientSecret, redirectUri, fetchImpl = fetch }) {
  const enabled = Boolean(clientId && clientSecret && redirectUri);

  return {
    enabled,
    redirectUri,
    authorizeUrl(state) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'identify',
        state,
        prompt: 'consent',
      });
      return `https://discord.com/oauth2/authorize?${params.toString()}`;
    },
    async exchange(code) {
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      });
      const tokenRes = await fetchImpl(`${DISCORD_API}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!tokenRes.ok) {
        throw new Error(`Discord отклонил код авторизации (${tokenRes.status}).`);
      }
      const token = await tokenRes.json();
      if (!token?.access_token) {
        throw new Error('Discord не выдал access_token.');
      }
      const userRes = await fetchImpl(`${DISCORD_API}/users/@me`, {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      if (!userRes.ok) {
        throw new Error(`Не удалось получить профиль Discord (${userRes.status}).`);
      }
      return normalizeDiscordUser(await userRes.json());
    },
  };
}
