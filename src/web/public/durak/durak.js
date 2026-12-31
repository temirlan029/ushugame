// Клиент «Дурака»: главная, лобби, стол, рука, действия, SSE-обновления.
// Чужие карты на сервер не запрашиваются: приватное состояние приходит только владельцу сессии.

const app = document.getElementById('app');
const topbar = document.getElementById('topbar');

const SUITS = { s: '♠', c: '♣', d: '♦', h: '♥' };
const SUIT_NAMES = { s: 'пики', c: 'трефы', d: 'бубны', h: 'червы' };
const RED_SUITS = new Set(['d', 'h']);
const RANKS = { 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' };
const STATUS_LABELS = { lobby: 'Лобби', playing: 'Идёт игра', finished: 'Завершена', aborted: 'Прервана' };

const state = {
  view: 'home',
  gameId: null,
  game: null,
  /** Приватное состояние игрока из SSE-события `private`: рука и доступные действия. */
  me: null,
  removed: false,
  auth: { loaded: false, configured: false, user: null },
  homeGames: [],
  homeSignature: '',
  homeLoaded: false,
  homeTransfer: false,
  homeTimer: null,
  es: null,
  selected: null,
  liveStatus: 'connecting',
  liveText: 'подключение…',
  renderQueued: false,
};

let toastTimer = null;

// ─────────────────────────── утилиты ───────────────────────────

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}

function plural(count, forms) {
  const n10 = Math.abs(count) % 10;
  const n100 = Math.abs(count) % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 5000) return 'только что';
  if (diff < 60_000) return `${Math.floor(diff / 1000)} сек назад`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} мин назад`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} ч назад`;
  return new Date(ts).toLocaleDateString('ru-RU');
}

function parseCard(cardId) {
  if (typeof cardId !== 'string' || cardId.length < 2) return null;
  const suit = cardId.slice(-1);
  const rank = Number(cardId.slice(0, -1));
  if (!SUITS[suit] || !RANKS[rank]) return null;
  return { rank, suit };
}

function cardLabel(cardId) {
  const card = parseCard(cardId);
  return card ? `${RANKS[card.rank]}${SUITS[card.suit]}` : '?';
}

const CARD_FILES = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

function cardHtml(cardId) {
  const card = parseCard(cardId);
  if (!card) return '';
  const file = `${CARD_FILES[card.rank] ?? card.rank}${card.suit}`;
  return `<span class="pcard" aria-label="${RANKS[card.rank]} ${SUIT_NAMES[card.suit]}">
    <img src="/durak/cards/${esc(file)}.webp" alt="" draggable="false" decoding="async" />
  </span>`;
}

function cardBackHtml({ small = false } = {}) {
  return `<span class="pcard pcard--back${small ? ' pcard--sm' : ''}" aria-hidden="true"></span>`;
}

function toast(message, kind = 'error') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.className = `toast toast--${kind} is-visible`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3200);
}

async function apiRequest(path, { method = 'POST', body } = {}) {
  const options = { method, headers: {}, cache: 'no-store' };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // ignore
  }
  if (!res.ok) {
    const error = new Error(data?.message || 'Что-то пошло не так. Попробуйте ещё раз.');
    error.code = data?.error;
    throw error;
  }
  return data ?? {};
}

// ─────────────────────────── вход и шапка ───────────────────────────

function loginHref() {
  const next = `/durak/${location.hash || ''}`;
  return `/auth/discord?next=${encodeURIComponent(next)}`;
}

async function refreshMe() {
  try {
    const data = await fetch('/api/me', { cache: 'no-store' }).then((res) => res.json());
    state.auth = { loaded: true, configured: Boolean(data.configured), user: data.user ?? null };
  } catch {
    state.auth = { loaded: true, configured: false, user: null };
  }
}

function renderTopbar() {
  const { configured, user } = state.auth;
  let account = '';
  if (user) {
    account = `
      <span class="user-chip">
        ${avatarHtml(user, 'avatar--sm')}
        <span class="user-chip-name">${esc(user.name)}</span>
      </span>
      <button class="btn-ghost btn-logout" type="button" data-action="logout">Выйти</button>`;
  } else if (configured) {
    account = `<a class="btn-login" href="${esc(loginHref())}"><span aria-hidden="true">💬</span><span class="login-long">Войти через Discord</span><span class="login-short">Войти</span></a>`;
  } else {
    account = '<span class="auth-hint">Вход не настроен</span>';
  }
  topbar.innerHTML = `
    <div class="topbar-inner">
      <a class="brand" href="#/">
        <span class="brand-mark">🃏</span>
        <span class="brand-text">
          <span class="brand-name">Дурак</span>
          <span class="brand-sub">карточная игра</span>
        </span>
      </a>
      <div class="topbar-right">
        <a class="topbar-link" href="/" aria-label="Бункер">
          <span class="topbar-link-icon" aria-hidden="true">☢️</span><span class="topbar-link-text">Бункер</span>
        </a>
        <div class="topbar-account">${account}</div>
        <span class="live-pill" id="livePill"><span class="live-dot"></span><span id="liveText"></span></span>
      </div>
    </div>`;
  updateLivePill();
}

function setLive(status, text) {
  state.liveStatus = status;
  state.liveText = text;
  updateLivePill();
}

function updateLivePill() {
  const pill = document.getElementById('livePill');
  const text = document.getElementById('liveText');
  if (!pill || !text) return;
  pill.className = `live-pill live-pill--${state.liveStatus}`;
  text.textContent = state.liveText;
}

function avatarHtml(person, extraClass = '') {
  const name = (person?.name || '?').trim();
  const initial = esc(name.charAt(0).toUpperCase() || '?');
  const cls = `avatar ${extraClass}`.trim();
  if (person?.avatar) {
    return `<span class="${cls}"><img src="${esc(person.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />${initial}</span>`;
  }
  return `<span class="${cls}">${initial}</span>`;
}

// ─────────────────────────── главная ───────────────────────────

function homeCtaHtml() {
  if (state.auth.user) {
    return `
      <div class="hero-cta-row">
        <button class="btn btn-primary btn-hero" type="button" data-action="create-lobby">➕ Создать лобби</button>
        <label class="toggle">
          <input type="checkbox" id="homeTransfer" ${state.homeTransfer ? 'checked' : ''} />
          <span class="toggle-track" aria-hidden="true"></span>
          <span class="toggle-label">Переводной</span>
        </label>
      </div>`;
  }
  if (state.auth.configured) {
    return `<a class="btn btn-primary btn-hero" href="${esc(loginHref())}"><span>💬 Войти через Discord<span class="cta-extra">, чтобы играть</span></span></a>`;
  }
  return '<span class="hero-note">Вход через браузер не настроен — создайте лобби командой <code>/дурак</code> в Discord.</span>';
}

function statusLabel(g) {
  if (g.status === 'finished') {
    if (g.endReason === 'durak') return 'Дурак определён';
    if (g.endReason === 'draw') return 'Ничья';
    if (g.endReason === 'aborted') return 'Прервана';
    if (g.endReason === 'empty') return 'Закрыта';
    return 'Завершена';
  }
  return STATUS_LABELS[g.status] ?? g.status;
}

function gameCardHtml(g) {
  const place = g.source === 'web' ? 'Браузер' : `Discord · ${g.guildName || 'сервер'}${g.channelName ? ` #${g.channelName}` : ''}`;
  let title = 'Лобби «Дурака»';
  if (g.status === 'playing') title = g.trump ? `Идёт игра · козырь ${SUITS[g.trump]}` : 'Идёт игра · без козыря';
  if (g.status === 'finished') {
    if (g.endReason === 'durak' && g.loserName) title = `Дурак — ${g.loserName}`;
    else if (g.endReason === 'draw') title = 'Ничья';
    else if (g.endReason === 'aborted') title = 'Игра прервана';
    else if (g.endReason === 'empty') title = 'Лобби закрыто';
  }
  const players = (g.players || [])
    .slice(0, 6)
    .map((p) => avatarHtml(p, 'avatar--sm'))
    .join('');
  const stats =
    g.status === 'lobby'
      ? `Игроков: ${g.playerCount}/${g.maxPlayers}`
      : `Игроков: ${g.playerCount} · в колоде: ${g.deckCount ?? 0}`;
  return `
    <a class="game-card" href="#/game/${encodeURIComponent(g.id)}">
      <div class="game-card-top">
        <span class="badge badge--${esc(g.status)}">${esc(statusLabel(g))}</span>
        <span class="game-time">${esc(timeAgo(g.updatedAt))}</span>
      </div>
      <h3>${esc(title)}</h3>
      <div class="game-place">${esc(place)} · ${g.allowTransfer ? 'переводной' : 'подкидной'}</div>
      <div class="game-card-bottom">
        <div class="avatar-stack">${players}</div>
        <div class="game-stats"><strong>${esc(stats)}</strong><span>ведущий ${esc(g.hostName || '—')}</span></div>
      </div>
    </a>`;
}

function renderHome() {
  const active = state.homeGames.filter((g) => g.status !== 'finished');
  const finished = state.homeGames.filter((g) => g.status === 'finished').slice(0, 6);
  app.innerHTML = `
    <div class="layout">
      <section class="hero">
        <div class="hero-kicker">🃏 Карточная игра · колода 36 карт · 2–6 игроков</div>
        <h1>Дурак<br /><span class="accent">с друзьями онлайн</span></h1>
        <p class="hero-sub">Классический «Дурак» в браузере: подкидной или переводной, козырь, отбой и взятие. Создайте лобби, отправьте ссылку друзьям — или запустите игру командой <code>/дурак</code> в Discord. Играть удобно с телефона.</p>
        <div class="hero-actions">${homeCtaHtml()}</div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>Активные лобби</h2>
          <span class="section-count">${active.length}</span>
          ${state.auth.user ? '<span class="section-action"><button class="btn btn-primary btn-small" type="button" data-action="create-lobby">➕ <span class="quick-long">Создать лобби</span><span class="quick-short">Лобби</span></button></span>' : ''}
        </div>
        ${
          active.length > 0
            ? `<div class="games-grid">${active.map(gameCardHtml).join('')}</div>`
            : `<div class="empty-state">
                <div class="empty-emoji">🃏</div>
                <h3>Сейчас никто не играет</h3>
              </div>`
        }
      </section>

      ${
        finished.length > 0
          ? `<section class="section">
              <div class="section-head"><h2>Недавно завершённые</h2><span class="section-count">${finished.length}</span></div>
              <div class="games-grid">${finished.map(gameCardHtml).join('')}</div>
            </section>`
          : ''
      }

      <section class="section">
        <div class="section-head"><h2>Правила за минуту</h2></div>
        <div class="rules-grid">
          <article class="rule-card">
            <div class="rule-icon">🎯</div>
            <h3>Цель</h3>
            <p>Избавиться от всех карт раньше остальных. Кто остался с картами последним — тот «дурак». Козырь — нижняя карта колоды, он бьёт любую некозырную масть.</p>
          </article>
          <article class="rule-card">
            <div class="rule-icon">⚔️</div>
            <h3>Ход</h3>
            <p>Атакующий кладёт карту, защищающийся бьёт её старшей той же масти или козырем. Можно подкидывать карты тех же достоинств (до 6 на столе) или сказать «бито». Не отбился — забираешь карты, а ход переходит дальше.</p>
          </article>
          <article class="rule-card">
            <div class="rule-icon">🔁</div>
            <h3>Переводной</h3>
            <p>Если включён переводной вариант, защищающийся может перевести непобитую атаку на следующего игрока картой того же достоинства — если у того хватает карт.</p>
          </article>
        </div>
      </section>
    </div>`;
  document.title = 'Дурак — карточная игра для Discord и браузера';
}

async function loadHomeGames() {
  if (state.view !== 'home') return;
  try {
    const res = await fetch('/api/durak/games', { cache: 'no-store' });
    if (!res.ok) throw new Error(`bad status ${res.status}`);
    const data = await res.json();
    if (state.view !== 'home') return;
    setLive('live', 'на связи');
    state.homeLoaded = true;
    const signature = JSON.stringify(data.games);
    if (signature !== state.homeSignature || !document.querySelector('.hero')) {
      state.homeSignature = signature;
      state.homeGames = data.games;
      renderHome();
    }
  } catch {
    if (state.view !== 'home') return;
    setLive('offline', 'нет связи');
    if (!state.homeLoaded) renderHome();
  }
}

// ─────────────────────────── лобби ───────────────────────────

function shareUrl() {
  return `${location.origin}/durak/#/game/${encodeURIComponent(state.gameId)}`;
}

function canNativeShare() {
  return Boolean(navigator.share) && (navigator.maxTouchPoints > 0 || /iphone|ipad|ipod|android/i.test(navigator.userAgent));
}

async function copyTextFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // ниже — запасной способ для браузеров без Clipboard API
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

async function shareGame(button) {
  const url = shareUrl();
  if (canNativeShare()) {
    try {
      await navigator.share({ title: 'Дурак — присоединяйся к игре', text: 'Сыграем в «Дурака»? Открой ссылку и присоединяйся к лобби.', url });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  const ok = await copyTextFallback(url);
  if (ok) toast('Ссылка скопирована — отправьте её друзьям', 'success');
  else toast('Не удалось скопировать. Скопируйте адрес из строки браузера вручную.');
}

function modeBadgeHtml(g) {
  return g.allowTransfer
    ? '<span class="mode-badge mode-badge--transfer">🔁 Переводной</span>'
    : '<span class="mode-badge">⚔️ Подкидной</span>';
}

function lobbyHtml(g) {
  const myId = state.auth.user?.id ?? null;
  const mePlayer = myId ? g.players.find((p) => p.id === myId) : null;
  const isHost = myId && g.hostId === myId;
  const loggedIn = Boolean(state.auth.user);
  const canJoin = loggedIn && !mePlayer && g.players.length < g.maxPlayers;
  const startDisabled = g.players.length < g.minPlayers;

  const players = g.players
    .map((p, index) => {
      const host = p.id === g.hostId;
      const you = p.id === myId;
      return `
        <li class="lobby-player${you ? ' is-you' : ''}">
          <span class="lobby-seat">${index + 1}</span>
          ${avatarHtml(p)}
          <span class="lobby-player-name">${esc(p.name)}${you ? ' <span class="you-tag">вы</span>' : ''}</span>
          ${host ? '<span class="host-tag">👑 ведущий</span>' : ''}
        </li>`;
    })
    .join('');

  let modeControl;
  if (g.status === 'lobby' && isHost && loggedIn) {
    modeControl = `
      <div class="mode-switch" role="group" aria-label="Вариант игры">
        <button class="mode-opt${g.allowTransfer ? '' : ' is-active'}" type="button" data-action="set-transfer" data-value="0" aria-pressed="${!g.allowTransfer}">⚔️ Подкидной</button>
        <button class="mode-opt${g.allowTransfer ? ' is-active' : ''}" type="button" data-action="set-transfer" data-value="1" aria-pressed="${g.allowTransfer}">🔁 Переводной</button>
      </div>`;
  } else {
    modeControl = `
      <div class="lobby-mode">${modeBadgeHtml(g)}</div>`;
  }

  let actions = '';
  if (loggedIn) {
    const parts = [];
    if (canJoin) parts.push('<button class="btn btn-primary" type="button" data-action="join">➕ Присоединиться</button>');
    if (isHost) {
      parts.push(
        `<button class="btn btn-primary" type="button" data-action="start" ${startDisabled ? 'disabled' : ''}>▶ Начать игру</button>`,
      );
    }
    if (mePlayer && !isHost) parts.push('<button class="btn btn-ghost" type="button" data-action="leave">Покинуть лобби</button>');
    if (isHost) parts.push('<button class="btn btn-ghost" type="button" data-action="leave">Закрыть лобби</button>');
    actions = `<div class="lobby-actions">${parts.join('')}</div>`;
  } else if (state.auth.configured) {
    actions = `<div class="lobby-actions"><a class="btn btn-primary" href="${esc(loginHref())}"><span>💬 Войти через Discord<span class="cta-extra">, чтобы присоединиться</span></span></a></div>`;
  }

  return `
    <div class="layout layout--narrow">
      <div class="page-head">
        <a class="back-link" href="#/">← Все лобби</a>
        <div class="page-head-right">
          <button class="btn btn-ghost btn-small" type="button" data-action="share">🔗 <span class="share-label">Поделиться ссылкой</span></button>
        </div>
      </div>

      <section class="panel lobby-panel">
        <div class="lobby-title-row">
          <div>
            <div class="panel-kicker">🃏 Лобби «Дурак»</div>
            <h1 class="panel-title">Стол ждёт игроков</h1>
          </div>
          <span class="badge badge--lobby">Лобби</span>
        </div>
        <div class="lobby-place">${g.source === 'web' ? 'Создано в браузере' : `Создано в Discord · ${esc(g.guildName || 'сервер')}${g.channelName ? ` · #${esc(g.channelName)}` : ''}`}</div>

        <div class="lobby-mode-row">${modeControl}</div>

        <div class="lobby-players-head">
          <h2>Игроки <span class="muted">${g.players.length} / ${g.maxPlayers}</span></h2>
          <span class="muted">нужно от ${g.minPlayers}</span>
        </div>
        <ul class="lobby-players">${players}</ul>
        ${actions}
        <div class="lobby-share-hint">
          <span class="lobby-share-icon" aria-hidden="true">🔗</span>
          <code>${esc(shareUrl())}</code>
        </div>
      </section>

      <section class="panel panel--soft">
        <h2 class="panel-subtitle">Как играть</h2>
        <ul class="rules-list">
          <li>Колода 36 карт (6–туз), каждому по 6 карт. Козырь — нижняя карта колоды; первым ходит игрок с младшим козырем (на 6 игроков козыря нет).</li>
          <li>Атакующий кладёт карту, защищающийся бьёт её старшей той же масти или козырем. Подкидывать можно карты тех же достоинств, что уже на столе (не больше 6 атак за ход).</li>
          <li>«Бито» — все карты побиты, они уходят в отбой. Если защищающийся берёт, атакующий может подкинуть ещё карты, затем защищающийся забирает всё.</li>
          <li>После хода игроки добирают до 6 карт: атакующий первым, защищающийся последним. Вышедшие из игры выбывают, последний с картами — «дурак».</li>
          <li>${g.allowTransfer ? 'Переводной вариант включён: непобитую атаку можно перевести следующему игроку картой того же достоинства (если у него хватает карт).' : 'Сейчас подкидной вариант — переводить карты нельзя.'}</li>
        </ul>
      </section>
    </div>`;
}

// ─────────────────────────── игра ───────────────────────────

function resultInfo(g, myId) {
  if (g.endReason === 'durak') {
    const loser = g.players.find((p) => p.id === g.loserId);
    const loserName = loser?.name ?? '—';
    if (myId && myId === g.loserId) {
      return { cls: 'lose', emoji: '😅', title: 'Вы — дурак!', text: 'В этот раз карты закончились неудачно. Отыграйтесь в следующей партии!' };
    }
    return {
      cls: 'win',
      emoji: '🏆',
      title: `Дурак — ${loserName}`,
      text: myId && g.players.some((p) => p.id === myId) ? 'Поздравляем, вы обыграли соперников!' : 'Партия завершена.',
    };
  }
  if (g.endReason === 'draw') return { cls: 'draw', emoji: '🤝', title: 'Ничья', text: 'Карты закончились у всех одновременно.' };
  if (g.endReason === 'aborted') return { cls: 'abort', emoji: '🛑', title: 'Игра прервана', text: 'Ведущий остановил партию.' };
  if (g.endReason === 'empty') return { cls: 'abort', emoji: '🚪', title: 'Лобби закрыто', text: 'Все игроки вышли из лобби.' };
  return { cls: 'draw', emoji: '🏁', title: 'Игра завершена', text: '' };
}

function finishedHtml(g) {
  const myId = state.auth.user?.id ?? null;
  const info = resultInfo(g, myId);
  const ordered = [...g.players].sort((a, b) => {
    const aDurak = a.id === g.loserId ? 1 : 0;
    const bDurak = b.id === g.loserId ? 1 : 0;
    return aDurak - bDurak;
  });
  const players = ordered
    .map((p) => {
      const isDurak = p.id === g.loserId;
      const you = p.id === myId;
      let tag;
      if (isDurak) tag = '<span class="result-tag result-tag--durak">😅 дурак</span>';
      else if (g.endReason === 'draw') tag = '<span class="result-tag result-tag--win">🤝 ничья</span>';
      else if (g.endReason === 'durak') tag = '<span class="result-tag result-tag--win">🏆 вышел</span>';
      else tag = '';
      return `
        <li class="lobby-player${you ? ' is-you' : ''}">
          ${avatarHtml(p)}
          <span class="lobby-player-name">${esc(p.name)}${you ? ' <span class="you-tag">вы</span>' : ''}</span>
          ${tag}
        </li>`;
    })
    .join('');

  const actions = [
    myId ? '<button class="btn btn-primary" type="button" data-action="rematch">🔁 Создать новое лобби</button>' : '',
    '<a class="btn btn-ghost" href="#/">На главную</a>',
  ]
    .filter(Boolean)
    .join('');

  return `
    <div class="layout layout--narrow">
      <div class="page-head">
        <a class="back-link" href="#/">← Все лобби</a>
        <div class="page-head-right">
          <button class="btn btn-ghost btn-small" type="button" data-action="share">🔗 <span class="share-label">Поделиться ссылкой</span></button>
        </div>
      </div>
      <section class="panel result-panel result-panel--${info.cls}">
        <div class="result-emoji" aria-hidden="true">${info.emoji}</div>
        <h1 class="result-title">${esc(info.title)}</h1>
        <p class="result-text">${esc(info.text)}</p>
        <div class="result-actions">${actions}</div>
      </section>
      <section class="panel panel--soft">
        <h2 class="panel-subtitle">Итоги партии · ${g.allowTransfer ? 'переводной' : 'подкидной'}</h2>
        <ul class="lobby-players">${players}</ul>
      </section>
    </div>`;
}

function opponentHtml(g, p, myId) {
  const you = p.id === myId;
  const isAttacker = g.status === 'playing' && g.attackerId === p.id;
  const isDefender = g.status === 'playing' && g.defenderId === p.id;
  const isOut = p.out || p.cardCount === 0;
  const isDurak = g.status === 'finished' && g.loserId === p.id;
  let role = '';
  if (g.status === 'playing') {
    if (isAttacker) role = 'Ходит';
    else if (isDefender) role = 'Отбивается';
    else if (isOut) role = 'Вышел';
  } else if (isDurak) {
    role = 'Дурак';
  }
  const cls = [
    'opp',
    isAttacker ? 'opp--atk' : '',
    isDefender ? 'opp--def' : '',
    isOut ? 'opp--out' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const backs = Math.min(3, Math.max(0, p.cardCount));
  const fan = backs
    ? `<div class="opp-fan">${'<i class="pcard pcard--back opp-back"></i>'.repeat(backs)}<span class="opp-count">${p.cardCount}</span></div>`
    : `<div class="opp-fan opp-fan--empty"><span class="opp-count">0</span></div>`;
  return `
    <div class="${cls}">
      <span class="opp-bubble">${role}</span>
      ${avatarHtml(p, 'ava')}
      ${fan}
      <span class="opp-plate">${esc(p.name)}${you ? ' <span class="you-tag">вы</span>' : ''}</span>
    </div>`;
}

const ACTION_META = {
  attack: { label: 'Ходить', cls: 'btn-primary' },
  defend: { label: 'Побить', cls: 'btn-defend' },
  translate: { label: 'Перевести', cls: 'btn-transfer' },
  throw: { label: 'Подкинуть', cls: 'btn-primary' },
  bito: { label: 'Бито', cls: 'btn-primary' },
  take: { label: 'Беру', cls: 'btn-take' },
  pass: { label: 'Хватит', cls: 'btn-primary' },
};

function tableHtml(g) {
  if (g.table.length === 0) return '';
  return g.table
    .map((pair) => {
      const open = !pair.defense;
      return `<div class="pair${open ? ' pair--open' : ''}">
        <div class="pair-attack">${cardHtml(pair.attack)}</div>
        ${pair.defense ? `<div class="pair-defense">${cardHtml(pair.defense)}</div>` : ''}
      </div>`;
    })
    .join('');
}

function deckHtml(g) {
  let trumpHtml = '';
  let note;
  if (g.trumpCard) {
    const suit = parseCard(g.trumpCard)?.suit ?? '';
    trumpHtml = `<div class="trump">${cardHtml(g.trumpCard, { small: true })}</div>`;
    note = `козырь ${SUITS[suit] ?? ''}`;
  } else if (g.trump) {
    const red = RED_SUITS.has(g.trump) ? ' trump-suit--red' : '';
    trumpHtml = `<div class="trump trump--suit"><span class="trump-suit${red}">${SUITS[g.trump]}</span></div>`;
    note = `козырь ${SUITS[g.trump]}`;
  } else {
    note = 'козыря нет';
  }
  const backs = Math.min(3, Math.max(0, g.deckCount));
  return `
    <div class="deck">
      <div class="deck-fan${backs ? '' : ' deck-fan--empty'}">
        ${'<i class="pcard pcard--back deck-back"></i>'.repeat(backs)}<span class="opp-count deck-count">${g.deckCount}</span>
      </div>
      ${trumpHtml}
      <div class="deck-note">${esc(note)}</div>
    </div>`;
}

function gameTableHtml(g) {
  const myId = state.auth.user?.id ?? null;
  const me = state.me?.inGame ? state.me : null;
  const myPlayer = me ? g.players.find((p) => p.id === me.viewerId) : null;
  const actions = me?.actions ?? [];

  // Если выбранная карта больше не доступна для действий — сбрасываем выбор.
  if (state.selected && !actions.some((a) => a.cardId === state.selected)) state.selected = null;

  const opponents = g.players.filter((p) => p.id !== myPlayer?.id);
  const opponentsHtml = opponents.length
    ? opponents.map((p) => opponentHtml(g, p, myPlayer?.id ?? null)).join('')
    : '';

  const TRAY_CLASS = {
    attack: 'tray-btn--amber',
    throw: 'tray-btn--amber',
    defend: 'tray-btn--green',
    translate: 'tray-btn--teal',
    take: 'tray-btn--red',
    bito: 'tray-btn--ghost',
    pass: 'tray-btn--ghost',
  };
  const selectedActions = state.selected ? actions.filter((a) => a.cardId === state.selected) : [];
  const globalActions = actions.filter((a) => !a.cardId);
  const buttons = [];
  for (const action of globalActions) {
    const meta = ACTION_META[action.type] ?? { label: action.type };
    const cls = TRAY_CLASS[action.type] ?? 'tray-btn--ghost';
    buttons.push(
      `<button class="tray-btn ${cls} btn-action" type="button" data-action="play" data-type="${esc(action.type)}">${esc(meta.label)}</button>`,
    );
  }
  for (const action of selectedActions) {
    const meta = ACTION_META[action.type] ?? { label: action.type };
    const label = action.type === 'attack' && g.table.length > 0 ? 'Подкинуть' : meta.label;
    const cls = TRAY_CLASS[action.type] ?? 'tray-btn--amber';
    buttons.push(
      `<button class="tray-btn ${cls} btn-action" type="button" data-action="play" data-type="${esc(action.type)}" data-card="${esc(action.cardId)}">${esc(label)} ${esc(cardLabel(action.cardId))}</button>`,
    );
  }

  let handBlock = '';
  let handCount = 0;
  if (me) {
    const hand = me.hand ?? [];
    handCount = hand.length;
    // Карты в руке накладываются веером: шаг подбирается так, чтобы рука любой длины помещалась в экран.
    const cardW = 80;
    const viewW = document.documentElement.clientWidth || window.innerWidth;
    const avail = Math.min(viewW - 40, 360);
    const step = hand.length > 1 ? Math.min(cardW - 8, (avail - cardW) / (hand.length - 1)) : 72;
    const overlap = Math.round(Math.min(0, step - cardW));
    const center = (hand.length - 1) / 2;
    const rotStep = hand.length > 1 ? Math.min(4.5, 26 / (hand.length - 1)) : 0;
    const cards = hand
      .map((cardId, index) => {
        const playable = actions.some((a) => a.cardId === cardId);
        const selected = state.selected === cardId;
        const cls = ['hand-card', playable ? 'is-playable' : '', selected ? 'is-selected' : ''].filter(Boolean).join(' ');
        const dx = index - center;
        const rot = (dx * rotStep).toFixed(1);
        const lift = Math.min(9, Math.round(dx * dx * 1.6));
        return `<button class="${cls}" type="button" data-action="card" data-card="${esc(cardId)}" ${playable ? '' : 'disabled'} aria-pressed="${selected}" aria-label="${esc(cardLabel(cardId))}${playable ? '' : ' — сейчас недоступна'}" style="--rot:${rot}deg;--lift:${lift}px;--z:${index + 1}">${cardHtml(cardId)}</button>`;
      })
      .join('');
    handBlock = `<div class="hand" id="hand" style="--overlap:${overlap}px">${cards || '<span class="hand-empty">Карт нет — вы вышли из игры 🎉</span>'}</div>`;
  }

  const feed = g.feed.slice(-4).reverse();
  const feedHtml = feed.length
    ? `<details class="game-feed" ${g.status === 'playing' ? '' : 'open'}>
        <summary>Ход игры</summary>
        <ul>${feed.map((item) => `<li>${esc(item.text)}</li>`).join('')}</ul>
      </details>`
    : '';

  const isHost = Boolean(state.auth.user?.id && g.hostId === state.auth.user.id);
  const isMyTurn = Boolean(me && g.turnPlayerId === me.viewerId);
  const person = myPlayer ?? state.auth.user ?? null;

  let meState = '';
  if (myPlayer && g.status === 'playing') {
    if (myPlayer.out || myPlayer.cardCount === 0) meState = 'вышел';
    else if (g.attackerId === myPlayer.id) meState = 'ходите';
    else if (g.defenderId === myPlayer.id) meState = 'отбиваетесь';
  }
  const subParts = [`${handCount} ${plural(handCount, ['карта', 'карты', 'карт'])}`];
  if (meState) subParts.push(meState);

  const trayHtml = me
    ? `<div class="tray${isMyTurn ? ' is-turn' : ''}">
        <div class="me">
          ${person ? avatarHtml(person, 'ava ava--me') : ''}
          <div class="me-text">
            <div class="me-name">${esc(person?.name || 'Вы')}</div>
            <div class="me-sub">${esc(subParts.join(' · '))}</div>
          </div>
        </div>
        ${buttons.length ? `<div class="action-bar tray-actions">${buttons.join('')}</div>` : ''}
      </div>`
    : '';

  return `
    <div class="layout layout--wide">
      <div class="page-head page-head--compact table-head">
        <a class="back-link" href="#/">← Все лобби</a>
        <div class="page-head-right">
          <span class="table-mode">${modeBadgeHtml(g)}</span>
          <button class="btn btn-ghost btn-small btn-icon-mobile" type="button" data-action="share" aria-label="Поделиться ссылкой">🔗 <span class="share-label">Поделиться</span></button>
          ${isHost ? '<button class="btn btn-ghost btn-small btn-abort btn-icon-mobile" type="button" data-action="abort" aria-label="Прервать игру">🛑 <span class="abort-label">Прервать</span></button>' : ''}
        </div>
      </div>

      <section class="table-panel${isMyTurn ? ' is-my-turn' : ''}">
        ${opponentsHtml ? `<div class="opps" aria-label="Соперники">${opponentsHtml}</div>` : ''}
        <div class="felt-row">
          ${deckHtml(g)}
          <div class="felt${g.table.length === 0 ? ' felt--empty' : ''}" aria-label="Карты на столе">
            <div class="table-cards">${tableHtml(g)}</div>
          </div>
        </div>
        ${me ? `<div class="dock">${handBlock}${trayHtml}</div>` : ''}
        ${feedHtml}
        ${myPlayer ? '' : '<div class="spectator-note">👀 Вы наблюдаете за игрой. Присоединиться можно только в лобби до старта.</div>'}
      </section>
    </div>`;
}

function notFoundHtml(message) {
  return `
    <div class="layout layout--narrow">
      <section class="panel result-panel">
        <div class="result-emoji" aria-hidden="true">🃏</div>
        <h1 class="result-title">Игра не найдена</h1>
        <p class="result-text">${esc(message)}</p>
        <div class="result-actions">
          <a class="btn btn-primary" href="#/">На главную</a>
        </div>
      </section>
    </div>`;
}

function renderApp() {
  if (state.view === 'home') {
    renderHome();
    return;
  }
  if (state.removed) {
    app.innerHTML = notFoundHtml('Лобби закрыто или игра уже удалена.');
    return;
  }
  if (!state.game) {
    app.innerHTML = `
      <div class="layout layout--narrow">
        <div class="loading-card"><span class="spinner" aria-hidden="true"></span> Загружаем игру…</div>
      </div>`;
    return;
  }
  const g = state.game;
  if (g.status === 'lobby') {
    app.innerHTML = lobbyHtml(g);
    document.title = 'Лобби «Дурак» — карточная игра';
    return;
  }
  if (g.status === 'finished') {
    app.innerHTML = finishedHtml(g);
    document.title = 'Итоги «Дурака»';
    return;
  }
  // Перед перерисовкой запоминаем прокрутку руки, чтобы она не прыгала на телефоне.
  const handEl = document.getElementById('hand');
  const handScroll = handEl ? handEl.scrollLeft : 0;
  app.innerHTML = gameTableHtml(g);
  document.title = 'Дурак — идёт игра';
  const newHand = document.getElementById('hand');
  if (newHand && handScroll) newHand.scrollLeft = handScroll;
}

function scheduleRender() {
  if (state.renderQueued) return;
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    renderApp();
  });
}

// ─────────────────────────── SSE ───────────────────────────

function closeStream() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
}

function openStream(id) {
  closeStream();
  setLive('connecting', 'подключение…');
  const es = new EventSource(`/api/durak/games/${encodeURIComponent(id)}/events`);
  state.es = es;
  es.addEventListener('state', (event) => {
    if (state.es !== es) return;
    try {
      state.game = JSON.parse(event.data);
      state.removed = false;
      setLive('live', 'на связи');
      scheduleRender();
    } catch {
      // ignore
    }
  });
  es.addEventListener('private', (event) => {
    if (state.es !== es) return;
    try {
      state.me = JSON.parse(event.data);
      scheduleRender();
    } catch {
      // ignore
    }
  });
  es.addEventListener('removed', () => {
    if (state.es !== es) return;
    state.removed = true;
    state.game = null;
    state.me = null;
    closeStream();
    setLive('offline', 'игра закрыта');
    scheduleRender();
  });
  es.onerror = () => {
    if (state.es === es) setLive('offline', 'переподключение…');
  };
}

// ─────────────────────────── действия ───────────────────────────

async function createLobby(allowTransfer) {
  try {
    const data = await apiRequest('/api/durak/games', { method: 'POST', body: { allowTransfer: Boolean(allowTransfer) } });
    state.selected = null;
    if (location.hash === `#/game/${data.id}`) await enterGame(data.id);
    else location.hash = `#/game/${data.id}`;
  } catch (error) {
    toast(error.message);
  }
}

async function gameAction(path, body) {
  if (!state.gameId) return null;
  try {
    return await apiRequest(`/api/durak/games/${encodeURIComponent(state.gameId)}/${path}`, { method: 'POST', body });
  } catch (error) {
    toast(error.message);
    return null;
  }
}

async function playAction(type, cardId) {
  const data = await gameAction('action', cardId ? { type, cardId } : { type });
  if (data) state.selected = null;
}

async function logout() {
  try {
    await apiRequest('/auth/logout', { method: 'POST', body: {} });
  } catch {
    // ignore
  }
  closeStream();
  location.hash = '#/';
  location.reload();
}

async function handleClick(event) {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const action = el.dataset.action;

  switch (action) {
    case 'logout':
      event.preventDefault();
      await logout();
      break;
    case 'create-lobby':
      await createLobby(state.homeTransfer);
      break;
    case 'rematch':
      if (state.game) await createLobby(state.game.allowTransfer);
      break;
    case 'card': {
      const cardId = el.dataset.card;
      state.selected = state.selected === cardId ? null : cardId;
      renderApp();
      break;
    }
    case 'play':
      await playAction(el.dataset.type, el.dataset.card || undefined);
      break;
    case 'join': {
      const data = await gameAction('join', {});
      if (data) toast('Вы присоединились к лобби', 'success');
      break;
    }
    case 'start': {
      const data = await gameAction('start', {});
      if (data) state.selected = null;
      break;
    }
    case 'leave': {
      if (!state.gameId) break;
      const wasHost = state.game?.hostId === state.auth.user?.id;
      if (wasHost && state.game?.players.length > 1) {
        if (!window.confirm('Закрыть лобби для всех? Остальные игроки не смогут начать игру.')) break;
      }
      const data = await gameAction('leave', {});
      if (data) {
        if (data.closed) {
          closeStream();
          state.game = null;
          state.removed = true;
          location.hash = '#/';
        }
        toast(wasHost ? 'Лобби закрыто' : 'Вы покинули лобби', 'success');
      }
      break;
    }
    case 'set-transfer': {
      const value = el.dataset.value === '1';
      if (state.game && state.game.allowTransfer === value) break;
      await gameAction('transfer', { allowTransfer: value });
      break;
    }
    case 'share':
      await shareGame(el);
      break;
    case 'abort': {
      if (!window.confirm('Прервать игру для всех игроков?')) break;
      await gameAction('abort', {});
      break;
    }
    default:
      break;
  }
}

// ─────────────────────────── маршрутизация ───────────────────────────

function parseHash() {
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);
  if (parts[0] === 'game' && parts[1]) {
    try {
      return { view: 'game', id: decodeURIComponent(parts[1]) };
    } catch {
      return { view: 'home' };
    }
  }
  return { view: 'home' };
}

async function enterGame(id) {
  state.view = 'game';
  state.gameId = id;
  state.game = null;
  state.me = null;
  state.removed = false;
  state.selected = null;
  renderApp();
  openStream(id);
}

function stopHomePolling() {
  if (state.homeTimer) {
    clearInterval(state.homeTimer);
    state.homeTimer = null;
  }
}

async function handleRoute() {
  const route = parseHash();
  stopHomePolling();
  if (route.view === 'home') {
    closeStream();
    state.view = 'home';
    state.gameId = null;
    state.game = null;
    state.me = null;
    state.removed = false;
    state.selected = null;
    renderApp();
    setLive('connecting', 'подключение…');
    await loadHomeGames();
    state.homeTimer = setInterval(loadHomeGames, 4000);
    return;
  }
  await enterGame(route.id);
}

async function init() {
  renderTopbar();
  await refreshMe();
  renderTopbar();
  document.addEventListener('click', handleClick);
  document.addEventListener('change', (event) => {
    if (event.target?.id === 'homeTransfer') state.homeTransfer = Boolean(event.target.checked);
  });
  // Пересобираем веер карт при изменении ширины окна (поворот телефона, ресайз).
  let lastInnerWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastInnerWidth) return;
    lastInnerWidth = window.innerWidth;
    if (state.view === 'game' && state.game?.status === 'playing') scheduleRender();
  });
  window.addEventListener('hashchange', () => {
    handleRoute().catch((error) => console.error(error));
  });
  await handleRoute();
}

init().catch((error) => {
  console.error(error);
  app.innerHTML = notFoundHtml('Не удалось загрузить страницу. Обновите её, пожалуйста.');
});
