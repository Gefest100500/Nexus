# Nexus

> **Хаб командировок ревизора.** Данные с корпоративного портала Corteos — в одном окне, без браузера, без npm-зависимостей.

<p align="center">
  <img src="https://img.shields.io/badge/Electron-32.2.7-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/JavaScript-ES2022-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript">
  <img src="https://img.shields.io/badge/Node.js-20.18.1-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/зависимостей-0-success?style=flat-square" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/Platform-Windows-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows">
</p>

---

## О проекте

Ревизор розничной сети работает в разъездах: десятки командировок в год, каждая — поезд, гостиница, ваучеры, даты. Всё это лежит в корпоративном портале **Corteos**, и чтобы посмотреть одну поездку, нужно пройти SSO, найти заявку в списке, открыть карточку, скачать PDF.

**Nexus** собирает это в одно окно: список командировок, детали поездов и отелей с фотографиями, карта по адресу, документы одним кликом и график плановых пересчётов с напоминаниями.

### Что важно для этого проекта

Проект написан в условиях **закрытой корпоративной сети**, где:

- `registry.npmjs.org` недоступен — поэтому **ни одной npm-зависимости**
- нет прав администратора — поэтому всё работает из папки пользователя
- Kaspersky Endpoint Security с Web Control

Это определило архитектуру: не React + Vite + electron-vite, а **чистый JavaScript на голом Electron** с самописным чтением `.xlsx` и собственной реализацией моста между процессами.

---

## Возможности

| | |
|---|---|
| **Вход через SSO** | Keycloak → SAML → Corteos. Пароль нигде не сохраняется, cookies в `persist:corteos` |
| **Список командировок** | с портала, отменённые отфильтрованы (`stateId` 8 и 11) |
| **Маршрут и длительность** | города поездки, дни, статус заявки |
| **Состав поездки** | Ж/Д билеты и гостиницы с суммами |
| **Детали поездов** | поезд, вагон, место, купе, время отправления и прибытия, пассажир |
| **Отели с фото** | галерея фотографий, адрес, телефон, тип номера, ночи |
| **Карта** | Яндекс.Карты по адресу отеля |
| **Документы** | PDF билетов и ваучеров, имена переведены с транслита на русский |
| **PDF оффлайн** | скачивание в локальную папку, повторное открытие без сети |
| **Автобусы** | определение необходимости — только там, где нет Ж/Д |
| **График пересчётов** | загрузка из Excel, фильтр по своей комиссии, подсветка ближайших |
| **Уведомления** | системные тосты Windows за N дней до пересчёта |

---

## Скриншоты

### Список командировок

![Список командировок](docs/screenshot-list.png)

### Карточка: состав поездки и документы

![Карточка командировки](docs/screenshot-detail.png)

### График пересчётов с фильтром по своей комиссии

![График пересчётов](docs/screenshot-plan.png)

---

## Почему без npm

Это не принципиальная позиция, а вынужденная — и в итоге удачная.

**Стандартный путь** (React + electron-vite + better-sqlite3) требует:
- `npm install` → скачивание сотен пакетов
- `electron-rebuild` → пересборка нативных модулей под ABI Electron
- десятки минут сборки при обновлении

**Путь проекта:**
```
main.js        — весь main-процесс (49 КБ)
preload.js     — мост contextBridge
ui/index.html  — вёрстка
ui/app.js      — вся логика интерфейса
lib/xlsx-lite.js — чтение Excel (ZIP + XML вручную)
```

Итого **пять файлов и ноль зависимостей**. Запуск — без сборки. Обновление — правка файла.

---

## Технические решения

### Даты .NET ticks

Corteos отдаёт даты в .NET ticks:

```js
const EPOCH_TICKS = 621355968000000000n;
function ticksToDate(t) {
  return new Date(Number((BigInt(String(t)) - EPOCH_TICKS) / 10000n));
}
```

### Проверка авторизации

Не по HTML — страница всегда содержит упоминания SSO. По ответу API:

```js
const res = await ses().fetch(BASE + '/ComplexListV3/Search', {...});
const text = await res.text();
if (!text || text.trim()[0] !== '{') throw new Error('SESSION_EXPIRED');
return JSON.parse(text);
```

### Фотографии отелей

Corteos не отдаёт `<img>` в деталях заказа. Фото лежат в `background-image` и `data-fancybox` с `cdn.ostrovok.ru`:

```js
const bgRe = /background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
```

### Чтение .xlsx без библиотек

`lib/xlsx-lite.js` — минимальный парсер: разбирает ZIP central directory, распаковывает `sheet1.xml` через `zlib.inflateRawSync`, читает shared strings и ячейки. Достаточно для плана пересчётов на 473 строки.

### DPI и координаты

`devicePixelRatio = 1.25` на 125% масштабе — CSS-координаты умножаются на этот коэффициент при работе с нативными окнами.

---

## Структура

```
Nexus/
├── electron/           Electron 32.2.7 (не в git, 265 МБ)
├── lib/
│   └── xlsx-lite.js    чтение .xlsx без зависимостей
├── ui/
│   ├── index.html      вёрстка приложения
│   ├── app.js          логика интерфейса
│   └── lodging_map.html карта Яндекса для отеля
├── main.js             SSO, API, парсеры, IPC
├── preload.js          мост contextBridge → window.nexus
└── nexus.log           лог работы
```

---

## Запуск

Требуется **Electron 32+** (скачивается отдельно, в репозитории его нет).

```powershell
# 1. Скачать Electron
# https://github.com/electron/electron/releases

# 2. Распаковать в C:\Nexus\electron

# 3. Запустить
.\electron\electron.exe main.js
```

Первый запуск:
1. **«Войти в Corteos»** — откроется окно SSO
2. Войти своим логином (пароль не сохраняется)
3. Статус станет **«Вход выполнен»**
4. **«Загрузить»** — появится список командировок

Повторный запуск входит автоматически: cookies в `persist:corteos`.

---

## Известные ограничения

- **Фото отелей** — только те, что отдаёт Corteos. Собственной галереи нет.
- **Автобусы** — определяется необходимость; поиск билетов ведёт на Яндекс.Расписания.
- **Авансовые отчёты** — не реализовано.
- **Windows only** — используется `shell.openExternal` и системные тосты.

---

## Отладка

Лог: `C:\Nexus\nexus.log`

DevTools:

```powershell
.\electron\electron.exe --remote-debugging-port=9222 main.js
```

В консоли страницы:

```js
__nexus.state          // текущие данные
__nexus.openFirst()    // открыть первую командировку
__nexus.openById(7207144)
```

---

## Лицензия

Проект личный. Публикация кода — для портфолио.
Корпоративные данные (выгрузки, токены, идентификаторы) в репозиторий не попадают.
