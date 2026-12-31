# HANDOFF — состояние проекта

_Обновлено: 31.12.2026 (GMT+5). Пиши сюда актуальное состояние после значимых шагов._

## Коротко

Редизайн «Дурака» (синий стол, рисованные карты) **закоммичен и запушен**: `6bbdc9a` «Дурак: новый дизайн стола и карт» (README дописан, `cards/README.md` с источником на месте). Рабочая копия чистая, тесты 55/55. На момент проверки прод (`https://ushugame.onrender.com/durak/`, `/durak/cards/As.webp`) **ещё отдавал старую версию** — Render не подхватил коммит сам. Осталось: Manual Deploy → Deploy latest commit в Render и проверить прод (страница `/durak/`, `/durak/durak.js` с `/durak/cards/`, WebP-карты с `Content-Type: image/webp`).

## Проект

- Discord-бот + Express-сайт «Бункер» и карточная игра «Дурак» (36 карт, 2–6 игроков) на том же сайте; лобби создаётся командой `/дурак` в Discord, игра идёт в браузере.
- Стек: Node.js (>=20) + discord.js + Express, фронт — vanilla JS. «Дурак» — отдельная hash-SPA на `/durak/`.
- Репозиторий: `https://github.com/temirlan029/ushugame.git`, ветка `main`, HEAD `6bbdc9a` (запушен).
- Деплой: Render, `https://ushugame.onrender.com/` (авто-деплой после push срабатывает не всегда — иногда нужно Manual Deploy → Deploy latest commit в дашборде).
- Discord: guild `1448715398747787285`, client id `1520624556480528565`; OAuth redirect: `https://ushugame.onrender.com/auth/discord/callback`.
- Секреты — в `.env` (не коммитить, не печатать).

## Что уже в git

- `1da9375` — «Бункер»: Discord-бот, сайт, мобильная версия.
- `cae7fb5` — «Дурак»: карточная игра на сайте + лобби из Discord.
- `31c165d` — «Дурак»: убраны подсказки из интерфейса (блоки правил оставлены).
- `6bbdc9a` — «Дурак: новый дизайн стола и карт»: синий фетр, плитки игроков, веер руки, колода, стол; 36 карт WebP в `src/web/public/durak/cards/` (`cards/README.md` — источник hayeah/playing-cards-assets, public domain); `theme-color: #235d9c`; раздел «Дизайн и карты» в README; `AGENTS.md` и `HANDOFF.md` добавлены в git.
- 55 тестов (`node --test`): 30 «Бункер» + 20 правил «Дурака» + 5 web/API/SSE/static.

## Проверки (на 6bbdc9a)

- `node --test` → **55/55 pass**.
- Puppeteer-сценарий: 0 ошибок в консоли, без горизонтального скролла на 320/360/390/1280, скриншоты в `C:\Users\tima\AppData\Local\Temp\opencode\shots\` (`08-table-anya.png`, `22-table-6p-vera-390.png`, `24-table-selected-360.png`).
- Локальный прод-процесс (`PORT=3100 node src/index.js`): `/durak/cards/As.webp` → 200 `image/webp` 7602 байта, `/durak/durak.js` содержит `/durak/cards/`.
- Прод Render: `/durak/durak.js` без `/durak/cards/`, `/durak/cards/As.webp` → 200 `text/html` (SPA-заглушка) — значит, ещё не задеплоен `6bbdc9a`.

## Следующие шаги

1. Render: Manual Deploy → Deploy latest commit (коммит `6bbdc9a`).
2. Проверить прод: `/durak/` (новая вёрстка), `/durak/durak.js` содержит `/durak/cards/`, `/durak/cards/As.webp` отдаётся с `Content-Type: image/webp`.
3. По возможности — проверить на реальном iPhone (Safari): в прошлый раз это сделать не удалось.
4. Дальше по желанию пользователя — новые фичи или правки дизайна.

## Как запускать и проверять

- Node: `C:\Program Files\nodejs` (добавить в PATH); в PowerShell использовать `npm.cmd`, а не `npm`.
- Тесты: `node --test` (ожидается 55/55).
- Локальный UI-стенд: `C:\Users\tima\AppData\Local\Temp\opencode\durak-dev-server.mjs` (порт 3100, последовательный вход anya → boris → vera).
- Puppeteer-проверки: `durak-ui-check.mjs`, `durak-ui-extra.mjs`, `durak-ui-diag.mjs` в `C:\Users\tima\AppData\Local\Temp\opencode\`; `puppeteer-core` в `...\Temp\opencode\pptr`, Chrome: `C:/Program Files/Google/Chrome/Application/chrome.exe`.
- Прод-сервер: `node src/index.js` (или `npm.cmd start`), регистрация команд Discord: `npm.cmd run deploy`.

## Важные правила

- Все тексты для пользователя — на русском.
- Mobile-first (iPhone в приоритете): тач-цели ≥ 44px, safe-area, без горизонтального скролла.
- Не ломать правила и приватность «Дурака»: руки и колода не попадают в публичный `state`/SSE; приватное — только через `/api/durak/games/:id/private` и SSE `private`; игры гильдии — только участникам гильдии (`NOT_IN_GUILD`).
- Подсказки в интерфейсе «Дурака» намеренно убраны (решение пользователя), блоки правил оставлены.
- Секреты — только в `.env`, в git не коммитить.

## Известные ограничения

- Render auto-deploy может не сработать — тогда пользователь жмёт Manual Deploy вручную.
- Реальный iPhone Safari и живой Discord OAuth ассистентом не проверялись.
- Старая сессия OpenCode (694 сообщения, ~23 МБ) разрослась до запроса 3.9 МБ и больше не проходит через бесплатный пул — продолжать работу нужно в новой сессии, опираясь на этот файл и `README.md`.
