# HANDOFF — состояние проекта

_Обновлено: 31.12.2026, 07:30 (GMT+5). Пиши сюда актуальное состояние после значимых шагов._

## Коротко

«Бункер» и «Дурак» работают и задеплоены (HEAD `31c165d`). В рабочей копии лежит **незакоммиченный редизайн «Дурака»** (синий стол, рисованные карты): код готов, тесты 55/55 проходят, вёрстка проверена в puppeteer. Осталось: принять дизайн, дописать README, закоммитить и запушить, задеплоить на Render.

## Проект

- Discord-бот + Express-сайт «Бункер» и карточная игра «Дурак» (36 карт, 2–6 игроков) на том же сайте; лобби создаётся командой `/дурак` в Discord, игра идёт в браузере.
- Стек: Node.js (>=20) + discord.js + Express, фронт — vanilla JS. «Дурак» — отдельная hash-SPA на `/durak/`.
- Репозиторий: `https://github.com/temirlan029/ushugame.git`, ветка `main`, HEAD `31c165d` (запушен).
- Деплой: Render, `https://ushugame.onrender.com/` (авто-деплой после push срабатывает не всегда — иногда нужно Manual Deploy → Deploy latest commit в дашборде).
- Discord: guild `1448715398747787285`, client id `1520624556480528565`; OAuth redirect: `https://ushugame.onrender.com/auth/discord/callback`.
- Секреты — в `.env` (не коммитить, не печатать).

## Что уже в git

- `1da9375` — «Бункер»: Discord-бот, сайт, мобильная версия.
- `cae7fb5` — «Дурак»: карточная игра на сайте + лобби из Discord.
- `31c165d` — «Дурак»: убраны подсказки из интерфейса (блоки правил оставлены).
- 55 тестов (`node --test`): 30 «Бункер» + 20 правил «Дурака» + 5 web/API/SSE/static.

## Что в рабочей копии (НЕ закоммичено)

- `src/web/public/durak/durak.css` — новый дизайн: синий фетр, плитки игроков, веер руки, колода, стол.
- `src/web/public/durak/durak.js` — карты рендерятся как `<img src="/durak/cards/<ранг><масть>.webp">`, новая разметка стола/руки/оппонентов.
- `src/web/public/durak/index.html` — `theme-color` сменён на `#235d9c`.
- `src/web/public/durak/cards/` — 36 карт WebP (200×300, 6–A четырёх мастей) + `README.md` с источником (hayeah/playing-cards-assets, public domain).
- Проверки на момент остановки: `node --test` → **55/55 pass**; puppeteer-сценарий — 0 ошибок в консоли, без горизонтального скролла на 320/360/390/1280, скриншоты в `C:\Users\tima\AppData\Local\Temp\opencode\shots\` (свежие: `08-table-anya.png`, `22-table-6p-vera-390.png`, `24-table-selected-360.png`).

## Следующие шаги

1. Посмотреть скриншоты (или поднять локальный стенд) и решить, устраивает ли дизайн; при желании — правки.
2. Дописать в `README.md` раздел про новый дизайн и карты (`cards/`, источник, лицензия).
3. Закоммитить и запушить: `git add -A`, коммит вида «Дурак: новый дизайн стола и карт», `git push`.
4. Render: Manual Deploy → Deploy latest commit; проверить `https://ushugame.onrender.com/durak/` — новая вёрстка и отдача `/durak/cards/*.webp`.
5. По возможности — проверить на реальном iPhone (Safari): в прошлый раз это сделать не удалось.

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
