'use strict';

// ---------------------------------------------------------------
// СОСТОЯНИЕ
// ---------------------------------------------------------------
const state = {
  trips: [],
  selected: null,
  authorized: false,
  loading: false,
};

const $ = (id) => document.getElementById(id);

const el = {
  list: $('list'),
  details: $('details'),
  dot: $('dot'),
  authText: $('authText'),
  btnLogin: $('btnLogin'),
  btnSync: $('btnSync'),
};

// ---------------------------------------------------------------
// УТИЛИТЫ
// ---------------------------------------------------------------
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}

function money(v) {
  if (v == null || isNaN(v)) return '';
  const n = Number(v);
  return n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽';
}

function stateClass(t) {
  if (t.stateId === 9) return 'badge ok';
  if (t.stateId === 5) return 'badge warn';
  return 'badge';
}

function setAuth(ok) {
  state.authorized = ok;
  el.dot.classList.toggle('on', ok);
  el.authText.textContent = ok ? 'Вход выполнен' : 'Не авторизован';
  el.btnSync.disabled = !ok || state.loading;
  el.btnLogin.disabled = ok;
}

function showError(where, e) {
  const box = document.createElement('div');
  box.className = 'err';
  box.textContent = (e && e.message) || String(e);
  where.appendChild(box);
}

// ---------------------------------------------------------------
// СПИСОК
// ---------------------------------------------------------------
function renderList() {
  el.list.innerHTML = '';

  if (!state.trips.length) {
    el.list.innerHTML =
      '<div class="empty"><div class="big">Нет данных</div>' +
      '<div>Войдите в Corteos и нажмите «Загрузить»</div></div>';
    return;
  }

  for (const t of state.trips) {
    // Отменённые в левое меню не показываем
    if (t.stateId === 11) continue;

    const div = document.createElement('div');
    div.className = 'trip' + (state.selected === t.id ? ' active' : '');

    // Разбор заголовка: "Сильченко, Балаково, Чистополь, Йошкар-Ола, 06.12.26-13.12.26"
    const parts = (t.header || '').split(',').map((x) => x.trim());
    const datesPart = parts[parts.length - 1] || '';
    const cities = parts.slice(1, -1);
    const routeText = cities.length > 1
      ? cities.join(' → ')
      : (cities[0] || t.location || '');

    // Длительность
    const dur = tripDuration(t.dateStart, t.dateEnd);

    // Кто едет
    const who = parts[0] || '';

    div.innerHTML =
      '<div class="head">' +
        '<div class="title">' + esc(who || 'Заявка ' + t.id) + '</div>' +
        '<div class="sum">' + esc(money(t.total)) + '</div>' +
      '</div>' +
      (routeText ? '<div class="route">' + esc(routeText) + '</div>' : '') +

      '<div class="meta">' +
        '<span class="' + stateClass(t) + '">' + esc(t.stateName) + '</span>' +
        '<span>' + esc(t.dateStart) + ' — ' + esc(t.dateEnd) + '</span>' +
        (dur ? '<span>' + esc(dur) + '</span>' : '') +
        '<span>#' + t.id + '</span>' +
      '</div>';

    div.addEventListener('click', () => openTrip(t));
    el.list.appendChild(div);
  }
}

// Длительность поездки: «7 дней»
function tripDuration(startStr, endStr) {
  try {
    const parse = (s) => {
      const [d, m, y] = s.split('.');
      return new Date(Number(y), Number(m) - 1, Number(d));
    };
    const a = parse(startStr);
    const b = parse(endStr);
    const days = Math.round((b - a) / 86400000) + 1;
    if (!days || days < 1) return '';
    const word = days === 1 ? 'день' : (days < 5 ? 'дня' : 'дней');
    return days + ' ' + word;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------
// ДЕТАЛИ
// ---------------------------------------------------------------
async function openTrip(t) {
  state.selected = t.id;
  renderList();

  el.details.innerHTML =
    '<div class="empty"><div class="big">Загрузка…</div></div>';

  const parts = [];

  parts.push(
    '<h2>' + esc(t.header || ('Заявка ' + t.id)) + '</h2>' +
    '<div class="sub">' +
      esc(t.dateStart) + ' — ' + esc(t.dateEnd) +
      ' · ' + esc(t.stateName) +
      (t.location ? ' · ' + esc(t.location) : '') +
    '</div>'
  );

  // --- Состав ---
  const reserves = (t.reserves || []).filter((r) => r.type !== 17);
  if (reserves.length) {
    let rows = '';
    for (const r of reserves) {
      rows +=
        '<div class="row"><span class="k">' + esc(r.typeName || ('Тип ' + r.type)) +
        '</span><span class="v">' + esc(money(r.price)) + '</span></div>';
    }
    parts.push('<div class="card"><h3>Состав поездки</h3>' + rows + '</div>');
  }

  // --- Файлы ---
  if (t.files && t.files.length) {
    let rows = '';
    t.files.forEach((f, i) => {
      const fname = f.name || f.title || ('Файл ' + (i + 1));
      rows +=
        '<div class="row"><span class="k">' + esc(fname) +
        '</span><span class="v">' +
          '<button data-url="' + esc(f.url) + '" data-name="' + esc(fname) + '" ' +
          'class="fileBtn">Открыть PDF</button>' +
        '</span></div>';
    });
    parts.push(
      '<div class="card"><h3>Документы</h3>' + rows +
      '<div class="row" style="margin-top:10px">' +
        '<span class="k"></span>' +
        '<span class="v"><button id="btnPdfFolder">Папка с PDF</button></span>' +
      '</div></div>'
    );
  }

  el.details.innerHTML = parts.join('');

  const btnPdfFolder = document.getElementById('btnPdfFolder');
  if (btnPdfFolder) {
    btnPdfFolder.addEventListener('click', () => window.nexus.pdfFolder(t.id));
  }

  el.details.querySelectorAll('.fileBtn').forEach((b) => {
    b.addEventListener('click', async () => {
      const url = b.dataset.url;
      const name = b.dataset.name || 'документ';
      const old = b.textContent;
      b.textContent = 'Скачивание…';
      b.disabled = true;

      try {
        const r = await window.nexus.pdfOpenLocal(url, t.id, name);
        if (r && r.ok) {
          b.textContent = r.cached ? 'Открыть PDF' : 'Скачано ✓';
          setTimeout(() => { b.textContent = old; b.disabled = false; }, 1500);
        } else {
          b.textContent = 'Ошибка';
          b.disabled = false;
          b.title = (r && r.error) || 'не удалось';
        }
      } catch (e) {
        b.textContent = 'Ошибка';
        b.disabled = false;
        b.title = e.message;
      }
    });
  });

  // --- Автобус ---
  try {
    const bus = await window.nexus.busNeeded(t.id);
    if (bus && bus.needed) {
      const routes = (bus.missing || [])
        .map((m) => m.from + ' → ' + m.to)
        .join(', ');

      const busHtml =
        '<div class="card" id="busCard">' +
          '<h3>АВТОБУС</h3>' +
          '<div class="row"><span class="k">Нет Ж/Д между</span>' +
            '<span class="v">' + esc(routes) + '</span></div>' +
          '<div class="row" style="margin-top:8px"><span class="k"></span>' +
            '<span class="v"><button class="primary" id="btnBus">Найти автобусные билеты</button></span></div>' +
        '</div>';

      el.details.insertAdjacentHTML('beforeend', busHtml);

      const btn = document.getElementById('btnBus');
      if (btn) {
        btn.addEventListener('click', () => {
          // Открываем поиск автобусов в Яндекс.Расписаниях
          const from = (bus.missing && bus.missing[0] && bus.missing[0].from) || '';
          window.nexus.openExternal(
            'https://rasp.yandex.ru/search/bus/?fromName=' +
              encodeURIComponent(from) + '&toName=' +
              encodeURIComponent((bus.missing && bus.missing[0] && bus.missing[0].to) || '')
          );
        });
      }
    }
  } catch { /* ignore */ }

  // --- Детали каждого заказа ---
  const detailCard = document.createElement('div');
  detailCard.className = 'card';
  detailCard.innerHTML = '<h3>Детали</h3><div class="timeline"><div class="det">Загрузка…</div></div>';
  el.details.appendChild(detailCard);

  const tl = detailCard.querySelector('.timeline');
  tl.innerHTML = '';

  // Собираем разметку в массив и вставляем ОДИН раз.
  // Иначе браузер перерисовывает DOM при каждом += и галереи дублируются.
  const items = [];

  for (const r of reserves) {
    try {
      const d = await window.nexus.orderDetail(r.id);

      if (d.leg) {
        const l = d.leg;
        items.push(
          '<li><span class="at">' + esc(l.departRaw || '') + '</span>' +
          '<span class="tx"><b>' + esc(l.service || 'Рейс') + '</b> ' +
          esc(l.from || '') + ' → ' + esc(l.to || '') +
          '<div class="det">' +
            [l.wagon ? 'вагон ' + l.wagon : null,
             l.seat ? 'место ' + l.seat : null,
             l.duration, l.ticketNumber ? 'билет ' + l.ticketNumber : null]
              .filter(Boolean).join(' · ') +
          '</div></span></li>'
        );
      }

      if (d.lodging) {
        const h = d.lodging;
        const addr = h.address || '';
        const photos = h.photos || [];

        let galleryHtml = '';
        if (photos.length) {
          let slides = '';
          photos.forEach((p, idx) => {
            slides +=
              '<div class="ph-slide' + (idx === 0 ? ' active' : '') + '" ' +
                'style="background-image:url(\'' + encodeURI(p) + '\')"></div>';
          });

          let dots = '';
          photos.forEach((_, idx) => {
            dots += '<span class="ph-dot' + (idx === 0 ? ' active' : '') +
              '" data-idx="' + idx + '"></span>';
          });

          galleryHtml =
            '<div class="ph-gallery">' +
              '<div class="ph-slides">' + slides + '</div>' +
              (photos.length > 1
                ? '<button class="ph-prev">‹</button>' +
                  '<button class="ph-next">›</button>' +
                  '<div class="ph-dots">' + dots + '</div>'
                : '') +
            '</div>';
        }

        const mapHtml = addr
          ? '<div class="lodging-map"><iframe src="lodging_map.html?addr=' +
            encodeURIComponent(addr) + '" loading="lazy"></iframe></div>'
          : '';

        items.push(
          '<li><span class="at">' + esc(h.checkIn || '') + '</span>' +
          '<span class="tx"><b>' + esc(h.name) + '</b>' +
          '<div class="det">' +
            [h.address, h.room, h.phone,
             h.nights ? h.nights + ' ноч.' : null]
              .filter(Boolean).join(' · ') +
          '</div>' +
          galleryHtml +
          mapHtml +
          '</span></li>'
        );
      }
    } catch (e) {
      items.push(
        '<li><span class="at"></span><span class="tx det">' +
        esc('Заказ ' + r.id + ': ' + (e.message || e)) + '</span></li>'
      );
    }
  }

  // Одна вставка — без дублей
  tl.innerHTML = items.length
    ? items.join('')
    : '<div class="det">Данных по заказам нет</div>';



  // Галереи фото
  el.details.querySelectorAll('.ph-gallery').forEach((gal) => {
    const slides = gal.querySelectorAll('.ph-slide');
    const dots = gal.querySelectorAll('.ph-dot');
    let idx = 0;

    const show = (n) => {
      idx = (n + slides.length) % slides.length;
      slides.forEach((s, i) => s.classList.toggle('active', i === idx));
      dots.forEach((d, i) => d.classList.toggle('active', i === idx));
    };

    const prev = gal.querySelector('.ph-prev');
    const next = gal.querySelector('.ph-next');
    if (prev) prev.addEventListener('click', () => show(idx - 1));
    if (next) next.addEventListener('click', () => show(idx + 1));
    dots.forEach((d, i) => d.addEventListener('click', () => show(i)));
  });
}

// ---------------------------------------------------------------
// ДЕЙСТВИЯ
// ---------------------------------------------------------------
async function checkAuth() {
  try {
    const ok = await window.nexus.authStatus();
    setAuth(ok);
  } catch {
    setAuth(false);
  }
}

async function doLogin() {
  el.btnLogin.disabled = true;
  try {
    const ok = await window.nexus.authLogin();
    setAuth(ok);
    if (ok) await loadFromCache();
  } catch (e) {
    alert('Ошибка входа: ' + (e.message || e));
  } finally {
    el.btnLogin.disabled = state.authorized;
  }
}

async function loadFromCache() {
  try {
    const c = await window.nexus.loadCache();
    if (c && c.trips && c.trips.length) {
      // Отменённые (8 и 11) не показываем
      state.trips = c.trips.filter((t) => t.stateId !== 8 && t.stateId !== 11);
      renderList();
    }
  } catch { /* ignore */ }
}

async function doSync() {
  state.loading = true;
  el.btnSync.disabled = true;
  el.btnSync.textContent = 'Загрузка…';

  try {
    const data = await window.nexus.searchTrips(1);
    state.trips = data.trips || [];
    renderList();
  } catch (e) {
    const msg = String(e && e.message || e);

    // Сессия истекла — предлагаем войти заново
    if (msg.includes('SESSION_EXPIRED')) {
      setAuth(false);
      el.list.innerHTML =
        '<div class="empty">' +
        '<div class="big">Сессия истекла</div>' +
        '<div>Нажмите «Войти в Corteos» и повторите</div>' +
        '</div>';
      return;
    }

    el.list.innerHTML = '';
    showError(el.list, e);
  } finally {
    state.loading = false;
    el.btnSync.textContent = 'Загрузить';
    el.btnSync.disabled = !state.authorized;
  }
}

// ---------------------------------------------------------------
// СТАРТ
// ---------------------------------------------------------------
// Отладочный доступ из DevTools
window.__nexus = {
  state,
  openTrip,
  openFirst: () => state.trips.length && openTrip(state.trips[0]),
  openById: (id) => {
    const t = state.trips.find((x) => x.id === id);
    if (t) openTrip(t);
  },
};

el.btnLogin.addEventListener('click', doLogin);
el.btnSync.addEventListener('click', doSync);

(async function init() {
  await checkAuth();
  await loadFromCache();
})();

// ===============================================================
// ГРАФИК ПЕРЕСЧЁТОВ
// ===============================================================
const planEl = {
  overlay: document.getElementById('planOverlay'),
  list: document.getElementById('planList'),
  search: document.getElementById('planSearch'),
  month: document.getElementById('planMonth'),
  onlyMine: document.getElementById('planOnlyMine'),
  notify: document.getElementById('planNotify'),
  days: document.getElementById('planDays'),
  count: document.getElementById('planCount'),
  btn: document.getElementById('btnPlan'),
  btnClose: document.getElementById('btnPlanClose'),
  btnTest: document.getElementById('btnPlanTest'),
};

const planState = {
  items: [],
  months: [],
};

const MONTH_NAMES = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

function monthLabel(iso) {
  if (!iso) return 'Без даты';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Без даты';
  return d.getFullYear() + ' · ' + MONTH_NAMES[d.getMonth()];
}

function prettyDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return dd + '.' + mm + '.' + d.getFullYear();
}

function daysLeftText(n) {
  if (n === 0) return 'сегодня';
  if (n === 1) return 'завтра';
  if (n === -1) return 'вчера';
  if (n > 1) return 'через ' + n + ' дн.';
  return Math.abs(n) + ' дн. назад';
}

async function openPlan() {
  if (window.__logClick) window.__logClick('openPlan ВЫЗВАН');
  if (!planEl.overlay) {
    alert('Ошибка: окно графика не найдено в DOM');
    return;
  }
  planEl.overlay.classList.add('show');
  planEl.list.innerHTML = '<div class="empty"><div class="big">Загрузка…</div></div>';

  try {
    const cfg = await window.nexus.notifySettings();
    planEl.notify.checked = cfg.enabled !== false;
    planEl.days.value = cfg.days || 3;

    const all = await window.nexus.planAll();
    planState.items = (all || []).filter((p) => p.startDate);

    // Месяцы для фильтра
    const months = [...new Set(planState.items.map((p) => monthLabel(p.startDate)))];
    months.sort((a, b) => {
      // Сортировка по дате, «Без даты» в конец
      if (a === 'Без даты') return 1;
      if (b === 'Без даты') return -1;
      const [ay, am] = [Number(a.slice(0, 4)), MONTH_NAMES.indexOf(a.slice(7))];
      const [by, bm] = [Number(b.slice(0, 4)), MONTH_NAMES.indexOf(b.slice(7))];
      return ay - by || am - bm;
    });

    planEl.month.innerHTML = '<option value="">Все месяцы</option>';
    months.forEach((m) => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      planEl.month.appendChild(o);
    });

    renderPlan();
  } catch (e) {
    planEl.list.innerHTML = '';
    const err = document.createElement('div');
    err.className = 'err';
    err.textContent = (e && e.message) || String(e);
    planEl.list.appendChild(err);
  }
}

function renderPlan() {
  const q = (planEl.search.value || '').trim().toLowerCase();
  const monthFilter = planEl.month.value;
  const onlyMine = planEl.onlyMine.checked;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let items = planState.items.slice();

  // Только мои (Сильченко)
  if (onlyMine) {
    items = items.filter((p) =>
      (p.chk || []).some((c) => c.toLowerCase().includes('сильченко'))
    );
  }

  if (monthFilter) {
    items = items.filter((p) => monthLabel(p.startDate) === monthFilter);
  }

  if (q) {
    items = items.filter((p) =>
      (p.gm || '').toLowerCase().includes(q) ||
      (p.address || '').toLowerCase().includes(q)
    );
  }

  // Сортировка по дате
  items.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));

  planEl.count.textContent = items.length + ' пересчётов';

  if (!items.length) {
    planEl.list.innerHTML =
      '<div class="empty"><div class="big">Ничего не найдено</div></div>';
    return;
  }

  // Группировка по месяцу
  const groups = new Map();
  for (const it of items) {
    const key = monthLabel(it.startDate);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }

  let html = '';

  for (const [month, list] of groups) {
    html += '<div class="plan-month">' + esc(month) + '</div>';

    for (const p of list) {
      const d = new Date(p.startDate);
      d.setHours(0, 0, 0, 0);
      const left = Math.round((d - today) / 86400000);

      let cls = '';
      let leftCls = 'far';
      if (left === 0) { cls = 'today'; leftCls = 'today'; }
      else if (left > 0 && left <= 7) { cls = 'soon'; leftCls = 'soon'; }

      html +=
        '<div class="plan-row ' + cls + '">' +
          '<div class="plan-date">' + esc(prettyDate(p.startDate)) + '</div>' +
          '<div class="plan-main">' +
            '<div class="plan-gm">' + esc(p.gm) + '</div>' +
            (p.address ? '<div class="plan-addr">' + esc(p.address) + '</div>' : '') +
            '<div class="plan-chk">ЧК: ' + esc((p.chk || []).join(', ') || '—') + '</div>' +
          '</div>' +
          '<div class="plan-left ' + leftCls + '">' + esc(daysLeftText(left)) + '</div>' +
        '</div>';
    }
  }

  planEl.list.innerHTML = html;
}

// Сохранение настроек уведомлений
async function saveNotifySettings() {
  await window.nexus.notifySaveSettings({
    enabled: planEl.notify.checked,
    days: Number(planEl.days.value) || 3,
  });
}

// Инициализация
if (planEl.btn) {
  planEl.btn.addEventListener('click', function () {
    if (window.__logClick) window.__logClick('КЛИК по кнопке График');
    openPlan();
  });
  planEl.btnClose.addEventListener('click', () => planEl.overlay.classList.remove('show'));
  planEl.overlay.addEventListener('click', (e) => {
    if (e.target === planEl.overlay) planEl.overlay.classList.remove('show');
  });

  planEl.search.addEventListener('input', renderPlan);
  planEl.month.addEventListener('change', renderPlan);
  planEl.onlyMine.addEventListener('change', renderPlan);

  planEl.notify.addEventListener('change', saveNotifySettings);
  planEl.days.addEventListener('change', saveNotifySettings);

  planEl.btnTest.addEventListener('click', async () => {
    planEl.btnTest.textContent = 'Проверяю…';
    try {
      await window.nexus.notifyTest();
      planEl.btnTest.textContent = 'Отправлено ✓';
    } catch {
      planEl.btnTest.textContent = 'Ошибка';
    }
    setTimeout(() => { planEl.btnTest.textContent = 'Проверить уведомление'; }, 1800);
  });

  // Из main пришло напоминание — обновим список, если окно открыто
  if (window.nexus.onUpcoming) {
    window.nexus.onUpcoming(() => {
      if (planEl.overlay.classList.contains('show')) renderPlan();
    });
  }

  if (window.nexus.onOpenPlan) {
    window.nexus.onOpenPlan(() => openPlan());
  }
}

