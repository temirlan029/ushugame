# HANDOFF — состояние проекта

_Обновлено: 31.12.2026 (GMT+5). Пиши сюда актуальное состояние после значимых шагов._

## Коротко

Редизайн «Дурака» задеплоен и проверен на проде (`6bbdc9a`, `fa446d9`). Сделан **постоянный вход через Discord**: сессии входа теперь хранятся в БД (Postgres по `DATABASE_URL` или SQLite-файл `data/sessions.db`), поэтому после перезапуска Render логиниться заново не нужно; убран `prompt=consent` из ссылки OAuth. Тесты: 60/60 pass + 1 Postgres-тест (пропускается без `TEST_DATABASE_URL`). Коммит `b917b67` запушен и задеплоен на Render: на проде в логе старта `Сессии входа: Postgres (DATABASE_URL)` (Neon, проект `ushugame` / `quiet-tooth-69107040`, бранч `production`, Frankfurt).

## Проект

- Discord-бот + Express-сайт «Бункер» и карточная игра «Дурак» (36 карт, 2–6 игроков) на том же сайте; лобби создаётся командой `/дурак` в Discord, игра идёт в браузере.
- Стек: Node.js (>=22.13, нужен для встроенного `node:sqlite`) + discord.js + Express + `pg`, фронт — vanilla JS. «Дурак» — отдельная hash-SPA на `/durak/`.
- Репозиторий: `https://github.com/temirlan029/ushugame.git`, ветка `main`, HEAD `8173702` (HANDOFF; код на проде — `b917b67`).
- Деплой: Render, `https://ushugame.onrender.com/` (авто-деплой после push срабатывает не всегда — иногда нужно Manual Deploy → Deploy latest commit в дашборде).
- Discord: guild `1448715398747787285`, client id `1520624556480528565`; OAuth redirect: `https://ushugame.onrender.com/auth/discord/callback`.
- Секреты — в `.env` (не коммитить, не печатать).

## Что уже в git

- `1da9375` — «Бункер»: Discord-бот, сайт, мобильная версия.
- `cae7fb5` — «Дурак»: карточная игра на сайте + лобби из Discord.
- `31c165d` — «Дурак»: убраны подсказки из интерфейса (блоки правил оставлены).
- `6bbdc9a` — «Дурак: новый дизайн стола и карт»: синий фетр, плитки игроков, веер руки, колода, стол; 36 карт WebP в `src/web/public/durak/cards/` (`cards/README.md` — источник hayeah/playing-cards-assets, public domain); `theme-color: #235d9c`; раздел «Дизайн и карты» в README; `AGENTS.md` и `HANDOFF.md` добавлены в git.
- `fa446d9` — «HANDOFF: редизайн закоммичен, ждём деплой Render».
- `b917b67` — «Сессии входа в БД: SQLite и Postgres, без повторного входа» (запушен, задеплоен на Render).
- `8173702` — «HANDOFF: прод на Neon Postgres, сессии входа в БД задеплоены».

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

## Проверки

- `node --test` → **60 pass, 0 fail, 1 skipped** (Postgres-тест без `TEST_DATABASE_URL`).
- `node --test` ранее на `6bbdc9a`: 55/55.
- Локальный запуск полного `src/index.js` не проверялся (нужен токен Discord). `startWebServer` со SQLite проверен тестом.

## Следующие шаги

1. Проверить прод: войти через Discord, переждать spin-down (~15 мин) и перезапросить `/api/me` — пользователь должен остаться (на 31.12.2026 `/api/me` отвечает 200 `{"configured":true,"user":null}` — база на Neon подключена, сессии с нового входа).
2. Вторая очередь (по желанию): сохранять в БД сами игры («Бункер»/«Дурак»), чтобы партии тоже переживали перезапуск.
3. По возможности — проверить на реальном iPhone (Safari): в прошлый раз сделать не удалось.
4. Решить, нужны ли в репозитории файлы от `neon init`: `neon.ts`, `.neon/` (в `.gitignore`), зависимости `@neon/config` и `@neon/env`, а также `.gitignore` с `.neon`. Приложению они не нужны (это для `neon deploy`/функций Neon); пока лежат в рабочей копии незакоммиченными.

## Как запускать и проверять

- Node: `C:\Program Files\nodejs` (добавить в PATH); в PowerShell использовать `npm.cmd`, а не `npm`.
- Тесты: `node --test` (ожидается 60/60 + 1 skipped).
- Локальный UI-стенд: `C:\Users\tima\AppData\Local\Temp\opencode\durak-dev-server.mjs` (порт 3100, последовательный вход anya → boris → vera).
- Puppeteer-проверки: `durak-ui-check.mjs`, `durak-ui-extra.mjs`, `durak-ui-diag.mjs` в `C:\Users\tima\AppData\Local\Temp\opencode\`; `puppeteer-core` в `...\Temp\opencode\pptr`, Chrome: `C:/Program Files/Google/Chrome/Application/chrome.exe`.
- Прод-сервер: `node src/index.js` (или `npm.cmd start`), регистрация команд Discord: `npm.cmd run deploy`.
- Тест Postgres: `$env:TEST_DATABASE_URL="postgresql://..."`; `node --test src/web/sessions.test.js`.

## Важные правила

- Все тексты для пользователя — на русском.
- Mobile-first (iPhone в приоритете): тач-цели ≥ 44px, safe-area, без горизонтального скролла.
- Не ломать правила и приватность «Дурака»: руки и колода не попадают в публичный `state`/SSE; приватное — только через `/api/durak/games/:id/private` и SSE `private`; игры гильдии — только участникам гильдии (`NOT_IN_GUILD`).
- Подсказки в интерфейсе «Дурака» намеренно убраны (решение пользователя), блоки правил оставлены.
- Секреты — только в `.env`, в git не коммитить.

## Известные ограничения

- Render auto-deploy может не сработать — тогда пользователь жмёт Manual Deploy вручную.
- Игры («Бункер»/«Дурак») по-прежнему в памяти и пропадают после перезапуска; постоянны только сессии входа.
- Пинги для поддержания Render в бодрствующем состоянии решено не настраивать (решение пользователя, 31.12.2026): бесплатный сервис засыпает после ~15 мин простоя, бот при этом офлайн и просыпается от первого запроса; сессии входа в Neon при этом сохраняются. `GET /api/health` остаётся для ручных проверок.
- На бесплатном Render без `DATABASE_URL` сессии стираются при spin-down (файл `data/sessions.db` на эфемерном диске).
- Реальный iPhone Safari и живой Discord OAuth ассистентом не проверялись.
- В `README.md` в разделе «Хранение сессий входа» описаны шаги для Neon.
