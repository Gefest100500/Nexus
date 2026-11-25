// lib/xlsx-lite.js — минимальный читатель XLSX без зависимостей
// Поддерживает только .xlsx (ZIP + XML), достаточно для плана пересчётов.
'use strict';

const fs = require('fs');
const zlib = require('zlib');

// ---------------------------------------------------------------
// ZIP: читаем central directory и распаковываем нужные файлы
// ---------------------------------------------------------------
function readZip(buf) {
  const files = {};

  // End of central directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 65558; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('не ZIP: EOCD не найден');

  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);

  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;

    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);

    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');

    // Local file header
    const lnameLen = buf.readUInt16LE(localOff + 26);
    const lextraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lnameLen + lextraLen;
    const data = buf.slice(dataStart, dataStart + compSize);

    try {
      files[name] = method === 0 ? data : zlib.inflateRawSync(data);
    } catch { /* пропускаем битые */ }

    off += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

// ---------------------------------------------------------------
// XML: простой разбор строк таблицы
// ---------------------------------------------------------------
function getSharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  const re = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const texts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
      .map((x) => x[1])
      .join('');
    out.push(decodeEntities(texts));
  }
  return out;
}

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

function colToIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Excel serial date -> JS Date
function serialToDate(v) {
  const num = Number(v);
  if (!isFinite(num) || num < 1) return null;
  // Excel: 1900-01-01 = 1, с поправкой на високосный 1900
  const ms = (num - 25569) * 86400 * 1000;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? null : d;
}

function readSheet(xml, shared) {
  const rows = [];
  if (!xml) return rows;

  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const row = [];
    const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = cm[1];
      const inner = cm[2];
      const ref = (/r="([^"]+)"/.exec(attrs) || [])[1] || '';
      const type = (/t="([^"]+)"/.exec(attrs) || [])[1] || '';
      const idx = colToIndex(ref);

      let value = '';
      if (type === 's') {
        const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
        value = v !== undefined ? (shared[Number(v)] || '') : '';
      } else if (type === 'inlineStr') {
        value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
          .map((x) => x[1]).join('');
      } else {
        const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
        value = v !== undefined ? decodeEntities(v) : '';
      }

      row[idx] = value;
    }
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------
// Публичный API
// ---------------------------------------------------------------
function readPlan(filePath) {
  const buf = fs.readFileSync(filePath);
  const files = readZip(buf);

  const sharedXml = files['xl/sharedStrings.xml']
    ? files['xl/sharedStrings.xml'].toString('utf8')
    : '';
  const shared = getSharedStrings(sharedXml);

  // Первый лист
  let sheetXml = '';
  for (const name of Object.keys(files)) {
    if (/^xl\/worksheets\/sheet1\.xml$/.test(name)) {
      sheetXml = files[name].toString('utf8');
      break;
    }
  }
  if (!sheetXml) {
    for (const name of Object.keys(files)) {
      if (/^xl\/worksheets\/.+\.xml$/.test(name)) {
        sheetXml = files[name].toString('utf8');
        break;
      }
    }
  }

  const rows = readSheet(sheetXml, shared);
  if (rows.length < 2) return [];

  // Заголовок
  const head = rows[0].map((x) => String(x || '').trim());

  const findCol = (...names) => {
    for (const n of names) {
      const i = head.findIndex((h) => h.toLowerCase().includes(n.toLowerCase()));
      if (i >= 0) return i;
    }
    return -1;
  };

  const iGm = findCol('Название ТО', 'Название');
  const iAddr = findCol('Адрес ГМ', 'Адрес');
  const iStart = findCol('Дата начала пересчета', 'Дата начала');
  const iEnd = findCol('Дата окончания');
  const iMonth = findCol('Месяц');
  const iChk1 = findCol('ЧК 1');
  const iChk2 = findCol('ЧК 2');
  const iChk3 = findCol('ЧК 3');

  const plan = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const gm = iGm >= 0 ? String(row[iGm] || '').trim() : '';
    if (!gm) continue;

    const startRaw = iStart >= 0 ? row[iStart] : '';
    const endRaw = iEnd >= 0 ? row[iEnd] : '';

    plan.push({
      gm,
      address: iAddr >= 0 ? String(row[iAddr] || '').trim() : '',
      startDate: serialToDate(startRaw),
      endDate: serialToDate(endRaw),
      month: iMonth >= 0 ? String(row[iMonth] || '').trim() : '',
      chk: [iChk1, iChk2, iChk3]
        .filter((i) => i >= 0)
        .map((i) => String(row[i] || '').trim())
        .filter(Boolean),
    });
  }
  return plan;
}

module.exports = { readPlan };
