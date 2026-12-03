export const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
export const key = (value) => clean(value).toLowerCase().replaceAll('ё', 'е').replace(/[‑–—−]/g, '-');
export const groups = ['homework', 'lab'];
export const groupId = value => key(value).replace(/\s/g, '');
export const studentId = (name, group) => key(name) + '\u001f' + groupId(group);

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
    const personId = studentId(name, group);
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

function connect(from, to, capacity) {
  const forward = { to, capacity };
  const reverse = { to: from, capacity: 0, reverse: forward };
  forward.reverse = reverse;
  from.push(forward);
  to.push(reverse);
  return forward;
}

function assignOne(start, end) {
  const queue = [start];
  const previous = new Map([[start, null]]);
  for (let index = 0; index < queue.length; index++) {
    for (const edge of queue[index]) {
      if (!edge.capacity || previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      if (edge.to === end) {
        for (let step = end; step !== start;) {
          const used = previous.get(step);
          used.capacity--;
          used.reverse.capacity++;
          step = used.reverse.to;
        }
        return true;
      }
      queue.push(edge.to);
    }
  }
  return false;
}

export function filterPrevious(people, slots) {
  const prior = new Set(slots.filter(slot => slot.name && slot.group)
    .map(slot => slot.kind + ':' + studentId(slot.name, slot.group)));
  return people.flatMap(person => {
    const options = person.options.filter(option => !prior.has(option.kind + ':' + person.id));
    return options.length || !person.options.length ? [{ ...person, options }] : [];
  });
}

const quotaKey = (kind, group) => kind + ':' + groupId(group);

function matchSlots(people, slots, candidates, quotas, restrictions, separateKinds) {
  const source = [];
  const sink = [];
  const groupNodes = new Map();
  const slotNodes = new Map();
  const choices = [];
  for (const slot of slots) {
    if (slot.occupied) continue;
    const node = [];
    slotNodes.set(slot.id, node);
    connect(node, sink, 1);
  }

  for (const person of people) {
    const personNodes = new Map();
    for (const match of candidates.get(person.id)) {
      const kind = match.slot.kind;
      if (restrictions.has(person.id) && restrictions.get(person.id) !== kind) continue;
      const bucket = separateKinds ? kind : 'all';
      if (!personNodes.has(bucket)) {
        const node = [];
        personNodes.set(bucket, node);
        const quota = quotaKey(kind, person.group);
        if (quotas.has(quota)) {
          if (!groupNodes.has(quota)) {
            const groupNode = [];
            groupNodes.set(quota, groupNode);
            connect(source, groupNode, quotas.get(quota));
          }
          connect(groupNodes.get(quota), node, 1);
        } else {
          connect(source, node, 1);
        }
      }
      choices.push({ match, edge: connect(personNodes.get(bucket), slotNodes.get(match.slot.id), 1) });
    }
  }

  while (assignOne(source, sink)) {
    // Each successful path assigns one more place.
  }
  return choices.filter(({ edge }) => edge.capacity === 0).map(({ match }) => match);
}

function bestUniqueMatches(people, slots, candidates, quotas) {
  const pending = [new Map()];
  const upperBound = people.filter(person => candidates.get(person.id).length).length;
  let best = new Map();

  while (pending.length && best.size < upperBound) {
    const restrictions = pending.pop();
    const matches = matchSlots(people, slots, candidates, quotas, restrictions, quotas.size > 0);
    if (matches.length <= best.size) continue;
    const unique = new Map();
    let conflict;
    for (const match of matches) {
      const old = unique.get(match.person.id);
      if (old) conflict ??= [old, match];
      else unique.set(match.person.id, match);
    }
    if (unique.size > best.size) best = unique;
    if (conflict && matches.length > best.size) {
      // A valid assignment uses at most one of the two categories for this student.
      // Solving each restriction preserves the maximum when both rules interact.
      for (const { person, slot } of [...conflict].reverse()) {
        pending.push(new Map(restrictions).set(person.id, slot.kind));
      }
    }
  }
  return best;
}

export function distribute(people, slots, random = Math.random, limits = {}) {
  const candidates = new Map(people.map(person => [person.id, shuffle(slots.flatMap(slot => {
    if (slot.occupied) return [];
    const options = person.options.filter(option => option.kind === slot.kind
      && option.availability.some(window => fits(window, slot)));
    if (!options.length) return [];
    const option = options[Math.floor(random() * options.length)];
    return [{ slot, person, work: option.work }];
  }), random)]));
  const quotas = new Map();
  for (const person of people) {
    for (const kind of groups) {
      if (Number.isFinite(limits[kind])) quotas.set(quotaKey(kind, person.group), limits[kind]);
    }
  }
  for (const slot of slots) {
    if (!slot.occupied || !slot.group) continue;
    const quota = quotaKey(slot.kind, slot.group);
    if (quotas.has(quota)) quotas.set(quota, Math.max(0, quotas.get(quota) - 1));
  }

  const placed = bestUniqueMatches(shuffle(people, random), slots, candidates, quotas);
  const assigned = new Map();
  const remainingQuota = new Map(quotas);
  for (const match of placed.values()) {
    assigned.set(match.slot.id, match);
    const quota = quotaKey(match.slot.kind, match.person.group);
    if (remainingQuota.has(quota)) remainingQuota.set(quota, remainingQuota.get(quota) - 1);
  }

  return {
    assigned,
    unassigned: people.filter(person => !placed.has(person.id)).map(person => {
      const options = candidates.get(person.id);
      let reason = 'Подходящие слоты заняты.';
      if (!person.options.length) reason = 'В заявке нужно исправить данные.';
      else if (!options.length) reason = 'По указанному времени нет свободных подходящих слотов.';
      else if (options.every(({ slot }) => remainingQuota.get(quotaKey(slot.kind, person.group)) === 0)) {
        reason = 'Достигнут лимит для группы по выбранному виду работ.';
      }
      return { ...person, reason };
    })
  };
}
