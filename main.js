// main.js — Nexus: командировки ревизора (Corteos)
// Чистый JS на голом Electron, без npm-зависимостей.
// Запуск: electron.exe main.js
'use strict';

const { app, BrowserWindow, session, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const BASE = 'https://magnittravel.ru';
const PARTITION = 'persist:corteos';
const EPOCH_TICKS = 621355968000000000n;

const TRIP_STATE = {
  1: 'Черновик',
  5: 'В работе',
  8: 'Отменено',      // проверено на заявке 7162605
  9: 'Оформлено',
  11: 'Отменено',
};

// Признак отменённой заявки: по id ИЛИ по названию статуса из API
function isCanceled(dto) {
  const id = Number(dto.stateId);

  // 8 и 11 — отменённые (проверено на реальной заявке 7162605)
  if (id === 8 || id === 11) return true;

  const names = [
    dto.stateName,
    dto.state,
    dto.statusName,
    dto.status,
  ].filter(Boolean).map((x) => String(x).toLowerCase());

  for (const n of names) {
    if (n.includes('отмен')) return true;
    if (n.includes('cancel')) return true;
    if (n.includes('аннулир')) return true;
  }

  // Иногда API отдаёт state как объект { id, name }
  if (dto.state && typeof dto.state === 'object') {
    if (Number(dto.state.id) === 11) return true;
    const nm = String(dto.state.name || dto.state.title || '').toLowerCase();
    if (nm.includes('отмен') || nm.includes('cancel')) return true;
  }

  return false;
}

const RESERVE_TYPE_ADVANCE = 17;

let mainWin = null;

// ---------------------------------------------------------------
// ЛОГ (файл рядом с main.js)
// ---------------------------------------------------------------
const LOG_PATH = path.join(__dirname, 'nexus.log');
function logLine(msg) {
  const line = new Date().toISOString() + '  ' + msg + String.fromCharCode(10);
  try {
    fs.appendFileSync(LOG_PATH, line, 'utf8');
  } catch { /* ignore */ }
  console.log(msg);
}

process.on('uncaughtException', (e) => {
  logLine('UNCAUGHT: ' + (e && e.stack || e));
});
process.on('unhandledRejection', (e) => {
  logLine('UNHANDLED: ' + (e && e.stack || e));
});

// ---------------------------------------------------------------
// УТИЛИТЫ
// ---------------------------------------------------------------
function ticksToDate(t) {
  try {
    const raw = BigInt(String(t)) - EPOCH_TICKS;
    return new Date(Number(raw / 10000n));
  } catch {
    return new Date(0);
  }
}

function fmtDate(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()}`;
}

function fmtMoney(v) {
  if (v === null || v === undefined || isNaN(v)) return '';
  return (
    Number(v)
      .toFixed(2)
      .replace('.', ',')
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽'
  );
}

function storePath() {
  return path.join(app.getPath('userData'), 'trips.json');
}

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(storePath(), 'utf8'));
  } catch {
    return { trips: [], savedAt: null };
  }
}

function saveCache(data) {
  try {
    fs.writeFileSync(storePath(), JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('saveCache:', e);
  }
}

// ---------------------------------------------------------------
// СЕССИЯ И ЗАПРОСЫ
// ---------------------------------------------------------------
const ses = () => session.fromPartition(PARTITION);

async function isAuthorized() {
  // Надёжный признак: POST /Search отдаёт JSON с totalDocuments.
  // Проверять HTML бесполезно — страница всегда содержит упоминания SSO
  // в скриптах, даже когда пользователь авторизован.
  try {
    const res = await ses().fetch(BASE + '/ComplexListV3/Search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(buildFilters(1, 10)),
    });
    if (!res.ok) return false;
    const text = await res.text();
    if (!text || text[0] !== '{') return false;
    const data = JSON.parse(text);
    return typeof data.totalDocuments === 'number';
  } catch {
    return false;
  }
}

function loginWindow() {
  logLine('loginWindow: старт');
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1000,
      height: 840,
      title: 'Вход в Corteos — войдите и окно закроется само',
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      logLine('loginWindow: finish(' + ok + ')');
      setTimeout(() => {
        try { win.destroy(); } catch { /* ignore */ }
      }, 900);
      resolve(ok);
    };

    // Проверяем после КАЖДОЙ полной загрузки страницы, но окно
    // закрываем только если авторизация реально подтверждена.
    // Если портал открыл SSO — пользователь входит руками, а мы
    // продолжаем ждать.
    const tryAuth = async (url) => {
      logLine('loginWindow: загрузка ' + url);
      if (url.indexOf('magnittravel.ru') < 0) return;
      if (url.indexOf('sso') >= 0) return;

      const ok = await isAuthorized();
      logLine('loginWindow: isAuthorized=' + ok);
      if (ok) finish(true);
    };

    win.webContents.on('did-finish-load', () => {
      tryAuth(win.webContents.getURL()).catch((e) => logLine('tryAuth: ' + e.message));
    });

    win.on('closed', () => {
      logLine('loginWindow: окно закрыто');
      finish(false);
    });

    win.webContents.on('did-fail-load', (_e, code, desc, url) => {
      logLine('loginWindow: FAIL LOAD ' + code + ' ' + desc + ' ' + url);
    });

    logLine('loginWindow: загружаю ' + BASE + '/ComplexListV3/');
    win.loadURL(BASE + '/ComplexListV3/').catch((e) => {
      logLine('loginWindow: loadURL ошибка ' + e.message);
    });
  });
}

// ---------------------------------------------------------------
// ФИЛЬТРЫ (сняты со страницы портала)
// ---------------------------------------------------------------
function buildFilters(page = 1, perPage = 30) {
  const c = { Visible: true, hasError: false };

  return [
    Object.assign({}, c, {
      RealFilterType: 'ListV3TabsFilterModel',
      HeaderText: 'Статус заявки',
      selected: 'all',
      tabs: [
        { code: 'all', text: 'Все', badge: null },
        { code: 'actual', text: 'Актуальные', badge: null },
        { code: 'finished', text: 'Оформленные', badge: null },
        { code: 'unfinished', text: 'Не оформленные', badge: null },
        { code: 'canceled', text: 'Отменённые', badge: null },
        { code: 'drafts', text: 'Черновики', badge: null },
      ],
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3TravellerNameFilterModel',
      ModelName: 'ListV3TravellerNameFilterModel',
      _filterText: null, filterText: '', Label: null, Placeholder: null,
      RegEx: null, ErrText: null, MaxLength: 250, TrimStart: true, TrimEnd: false,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3CodeFilterModel',
      Variables: [], AndConditionsForApplication: [], isExpanded: false,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3ByIdFilterModel',
      ModelName: 'ListV3ByIdFilterModel',
      _filterText: null, filterText: '', Label: 'Поиск по номеру',
      Placeholder: 'Цифры и буквы', RegEx: null, ErrText: null,
      MaxLength: 250, TrimStart: true, TrimEnd: true,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3DateCreateFilterModel',
      ModelName: 'ListV3DateCreateFilterModel',
      startDate: '', endDate: '', Label: null,
      MinDate: '25.11.2021', MaxDate: '', CurrentLanguage: null,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3TravelDateFilterModel',
      ModelName: 'ListV3TravelDateFilterModel',
      startDate: '', endDate: '', Label: null,
      MinDate: '25.11.2021', MaxDate: '25.11.2031', CurrentLanguage: null,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3HeaderTextFilterModel',
      ModelName: 'ListV3HeaderTextFilterModel',
      _filterText: null, filterText: '', Label: null, Placeholder: null,
      RegEx: null, ErrText: null, MaxLength: 250, TrimStart: true, TrimEnd: true,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3CustomerNameFilterModel',
      ModelName: 'ListV3CustomerNameFilterModel',
      _filterText: null, filterText: '', Label: null, Placeholder: null,
      RegEx: null, ErrText: null, MaxLength: 250, TrimStart: true, TrimEnd: true,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3LocationNameFilterModel',
      ModelName: 'ListV3LocationNameFilterModel',
      _filterText: null, filterText: '', Label: 'Поиск по направлению заявки',
      Placeholder: 'Введите первые буквы', RegEx: null, ErrText: null,
      MaxLength: 250, TrimStart: true, TrimEnd: true,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3MineFilterModel',
      Label: 'Показывать только мои',
      isChecked: false,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3TravelPolicyViolationFilterModel',
      Label: 'С нарушением тревел-политики',
      isChecked: false,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3SortFilterModel',
      sortItems: [
        { fieldName: 'createdAt', label: 'Дата создания', isDescending: true, isSelected: true },
        { fieldName: 'createdAt', label: 'Дата создания', isDescending: false, isSelected: false },
        { fieldName: 'dateStart', label: 'Дата начала поездки', isDescending: true, isSelected: false },
        { fieldName: 'dateStart', label: 'Дата начала поездки', isDescending: false, isSelected: false },
      ],
    }),
    Object.assign({}, c, {
      RealFilterType: 'ListV3PagingUtilModel',
      paginations: [10, 20, 30, 40],
      selectedPagination: perPage,
    }),
    Object.assign({}, c, {
      RealFilterType: 'ModComplexAuthListV3AuthorizerFilterModel',
      isCurrentlyAuthorizing: false,
      authorizerName: null,
    }),
    Object.assign({}, c, { RealFilterType: 'ListV3ExportFilterModel' }),
    {
      currentPage: page,
      totalPages: 0,
      RealFilterType: 'ListV3PagingFilterModel',
      itemPerPage: perPage,
    },
  ];
}

// ---------------------------------------------------------------
// API
// ---------------------------------------------------------------
async function searchTrips(page = 1, perPage = 30) {
  const res = await ses().fetch(BASE + '/ComplexListV3/Search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify(buildFilters(page, perPage)),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error('HTTP ' + res.status + ': ' + txt.slice(0, 200));
  }

  const text = await res.text();

  // Если вместо JSON пришёл HTML — сессия истекла
  if (!text || text.trim()[0] !== '{') {
    const low = text.toLowerCase();
    if (low.includes('<html') || low.includes('<!--') || low.includes('login') || low.includes('sso')) {
      throw new Error('SESSION_EXPIRED');
    }
    throw new Error('Неожиданный ответ сервера');
  }

  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('Ошибка разбора ответа: ' + e.message);
  }
}

async function orderFragment(idReserve) {
  const res = await ses().fetch(
    BASE + '/OrderSpecificDataRenderer/FillContainer?id=' + idReserve,
    {
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': BASE + '/ComplexListV3/',
        'Accept': 'text/html,*/*',
      },
    }
  );
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const html = await res.text();

  // Если сервер отдал страницу логина — сессия истекла
  if (html.indexOf('Tander-SSO') >= 0 || html.indexOf('Log in to') >= 0) {
    logLine('orderFragment: получена страница логина вместо данных');
    throw new Error('Сессия истекла — войдите заново');
  }

  return html;
}

// ---------------------------------------------------------------
// НОРМАЛИЗАЦИЯ
// ---------------------------------------------------------------
function toTrip(dto) {
  const files = (dto.special && dto.special.files && dto.special.files.items) || [];
  return {
    id: dto.id,
    header: dto.header || '',
    location: dto.locationName || null,
    dateStart: fmtDate(ticksToDate(dto.dateStart)),
    dateEnd: fmtDate(ticksToDate(dto.dateEnd)),
    stateId: dto.stateId || 0,
    stateName: (
      TRIP_STATE[dto.stateId] ||
      (dto.state && dto.state.name) ||
      dto.statusName ||
      String(dto.stateId || '')
    ),
    total: dto.total || null,
    reserves: (dto.reserves || []).map((r) => ({
      id: r.id,
      type: r.id_ReserveType,
      typeName: (r.special && r.special.reserveTypeName) || '',
      price: r.price || null,
    })),
    files: files.map((x) => ({ url: x.url, title: x.title, name: humanizeFileName(x.title) })),
    plan: null,  // заполняется ниже через findPlanForTrip
  };
}

// ---------------------------------------------------------------
// ПАРСИНГ ДЕТАЛЕЙ ЗАКАЗА
// ---------------------------------------------------------------
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;|&laquo;|&raquo;/g, '"')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function money(s) {
  if (!s) return null;
  const n = Number(String(s).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}


// ---------------------------------------------------------------
// ПОИСК АДРЕСА ОТЕЛЯ
// Поддерживает разные форматы записи в HTML:
//   «, д. 8», «дом 3», «ул. Ленина 5», «пр-т Мира, 12», «помещ. 122/1»
// ---------------------------------------------------------------
const ADDR_PATTERNS = [
  // улица + дом
  /(?:^|\n)\s*((?:ул\.|улица|пр-?т\.?|проспект|пер\.?|переулок|шоссе|бульвар|наб\.?|набережная|пл\.?|площадь|мкр\.?|микрорайон)\s+[^\n,]{2,50}?[,\s]+(?:д\.?|дом)?\s*\d+[а-яА-Я]?)/i,
  // город + улица + дом (полный)
  /([А-ЯЁ][а-яё\-]+(?:\s+[А-ЯЁ][а-яё\-]+)?,\s*[^\n]{5,60}?(?:д\.?|дом)\s*\d+)/,
  // просто «..., д. N»
  /([^\n]{5,80},\s*д\.?\s*\d+[а-яА-Я]?)/,
  // «помещ. N»
  /([^\n]{5,80},\s*помещ\.?\s*[\d\/]+)/,
];

function findHotelAddress(lines, text) {
  // 1. По строкам — обычно адрес отдельной строкой
  for (const line of lines) {
    const l = line.trim();
    if (l.length < 8 || l.length > 200) continue;

    // Отсеиваем мусор
    if (/^(Общая сумма|Сервисный сбор|Стоимость|Номер|Дата|Пассажир|Тариф)/i.test(l)) continue;

    if (ADDR_PATTERNS[0].test(l) || ADDR_PATTERNS[2].test(l) || ADDR_PATTERNS[3].test(l)) {
      return l;
    }
  }

  // 2. По всему тексту
  for (const re of ADDR_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const found = (m[1] || m[0]).trim();
      if (found.length > 8 && found.length < 200) return found;
    }
  }

  return null;
}

function parseOrder(html, idReserve) {
  const text = htmlToText(html);
  const lines = text.split('\n');

  // ============================================================
  // Ж/Д БИЛЕТ
  // Пример:
  //   Туда
  //   Саратов
  //   Казань
  //   367С
  //   ФПК
  //   Вагон: 09
  //   Место: 7
  //   САРАТОВ
  //   22:08
  //   06 дек, Вс
  //   В пути: 15 ч 22 мин
  //   КАЗАНЬ ПАСС
  //   12:30
  //   07 дек, Пн
  //   Номер билета
  //   78515129727562
  //   Стоимость
  //   6 292,40 ₽
  // ============================================================
  const trainNo = (text.match(/\n(\d{3}[А-ЯA-Z])\n/) || [])[1];

  if (trainNo) {
    // Станции: строки капсом, исключая перевозчиков и служебные слова
    const NOT_STATION = /^(ФПК|АО|ОАО|ПАО|РЖД|АСКПП|СИОП|РМ|МЦ|ОПТ|СВХ|СОХ|ПИ)$/i;
    const stationLines = lines.filter(
      (l) => /^[А-ЯЁ][А-ЯЁ\s\-]+$/.test(l) && l.length > 2 && !NOT_STATION.test(l.trim())
    );

    // Время: HH:MM и дата вроде "06 дек, Вс"
    const times = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\d{2}:\d{2})$/.exec(lines[i]);
      if (m) {
        const dateLine = lines[i + 1] || '';
        const d = /(\d{1,2})\s+([а-я]{3})/.exec(dateLine);
        times.push({
          time: m[1],
          date: d ? d[1] + ' ' + d[2] : '',
        });
      }
    }

    const priceMatch = text.match(/Стоимость\s*\n([\d\s]+,\d{2})\s*₽/);
    const ticketMatch = text.match(/Номер билета\s*\n(\d{8,})/);
    const wagonMatch = text.match(/Вагон:\s*(\d+)/);
    const seatMatch = text.match(/Место:\s*(\d+)/);
    const durMatch = text.match(/В пути:\s*([\d]+\s*ч\s*[\d]+\s*мин)/);
    const carrierMatch = text.match(/\n(ФПК|АО\s*\S+|ОАО\s*\S+)\n/);
    const passengerMatch = text.match(/Пассажир\s*\n([^\n]+)/);

    return {
      leg: {
        idReserve,
        kind: 'rail',
        service: trainNo,
        carrier: carrierMatch ? carrierMatch[1] : null,
        wagon: wagonMatch ? wagonMatch[1] : null,
        seat: seatMatch ? seatMatch[1] : null,
        ticketNumber: ticketMatch ? ticketMatch[1] : null,
        price: priceMatch ? money(priceMatch[1]) : null,
        duration: durMatch ? durMatch[1] : null,
        from: stationLines[0] || null,
        to: stationLines[1] || null,
        departRaw: times[0] ? times[0].time + ' ' + times[0].date : null,
        arriveRaw: times[1] ? times[1].time + ' ' + times[1].date : null,
        passenger: passengerMatch ? passengerMatch[1].trim() : null,
      },
      lodging: null,
    };
  }

  // ============================================================
  // ОТЕЛЬ
  // ============================================================
  const name = lines[0] || '';
  if (!name) return { leg: null, lodging: null };

  const dates = [];
  const dre = /(\d{1,2} [а-я]+ \d{4})/gi;
  let d;
  while ((d = dre.exec(text)) !== null) dates.push(d[1]);

  const nightsMatch = text.match(/(\d+)\s*ноч/i);
  const addrMatch = findHotelAddress(lines, text);

  return {
    leg: null,
    lodging: {
      idReserve,
      kind: 'lodging',
      name,
      address: addrMatch || null,
      phone: (text.match(/(\+\d{11})/) || [])[1] || null,
      room: (text.match(/Выбранный номер 1:\s*\n([^\n]+)/) || [])[1] || null,
      checkIn: dates[0] || null,
      checkOut: dates[1] || null,
      nights: nightsMatch ? Number(nightsMatch[1]) : null,
      photos: extractHotelPhotos(html),
      photoCount: extractPhotoCount(html),
    },
  };
}


// ---------------------------------------------------------------
// ФОТО ОТЕЛЯ
// Фото приходят с cdn.ostrovok.ru в background-image и data-fancybox
// ---------------------------------------------------------------
function extractHotelPhotos(html) {
  if (!html) return [];

  const found = [];

  // 1) background-image: url('...')
  const bgRe = /background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  let m;
  while ((m = bgRe.exec(html)) !== null) {
    const u = m[1].trim();
    if (/ostrovok|cdn\.|img|photo/i.test(u) && /\.(jpe?g|png|webp)/i.test(u)) {
      found.push(u);
    }
  }

  // 2) data-fancybox href
  const fancyRe = /data-fancybox="gallery"[^>]*href="([^"]+)"/gi;
  while ((m = fancyRe.exec(html)) !== null) {
    found.push(m[1]);
  }

  // 3) Обычные <img src>
  const imgRe = /<img[^>]+src="([^"]+)"[^>]*>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const u = m[1];
    if (/ostrovok|cdn\.|img|photo/i.test(u) && /\.(jpe?g|png|webp)/i.test(u)) {
      found.push(u);
    }
  }

  // Уникальные, без дублей
  const uniq = [...new Set(found.map((u) => u.replace(/&amp;/g, '&')))];

  // Крупные версии: 1024x768 → 800x600 если нужно
  return uniq.slice(0, 12);
}

// Количество фото из бейджа «N фото»
function extractPhotoCount(html) {
  const m = html.match(/(\d+)\s*фото/i);
  return m ? Number(m[1]) : 0;
}

// ---------------------------------------------------------------
// РАСШИФРОВКА ИМЁН ФАЙЛОВ
// ---------------------------------------------------------------
const TRANSLIT = {
  a: 'а', b: 'б', v: 'в', g: 'г', d: 'д', e: 'е', yo: 'ё', zh: 'ж',
  z: 'з', i: 'и', y: 'й', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о',
  p: 'п', r: 'р', s: 'с', t: 'т', u: 'у', f: 'ф', h: 'х', ts: 'ц',
  ch: 'ч', sh: 'ш', sch: 'щ', ъ: '', y2: 'ы', '': 'ь', eh: 'э',
  yu: 'ю', ya: 'я',
};

function translitToRu(text) {
  if (!text) return '';
  // Простая замена: идём по строке, пытаемся сматчить 3-2-1 символ
  const src = text.toLowerCase();
  let out = '';
  let i = 0;
  const keys3 = ['sch'];
  const keys2 = ['zh', 'kh', 'ts', 'ch', 'sh', 'yu', 'ya', 'yo', 'yy'];
  const map = {
    a:'а', b:'б', v:'в', g:'г', d:'д', e:'е', z:'з', i:'и', k:'к',
    l:'л', m:'м', n:'н', o:'о', p:'п', r:'р', s:'с', t:'т', u:'у',
    f:'ф', h:'х', c:'ц', y:'ы', j:'й',
    zh:'ж', kh:'х', ts:'ц', ch:'ч', sh:'ш', sch:'щ',
    yu:'ю', ya:'я', yo:'ё', yy:'ый',
  };

  while (i < src.length) {
    let matched = false;
    for (const k of keys3) {
      if (src.startsWith(k, i)) { out += map[k]; i += 3; matched = true; break; }
    }
    if (matched) continue;
    for (const k of keys2) {
      if (src.startsWith(k, i)) { out += map[k]; i += 2; matched = true; break; }
    }
    if (matched) continue;
    const ch = src[i];
    out += map[ch] !== undefined ? map[ch] : ch;
    i++;
  }
  return out;
}

// Словарь для расшифровки имён PDF (порядок важен: длинные раньше коротких)
const NAME_WORDS = [
  // типы жилья
  ['apartments', 'Апартаменты'],
  ['apartamenty', 'Апартаменты'],
  ['apartamentc', 'Апартаменты'],
  ['apart', 'Апартаменты'],
  ['flat', 'Квартира'],
  ['kvartira', 'Квартира'],
  ['hotel', 'Отель'],
  ['hostel', 'Хостел'],
  ['panda_city', 'Panda City'],
  ['panda', 'Panda'],
  ['sit', 'City'],
  ['city', 'City'],

  // предлоги и связки
  ['na_ulitse', 'на улице'],
  ['na_ul', 'на ул.'],
  ['ulitse', 'улице'],
  ['ul', 'ул.'],
  ['on', 'на'],
  ['v', 'в'],
  ['u', 'у'],
  ['street', 'стрит'],
  ['str', 'ул.'],
  ['d', 'д.'],

  // части
  ['vtoraya', '2-я'],
  ['pervaya', '1-я'],
  ['tsentre', 'центре'],
  ['po', 'по'],
  ['priyatnoy', 'приятной'],
  ['tsene', 'цене'],
  ['let', 'лет'],
  ['vlksm', 'ВЛКСМ'],
  ['vizit', 'Визит'],
  ['novorossiysk', 'Новороссийск'],
  ['pd', 'д.'],
  ['ltd', 'Ltd'],
];

function humanizeFileName(title) {
  if (!title) return 'Документ';

  const t = String(title);

  // --- Электронный билет ---
  if (/^Eticket-/i.test(t)) {
    const m = t.match(/(\d{8,})/);
    return 'Электронный билет' + (m ? ' №' + m[1] : '');
  }

  // --- Ж/Д билет (в имени есть № и двойные подчёркивания) ---
  if (t.includes('___') || t.includes('__')) {
    const nums = t.match(/№(\d+)/);
    if (nums) return 'Ж/Д билет №' + nums[1];
  }

  // --- Имя файла ---
  let name = t.replace(/\.pdf$/i, '');

  // Спец-случаи: известные адреса
  const known = [
    [/shamsutdinova/i, 'Квартира на улице Шамсутдинова, 8'],
    [/levo[-_]?bulachnaya/i, 'Квартира на Лево-Булачной'],
    [/bulak/i, 'Квартира «Булак»'],
    [/natsionalnaya|natalyi/i, 'Квартира на Национальной'],
    [/burcaka|bursaka/i, 'Апартаменты на ул. Бурсака, 82'],
  ];
  for (const [re, label] of known) {
    if (re.test(name)) return label;
  }

  // Общая расшифровка по словарю
  const raw = name.toLowerCase().replace(/[-_]+/g, '_');
  const tokens = raw.split('_').filter(Boolean);

  const out = [];
  for (const tok of tokens) {
    // «сильченко» в имени файла — это фамилия, не нужна в заголовке
    if (/silchenko|сильченко/.test(tok)) continue;

    let translated = null;
    for (const [en, ru] of NAME_WORDS) {
      if (tok === en) { translated = ru; break; }
    }

    if (translated) {
      out.push(translated);
    } else if (/^\d+$/.test(tok)) {
      out.push(tok);
    } else {
      // Города и прочее — транслит
      out.push(translitToRu(tok));
    }
  }

  let result = out.join(' ').replace(/\s+/g, ' ').trim();
  if (!result) return 'Документ';

  return result.charAt(0).toUpperCase() + result.slice(1);
}

// ---------------------------------------------------------------
// ФОТО ОТЕЛЯ
// Фото приходят с cdn.ostrovok.ru в background-image и data-fancybox
// ---------------------------------------------------------------
function extractHotelPhotos(html) {
  if (!html) return [];

  const found = [];

  // 1) background-image: url('...')
  const bgRe = /background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  let m;
  while ((m = bgRe.exec(html)) !== null) {
    const u = m[1].trim();
    if (/ostrovok|cdn\.|img|photo/i.test(u) && /\.(jpe?g|png|webp)/i.test(u)) {
      found.push(u);
    }
  }

  // 2) data-fancybox href
  const fancyRe = /data-fancybox="gallery"[^>]*href="([^"]+)"/gi;
  while ((m = fancyRe.exec(html)) !== null) {
    found.push(m[1]);
  }

  // 3) Обычные <img src>
  const imgRe = /<img[^>]+src="([^"]+)"[^>]*>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const u = m[1];
    if (/ostrovok|cdn\.|img|photo/i.test(u) && /\.(jpe?g|png|webp)/i.test(u)) {
      found.push(u);
    }
  }

  // Уникальные, без дублей
  const uniq = [...new Set(found.map((u) => u.replace(/&amp;/g, '&')))];

  // Крупные версии: 1024x768 → 800x600 если нужно
  return uniq.slice(0, 12);
}

// Количество фото из бейджа «N фото»
function extractPhotoCount(html) {
  const m = html.match(/(\d+)\s*фото/i);
  return m ? Number(m[1]) : 0;
}


function translitToRu(text) {
  if (!text) return '';
  // Простая замена: идём по строке, пытаемся сматчить 3-2-1 символ
  const src = text.toLowerCase();
  let out = '';
  let i = 0;
  const keys3 = ['sch'];
  const keys2 = ['zh', 'kh', 'ts', 'ch', 'sh', 'yu', 'ya', 'yo', 'yy'];
  const map = {
    a:'а', b:'б', v:'в', g:'г', d:'д', e:'е', z:'з', i:'и', k:'к',
    l:'л', m:'м', n:'н', o:'о', p:'п', r:'р', s:'с', t:'т', u:'у',
    f:'ф', h:'х', c:'ц', y:'ы', j:'й',
    zh:'ж', kh:'х', ts:'ц', ch:'ч', sh:'ш', sch:'щ',
    yu:'ю', ya:'я', yo:'ё', yy:'ый',
  };

  while (i < src.length) {
    let matched = false;
    for (const k of keys3) {
      if (src.startsWith(k, i)) { out += map[k]; i += 3; matched = true; break; }
    }
    if (matched) continue;
    for (const k of keys2) {
      if (src.startsWith(k, i)) { out += map[k]; i += 2; matched = true; break; }
    }
    if (matched) continue;
    const ch = src[i];
    out += map[ch] !== undefined ? map[ch] : ch;
    i++;
  }
  return out;
}

function humanizeFileName(title) {
  if (!title) return 'Документ';

  const t = String(title);

  // Электронный билет: Eticket-XXXXX-Name-ereg.pdf
  if (/^Eticket-/i.test(t)) {
    const m = t.match(/(\d{8,})/);
    return 'Электронный билет' + (m ? ' №' + m[1] : '');
  }

  // НАЗВАНИЕ_ГОРОДА_-_ГОРОД__ДАТА___ФИО__№номер
  if (t.includes('__') && t.includes('___')) {
    // САРАТОВ_-_КАЗАНЬ_ПАСС__06.12.2026___Сильченко_Алексей__Сергеевич__№78515129727562
    const parts = t.split('_');
    const cityPart = parts.slice(0, parts.indexOf('')).join(' ');
    const nums = t.match(/№(\d+)/);
    return 'Ж/Д билет' + (nums ? ' №' + nums[1] : '');
  }

  // PDF с именем файла: Na_Ulitse_Shamsutdinova_8_Flat_Silchenko
  if (/\.pdf$/i.test(t) || !/[А-Яа-яЁё]/.test(t)) {
    let name = t.replace(/\.pdf$/i, '');

    // Спец. случаи
    const special = {
      'Na_Ulitse_Shamsutdinova': 'Квартира на улице Шамсутдинова',
      'V_Tsentre_Po_Priyatnoy_Tsene': 'Квартира в центре по приятной цене',
      'Bulak_on_Levo': 'Булак на Левобулачной',
    };
    for (const [k, v] of Object.entries(special)) {
      if (name.includes(k)) return v;
    }

    // Общая транслитерация
    const ru = translitToRu(name.replace(/_/g, ' '));
    return ru.charAt(0).toUpperCase() + ru.slice(1);
  }

  return t;
}


// ---------------------------------------------------------------
// ПЛАН ПЕРЕСЧЁТОВ 2027 (из Excel)
// ---------------------------------------------------------------
const PLAN_PATH_DEFAULT = 'C:\\Users\\silchenko_as\\Nextcloud\\Desktop\\!ПП БФ на 2027!.xlsx';

let planCache = null;   // [{ gm, address, start, end, month, chk: [] }]
let planPath = PLAN_PATH_DEFAULT;

function loadPlan() {
  if (planCache) return planCache;
  planCache = [];
  planPath = loadPlanPath();

  try {
    const XLSX = require(path.join(__dirname, 'lib', 'xlsx-lite.js'));
    planCache = XLSX.readPlan(planPath);
    logLine('plan: загружено ' + planCache.length + ' строк из ' + planPath);
  } catch (e) {
    logLine('plan: не удалось прочитать — ' + e.message);
  }
  return planCache;
}

function loadPlanPath() {
  try {
    const cfgPath = path.join(app.getPath('userData'), 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (cfg.planPath) return cfg.planPath;
  } catch { /* ignore */ }
  return PLAN_PATH_DEFAULT;
}

function savePlanPath(p) {
  try {
    const cfgPath = path.join(app.getPath('userData'), 'config.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch {}
    cfg.planPath = p;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    planPath = p;
    planCache = null;
  } catch (e) {
    logLine('savePlanPath: ' + e.message);
  }
}

// Сопоставление названия ГМ с порталом
function normalizeGmName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[«»"']/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\bзакрыт\b|\b(а)\b|\b(п)\b|\b(мгм)\b/g, '')
    .trim();
}

// Поиск плана по городам поездки и дате
function findPlanForTrip(trip) {
  const plan = loadPlan();
  if (!plan.length) return null;

  const tripStart = parseRuDate(trip.dateStart);
  const tripEnd = parseRuDate(trip.dateEnd);
  if (!tripStart) return null;

  // Все города из заголовка: "Сильченко, Балаково, Чистополь, ..."
  const parts = (trip.header || '').split(',').map((x) => x.trim());
  const cities = parts.slice(1, -1).filter(Boolean).map((c) => c.toLowerCase());

  // Фамилия из заголовка (первый сегмент): "Сильченко"
  const surname = (parts[0] || '').toLowerCase().trim();

  if (!cities.length) return null;

  const winStart = new Date(tripStart);
  winStart.setDate(winStart.getDate() - 7);
  const winEnd = new Date(tripEnd || tripStart);
  winEnd.setDate(winEnd.getDate() + 7);

  const matches = [];

  for (const p of plan) {
    const gm = normalizeGmName(p.gm);
    if (!gm) continue;

    // 1. Город должен совпасть
    const cityHit = cities.some((c) => c && gm.includes(c));
    if (!cityHit) continue;

    // 2. Дата в окне поездки
    if (!p.startDate) continue;
    if (p.startDate < winStart || p.startDate > winEnd) continue;

    // 3. Фамилия должна быть в составе ЧК (любой из трёх).
    //    Сравниваем только фамилию (первое слово), регистр не важен.
    let personHit = false;
    if (surname) {
      for (const chk of (p.chk || [])) {
        const chkSurname = String(chk).split(/\s+/)[0].toLowerCase();
        if (chkSurname && chkSurname === surname) {
          personHit = true;
          break;
        }
      }
    }

    if (!personHit) continue;

    matches.push(p);
  }

  if (!matches.length) return null;

  matches.sort((a, b) =>
    Math.abs(a.startDate - tripStart) - Math.abs(b.startDate - tripStart)
  );
  return matches[0];
}

function parseRuDate(s) {
  if (!s) return null;
  const [d, m, y] = String(s).split('.');
  if (!d || !m || !y) return null;
  return new Date(Number(y), Number(m) - 1, Number(d));
}


// ---------------------------------------------------------------
// АВТОБУС: нужен только если между городами нет Ж/Д
// ---------------------------------------------------------------
async function checkBusNeeded(trip) {
  // Собираем все Ж/Д маршруты из деталей заказов
  const railPairs = [];

  for (const r of trip.reserves || []) {
    if (r.type === 17) continue;   // аванс
    const name = (r.typeName || '').toLowerCase();
    if (!name.includes('ж/д') && !name.includes('жд') && !name.includes('поезд')) {
      continue;
    }

    let detail = null;
    try {
      const html = await orderFragment(r.id);
      detail = parseOrder(html, r.id);
    } catch { /* ignore */ }

    if (detail && detail.leg) {
      const from = (detail.leg.from || '').toLowerCase();
      const to = (detail.leg.to || '').toLowerCase();
      if (from && to) railPairs.push({ from, to });
    }
  }

  // Города поездки из заголовка: "Сильченко, Балаково, Чистополь, ..."
  const parts = (trip.header || '').split(',').map((x) => x.trim());
  const cities = parts.slice(1, -1).filter(Boolean);

  if (cities.length < 2) {
    return { needed: false, reason: 'меньше двух городов', rail: railPairs };
  }

  // Проверяем, что между каждыми соседними городами есть Ж/Д
  const missing = [];
  for (let i = 0; i < cities.length - 1; i++) {
    const a = cities[i].toLowerCase();
    const b = cities[i + 1].toLowerCase();

    const covered = railPairs.some((p) =>
      (p.from.includes(a) && p.to.includes(b)) ||
      (p.from.includes(b) && p.to.includes(a))
    );
    if (!covered) missing.push({ from: cities[i], to: cities[i + 1] });
  }

  if (!missing.length) {
    return { needed: false, reason: 'все города покрыты Ж/Д', rail: railPairs };
  }

  return {
    needed: true,
    reason: 'нет Ж/Д между городами',
    missing,
    rail: railPairs,
  };
}


// ---------------------------------------------------------------
// PDF ОФФЛАЙН
// ---------------------------------------------------------------
function pdfDir(tripId) {
  const dir = path.join(app.getPath('userData'), 'pdf', String(tripId));
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

function safeFileName(name) {
  return String(name || 'file')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 120);
}

async function downloadPdf(url, tripId, fileName) {
  const dir = pdfDir(tripId);
  const target = path.join(dir, safeFileName(fileName) + '.pdf');

  // Уже скачано?
  if (fs.existsSync(target)) {
    return { ok: true, path: target, cached: true };
  }

  const res = await ses().fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(target, buf);

  return { ok: true, path: target, cached: false, size: buf.length };
}


ipcMain.handle('pdf:download', async (_e, url, tripId, fileName) => {
  try {
    const r = await downloadPdf(url, tripId, fileName);
    return r;
  } catch (e) {
    logLine('pdf: ошибка ' + e.message);
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('pdf:openLocal', async (_e, url, tripId, fileName) => {
  try {
    const r = await downloadPdf(url, tripId, fileName);
    if (r.ok) shell.openPath(r.path);
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('pdf:folder', (_e, tripId) => {
  const dir = pdfDir(tripId);
  shell.openPath(dir);
  return dir;
});

ipcMain.handle('pdf:list', (_e, tripId) => {
  const dir = pdfDir(tripId);
  try {
    return fs.readdirSync(dir).map((f) => ({
      name: f,
      path: path.join(dir, f),
      size: fs.statSync(path.join(dir, f)).size,
    }));
  } catch {
    return [];
  }
});


// ---------------------------------------------------------------
// УВЕДОМЛЕНИЯ О ПЕРЕСЧЁТАХ
// ---------------------------------------------------------------
const NOTIFY_SETTINGS_DEFAULT = { days: 3, enabled: true };

function notifySettingsPath() {
  return path.join(app.getPath('userData'), 'notify.json');
}

function loadNotifySettings() {
  try {
    const p = notifySettingsPath();
    if (fs.existsSync(p)) {
      const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
      return { ...NOTIFY_SETTINGS_DEFAULT, ...cfg };
    }
  } catch { /* ignore */ }
  return { ...NOTIFY_SETTINGS_DEFAULT };
}

function saveNotifySettings(cfg) {
  try {
    fs.writeFileSync(notifySettingsPath(), JSON.stringify(cfg, null, 2), 'utf8');
    return true;
  } catch (e) {
    logLine('notify: не удалось сохранить — ' + e.message);
    return false;
  }
}

// Пересчёты, до которых осталось <= N дней
function upcomingRechecks() {
  const cfg = loadNotifySettings();
  if (!cfg.enabled) return [];

  const plan = loadPlan();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const result = [];

  for (const p of plan) {
    if (!p.startDate) continue;

    const d = new Date(p.startDate);
    d.setHours(0, 0, 0, 0);

    const diffDays = Math.round((d - today) / 86400000);

    // От -1 (сегодня/вчера) до N дней вперёд
    if (diffDays < -1 || diffDays > cfg.days) continue;

    result.push({
      gm: p.gm,
      address: p.address,
      date: d.toISOString().slice(0, 10),
      daysLeft: diffDays,
      chk: p.chk,
      month: p.month,
    });
  }

  result.sort((a, b) => a.daysLeft - b.daysLeft);
  return result;
}

function notifyDue() {
  const items = upcomingRechecks();
  if (!items.length) return;

  const main = mainWin;
  if (!main || main.isDestroyed()) return;

  const lines = items.slice(0, 3).map((i) => {
    const when = i.daysLeft === 0
      ? 'сегодня'
      : i.daysLeft === 1
        ? 'завтра'
        : 'через ' + i.daysLeft + ' дн.';
    return '• ' + i.gm + ' — ' + when;
  });

  const more = items.length > 3 ? '\n…и ещё ' + (items.length - 3) : '';
  const body = lines.join('\n') + more;

  try {
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      const n = new Notification({
        title: 'Пересчёты: ' + items.length,
        body,
      });
      n.on('click', () => {
        if (mainWin) {
          mainWin.show();
          mainWin.focus();
          mainWin.webContents.send('notify:openPlan');
        }
      });
      n.show();
      logLine('notify: показано ' + items.length + ' событий');
    }
  } catch (e) {
    logLine('notify: ошибка — ' + e.message);
  }

  // И в окне
  main.webContents.send('notify:upcoming', items);
}


ipcMain.handle('notify:settings', () => loadNotifySettings());

ipcMain.handle('notify:saveSettings', (_e, cfg) => {
  const cur = loadNotifySettings();
  const next = { ...cur, ...cfg };
  saveNotifySettings(next);
  return next;
});

ipcMain.handle('notify:upcoming', () => upcomingRechecks());

ipcMain.handle('notify:test', () => {
  const main = mainWin;
  if (!main) return false;
  const { Notification } = require('electron');
  if (Notification.isSupported()) {
    new Notification({
      title: 'Nexus',
      body: 'Уведомления работают',
    }).show();
  }
  return true;
});

// ---------------------------------------------------------------
// IPC
// ---------------------------------------------------------------
ipcMain.handle('auth:status', () => isAuthorized());
ipcMain.handle('auth:login', () => loginWindow());

ipcMain.handle('trips:search', async (_e, page) => {
  let raw;
  try {
    raw = await searchTrips(page || 1, 30);
  } catch (e) {
    if (String(e.message).includes('SESSION_EXPIRED')) {
      logLine('trips:search: сессия истекла');
      throw new Error('SESSION_EXPIRED');
    }
    throw e;
  }


  // Диагностика: какие статусы реально пришли от API
  try {
    const stat = (raw.items || []).map((d) => ({
      id: d.stateId,
      name: d.stateName || (d.state && d.state.name) || d.statusName || '?',
    }));
    const uniq = {};
    for (const x of stat) uniq[String(x.id) + '/' + x.name] = 1;
    logLine('search: статусы в ответе — ' + Object.keys(uniq).join(' | '));
  } catch { /* ignore */ }
  // Отменённые не показываем — по id ИЛИ по названию статуса
  const items = (raw.items || [])
    .filter((dto) => !isCanceled(dto))
    .map((dto) => toTrip(dto));
  const data = {
    trips: items,
    total: raw.totalDocuments || items.length,
    totalPages: raw.totalPages || 1,
    page: page || 1,
    savedAt: new Date().toISOString(),
  };

  // копим кэш (объединяем по id)
  const cache = loadCache();
  const byId = new Map((cache.trips || []).map((t) => [t.id, t]));
  for (const t of items) byId.set(t.id, t);
  saveCache({ trips: Array.from(byId.values()), savedAt: data.savedAt });

  return data;
});

ipcMain.handle('trips:cache', () => {
  const c = loadCache();
  // Кэш тоже фильтруем: старые записи могли сохраниться до фильтра
  const trips = (c.trips || []).filter((t) => t.stateId !== 8 && t.stateId !== 11);
  return { trips, savedAt: c.savedAt };
});

ipcMain.handle('order:detail', async (_e, idReserve) => {
  const html = await orderFragment(idReserve);
  return parseOrder(html, idReserve);
});

ipcMain.handle('shell:open', (_e, url) => {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return false;
  shell.openExternal(url);
  return true;
});


ipcMain.handle('plan:path', () => loadPlanPath());

ipcMain.handle('plan:setPath', (_e, p) => {
  savePlanPath(p);
  const n = loadPlan().length;
  return { ok: true, rows: n, path: p };
});

ipcMain.handle('plan:reload', () => {
  planCache = null;
  return { rows: loadPlan().length, path: loadPlanPath() };
});

ipcMain.handle('plan:all', () => loadPlan().map((p) => ({
  gm: p.gm,
  address: p.address,
  startDate: p.startDate ? p.startDate.toISOString().slice(0, 10) : '',
  month: p.month,
  chk: p.chk,
})));

// Автобус: нужен ли билет между городами
ipcMain.handle('bus:needed', async (_e, tripId) => {
  const cache = loadCache();
  const trip = (cache.trips || []).find((t) => t.id === tripId);
  if (!trip) return { needed: false, reason: 'поездка не найдена' };

  return await checkBusNeeded(trip);
});


ipcMain.handle('debug:rawOrder', async (_e, idReserve) => {
  try {
    const html = await orderFragment(idReserve);
    return {
      ok: true,
      len: html.length,
      html: html.slice(0, 6000),
      text: htmlToText(html).slice(0, 3000),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------------------------------------------------------------
// ОКНО
// ---------------------------------------------------------------
function createWindow() {
  mainWin = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    autoHideMenuBar: true,
    title: 'Nexus',
    backgroundColor: '#1a1a1c',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

app.whenReady().then(() => {
  logLine('app ready, electron ' + process.versions.electron);
  createWindow();

  // Проверка плана: через 10 секунд после старта и потом раз в час
  setTimeout(() => {
    try { notifyDue(); } catch (e) { logLine('notify старт: ' + e.message); }
  }, 10000);

  setInterval(() => {
    try { notifyDue(); } catch (e) { logLine('notify интервал: ' + e.message); }
  }, 60 * 60 * 1000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
