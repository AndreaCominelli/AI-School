#!/usr/bin/env node
'use strict';

/**
 * Converte l'output JSON dei tool MCP (get_all_content_types,
 * get_content_types_uid, create_content_type) in un file .xlsx.
 *
 * Uso:
 *   node convert_to_xlsx.js --tool <nome_tool> --input <file.json> --output <file.xlsx>
 *
 * Stampa su stdout un JSON di riepilogo (percorso, fogli, righe, esempi)
 * pensato per essere letto da Claude e usato nel recap finale.
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- utilità

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exit(1);
}

function loadExcelJS() {
  const searchPaths = [__dirname, path.join(__dirname, '..'), process.cwd()];
  try {
    return require(require.resolve('exceljs', { paths: searchPaths }));
  } catch (_) {
    fail(
      'Modulo "exceljs" non trovato. Installalo con: npm install exceljs ' +
        '(nella cartella della skill o nella cartella di lavoro).'
    );
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPrimitive = (v) => v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v);

// ---------------------------------------------------------------- parsing

/** Gestisce sia il JSON "puro" sia il formato di risposta MCP { content: [{type:'text', text:'...'}] }. */
function unwrap(data) {
  if (typeof data === 'string') {
    try {
      return unwrap(JSON.parse(data));
    } catch (_) {
      return { text: data };
    }
  }
  if (isObj(data) && data.structuredContent !== undefined) return unwrap(data.structuredContent);
  if (isObj(data) && Array.isArray(data.content) && data.content.every((c) => isObj(c) && 'type' in c)) {
    const texts = data.content.filter((c) => c.type === 'text' && typeof c.text === 'string');
    if (texts.length === 1) return unwrap(texts[0].text);
    if (texts.length > 1) return texts.map((t) => unwrap(t.text));
  }
  return data;
}

const LIST_KEYS = ['data', 'results', 'contentTypes', 'content_types', 'items', 'types'];

function findList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!isObj(payload)) return null;
  for (const k of LIST_KEYS) if (Array.isArray(payload[k])) return payload[k];
  const arrays = Object.values(payload).filter(Array.isArray);
  if (arrays.length === 1) return arrays[0];
  // oggetto indicizzato per uid: { "api::x.x": {...}, ... }
  const values = Object.entries(payload);
  if (values.length > 0 && values.every(([, v]) => isObj(v))) {
    return values.map(([key, v]) => ({ uid: v.uid || key, ...v }));
  }
  return null;
}

function findSingle(payload) {
  if (isObj(payload)) {
    for (const k of ['data', 'contentType', 'content_type', 'result']) {
      if (isObj(payload[k])) return { ...payload, ...{ [k]: payload[k] } };
    }
  }
  return payload;
}

// ------------------------------------------------------------ appiattimento

function flatten(value, prefix = '', out = {}, depth = 0) {
  if (isPrimitive(value)) {
    out[prefix || 'value'] = value === undefined ? null : value;
  } else if (Array.isArray(value)) {
    out[prefix || 'value'] = value.every(isPrimitive) ? value.join(', ') : JSON.stringify(value);
  } else if (depth >= 3) {
    out[prefix] = JSON.stringify(value);
  } else {
    const entries = Object.entries(value);
    if (entries.length === 0 && prefix) out[prefix] = '';
    for (const [k, v] of entries) flatten(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  }
  return out;
}

function findAttributesHolder(item) {
  if (!isObj(item)) return null;
  const candidates = [item, item.schema, item.data, item.data && item.data.schema, item.contentType, item.contentType && item.contentType.schema];
  for (const h of candidates) {
    if (isObj(h) && h.attributes && typeof h.attributes === 'object') return h;
  }
  return null;
}

function attributesToRows(attrs) {
  if (Array.isArray(attrs)) {
    return attrs.map((a) => (isObj(a) ? flatten(a) : { name: String(a) }));
  }
  return Object.entries(attrs).map(([name, def]) => ({ name, ...(isObj(def) ? flatten(def) : { value: def }) }));
}

function attributeNames(attrs) {
  if (Array.isArray(attrs)) return attrs.map((a) => (isObj(a) ? a.name || a.field || a.key || '?' : String(a)));
  return Object.keys(attrs);
}

/** Copia l'elemento sostituendo `attributes` con un riepilogo (nomi + conteggio). */
function summarizeAttributes(item) {
  const clone = JSON.parse(JSON.stringify(item));
  const holder = findAttributesHolder(clone);
  if (holder) {
    const names = attributeNames(holder.attributes);
    holder.attributes_count = names.length;
    holder.attributes = names.join(', ');
  }
  return clone;
}

// ----------------------------------------------------------------- fogli

const FONT = { name: 'Arial', size: 10 };

function sanitizeSheetName(name, used) {
  let base = String(name).replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Foglio';
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${base.slice(0, 28)}_${n++}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function toCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.length > 32000 ? v.slice(0, 32000) + '…' : v;
  return v; // number | boolean
}

function addTableSheet(wb, used, name, rows) {
  const ws = wb.addWorksheet(sanitizeSheetName(name, used));
  const columns = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  if (columns.length === 0) columns.push('(vuoto)');

  ws.addRow(columns);
  for (const r of rows) ws.addRow(columns.map((c) => toCell(r[c])));

  ws.eachRow((row, i) => {
    row.eachCell((cell) => {
      cell.font = i === 1 ? { ...FONT, bold: true } : FONT;
      if (i === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7E6E6' } };
      cell.alignment = { vertical: 'top', wrapText: false };
    });
  });
  columns.forEach((c, idx) => {
    const longest = Math.max(String(c).length, ...rows.map((r) => String(toCell(r[c])).length));
    ws.getColumn(idx + 1).width = Math.min(60, Math.max(10, longest + 2));
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (rows.length > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return { name: ws.name, rows: rows.length, columns: columns.length };
}

function addKeyValueSheet(wb, used, name, flat) {
  const rows = Object.entries(flat).map(([Campo, Valore]) => ({ Campo, Valore }));
  const info = addTableSheet(wb, used, name, rows);
  const ws = wb.getWorksheet(info.name);
  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 70;
  ws.eachRow((row, i) => i > 1 && (row.getCell(2).alignment = { vertical: 'top', wrapText: true }));
  return info;
}

// --------------------------------------------------------- logica per tool

function identify(item) {
  if (!isObj(item)) return String(item);
  return item.uid || item.apiID || item.singularName || item.displayName || item.name || item.id || '?';
}

function buildWorkbook(ExcelJS, tool, payload) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'mcp-content-types-to-xlsx';
  wb.created = new Date();
  const used = new Set();
  const sheets = [];
  const recap = { tool };

  const asList = tool === 'get_all_content_types' || (!tool && findList(payload));
  if (asList) {
    const list = findList(payload);
    if (!list) fail('Per get_all_content_types mi aspettavo una lista di content type, ma non l\'ho trovata nel JSON.');
    const rows = list.map((it) => (isObj(it) ? flatten(summarizeAttributes(it)) : { value: it }));
    sheets.push(addTableSheet(wb, used, 'ContentTypes', rows));
    recap.count = list.length;
    recap.examples = list.slice(0, 10).map(identify);
  } else {
    const single = findSingle(payload);
    sheets.push(addKeyValueSheet(wb, used, tool === 'create_content_type' ? 'Risultato' : 'Dettaglio', flatten(summarizeAttributes(single))));
    const holder = findAttributesHolder(single);
    if (holder) {
      const rows = attributesToRows(holder.attributes);
      sheets.push(addTableSheet(wb, used, 'Attributi', rows));
      recap.attributes_count = rows.length;
      recap.attributes_examples = attributeNames(holder.attributes).slice(0, 10);
    }
    if (isObj(single)) {
      const nested = [single, single.data, single.contentType, single.content_type, single.result].find((o) => isObj(o) && o.uid);
      recap.identifier = nested ? nested.uid : identify(holder || single);
    }
    if (isObj(single)) {
      for (const k of ['success', 'status', 'message', 'error']) if (single[k] !== undefined && isPrimitive(single[k])) recap[k] = single[k];
    }
  }
  return { wb, sheets, recap };
}

// ------------------------------------------------------------------- main

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !args.output) {
    fail('Uso: node convert_to_xlsx.js --tool <get_all_content_types|get_content_types_uid|create_content_type> --input <file.json> --output <file.xlsx>');
  }
  const tool = typeof args.tool === 'string' ? args.tool : '';
  const known = ['get_all_content_types', 'get_content_types_uid', 'create_content_type', ''];
  if (!known.includes(tool)) fail(`Tool sconosciuto: "${tool}". Ammessi: ${known.filter(Boolean).join(', ')}`);

  let raw;
  try {
    raw = fs.readFileSync(args.input, 'utf8');
  } catch (e) {
    fail(`Impossibile leggere ${args.input}: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    fail(`Il file di input non è JSON valido: ${e.message}`);
  }

  const ExcelJS = loadExcelJS();
  const payload = unwrap(parsed);
  const { wb, sheets, recap } = buildWorkbook(ExcelJS, tool, payload);

  const out = path.resolve(args.output);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await wb.xlsx.writeFile(out);

  console.log(JSON.stringify({ ok: true, output: out, sheets, recap }, null, 2));
}

main().catch((e) => fail(e.message));