// Клиент сайта: игра в браузере (вход через Discord, лобби, свои карты, голосование,
// панель ведущего) + публичное зеркало партии в реальном времени.

const app = document.getElementById('app');
const topbar = document.getElementById('topbar');

const TOTAL_CARDS = 6;

const STATUS_LABELS = {
  lobby: 'Лобби',
  reveal: 'Раскрытие карт',
  voting: 'Голосование',
  finished: 'Завершена',
};

const FEED_ICONS = {
  lobby: '☢️',
  join: '➕',
  leave: '🚪',
  start: '🎬',
  round: '📰',
  reveal: '🔓',
  phase: '🗳️',
  vote: '📊',
  exile: '💀',
  revote: '⚖️',
  noexile: '🤝',
  finish: '🏁',
};

const CARD_EMOJI = {
  profession: '🛠️',
  health: '❤️',
  hobby: '🎯',
  phobia: '😱',
  baggage: '🎒',
  secret: '🤫',
};

const state = {
  view: 'home',
  gameId: null,
  game: null,
  /** Приватное состояние игрока (его карты, доступные действия) из SSE-события `private`. */
  me: null,
  auth: { loaded: false, configured: false, user: null },
  homeGames: [],
  homeSignature: '',
  homeLoaded: false,
  homeTimer: null,
  es: null,
  cardsSeen: new Set(),
  feedSeen: new Set(),
  liveStatus: 'connecting',
  liveText: 'подключение…',
  renderQueued: false,
};
let navSeq = 0;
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

function clockTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function statusKey(g) {
  if (g.status !== 'finished') return g.status;
  return g.endReason === 'aborted' || g.endReason === 'empty' ? 'aborted' : 'finished';
}

function statusLabel(g) {
  if (g.status === 'finished') {
    if (g.endReason === 'survivors') return 'Победа';
    if (g.endReason === 'aborted') return 'Прервана';
    if (g.endReason === 'empty') return 'Лобби закрыто';
    return 'Завершена';
  }
  return STATUS_LABELS[g.status] ?? g.status;
}

function badgeHtml(g) {
  const key = statusKey(g);
  return `<span class="badge badge--${key}">${esc(statusLabel(g))}</span>`;
}

function sourceLabel(g) {
  return g.source === 'web' ? 'Браузер' : g.guildName || 'Discord';
}

/** Ссылка на вход через Discord с возвратом на текущую страницу (включая hash). */
function loginHref() {
  const next = location.hash ? `/${location.hash}` : '/';
  return `/auth/discord?next=${encodeURIComponent(next)}`;
}

function toast(message, kind = 'error') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.className = `toast toast--${kind} is-visible`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, 4600);
}

// ─────────────────────────── сеть: вход и API ───────────────────────────

async function refreshMe() {
  const previousId = state.auth.user?.id ?? null;
  try {
    const res = await fetch('/api/me', { cache: 'no-store' });
    if (!res.ok) throw new Error(`bad status ${res.status}`);
    const data = await res.json();
    state.auth = {
      loaded: true,
      configured: Boolean(data.configured),
      user: data.user ?? null,
    };
  } catch {
    state.auth = { ...state.auth, loaded: true };
  }
  if (!state.auth.user && previousId) state.me = null;
  return state.auth;
}

async function apiRequest(path, { method = 'POST', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new Error('Нет связи с сервером. Проверьте, что бот запущен.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // ответ без JSON
  }
  if (!res.ok) {
    const error = new Error(data?.message || 'Не удалось выполнить действие.');
    error.status = res.status;
    error.code = data?.error;
    if (res.status === 401) {
      await refreshMe();
      renderTopbar();
      if (state.view === 'game') queueGameRender();
      else renderHome();
    }
    throw error;
  }
  return data;
}

// ─────────────────────────── шапка и индикатор связи ───────────────────────────

function renderTopbar() {
  const { configured, user } = state.auth;
  let account = '';
  if (user) {
    account = `
      <span class="user-chip" title="Вы вошли через Discord">
        ${avatarHtml(user, 'avatar--sm')}
        <span class="user-chip-name">${esc(user.name)}</span>
      </span>
      <button class="btn-ghost btn-logout" type="button" data-action="logout">Выйти</button>`;
  } else if (configured) {
    account = `<a class="btn-login" href="${esc(loginHref())}"><span aria-hidden="true">💬</span><span class="login-long">Войти через Discord</span><span class="login-short">Войти</span></a>`;
  } else {
    account = `<span class="auth-hint" title="Добавьте DISCORD_CLIENT_SECRET в .env и Redirect URL в Discord Developer Portal">Вход не настроен</span>`;
  }
  topbar.innerHTML = `
    <div class="topbar-inner">
      <a class="brand" href="#/">
        <span class="brand-mark">☢️</span>
        <span class="brand-text">
          <span class="brand-name">Бункер</span>
          <span class="brand-sub">игра и зеркало</span>
        </span>
      </a>
      <div class="topbar-right">
        <a class="topbar-link topbar-durak-link" href="/durak/" title="Дурак — карточная игра"><span aria-hidden="true">🃏</span><span class="topbar-durak-text">Дурак</span></a>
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

// ─────────────────────────── общие элементы ───────────────────────────

function avatarHtml(person, extraClass = '') {
  const name = (person?.name || '?').trim();
  const initial = esc(name.charAt(0).toUpperCase() || '?');
  const cls = `avatar ${extraClass}`.trim();
  if (person?.avatar) {
    return `<span class="${cls}"><img src="${esc(person.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />${initial}</span>`;
  }
  return `<span class="${cls}">${initial}</span>`;
}

function avatarStack(players) {
  const shown = players.slice(0, 5);
  const more = players.length - shown.length;
  return `<div class="avatar-stack">${shown
    .map((p) => avatarHtml(p, `avatar--sm${p.alive === false ? ' avatar--exiled' : ''}`))
    .join('')}${more > 0 ? `<span class="avatar-stack-more">+${more}</span>` : ''}</div>`;
}

// ─────────────────────────── главная страница ───────────────────────────

/** Кнопка «создать лобби» или приглашение войти — в зависимости от входа. */
function homeCtaHtml(cls = '') {
  if (state.auth.user) {
    return `<button class="${cls}" type="button" data-action="create-lobby">➕ Создать лобби<span class="cta-extra"> в браузере</span></button>`;
  }
  if (state.auth.configured) {
    return `<a class="${cls}" href="${esc(loginHref())}">💬 Войти через Discord<span class="cta-extra">, чтобы играть</span></a>`;
  }
  return '';
}

function heroHtml() {
  const cta = homeCtaHtml('btn-primary btn-hero');
  return `
    <section class="hero">
      <div class="hero-kicker">☢️ Игра для Discord и браузера</div>
      <h1>Бункер<br /><span class="accent">в реальном времени</span></h1>
      <p class="hero-sub">Играйте в Discord или прямо здесь, в браузере: лобби, шесть скрытых карт, раскрытия, тайные голосования и изгнания. Зеркало показывает партию в реальном времени и не раскрывает чужие секреты.</p>
      <div class="hero-actions">
        ${
          cta ||
          '<span class="hero-note">Вход через браузер не настроен — создавайте игру в Discord, а здесь следите за партией.</span>'
        }
      </div>
      <div class="hero-steps">
        <div class="step"><span class="step-num">1</span><span>Войди через Discord или напиши <code>/бункер</code> в канале</span></div>
        <div class="step"><span class="step-num">2</span><span>Создай лобби в браузере или присоединись к игре из Discord</span></div>
        <div class="step"><span class="step-num">3</span><span>Раскрывай карты, голосуй и следи за партией в реальном времени</span></div>
      </div>
    </section>`;
}

function gameCardHtml(g) {
  const placeParts = [sourceLabel(g)];
  if (g.channelName) placeParts.push(`#${g.channelName}`);
  if (g.hostName) placeParts.push(`ведущий ${g.hostName}`);
  const place = placeParts.map(esc).join(' · ');

  let title = g.catastrophe || 'Игра «Бункер»';
  if (g.status === 'lobby') title = 'Лобби открыто';

  let line1 = '';
  let line2 = '';
  if (g.status === 'lobby') {
    line1 = `Игроков: ${g.playerCount}`;
    line2 = `мест в бункере: ${g.capacity}`;
  } else if (g.status === 'finished') {
    if (g.endReason === 'survivors' && g.winners.length > 0) {
      line1 = `Победители: ${g.winners.map((w) => w.name).join(', ')}`;
      line2 = `раундов: ${g.round} · мест: ${g.capacity}`;
    } else {
      line1 = g.endReason === 'aborted' ? 'Игра прервана' : 'Лобби закрыто';
      line2 = g.playerCount ? `игроков: ${g.playerCount}` : '';
    }
  } else {
    line1 = `В бункере: ${g.aliveCount} из ${g.playerCount}`;
    line2 = `раунд ${g.round} · мест: ${g.capacity}`;
  }

  return `
    <a class="game-card" href="#/game/${encodeURIComponent(g.id)}">
      <div class="game-card-top">${badgeHtml(g)}<span class="game-time">${esc(timeAgo(g.updatedAt))}</span></div>
      <h3>${esc(title)}</h3>
      <div class="game-place">${place}</div>
      <div class="game-card-bottom">
        ${avatarStack(g.players)}
        <div class="game-stats"><strong>${esc(line1)}</strong><span>${esc(line2)}</span></div>
      </div>
    </a>`;
}

function emptyHomeHtml() {
  const cta = homeCtaHtml('btn-primary');
  return `
    <div class="empty-state">
      <div class="empty-emoji">☢️</div>
      <h3>Сейчас никто не играет</h3>
      <p>Создайте лобби в браузере или запустите игру в Discord командой <code>/бункер</code> — она сразу появится здесь.</p>
      ${cta ? `<div class="empty-cta">${cta}</div>` : ''}
    </div>`;
}

function renderHome() {
  const active = state.homeGames.filter((g) => g.status !== 'finished');
  const finished = state.homeGames.filter((g) => g.status === 'finished').slice(0, 6);
  const quickCreate = state.auth.user
    ? '<span class="section-action"><button class="btn-primary btn-small" type="button" data-action="create-lobby">➕ <span class="quick-long">Создать лобби</span><span class="quick-short">Лобби</span></button></span>'
    : '';

  app.innerHTML = `
    <div class="layout">
      ${heroHtml()}
      <a class="promo-card" href="/durak/">
        <span class="promo-emoji" aria-hidden="true">🃏</span>
        <span class="promo-body">
          <span class="promo-kicker">Ещё одна игра · колода 36 карт · 2–6 игроков</span>
          <span class="promo-title">Дурак — карточная игра с друзьями</span>
          <span class="promo-text">Подкидной или переводной, лобби по ссылке или командой <code>/дурак</code> в Discord. Удобно играть с телефона.</span>
        </span>
        <span class="promo-cta">Играть <span aria-hidden="true">→</span></span>
      </a>
      <section class="section">
        <div class="section-head"><h2>Активные игры</h2><span class="section-count">${active.length}</span>${quickCreate}</div>
        ${active.length > 0 ? `<div class="games-grid">${active.map(gameCardHtml).join('')}</div>` : emptyHomeHtml()}
      </section>
      ${
        finished.length > 0
          ? `<section class="section">
              <div class="section-head"><h2>Недавно завершённые</h2><span class="section-count">${finished.length}</span></div>
              <div class="games-grid">${finished.map(gameCardHtml).join('')}</div>
            </section>`
          : ''
      }
    </div>`;
  document.title = 'Бункер — игра для Discord и браузера';
}

async function loadHomeGames() {
  if (state.view !== 'home') return;
  try {
    const res = await fetch('/api/games', { cache: 'no-store' });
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
    if (!state.homeLoaded) {
      app.innerHTML = `
        <div class="layout">
          <div class="not-found">
            <div class="not-found-emoji">📡</div>
            <h1>Сервер недоступен</h1>
            <p>Не удалось получить список игр. Проверьте, что бот запущен, — страница обновится сама, когда связь появится.</p>
          </div>
        </div>`;
    }
  }
}

// ─────────────────────────── страница игры: шапка ───────────────────────────

function gameTitle(g) {
  if (g.status === 'finished') {
    if (g.endReason === 'survivors') return 'Бункер — победа!';
    if (g.endReason === 'aborted') return 'Бункер — игра прервана';
  }
  if (g.catastrophe) return `Бункер — ${g.catastrophe.title}`;
  return `Бункер — ${statusLabel(g)}`;
}

function gameHeadHtml(g) {
  const round = g.round > 0 ? `<span class="round-tag">Раунд ${g.round}</span>` : '';
  const placeParts = [sourceLabel(g)];
  if (g.channelName) placeParts.push(`#${g.channelName}`);
  const place = placeParts.map(esc).join(' · ');
  return `
    <div class="game-head">
      <div>
        <div class="game-title-row">${badgeHtml(g)}${round}</div>
        <div class="game-meta">${place} · обновлено <span id="updatedAgo">${esc(timeAgo(g.updatedAt))}</span></div>
      </div>
      <button class="btn-copy" id="copyLink" data-action="copy-link" type="button">🔗 ${esc(shareLabel())}</button>
    </div>`;
}

// ─────────────────────────── лобби ───────────────────────────

function lobbyPlayerCardHtml(g, p) {
  const isHost = p.id === g.hostId;
  const isYou = p.id === state.auth.user?.id;
  return `
    <div class="player-card${isHost ? ' is-host' : ''}${isYou ? ' is-you' : ''}">
      <div class="player-head">
        ${avatarHtml(p, 'avatar--lg')}
        <div class="player-info">
          <div class="player-name">${esc(p.name)}</div>
          <div class="player-sub">
            ${isHost ? '<span class="pill pill--host">👑 Ведущий</span>' : '<span class="pill pill--wait">Игрок</span>'}
            ${isYou ? '<span class="pill pill--you">Это вы</span>' : ''}
          </div>
        </div>
      </div>
    </div>`;
}

/** Панель участия в лобби: вход, выход, места ➖/➕, старт. */
function lobbyActionPanelHtml(g) {
  const { configured, user } = state.auth;
  if (!configured && !user) return '';

  if (!user) {
    return `
      <section class="panel action-panel">
        <div class="action-grid">
          <div class="action-block">
            <div class="panel-title">🎮 Хотите играть?</div>
            <p class="action-text">Войдите через Discord — и сможете присоединиться к лобби, раскрывать карты и голосовать прямо на сайте. Аккаунт Discord нужен, чтобы никто не мог играть за вас.</p>
          </div>
          <div class="action-side">
            <a class="btn-primary" href="${esc(loginHref())}">💬 Войти через Discord</a>
            <div class="action-hint">${
              g.source === 'web'
                ? 'Это лобби создано в браузере — войти может любой обладатель ссылки.'
                : 'Игра из Discord: войти на сайте может участник этого сервера.'
            }</div>
          </div>
        </div>
      </section>`;
  }

  const joined = g.players.some((p) => p.id === user.id);
  const isHost = g.hostId === user.id;
  const full = g.playerCount >= g.maxPlayers;
  const canDec = g.playerCount >= 2 && g.capacity > 1;
  const canInc = g.playerCount >= 2 && g.capacity < g.playerCount - 1;
  const canStart = g.playerCount >= g.minPlayers;
  const hostName = g.players.find((p) => p.id === g.hostId)?.name ?? '—';

  let mainBlock;
  if (!joined) {
    mainBlock = `
      <div class="action-block">
        <div class="eyebrow">Вы вошли как ${esc(user.name)}</div>
        <h3 class="action-heading">Присоединиться к лобби?</h3>
        <p class="action-text">${
          full
            ? `Лобби уже заполнено — максимум ${g.maxPlayers} игроков.`
            : `Займите место в бункере. Свободно мест: ${g.maxPlayers - g.playerCount}.`
        }</p>
        <div class="action-row">
          <button class="btn-primary" type="button" data-action="join" ${full ? 'disabled' : ''}>➕ Присоединиться</button>
        </div>
      </div>`;
  } else if (isHost) {
    mainBlock = `
      <div class="action-block">
        <div class="eyebrow">Вы ведущий</div>
        <h3 class="action-heading">Управление лобби</h3>
        <p class="action-text">Позовите друзей: отправьте им ссылку на эту страницу или попросите нажать «Войти» в сообщении лобби в Discord. Когда все соберутся — начинайте.</p>
        <div class="cap-control" title="Число мест в бункере">
          <span class="cap-label">Мест в бункере</span>
          <button class="cap-btn" type="button" data-action="cap-" aria-label="Уменьшить число мест" ${canDec ? '' : 'disabled'}>➖</button>
          <span class="cap-value">${g.capacity}</span>
          <button class="cap-btn" type="button" data-action="cap+" aria-label="Увеличить число мест" ${canInc ? '' : 'disabled'}>➕</button>
          <span class="cap-hint">игроков: ${g.playerCount}</span>
        </div>
        <div class="action-row">
          <button class="btn-primary" type="button" data-action="start" ${canStart ? '' : 'disabled'}>▶️ Начать игру</button>
          <button class="btn-secondary" type="button" data-action="copy-link">🔗 ${esc(shareLabel())}</button>
          <button class="btn-ghost btn-danger-ghost" type="button" data-action="leave">🚪 Выйти из лобби</button>
        </div>
        ${
          canStart
            ? ''
            : `<div class="action-hint">Для старта нужно минимум ${g.minPlayers} ${plural(g.minPlayers, ['игрок', 'игрока', 'игроков'])} — сейчас ${g.playerCount}.</div>`
        }
      </div>`;
  } else {
    mainBlock = `
      <div class="action-block">
        <div class="eyebrow">Вы в лобби</div>
        <h3 class="action-heading">Ждём ведущего</h3>
        <p class="action-text">Вы присоединились как <strong>${esc(user.name)}</strong>. Игра начнётся, когда ведущий нажмёт «Начать игру».</p>
        <div class="action-row">
          <button class="btn-ghost btn-danger-ghost" type="button" data-action="leave">🚪 Выйти из лобби</button>
        </div>
      </div>`;
  }

  return `
    <section class="panel action-panel">
      <div class="action-grid">
        ${mainBlock}
        <div class="action-side action-side--kv">
          <div class="action-kv"><span>Ведущий</span><strong>${esc(hostName)}</strong></div>
          <div class="action-kv"><span>Игроков</span><strong>${g.playerCount} / ${g.maxPlayers}</strong></div>
          <div class="action-kv"><span>Мест в бункере</span><strong>${g.capacity}</strong></div>
          <div class="action-kv"><span>Минимум для старта</span><strong>${g.minPlayers} ${plural(g.minPlayers, ['игрок', 'игрока', 'игроков'])}</strong></div>
        </div>
      </div>
    </section>`;
}

function gameLobbyHtml(g, newFeed = []) {
  const capacity = g.capacity;
  const playersWord = plural(g.playerCount, ['игрок', 'игрока', 'игроков']);
  const seatsWord = plural(capacity, ['место', 'места', 'мест']);

  return `
    <section class="lobby-hero panel">
      <div class="lobby-icon">☢️</div>
      <h1>Лобби открыто</h1>
      <p class="lobby-pitch">Ведущий собирает игроков. В бункере <strong>${capacity} ${seatsWord}</strong> на ${g.playerCount} ${playersWord}. Присоединяйтесь здесь на сайте или кнопкой «Войти» в Discord — игра начнётся, когда ведущий нажмёт «Начать игру».</p>
      <div class="lobby-tags">
        <span class="lobby-tag">👑 Ведущий: ${esc(g.players.find((p) => p.id === g.hostId)?.name ?? '—')}</span>
        <span class="lobby-tag">Минимум игроков: ${g.minPlayers}</span>
        <span class="lobby-tag">Максимум ${g.maxPlayers} игроков</span>
      </div>
    </section>
    ${lobbyActionPanelHtml(g)}
    <div class="columns">
      <div class="main-col">
        <section class="panel">
          <div class="panel-title">👥 Игроки <span class="panel-count">${g.playerCount}/${g.maxPlayers}</span></div>
          <div class="players-grid">${g.players.map((p) => lobbyPlayerCardHtml(g, p)).join('')}</div>
        </section>
      </div>
      <aside class="side">
        <section class="panel">
          <div class="panel-title">📖 Как играть</div>
          <ol class="rules-list">
            <li>У каждого игрока 6 карт: профессия, здоровье, хобби, фобия, багаж и секрет. Их видит только владелец.</li>
            <li>Каждый раунд вы раскрываете одну свою карту — навсегда.</li>
            <li>Затем тайное голосование: кого изгнать из бункера. Изгнанный выбывает, его карты раскрываются.</li>
            <li>Когда в бункере останется столько людей, сколько в нём мест, они побеждают.</li>
          </ol>
        </section>
        ${feedPanelHtml(g, newFeed)}
      </aside>
    </div>`;
}

// ─────────────────────────── страница игры: публичные блоки ───────────────────────────

function winBannerHtml(g) {
  const winners = g.winners;
  return `
    <section class="win-banner">
      <div class="win-emoji">🎉</div>
      <div>
        <div class="eyebrow">Победа</div>
        <h2>${esc(winners.map((w) => w.name).join(', '))} ${winners.length === 1 ? 'остаётся' : 'остаются'} в бункере!</h2>
        <div class="win-players">
          ${winners.map((w) => `<span class="win-player">${avatarHtml(w, 'avatar--sm')}${esc(w.name)}</span>`).join('')}
        </div>
      </div>
    </section>`;
}

function playerCardHtml(g, p, newCards) {
  const finished = g.status === 'finished';
  const isWinner = finished && g.endReason === 'survivors' && g.winners.some((w) => w.id === p.id);
  const isYou = p.id === state.auth.user?.id;

  const classes = ['player-card'];
  if (p.id === g.hostId) classes.push('is-host');
  if (!p.alive) classes.push('is-exiled');
  if (isWinner) classes.push('is-winner');
  if (isYou) classes.push('is-you');

  let pill = '';
  if (!p.alive) {
    pill = `<span class="pill pill--exiled">💀 Изгнан(а) в раунде ${p.exiledRound}</span>`;
  } else if (isWinner) {
    pill = '<span class="pill pill--winner">🏆 Победитель</span>';
  } else if (finished) {
    pill = '<span class="pill pill--wait">🏠 Был(а) в бункере</span>';
  } else if (g.status === 'reveal') {
    pill = p.revealedThisRound
      ? '<span class="pill pill--done">✅ Карта раскрыта</span>'
      : '<span class="pill pill--wait">⏳ Ждём раскрытия</span>';
  } else if (g.status === 'voting') {
    pill = p.voted
      ? '<span class="pill pill--voted">🗳️ Голос отдан</span>'
      : '<span class="pill pill--wait">⏳ Выбирает</span>';
  }

  let cardsHtml = '';
  if (p.cardsDealt) {
    const rows = [];
    for (const card of p.cards) {
      const key = `${p.id}:${card.key}`;
      const isNew = !state.cardsSeen.has(key);
      if (isNew) newCards.push(key);
      rows.push(`
        <div class="card-row is-revealed cat-${esc(card.key)}${isNew ? ' is-new' : ''}">
          <span class="card-emoji">${esc(card.emoji)}</span>
          <span class="card-label">${esc(card.label)}</span>
          <span class="card-value">${esc(card.value)}</span>
        </div>`);
    }
    const hidden = Math.max(0, TOTAL_CARDS - p.cards.length);
    for (let i = 0; i < hidden; i += 1) {
      rows.push(`
        <div class="card-row is-hidden">
          <span class="card-emoji">🔒</span>
          <span class="card-label">Скрыто</span>
          <span class="card-value">•••</span>
        </div>`);
    }
    cardsHtml = `<div class="cards">${rows.join('')}</div>`;
  }

  return `
    <article class="${classes.join(' ')}">
      <div class="player-head">
        ${avatarHtml(p, `avatar--lg${p.alive ? '' : ' avatar--exiled'}`)}
        <div class="player-info">
          <div class="player-name">${esc(p.name)}</div>
          <div class="player-sub">
            ${p.id === g.hostId ? '<span class="pill pill--host">👑 Ведущий</span>' : ''}
            ${isYou ? '<span class="pill pill--you">Это вы</span>' : ''}
            ${pill}
          </div>
        </div>
      </div>
      ${cardsHtml}
    </article>`;
}

function votePanelHtml(g) {
  if (g.status === 'voting' && g.voting) {
    const v = g.voting;
    const pct = v.totalVoters > 0 ? Math.round((v.votedCount / v.totalVoters) * 100) : 0;
    const candidateNames = v.candidates
      ? v.candidates.map((id) => g.players.find((p) => p.id === id)?.name ?? '—').join(', ')
      : '';
    return `
      <section class="panel vote-panel">
        <div class="panel-title">🗳️ Голосование <span class="panel-count">${v.votedCount}/${v.totalVoters}</span></div>
        ${v.isRevote ? `<div class="revote-note">⚖️ Переголосование${candidateNames ? `: ${esc(candidateNames)}` : ''}</div>` : ''}
        <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
        <div class="vote-caption">Проголосовало <strong>${v.votedCount}</strong> из <strong>${v.totalVoters}</strong></div>
        <p class="vote-hint">Голоса тайные и откроются, когда проголосуют все (или ведущий завершит голосование досрочно).</p>
      </section>`;
  }

  const r = g.lastVoteResult;
  if (!r) return '';

  const maxCount = Math.max(1, ...r.tally.map((t) => t.count));
  const rows = r.tally
    .filter((t) => t.count > 0)
    .map(
      (t) => `
        <div class="result-row">
          <div class="result-top"><span class="result-name">${esc(t.name)}</span><span class="result-count">${t.count}</span></div>
          <div class="result-bar"><span style="width:${Math.round((t.count / maxCount) * 100)}%"></span></div>
          <div class="result-voters">${t.voters.length > 0 ? `За: ${esc(t.voters.join(', '))}` : '—'}</div>
        </div>`,
    )
    .join('');

  let outcomeHtml = '';
  let outcomeClass = '';
  if (r.type === 'revote') {
    outcomeHtml = `⚖️ Ничья — назначено переголосование между <strong>${esc(r.tied.map((t) => t.name).join(' и '))}</strong>.`;
  } else if (r.type === 'noexile') {
    outcomeHtml = '🤝 Ничья — в этом раунде никто не покинул бункер.';
  } else if (r.byChance) {
    outcomeHtml = `🎲 Жребий выбрал: <strong>${esc(r.exiled.name)}</strong> покидает бункер.`;
    outcomeClass = ' result-outcome--chance';
  } else {
    outcomeHtml = `💀 <strong>${esc(r.exiled.name)}</strong> изгнан(а) из бункера.`;
    outcomeClass = ' result-outcome--exile';
  }

  const next =
    r.nextRound && g.status !== 'finished'
      ? `<div class="result-next">Далее — раунд ${r.nextRound}${r.event ? `: «${esc(r.event)}»` : ''}</div>`
      : '';

  return `
    <section class="panel vote-panel">
      <div class="panel-title">📊 Итоги голосования <span class="panel-count">раунд ${r.round}</span></div>
      <div class="result-list">${rows}</div>
      <div class="result-outcome${outcomeClass}">${outcomeHtml}${next}</div>
    </section>`;
}

function feedPanelHtml(g, newFeed) {
  const items = [...g.feed].reverse();
  const list = items
    .map((entry) => {
      const isNew = !state.feedSeen.has(entry.id);
      if (isNew) newFeed.push(entry.id);
      const icon =
        entry.type === 'reveal' && CARD_EMOJI[entry.cardKey]
          ? CARD_EMOJI[entry.cardKey]
          : FEED_ICONS[entry.type] || '•';
      return `
        <li class="feed-item feed-item--${esc(entry.type)}${isNew ? ' is-new' : ''}">
          <span class="feed-icon">${icon}</span>
          <div class="feed-body">
            <div class="feed-text">${esc(entry.text)}</div>
            <div class="feed-meta">${entry.round > 0 ? `Раунд ${entry.round} · ` : ''}${esc(clockTime(entry.ts))}</div>
          </div>
        </li>`;
    })
    .join('');

  return `
    <section class="panel">
      <div class="panel-title">📜 Хроника <span class="panel-count">${items.length}</span></div>
      <ul class="feed">${list || '<li class="feed-item"><div class="feed-body"><div class="feed-text">Пока тихо…</div></div></li>'}</ul>
    </section>`;
}

// ─────────────────────────── игра в браузере: панель игрока и ведущего ───────────────────────────

function myCardsHtml(g, me) {
  const cards = me.cards ?? [];
  const canReveal = Boolean(me.canReveal) && g.status === 'reveal';
  const rows = cards
    .map((card) => {
      let tag;
      if (card.revealed) {
        tag = '<span class="card-state card-state--open">👁 открыта</span>';
      } else if (canReveal) {
        tag = '<span class="card-state card-state--cta">Раскрыть →</span>';
      } else {
        tag = '<span class="card-state card-state--hidden">🔒 скрыта</span>';
      }
      const body = `
        <span class="my-card-emoji">${esc(card.emoji || CARD_EMOJI[card.key] || '🃏')}</span>
        <span class="my-card-main">
          <span class="my-card-label">${esc(card.label)}</span>
          <span class="my-card-value">${esc(card.value)}</span>
        </span>
        ${tag}`;
      if (canReveal && !card.revealed) {
        return `<button class="my-card my-card--action cat-${esc(card.key)}" type="button" data-action="reveal" data-card="${esc(card.key)}" title="Раскрыть карту «${esc(card.label)}» навсегда">${body}</button>`;
      }
      return `<div class="my-card cat-${esc(card.key)}${card.revealed ? ' is-revealed' : ''}">${body}</div>`;
    })
    .join('');

  return `
    <div class="action-block">
      <div class="action-subtitle">🃏 Ваши карты <span class="action-subhint">их видите только вы</span></div>
      <div class="my-cards">${rows || '<div class="action-text">Карты ещё не розданы.</div>'}</div>
    </div>`;
}

function turnHtml(g, me) {
  const parts = [];

  if (g.status === 'reveal') {
    const pub = g.players.find((p) => p.id === me.playerId);
    if (!me.alive) {
      parts.push('<div class="turn-status turn-status--muted">💀 Вы изгнаны из бункера и наблюдаете за игрой.</div>');
    } else if (me.canReveal) {
      parts.push(`
        <div class="turn-title">🔓 Ваш ход: раскройте одну карту</div>
        <p class="action-text">Нажмите на карту слева. Она останется открытой навсегда, и её увидят все игроки.</p>`);
    } else if (pub?.revealedThisRound) {
      const alive = g.players.filter((p) => p.alive);
      const revealed = alive.filter((p) => p.revealedThisRound).length;
      parts.push(`
        <div class="turn-status turn-status--ok">✅ Вы раскрыли карту в этом раунде.</div>
        <p class="action-text">Ждём остальных: раскрылись ${revealed} из ${alive.length}.</p>`);
    } else {
      parts.push('<p class="action-text">У вас не осталось скрытых карт — ждём остальных.</p>');
    }
  } else if (g.status === 'voting') {
    const v = g.voting;
    if (!me.alive) {
      parts.push('<div class="turn-status turn-status--muted">💀 Вы изгнаны из бункера и не голосуете.</div>');
    } else {
      const myVotePlayer = me.myVote ? g.players.find((p) => p.id === me.myVote) : null;
      if (v?.isRevote) {
        const names = (v.candidates ?? [])
          .map((id) => g.players.find((p) => p.id === id)?.name ?? '—')
          .join(', ');
        parts.push(`
          <div class="turn-title">⚖️ Переголосование</div>
          <p class="action-text">Ничья! Выберите, кого изгнать, только из кандидатов: <strong>${esc(names)}</strong>.</p>`);
      } else {
        parts.push(`
          <div class="turn-title">🗳️ Тайное голосование</div>
          <p class="action-text">Выберите, кого изгнать из бункера. Ваш выбор увидят только после подведения итогов.</p>`);
      }
      if (myVotePlayer) {
        parts.push(`<div class="turn-status turn-status--ok">Ваш голос: <strong>${esc(myVotePlayer.name)}</strong>. Можно изменить до конца голосования.</div>`);
      }
      const options = (me.candidates ?? [])
        .map((c) => {
          const selected = me.myVote === c.id;
          return `<button class="vote-option${selected ? ' is-selected' : ''}" type="button" data-action="vote" data-target="${esc(c.id)}" aria-pressed="${selected ? 'true' : 'false'}">
            ${avatarHtml(c, 'avatar--sm')}
            <span class="vote-option-name">${esc(c.name)}</span>
            <span class="vote-option-check">${selected ? '✓ выбран' : ''}</span>
          </button>`;
        })
        .join('');
      parts.push(`<div class="vote-options">${options || '<div class="action-text">Нет доступных кандидатов.</div>'}</div>`);
      if (v) {
        const pct = v.totalVoters > 0 ? Math.round((v.votedCount / v.totalVoters) * 100) : 0;
        parts.push(`
          <div class="turn-progress">
            <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
            <div class="action-hint">Проголосовали ${v.votedCount} из ${v.totalVoters}. Когда проголосуют все — итоги подведутся автоматически.</div>
          </div>`);
      }
    }
  } else if (g.status === 'finished') {
    if (g.endReason === 'survivors') {
      const winner = g.winners.some((w) => w.id === me.playerId);
      if (winner) {
        parts.push('<div class="turn-status turn-status--win">🏆 Вы в бункере — победа!</div>');
      } else {
        parts.push(`<div class="turn-status turn-status--muted">Игра окончена. В бункере остались: ${esc(g.winners.map((w) => w.name).join(', '))}.</div>`);
      }
    } else {
      const pub = g.players.find((p) => p.id === me.playerId);
      const exiled = pub && !pub.alive ? ` Вы были изгнаны в раунде ${pub.exiledRound}.` : '';
      parts.push(`<div class="turn-status turn-status--muted">🛑 Игра прервана ведущим.${esc(exiled)}</div>`);
    }
    parts.push('<div class="action-row"><button class="btn-primary" type="button" data-action="create-lobby">➕ Создать новое лобби</button></div>');
  }

  return parts.join('');
}

function hostControlsHtml(g) {
  if (g.status === 'finished') return '';
  const buttons = [];
  let hint = '';
  if (g.status === 'reveal') {
    buttons.push('<button class="btn-secondary" type="button" data-action="advance">⏭ К голосованию</button>');
  }
  if (g.status === 'voting') {
    const noVotes = !g.voting || g.voting.votedCount === 0;
    buttons.push(
      `<button class="btn-secondary" type="button" data-action="resolve" ${
        noVotes ? 'disabled title="Сначала должен проголосовать хотя бы один игрок"' : ''
      }>🏁 Завершить голосование</button>`,
    );
    if (noVotes) hint = '<div class="action-hint">Завершить голосование можно, когда хотя бы один игрок проголосует.</div>';
  }
  buttons.push('<button class="btn-ghost btn-danger-ghost" type="button" data-action="abort">🛑 Прервать игру</button>');
  return `
    <div class="host-box">
      <div class="action-subtitle">👑 Панель ведущего</div>
      <div class="host-actions">${buttons.join('')}</div>
      ${hint}
    </div>`;
}

function gameControlPanelHtml(g) {
  const { configured, user } = state.auth;
  // Вход не настроен и никто не вошёл — сайт работает как чистое зеркало.
  if (!configured && !user) return '';

  if (!user) {
    return `
      <section class="panel action-panel">
        <div class="action-grid">
          <div class="action-block">
            <div class="panel-title">🎮 Хотите играть?</div>
            <p class="action-text">Сейчас вы смотрите партию как зритель. Войдите через Discord, чтобы раскрывать карты, голосовать, а если вы ведущий — управлять игрой.</p>
          </div>
          <div class="action-side">
            <a class="btn-primary" href="${esc(loginHref())}">💬 Войти через Discord</a>
            <div class="action-hint">Зеркало партии доступно и без входа.</div>
          </div>
        </div>
      </section>`;
  }

  const me = state.me;
  if (!me) {
    return `
      <section class="panel action-panel">
        <div class="action-loading">Загружаем ваш игровой статус…</div>
      </section>`;
  }

  if (!me.inGame) {
    return `
      <section class="panel action-panel">
        <div class="action-inline">
          <div>
            <div class="eyebrow">Вы вошли как ${esc(user.name)}</div>
            <div class="action-text">Вы не участвуете в этой игре — смотрите партию как зритель.</div>
          </div>
          ${
            g.status === 'finished'
              ? '<button class="btn-primary" type="button" data-action="create-lobby">➕ Создать своё лобби</button>'
              : ''
          }
        </div>
      </section>`;
  }

  return `
    <section class="panel action-panel">
      <div class="action-grid">
        ${myCardsHtml(g, me)}
        <div class="action-block action-block--turn">
          ${turnHtml(g, me)}
          ${me.isHost ? hostControlsHtml(g) : ''}
        </div>
      </div>
    </section>`;
}

// ─────────────────────────── страница игры: сборка ───────────────────────────

function gameActiveHtml(g, newCards, newFeed) {
  const alive = g.players.filter((p) => p.alive);
  const exiled = g.players.filter((p) => !p.alive);
  const finished = g.status === 'finished';
  const parts = [];

  parts.push(`
    <section class="catastrophe">
      <div class="catastrophe-icon">☄️</div>
      <div>
        <div class="eyebrow">Катастрофа</div>
        <h1>${esc(g.catastrophe.title)}</h1>
        <p>${esc(g.catastrophe.description)}</p>
      </div>
    </section>`);

  parts.push(`
    <section class="bunker-strip panel">
      <div class="bunker-cell bunker-cell--cap">
        <div class="eyebrow">Мест в бункере</div>
        <div class="big-num">${g.capacity}</div>
      </div>
      <div class="bunker-cell">
        <div class="eyebrow">Запасы</div>
        <div>${esc(g.bunker.supplies)}</div>
      </div>
      <div class="bunker-cell">
        <div class="eyebrow">Оснащение</div>
        <div class="chips">${g.bunker.features.map((f) => `<span class="chip">${esc(f)}</span>`).join('')}</div>
      </div>
    </section>`);

  if (g.currentEvent && !finished) {
    parts.push(`
      <div class="event-banner">
        <span class="event-icon">📰</span>
        <div>
          <div class="eyebrow">Событие раунда</div>
          <div>${esc(g.currentEvent)}</div>
        </div>
      </div>`);
  }

  if (finished && g.endReason === 'survivors') parts.push(winBannerHtml(g));

  if (finished && g.endReason === 'aborted') {
    parts.push(`
      <div class="event-banner event-banner--muted">
        <span class="event-icon">🛑</span>
        <div>
          <div class="eyebrow">Игра остановлена</div>
          <div>Ведущий прервал игру. Скрытые карты так и остались скрытыми.</div>
        </div>
      </div>`);
  }

  parts.push(gameControlPanelHtml(g));

  const alivePanel = `
    <section class="panel">
      <div class="panel-title">👥 Жители бункера <span class="panel-count">${alive.length} из ${g.playerCount}</span></div>
      <div class="players-grid">${alive.map((p) => playerCardHtml(g, p, newCards)).join('')}</div>
    </section>`;

  const exiledPanel =
    exiled.length > 0
      ? `<section class="panel panel--exiled">
          <div class="panel-title">💀 Изгнаны из бункера <span class="panel-count">${exiled.length}</span></div>
          <div class="players-grid">${exiled.map((p) => playerCardHtml(g, p, newCards)).join('')}</div>
        </section>`
      : '';

  parts.push(`
    <div class="columns columns--active">
      <div class="main-col">${alivePanel}${exiledPanel}</div>
      <aside class="side">${votePanelHtml(g)}${feedPanelHtml(g, newFeed)}</aside>
    </div>`);

  return parts.join('');
}

function renderGamePage() {
  const g = state.game;
  if (!g) return;

  const newCards = [];
  const newFeed = [];
  const body = g.status === 'lobby' ? gameLobbyHtml(g, newFeed) : gameActiveHtml(g, newCards, newFeed);

  app.innerHTML = `<div class="layout">${gameHeadHtml(g)}${body}</div>`;
  for (const key of newCards) state.cardsSeen.add(key);
  for (const id of newFeed) state.feedSeen.add(id);
  document.title = gameTitle(g);
}

function queueGameRender() {
  if (state.view !== 'game' || !state.game) return;
  if (state.renderQueued) return;
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    if (state.view === 'game' && state.game) renderGamePage();
  });
}

function applyGameState(game, { initial = false } = {}) {
  if (state.view !== 'game' || game.id !== state.gameId) return;
  if (initial) {
    for (const p of game.players) {
      for (const card of p.cards) state.cardsSeen.add(`${p.id}:${card.key}`);
    }
    for (const entry of game.feed) state.feedSeen.add(entry.id);
  }
  state.game = game;
  if (!state.auth.user) state.me = null;
  queueGameRender();
}

function applyPrivateState(me) {
  if (state.view !== 'game' || !state.gameId) return;
  if (me?.viewerId && state.auth.user?.id !== me.viewerId) return;
  state.me = me;
  queueGameRender();
}

function renderNotFound(message = 'Возможно, игра уже завершена и убрана из зеркала, или ссылка неверна.') {
  app.innerHTML = `
    <div class="not-found">
      <div class="not-found-emoji">☢️</div>
      <h1>Игра не найдена</h1>
      <p>${esc(message)}</p>
      <a class="btn-primary" href="#/">← Ко всем играм</a>
    </div>`;
  document.title = 'Бункер — игра не найдена';
}

async function enterGame(id, seq) {
  state.view = 'game';
  state.gameId = id;
  state.game = null;
  state.me = null;
  state.cardsSeen = new Set();
  state.feedSeen = new Set();
  renderTopbar();
  setLive('connecting', 'подключение…');
  document.title = 'Бункер — загрузка…';
  app.innerHTML = '<div class="layout"><div class="loading-panel">Загружаем игру…</div></div>';

  let res;
  try {
    res = await fetch(`/api/games/${encodeURIComponent(id)}`, { cache: 'no-store' });
  } catch {
    if (seq === navSeq) {
      setLive('offline', 'нет связи');
      renderNotFound('Не удалось связаться с сервером. Проверьте, что бот запущен, и обновите страницу.');
    }
    return;
  }
  if (seq !== navSeq) return;

  if (res.status === 404) {
    setLive('offline', 'нет игры');
    renderNotFound();
    return;
  }
  if (!res.ok) {
    setLive('offline', 'ошибка');
    renderNotFound('Сервер ответил ошибкой. Попробуйте позже.');
    return;
  }

  let game;
  try {
    game = await res.json();
  } catch {
    if (seq === navSeq) renderNotFound('Сервер прислал некорректный ответ.');
    return;
  }
  if (seq !== navSeq) return;

  applyGameState(game, { initial: true });
  openStream(id);
}

function openStream(id) {
  if (state.es) {
    try {
      state.es.close();
    } catch {
      // ignore
    }
  }
  const es = new EventSource(`/api/games/${encodeURIComponent(id)}/events`);
  state.es = es;

  es.addEventListener('state', (event) => {
    if (state.gameId !== id) return;
    try {
      applyGameState(JSON.parse(event.data), { initial: false });
    } catch (error) {
      console.error('Не удалось разобрать состояние игры:', error);
    }
  });

  es.addEventListener('private', (event) => {
    if (state.gameId !== id) return;
    try {
      applyPrivateState(JSON.parse(event.data));
    } catch (error) {
      console.error('Не удалось разобрать приватное состояние:', error);
    }
  });

  es.addEventListener('removed', () => {
    if (state.gameId !== id) return;
    es.close();
    if (state.es === es) state.es = null;
    state.game = null;
    state.me = null;
    setLive('offline', 'игра удалена');
    renderNotFound('Игра завершена и убрана из зеркала.');
  });

  es.onopen = () => {
    if (state.gameId === id) setLive('live', 'в эфире');
  };

  es.onerror = async () => {
    if (state.gameId !== id) return;
    setLive('connecting', 'переподключение…');
    try {
      const res = await fetch(`/api/games/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (res.status === 404 && state.gameId === id) {
        es.close();
        if (state.es === es) state.es = null;
        state.game = null;
        state.me = null;
        setLive('offline', 'нет игры');
        renderNotFound('Игра не найдена или уже удалена.');
      }
    } catch {
      // сервер временно недоступен — EventSource переподключится сам
    }
  };
}

// ─────────────────────────── действия пользователя ───────────────────────────

/** На iPhone и в других мобильных браузерах удобнее системное «Поделиться», а не копирование. */
function canNativeShare() {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  const mobileUa = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');
  return mobileUa || navigator.maxTouchPoints > 0 || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
}

function shareLabel() {
  return canNativeShare() ? 'Поделиться ссылкой' : 'Скопировать ссылку';
}

function flashButtonLabel(button, text, restore, delay = 1700) {
  if (!button) return;
  button.textContent = text;
  setTimeout(() => {
    if (button.isConnected) button.textContent = restore;
  }, delay);
}

async function copyTextFallback(text) {
  // Старый способ: нужен для HTTP-адресов и браузеров без Clipboard API (частая ситуация на iPhone
  // при открытии сайта по локальному IP, а не по HTTPS).
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  if (!ok) throw new Error('copy failed');
}

async function copyLink(button) {
  const restore = `🔗 ${shareLabel()}`;
  const url = location.href;

  if (canNativeShare()) {
    try {
      await navigator.share({
        title: document.title,
        text: 'Играем в «Бункер» — присоединяйся!',
        url,
      });
      flashButtonLabel(button, '✅ Ссылка отправлена', restore);
      return;
    } catch (error) {
      // Пользователь закрыл системное меню «Поделиться» — это не ошибка.
      if (error?.name === 'AbortError') return;
      // Иначе пробуем скопировать ссылку.
    }
  }

  try {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        await copyTextFallback(url);
      }
    } else {
      await copyTextFallback(url);
    }
    flashButtonLabel(button, '✅ Скопировано', restore);
  } catch {
    flashButtonLabel(button, 'Скопируйте адрес из строки браузера', restore, 2800);
    toast('Не удалось скопировать ссылку автоматически — скопируйте адрес из строки браузера.', 'info');
  }
}

async function logout() {
  try {
    await fetch('/auth/logout', { method: 'POST' });
  } catch {
    // даже если сервер недоступен, локально выходим
  }
  state.auth = { ...state.auth, user: null };
  state.me = null;
  renderTopbar();
  if (state.view === 'game') queueGameRender();
  else renderHome();
  toast('Вы вышли из аккаунта.', 'info');
}

async function handleDocumentClick(event) {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  if (el.dataset.busy === '1') return;

  const action = el.dataset.action;
  if (action === 'copy-link') {
    if (el.dataset.sharing === '1') return;
    el.dataset.sharing = '1';
    try {
      await copyLink(el);
    } finally {
      delete el.dataset.sharing;
    }
    return;
  }

  const gameId = state.gameId;
  const gameAction = (path, body) =>
    apiRequest(
      `/api/games/${encodeURIComponent(gameId)}/${path}`,
      body === undefined ? {} : { body },
    );
  const busyOn = () => {
    el.dataset.busy = '1';
    if ('disabled' in el) el.disabled = true;
  };
  const busyOff = () => {
    if (!el.isConnected) return;
    delete el.dataset.busy;
    if ('disabled' in el) el.disabled = false;
  };

  try {
    switch (action) {
      case 'logout': {
        busyOn();
        await logout();
        break;
      }
      case 'create-lobby': {
        busyOn();
        const data = await apiRequest('/api/games', {});
        location.hash = `#/game/${encodeURIComponent(data.id)}`;
        break;
      }
      case 'join':
      case 'leave':
      case 'start':
      case 'advance':
      case 'resolve':
      case 'abort': {
        if (!gameId) break;
        if (
          action === 'abort' &&
          !window.confirm('Точно прервать игру для всех участников? Скрытые карты так и останутся скрытыми.')
        ) {
          break;
        }
        if (
          action === 'advance' &&
          !window.confirm('Завершить раскрытие карт и перейти к голосованию, не дожидаясь остальных?')
        ) {
          break;
        }
        busyOn();
        await gameAction(action);
        break;
      }
      case 'cap+':
      case 'cap-': {
        if (!gameId) break;
        busyOn();
        await gameAction('capacity', { delta: action === 'cap+' ? 1 : -1 });
        break;
      }
      case 'reveal': {
        if (!gameId || !state.me) break;
        const card = (state.me.cards ?? []).find((c) => c.key === el.dataset.card);
        if (!card || card.revealed) break;
        const ok = window.confirm(
          `Раскрыть карту «${card.label}»: ${card.value}?\n\nОна останется открытой навсегда — её увидят все игроки.`,
        );
        if (!ok) break;
        busyOn();
        await gameAction('reveal', { cardKey: card.key });
        break;
      }
      case 'vote': {
        if (!gameId || !el.dataset.target) break;
        busyOn();
        await gameAction('vote', { targetId: el.dataset.target });
        break;
      }
      default:
        break;
    }
  } catch (error) {
    busyOff();
    toast(error.message || 'Не удалось выполнить действие.', 'error');
  }
}

// ─────────────────────────── роутинг и запуск ───────────────────────────

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const match = raw.match(/^\/game\/(.+)$/);
  if (match) return { name: 'game', id: decodeURIComponent(match[1]) };
  return { name: 'home' };
}

function cleanup() {
  if (state.homeTimer) {
    clearInterval(state.homeTimer);
    state.homeTimer = null;
  }
  if (state.es) {
    try {
      state.es.close();
    } catch {
      // ignore
    }
    state.es = null;
  }
  state.game = null;
  state.gameId = null;
  state.me = null;
  state.homeSignature = '';
  state.homeLoaded = false;
  state.cardsSeen = new Set();
  state.feedSeen = new Set();
}

/** Мгновенно возвращает страницу наверх при смене экрана (на телефоне это особенно важно). */
function scrollPageTop() {
  window.scrollTo(0, 0);
}

async function handleRoute() {
  const seq = ++navSeq;
  scrollPageTop();
  cleanup();
  const route = parseHash();
  if (route.name === 'game') {
    await enterGame(route.id, seq);
    return;
  }

  state.view = 'home';
  renderTopbar();
  setLive('connecting', 'подключение…');
  document.title = 'Бункер — игра для Discord и браузера';
  app.innerHTML = '<div class="layout"><div class="loading-panel">Загружаем игры…</div></div>';
  await loadHomeGames();
  if (seq !== navSeq) return;
  state.homeTimer = setInterval(loadHomeGames, 3000);
}

function handleAuthQuery() {
  const params = new URLSearchParams(location.search);
  const code = params.get('auth');
  if (!code) return;
  const messages = {
    unconfigured:
      'Вход через Discord не настроен: добавьте DISCORD_CLIENT_SECRET в .env и Redirect URL в Discord Developer Portal.',
    denied: 'Вход через Discord отменён.',
    state: 'Сессия входа устарела — попробуйте войти ещё раз.',
    failed: 'Не удалось войти через Discord. Попробуйте ещё раз.',
  };
  toast(messages[code] || 'Не удалось войти через Discord.', 'error');
  params.delete('auth');
  const qs = params.toString();
  history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
}

setInterval(() => {
  if (state.view === 'game' && state.game) {
    const el = document.getElementById('updatedAgo');
    if (el) el.textContent = timeAgo(state.game.updatedAt);
  }
}, 1000);

window.addEventListener('hashchange', handleRoute);
document.addEventListener('click', handleDocumentClick);
// Нужен, чтобы на iOS Safari срабатывали :active-эффекты нажатия на кнопках.
document.addEventListener('touchstart', () => {}, { passive: true });

(async function boot() {
  handleAuthQuery();
  await refreshMe();
  renderTopbar();
  await handleRoute();
})();
