# HANDOFF — состояние проекта

_Обновлено: 31.12.2026 (GMT+5). Пиши сюда актуальное состояние после значимых шагов._

## Коротко

Редизайн «Дурака» задеплоен и проверен на проде (`6bbdc9a`, `fa446d9`). Сделан **постоянный вход через Discord**: сессии входа хранятся в БД — Postgres (Neon) по `DATABASE_URL` на проде, SQLite-файл `data/sessions.db` как запасной вариант, память — если ничего не задано. Из ссылки OAuth убран `prompt=consent`. Тесты: 60 pass, 0 fail, 1 skipped (Postgres-тест без `TEST_DATABASE_URL`).

Прод работает на Neon: в логе Render при старте `Сессии входа: Postgres (DATABASE_URL)`. Neon привязан к репозиторию (`neon init --agent opencode`): проект `ushugame` (`quiet-tooth-69107040`), организация `org-winter-rain-12946723`, бранч `production`, регион Frankfurt (`eu-central-1`), пулер. Консоль: https://console.neon.tech/app/projects/quiet-tooth-69107040/

Пинги для Render решено не настраивать — сервис засыпает после ~15 мин простоя, сессии входа при этом сохраняются.

## Проект

- Discord-бот + Express-сайт «Бункер» и карточная игра «Дурак» (36 карт, 2–6 игроков) на том же сайте; лобби создаётся командой `/дурак` в Discord, игра идёт в браузере.
- Стек: Node.js (>=22.13, нужен для встроенного `node:sqlite`) + discord.js + Express + `pg`, фронт — vanilla JS. «Дурак» — отдельная hash-SPA на `/durak/`.
- Репозиторий: `https://github.com/temirlan029/ushugame.git`, ветка `main`, HEAD — последний коммит в `main` (на проде код `b917b67`).
- Деплой: Render, `https://ushugame.onrender.com/`, регион Frankfurt (авто-деплой после push срабатывает не всегда — иногда нужно Manual Deploy → Deploy latest commit в дашборде). На проде код `b917b67`.
- Discord: guild `1448715398747787285`, client id `1520624556480528565`; OAuth redirect: `https://ushugame.onrender.com/auth/discord/callback`.
- БД сессий: Neon Postgres, переменная Render `DATABASE_URL` (строка подключения с пулером, `sslmode=require&channel_binding=require`). Таблица `web_sessions` создаётся/обновляется автоматически при старте.
- Секреты — в `.env` (не коммитить, не печатать). `DATABASE_URL` присылался в чат 31.12.2026 — желательно сбросить пароль роли `neondb_owner` в Neon Console и обновить `DATABASE_URL` в Render и в локальном `.env`.

## Что уже в git

- `1da9375` — «Бункер»: Discord-бот, сайт, мобильная версия.
- `cae7fb5` — «Дурак»: карточная игра на сайте + лобби из Discord.
- `31c165d` — «Дурак»: убраны подсказки из интерфейса (блоки правил оставлены).
- `6bbdc9a` — «Дурак: новый дизайн стола и карт»: синий фетр, плитки игроков, веер руки, колода, стол; 36 карт WebP в `src/web/public/durak/cards/` (`cards/README.md` — источник hayeah/playing-cards-assets, public domain); `theme-color: #235d9c`; раздел «Дизайн и карты» в README; `AGENTS.md` и `HANDOFF.md` добавлены в git.
- `fa446d9` — «HANDOFF: редизайн закоммичен, ждём деплой Render».
- `b917b67` — «Сессии входа в БД: SQLite и Postgres, без повторного входа» (запушен, задеплоен на Render).
- `8173702`, `a037628`, `500ee88`, `78f2749` (+ мелкая правка) — обновления `HANDOFF.md` (прод на Neon, актуальный HEAD, решение не настраивать пинги, итоговое состояние).

## Что сделано в `b917b67`

- `src/web/sessions.js` переписан: `MemorySessions`, `SqliteSessions` (встроенный `node:sqlite`, WAL, таблица `web_sessions`, хранится только SHA-256 токена), `PostgresSessions` (`pg.Pool`, по `DATABASE_URL`), `createSessionStore()` — при ошибке базы откат на память с логом; `get/create/destroy/prune/close` стали `async`; `WebSessions` оставлен как алиас `MemorySessions`; `OAuthStates` без изменений.
- `src/web/server.js`: `startWebServer` стал `async`, принимает `databaseUrl`/`sqlitePath`, `currentSession`/`requireUser`/`privateEventFor`/`broadcast` асинхронные, `close()` закрывает своё хранилище сессий, экспортирует `sessions`, `sessionsKind`, `sessionsPersistent`.
- `src/durak/web.js`: `currentSession`/`requireUser`/`privateEventFor`/`broadcast` асинхронные; SSE-подписчик хранит cookie-токен (а не объект сессии без `token`).
- `src/web/auth.js`: убран `prompt: 'consent'` — Discord больше не показывает экран подтверждения при каждом входе.
- `src/config.js`: `databaseUrl` (`DATABASE_URL`), `sessionsDb` (`SESSIONS_DB`, по умолчанию `data/sessions.db`).
- `src/index.js`: передаёт `databaseUrl` и `sqlitePath` в `startWebServer`, пишет в лог `Сессии входа: ...`.
- `src/web/sessions.test.js` (новый, 6 тестов): память, SQLite переживает «перезапуск» (новое подключение к тому же файлу), в базе только хэш, истечение срока, `createSessionStore` (память/SQLite/запасная память), веб-сервер на SQLite — cookie работает после перезапуска сервера, Postgres (пропуск без `TEST_DATABASE_URL`).
- `package.json`: `engines.node >= 22.13`, добавлен `pg`. `.gitignore`: `data/`, `*.db`, `*.db-shm`, `*.db-wal`. `.env.example`: `DATABASE_URL`, `SESSIONS_DB`.
- `README.md`: «Хранение сессий входа», переменные окружения, тесты (60), деплой, FAQ, архитектура.

## Рабочая копия (не закоммичено)

- Следы `neon init` (в git не нужны приложению, решение не принято): `neon.ts` (новый, не отслеживается), `.neon/` (каталог привязки проекта, в `.gitignore`), изменения `package.json`/`package-lock.json` (`@neon/config`, `@neon/env`), `.gitignore` (+`.neon`).
- Локальный `.env` дополнен переменными Neon (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `NEON_BRANCH`, `NEON_BRANCH_ID`, `NEON_FUNCTION_HOST_SUFFIX`) — в git не попадает.
- Neon CLI 9.26.0 установлен глобально (`C:\Users\tima\AppData\Roaming\npm\neon.cmd`), вход выполнен (`neon login`, OAuth, профиль DEFAULT). `neon init` также поставил user-level скиллы Neon для opencode и MCP-сервер Neon в `C:\Users\tima\.config\opencode\opencode.json` (вне репозитория).

## Проверки

- `node --test` → **60 pass, 0 fail, 1 skipped** (Postgres-тест без `TEST_DATABASE_URL`).
- `node --test` ранее на `6bbdc9a`: 55/55.
- Локально проверено подключение к Neon: `PostgresSessions` создал, прочитал и удалил тестовую сессию (`probe ok: true`).
- Прод после деплоя `b917b67`: в логе Render `Сессии входа: Postgres (DATABASE_URL)`; `GET https://ushugame.onrender.com/api/me` → `200 {"configured":true,"user":null}`; `/api/health` → `200 {"ok":true,"games":0,"durak":0,...}`.
- Локальный запуск полного `src/index.js` не проверялся (нужен токен Discord). `startWebServer` со SQLite проверен тестом.
- Живой вход через Discord и выживание cookie после spin-down Render ассистентом не проверялись.

## Следующие шаги

1. Пользователь: проверить главный сценарий — войти через Discord на https://ushugame.onrender.com/, подождать spin-down (~15 мин), обновить страницу — должен остаться залогиненным.
2. Пользователь (желательно): сбросить пароль `neondb_owner` в Neon Console (строка подключения попала в чат) и обновить `DATABASE_URL` в Render и локальном `.env`.
3. При желании почистить рабочую копию: удалить `neon.ts`, откатить `package.json`/`package-lock.json`/`.gitignore` (убрать `@neon/config`, `@neon/env`, `.neon`).
4. Вторая очередь (по желанию): сохранять в БД сами игры («Бункер»/«Дурак»), чтобы партии тоже переживали перезапуск.
5. По возможности — проверить на реальном iPhone (Safari): в прошлый раз сделать не удалось.
6. По желанию: в строке подключения `sslmode=require` можно заменить на `sslmode=verify-full` — исчезнет предупреждение `pg` о будущей смене SSL-режимов.

## Как запускать и проверять

- Node: `C:\Program Files\nodejs` (добавить в PATH); в PowerShell использовать `npm.cmd`, а не `npm`.
- Тесты: `node --test` (ожидается 60 pass + 1 skipped).
- Локальный UI-стенд: `C:\Users\tima\AppData\Local\Temp\opencode\durak-dev-server.mjs` (порт 3100, последовательный вход anya → boris → vera).
- Puppeteer-проверки: `durak-ui-check.mjs`, `durak-ui-extra.mjs`, `durak-ui-diag.mjs` в `C:\Users\tima\AppData\Local\Temp\opencode\`; `puppeteer-core` в `...\Temp\opencode\pptr`, Chrome: `C:/Program Files/Google/Chrome/Application/chrome.exe`.
- Прод-сервер: `node src/index.js` (или `npm.cmd start`), регистрация команд Discord: `npm.cmd run deploy`.
- Тест Postgres: `$env:TEST_DATABASE_URL="postgresql://..."`; `node --test src/web/sessions.test.js`.
- Neon CLI: `& "$env:APPDATA\npm\neon.cmd" <команда>` (например, `neon me`, `neon projects list`); строка подключения — Neon Console → проект `ushugame` → Connect, либо локальный `.env` (не печатать).

## Важные правила

- Все тексты для пользователя — на русском.
- Mobile-first (iPhone в приоритете): тач-цели ≥ 44px, safe-area, без горизонтального скролла.
- Не ломать правила и приватность «Дурака»: руки и колода не попадают в публичный `state`/SSE; приватное — только через `/api/durak/games/:id/private` и SSE `private`; игры гильдии — только участникам гильдии (`NOT_IN_GUILD`).
- Подсказки в интерфейсе «Дурака» намеренно убраны (решение пользователя), блоки правил оставлены.
- Секреты — только в `.env`, в git не коммитить; строки подключения и пароли не выводить в чат.
- Пинги/мониторы для Render не настраивать (решение пользователя, 31.12.2026).

## Известные ограничения

- Render auto-deploy может не сработать — тогда пользователь жмёт Manual Deploy вручную.
- Игры («Бункер»/«Дурак») по-прежнему в памяти и пропадают после перезапуска; постоянны только сессии входа.
- Бесплатный Render засыпает после ~15 мин простоя: бот уходит в офлайн, сайт просыпается от первого запроса за несколько секунд; сессии входа в Neon сохраняются. `GET /api/health` остаётся для ручных проверок.
- Neon Free засыпает после ~5 мин простоя и сам просыпается при запросе.
- Предупреждение `pg` про SSL-режимы `require`/`verify-ca` в логе — безвредное, не ошибка.
- На бесплатном Render без `DATABASE_URL` сессии стираются при spin-down (файл `data/sessions.db` на эфемерном диске).
- Реальный iPhone Safari и живой Discord OAuth ассистентом не проверялись.
