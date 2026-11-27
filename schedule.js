export const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
export const key = (value) => clean(value).toLowerCase().replaceAll('ё', 'е').replace(/[‑–—−]/g, '-');
export const groups = ['homework', 'lab'];

const point = String.raw`(?:[01]?\d|2[0-3])[:.][0-5]\d|24[:.]00`;
const timePattern = new RegExp('(?<![\\d:.])(' + point + ')(?:\\s*(?:[-–—−]|до)\\s*(' + point + '))?(?![\\d:.])', 'gi');

function minutes(value) {
  const [hour, minute] = value.split(/[:.]/).map(Number);
  return hour * 60 + minute;
}

export function times(raw) {
  if (typeof raw === 'number' && raw >= 0 && raw < 1) {
    const start = Math.round(raw * 1440);
    return start < 1440 ? [{ start, end: null }] : [];
  }
  const value = clean(raw);
  if (/^(в любое время|любое время|любое|весь день)$/i.test(value)) return [{ start: 0, end: 1440 }];
  return Array.from(value.matchAll(timePattern), ([, start, end]) => ({
    start: minutes(start),
    end: end ? minutes(end) : null
  })).filter(({ start, end }) => start < 1440 && (end === null || start < end));
}

export function clock(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

export function timeLabel({start, end}) {
  return end === null ? clock(start) : clock(start) + ' – ' + clock(end);
}

export function category(raw) {
  const value = key(raw);
  const homework = /домашн|дз|д\/з|текуч|модул|(^|[\s(])тек[.\s)]|^тек$/.test(value);
  const lab = /лаб|(^|[\s(])л\/?р(?=$|[\s.\d№)])/.test(value)
    || /^[a-zа-я]{1,3}\s*-\s*\d+[а-яa-z]?$/i.test(value);
  if (homework && lab) return null;
  if (homework) return 'homework';
  return lab ? 'lab' : null;
}

export const isName = (value) => /фио|ф[.\s]+и[.\s]+о|фамил|студент/.test(key(value));
export const isGroup = (value) => /групп/.test(key(value));
export const isTime = (value) => /врем|слот|когда|интервал|доступност/.test(key(value));
export const isWork = (value) => /что.*сда|что.*буд|вид.*работ|тип.*работ|работа|^работы$|^тип$|^что$|^сдача$/.test(key(value)) || !!category(value);

export function requests(sheet) {
  const rows = sheet.rows;
  const heading = rows.slice(0, 30).map((row) => ({
    row, name: row.cells.findIndex(c => isName(c?.value)),
    group: row.cells.findIndex(c => isGroup(c?.value)),
    time: row.cells.findIndex(c => isTime(c?.value)),
    work: row.cells.findIndex(c => isWork(c?.value))
  })).find(({ name, group, time, work }) => new Set([name, group, time, work]).size === 4
    && name >= 0 && group >= 0 && time >= 0 && work >= 0);
  const cols = heading || { name: 0, group: 1, time: 2, work: 3 };
  const people = new Map();
  const issues = [];
  for (const row of rows) {
    if (heading && row.number <= heading.row.number) continue;
    const [name, group, time, work] = [cols.name, cols.group, cols.time, cols.work].map(i => row.cells[i]?.value ?? '');
    if (![name, group, time, work].some(v => clean(v))) continue;
    if (isName(name) && isGroup(group) && isTime(time)) continue;
    const entry = { name: clean(name), group: clean(group), work: clean(work), row: row.number };
    if (!entry.name || !entry.group) {
      issues.push({ ...entry, reason: 'Укажите ФИО и группу.' });
      continue;
    }
    const personId = key(name) + '\u001f' + key(group).replace(/\s/g, '');
    const item = people.get(personId) ?? { ...entry, id: personId, options: [] };
    people.set(personId, item);
    const kind = category(work);
    const availability = times(time);
    if (!kind || !availability.length) {
      issues.push({ ...entry, reason: kind ? 'Укажите время в формате 09:00 или 09:00–10:00.' : 'Укажите ДЗ, текучку, модуль или лабораторную.' });
      continue;
    }
    item.options.push({ kind, work: entry.work, availability });
  }
  if (!people.size && !issues.length) throw new Error('В списке заявок нет строк со студентами.');
  return { people: [...people.values()], issues };
}

function fits(availability, slot) {
  return availability.end === null ? availability.start === slot.start
    : availability.start <= slot.start && (slot.end === null ? slot.start < availability.end : slot.end <= availability.end);
}

function shuffle(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function distribute(people, slots, random = Math.random) {
  const candidates = new Map(people.map(person => [person.id, shuffle(slots.flatMap(slot => {
    if (slot.occupied) return [];
    const options = person.options.filter(option => option.kind === slot.kind
      && option.availability.some(window => fits(window, slot)));
    if (!options.length) return [];
    const option = options[Math.floor(random() * options.length)];
    return [{ slot, person, work: option.work }];
  }), random)]));
  const assigned = new Map();
  const placed = new Set();

  // Search alternating paths so an earlier draw can move to another eligible slot.
  for (const person of shuffle(people, random)) {
    const queue = [person.id];
    const previous = new Map([[person.id, null]]);
    const visited = new Set();
    let free = null;
    for (let i = 0; i < queue.length && !free; i++) {
      for (const edge of candidates.get(queue[i])) {
        if (visited.has(edge.slot.id)) continue;
        visited.add(edge.slot.id);
        const current = assigned.get(edge.slot.id);
        if (!current) {
          free = edge;
          break;
        }
        if (!previous.has(current.person.id)) {
          previous.set(current.person.id, edge);
          queue.push(current.person.id);
        }
      }
    }
    if (!free) continue;
    placed.add(person.id);
    for (let edge = free; edge; edge = previous.get(edge.person.id)) assigned.set(edge.slot.id, edge);
  }

  return {
    assigned,
    unassigned: people.filter(person => !placed.has(person.id)).map(person => ({
      ...person,
      reason: !person.options.length ? 'В заявке нужно исправить данные.'
        : candidates.get(person.id).length ? 'Подходящие слоты заняты.' : 'По указанному времени нет свободных подходящих слотов.'
    }))
  };
}
