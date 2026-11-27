import { distribute, groups, requests } from './schedule.js';
import { exportSchedule, readSlots, sourceSheet, templateSheet } from './excel.js';

const byId = id => document.getElementById(id);
const form = {
  requests: { input: byId('requests-file'), name: byId('requests-name') },
  template: { input: byId('template-file'), name: byId('template-name') }
};
const run = byId('run');
const demo = byId('demo');
const download = byId('download');
const notice = byId('notice');
let busy = false;
let current = null;
let previewSlots = [];

function describeError(error) {
  notice.textContent = error.message || 'Не удалось обработать Excel-файлы.';
  notice.hidden = false;
}

function sync() {
  run.disabled = busy || !form.requests.input.files.length || !form.template.input.files.length;
  demo.disabled = busy;
  download.disabled = busy || !current;
  for (const { input } of Object.values(form)) input.disabled = busy;
}

function appendRow(body, values) {
  const row = body.insertRow();
  for (const value of values) {
    const cell = row.insertCell();
    cell.textContent = value || '—';
    if (!value) cell.className = 'empty';
  }
}

function listItems(id, values) {
  byId(id).replaceChildren(...values.map(value => {
    const item = document.createElement('li');
    item.textContent = value;
    return item;
  }));
}

function render(slots, assigned = new Map(), meta = null) {
  for (const group of groups) {
    const body = byId(group + '-body');
    body.replaceChildren();
    const matches = slots.filter(slot => slot.kind === group);
    let filled = 0;
    for (const slot of matches) {
      const match = assigned.get(slot.id);
      if (match || slot.occupied) filled++;
      appendRow(body, [match?.person.name ?? slot.name, match?.person.group ?? slot.group, match?.work ?? slot.work, slot.label]);
    }
    if (!matches.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 4;
      cell.textContent = 'В этом блоке нет слотов.';
    }
    byId(group + '-count').textContent = matches.length ? filled + ' из ' + matches.length + ' занято' : '';
  }

  const summary = byId('summary');
  summary.textContent = meta
    ? (meta.demo ? 'Демонстрация · ' : '') + 'Распределено ' + assigned.size + ' из ' + meta.total
      + (meta.already ? ' · Уже в шаблоне ' + meta.already : '')
    : slots.length ? 'Предпросмотр шаблона примера' : 'Загрузите файлы или запустите пример.';
  const unassigned = meta?.unassigned || [];
  byId('unassigned').hidden = !unassigned.length;
  byId('unassigned-count').textContent = '(' + unassigned.length + ')';
  listItems('unassigned-list', unassigned.map(item => item.name + ' · ' + item.group + ' · ' + item.reason));
  const issues = meta?.issues || [];
  byId('issues').hidden = !issues.length;
  byId('issues-title').textContent = 'Строки для проверки (' + issues.length + ')';
  listItems('issues-list', issues.map(item => 'Строка ' + item.row + (item.name ? ' · ' + item.name : '') + ' · ' + item.reason));
}

function exampleFile(path) {
  return fetch(new URL(path, import.meta.url)).then(response => {
    if (!response.ok) throw new Error('Не удалось загрузить файлы примера. Обновите страницу.');
    return response.arrayBuffer();
  });
}

const exampleTemplate = exampleFile('./demo-template.xlsx');
exampleTemplate.then(async buffer => {
  previewSlots = readSlots(await templateSheet(buffer)).slots;
  if (!current && !busy) render(previewSlots);
}).catch(() => {
  if (!current && !busy) render([]);
});

async function calculate(useExample) {
  busy = true;
  current = null;
  notice.hidden = true;
  sync();
  byId('summary').textContent = 'Подбираем подходящие слоты…';
  try {
    const [source, template] = await Promise.all(useExample
      ? [exampleFile('./demo-requests.xlsx'), exampleTemplate]
      : [form.requests.input.files[0].arrayBuffer(), form.template.input.files[0].arrayBuffer()]);
    const [sourceData, sheet] = await Promise.all([sourceSheet(source), templateSheet(template)]);
    const { people, issues } = requests(sourceData);
    const { slots, booked } = readSlots(sheet);
    const remaining = people.filter(person => !booked.has(person.id));
    const { assigned, unassigned } = distribute(remaining, slots);
    current = { sheet, assigned, demo: useExample };
    render(slots, assigned, { total: remaining.length, already: people.length - remaining.length, unassigned, issues, demo: useExample });
  } catch (error) {
    render(previewSlots);
    describeError(error);
  } finally {
    busy = false;
    sync();
  }
}

for (const { input, name } of Object.values(form)) {
  input.addEventListener('change', () => {
    const file = input.files[0];
    name.hidden = !file;
    name.textContent = file?.name || '';
    current = null;
    notice.hidden = true;
    render(previewSlots);
    sync();
  });
}
run.addEventListener('click', () => calculate(false));
demo.addEventListener('click', () => calculate(true));
download.addEventListener('click', async () => {
  if (!current) return;
  busy = true;
  notice.hidden = true;
  sync();
  try {
    const { sheet, assigned } = current;
    const blob = await exportSchedule(sheet, assigned);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = current.demo ? 'Пример_расписания.xlsx' : 'Расписание_сдачи.xlsx';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    describeError(error);
  } finally {
    busy = false;
    sync();
  }
});

sync();
