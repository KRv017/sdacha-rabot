import { category, clean, isGroup, isName, isTime, key, times, timeLabel } from './schedule.js';

const localChildren = (node, name) => Array.from(node.children).filter(child => child.localName === name);
const child = (node, name) => localChildren(node, name)[0];
const all = (doc, name) => [...doc.getElementsByTagNameNS('*', name)];
const readXML = async (zip, path) => {
  const file = zip.file(path);
  if (!file) throw new Error('В книге Excel не найден обязательный раздел.');
  const xml = new DOMParser().parseFromString(await file.async('string'), 'application/xml');
  if (all(xml, 'parsererror').length) throw new Error('Не удалось прочитать структуру книги Excel.');
  return xml;
};

function address(index) {
  let result = '';
  for (let position = index + 1; position > 0; position = Math.floor((position - 1) / 26)) {
    result = String.fromCharCode(65 + (position - 1) % 26) + result;
  }
  return result;
}

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0];
  if (!letters) return -1;
  return [...letters].reduce((position, letter) => position * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function richText(node) {
  if (!node) return '';
  return [...node.children].map(item => item.localName === 'r' ? child(item, 't') : item)
    .filter(item => item?.localName === 't').map(item => item.textContent).join('');
}

async function openBook(buffer) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('Не удалось открыть файл. Сохраните его в формате Excel .xlsx.');
  }
  const book = await readXML(zip, 'xl/workbook.xml');
  const rels = await readXML(zip, 'xl/_rels/workbook.xml.rels');
  const relationships = new Map(all(rels, 'Relationship').map(el => [el.getAttribute('Id'), el]));
  const pathOf = rel => {
    if (!rel || rel.getAttribute('TargetMode') === 'External') return '';
    return new URL(rel.getAttribute('Target'), 'https://excel.local/xl/workbook.xml').pathname.slice(1);
  };
  const sharedRel = [...relationships.values()].find(el => el.getAttribute('Type')?.endsWith('/sharedStrings'));
  const sharedPath = pathOf(sharedRel);
  const shared = sharedPath ? all(await readXML(zip, sharedPath), 'si').map(richText) : [];
  const sheets = all(book, 'sheet').flatMap(el => {
    const id = [...el.attributes].find(attr => attr.localName === 'id')?.value;
    const rel = relationships.get(id);
    if (!rel?.getAttribute('Type')?.endsWith('/worksheet')) return [];
    return [{ name: el.getAttribute('name'), path: pathOf(rel), hidden: /hidden/i.test(el.getAttribute('state') || '') }];
  });
  if (!sheets.length) throw new Error('В книге Excel нет листов с таблицами.');
  return { zip, sheets, shared };
}

async function loadSheet(book, meta) {
  const xml = await readXML(book.zip, meta.path);
  const rows = all(xml, 'sheetData').flatMap(data => localChildren(data, 'row')).map((node, index) => {
    const cells = [];
    let next = 0;
    for (const el of localChildren(node, 'c')) {
      const index = colIndex(el.getAttribute('r') || '') >= 0 ? colIndex(el.getAttribute('r')) : next;
      next = index + 1;
      const raw = child(el, 'v')?.textContent ?? '';
      const type = el.getAttribute('t') ?? 'n';
      let value = raw;
      if (type === 'inlineStr') value = richText(child(el, 'is'));
      else if (type === 's') value = book.shared[Number(raw)] ?? '';
      else if (raw !== '' && type === 'n' && Number.isFinite(Number(raw))) value = Number(raw);
      cells[index] = { value, el, formula: !!child(el, 'f') };
    }
    return { number: Number(node.getAttribute('r') || index + 1), node, cells };
  });
  return { ...meta, xml, rows, zip: book.zip };
}

export async function sourceSheet(buffer) {
  const book = await openBook(buffer);
  const visible = book.sheets.filter(sheet => !sheet.hidden);
  const sheets = visible.length ? visible : book.sheets;
  let first;
  for (const meta of sheets) {
    const sheet = await loadSheet(book, meta);
    first ??= sheet;
    if (sheet.rows.some(({ cells }) => cells.some(c => isName(c?.value)) && cells.some(c => isTime(c?.value))
      && cells.some(c => isGroup(c?.value)))) return sheet;
  }
  return first;
}

const homeworkHeader = (v) => /дз|д\/з|домашн|текуч|модул/.test(key(v));
const labHeader = (v) => /лаб|^л\/?р$/.test(key(v));

function block(row, workHeader) {
  const work = row.cells.findIndex(c => workHeader(c?.value));
  if (work < 0) return null;
  const before = row.cells.slice(0, work);
  const name = before.findLastIndex(c => isName(c?.value));
  const group = before.findLastIndex(c => isGroup(c?.value));
  const time = row.cells.findIndex((c, i) => i > work && isTime(c?.value));
  return name >= 0 && group > name && time > work ? { name, group, work, time } : null;
}

function detect(rows) {
  for (const row of rows.slice(0, 40)) {
    const homework = block(row, homeworkHeader);
    const lab = block(row, labHeader);
    if (homework && lab && lab.name > homework.time) return { header: row.number, homework, lab };
  }
  return null;
}

const defaultMap = {
  header: 1,
  homework: { name: 0, group: 1, work: 2, time: 3 },
  lab: { name: 5, group: 6, work: 7, time: 8 }
};

export async function templateSheet(buffer) {
  const book = await openBook(buffer);
  const visible = book.sheets.filter(sheet => !sheet.hidden);
  let first;
  for (const meta of (visible.length ? visible : book.sheets)) {
    const sheet = await loadSheet(book, meta);
    first ??= sheet;
    const config = detect(sheet.rows);
    if (config) return { ...sheet, config };
  }
  return { ...first, config: defaultMap };
}

export function readSlots(sheet) {
  const slots = [];
  const booked = new Set();
  for (const row of sheet.rows) {
    if (row.number <= sheet.config.header) continue;
    for (const kind of ['homework', 'lab']) {
      const columns = sheet.config[kind];
      const time = times(row.cells[columns.time]?.value);
      if (time.length !== 1) continue;
      const fields = [columns.name, columns.group, columns.work];
      if (fields.some(col => col === columns.time)) throw new Error('В шаблоне пересекаются столбцы с данными и временем.');
      const [name, group, work] = fields.map(col => clean(row.cells[col]?.value));
      if (name && group) booked.add(key(name) + '\u001f' + key(group).replace(/\s/g, ''));
      const occupied = fields.some(col => clean(row.cells[col]?.value) !== '' || row.cells[col]?.formula);
      slots.push({
        ...time[0], id: kind + ':' + row.number, kind, row, columns, occupied, name, group, work,
        label: timeLabel(time[0])
      });
    }
  }
  if (!slots.length) throw new Error('В шаблоне не найдено время. Проверьте столбцы D и I или используйте шаблон примера.');
  return { slots, booked };
}

function writeText(xml, row, column, value) {
  const rowElement = row.node;
  const namespace = rowElement.namespaceURI;
  const make = name => xml.createElementNS(namespace, rowElement.prefix ? rowElement.prefix + ':' + name : name);
  let cell = row.cells[column]?.el ?? localChildren(rowElement, 'c').find(item => item.getAttribute('r') === address(column) + row.number);
  if (!cell) {
    cell = make('c');
    cell.setAttribute('r', address(column) + row.number);
    const after = [...rowElement.children].find(item => item.localName !== 'c'
      || colIndex(item.getAttribute('r') || '') > column);
    rowElement.insertBefore(cell, after ?? null);
  }
  for (const item of [...cell.children]) {
    if (['f', 'v', 'is'].includes(item.localName)) item.remove();
  }
  cell.setAttribute('t', 'inlineStr');
  const text = make('t');
  text.textContent = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  const inline = make('is');
  inline.append(text);
  cell.prepend(inline);
}

export async function exportSchedule(sheet, assigned) {
  for (const { slot, person, work } of assigned.values()) {
    writeText(sheet.xml, slot.row, slot.columns.name, person.name);
    writeText(sheet.xml, slot.row, slot.columns.group, person.group);
    writeText(sheet.xml, slot.row, slot.columns.work, work);
  }
  sheet.zip.file(sheet.path, new XMLSerializer().serializeToString(sheet.xml));
  return sheet.zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
