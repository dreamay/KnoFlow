export const $ = (selector, root) => (root || document).querySelector(selector);
export const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));
export const esc = (value) =>
  String(value == null ? '' : value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
export const pad2 = (number) => String(number).padStart(2, '0');
export const localISO = (date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
export const todayStr = () => localISO(new Date());
export const parseISO = (value) => {
  const [y, m, d] = String(value).split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const fmtCN = (value) => {
  const d = parseISO(value);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
export const weekdayCN = (value) => '周' + '日一二三四五六'[parseISO(value).getDay()];
export const diffDays = (from, to) => Math.round((parseISO(to) - parseISO(from)) / 86400000);
export const relTime = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const minutes = Math.floor((Date.now() - d) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (d.toDateString() === new Date().toDateString())
    return `今天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
export const optList = (map, selected) =>
  Object.entries(map)
    .map(
      ([key, label]) =>
        `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('');

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
export const I = {
  home: svg('<path d="M4 10.5 12 4l8 6.5V20H4z"/><path d="M9 20v-6h6v6"/>'),
  calendar: svg(
    '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
  ),
  check: svg('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12 2.3 2.3 4.8-5"/>'),
  folder: svg(
    '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2.4h7.2a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  ),
  folderOpen: svg(
    '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l1.9 2.2h7.5a1.8 1.8 0 0 1 1.8 1.8v1H5.2l-1.7 7V7.5z"/><path d="M3.5 17.5 5.6 10.5h15.2l-2 7a1.5 1.5 0 0 1-1.4 1H5a1.5 1.5 0 0 1-1.5-1z"/>',
  ),
  folderPlus: svg(
    '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2.4h7.2a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M12 11.5v5M9.5 14h5"/>',
  ),
  inbox: svg(
    '<path d="m4 13 2.6-7h10.8L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 13h4.8l1.1 2h4.2l1.1-2H20"/>',
  ),
  note: svg(
    '<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M14 3.5v5h5M9 13h6M9 16.5h4"/>',
  ),
  book: svg(
    '<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16.5H7A2.5 2.5 0 0 0 4.5 21z"/><path d="M4.5 18.5A2.5 2.5 0 0 1 7 16h12.5"/><path d="M9 7.5h6M9 11h4"/>',
  ),
  compass: svg('<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>'),
  target: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/>'),
  chart: svg('<path d="M4 20h16M7.5 20v-6M12 20V5M16.5 20v-9"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  x: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
  edit: svg(
    '<path d="m4 20 .9-4.2L16.6 4.1a2 2 0 0 1 2.8 2.8L7.7 18.6z"/><path d="m14.5 6.2 3.3 3.3"/>',
  ),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  chevL: svg('<path d="m14.5 6-6 6 6 6"/>'),
  chevR: svg('<path d="m9.5 6 6 6-6 6"/>'),
  chevD: svg('<path d="m6 9.5 6 6 6-6"/>'),
  copy: svg(
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  ),
  tag: svg('<path d="M4 12V5h7l9 9-7 7z"/><circle cx="8.5" cy="8.5" r="1"/>'),
  pin: svg('<path d="M7 4h10v16l-5-3-5 3z"/>'),
  timer: svg('<circle cx="12" cy="13.5" r="7.5"/><path d="M12 10v4l2.5 2M9.5 3h5M12 3v3"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  ),
  moon: svg('<path d="M20 15.5A8 8 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5z"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  download: svg('<path d="M12 4v11m-4-4 4 4 4-4M4 20h16"/>'),
  upload: svg('<path d="M12 16V5m-4 4 4-4 4 4M4 20h16"/>'),
  flag: svg('<path d="M5 21V4M5 5h12l-2 4 2 4H5"/>'),
  link: svg(
    '<path d="m10 14 4-4M8 16l-1 1a3.5 3.5 0 0 1-5-5l3-3a3.5 3.5 0 0 1 5 0M16 8l1-1a3.5 3.5 0 0 1 5 5l-3 3a3.5 3.5 0 0 1-5 0"/>',
  ),
  more: svg(
    '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  ),
  split: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M12 4.5v15"/>'),
  eye: svg(
    '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>',
  ),
  listTree: svg('<path d="M5 6h14M5 12h9M5 18h11"/>'),
  sidebar: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15"/>'),
  sync: svg('<path d="M20 11a8 8 0 0 0-14.5-4.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.5 4.5M20 20v-4.5h-4.5"/>'),
  sparkle: svg(
    '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  ),
};

export const PRI = { high: '高', medium: '中', low: '低' };
export const STATUS = { todo: '未开始', doing: '进行中', done: '已完成', blocked: '受阻' };
export const PROJECT_STATUS = { active: '进行中', paused: '已暂停', done: '已完成', archived: '已归档' };
export const GOAL_STATUS = { active: '进行中', paused: '已暂停', done: '已完成' };
export const EVENT_CATS = {
  work: '工作',
  meeting: '会议',
  personal: '个人',
  study: '学习',
  other: '其他',
};
export const state = {
  route: 'today',
  userName: 'Dreamsong',
  theme: 'light',
  todosScope: 'today',
  taskMode: 'list',
  taskFilters: { project_id: '', status: '' },
  calendar: { monthKey: todayStr().slice(0, 7), selected: todayStr(), mode: 'month' },
  inboxView: 'pending',
  inboxQuery: '',
  projectId: null,
  projectTab: 'overview',
  growthTab: 'goals',
  insightTab: 'week',
  weekKey: null,
  reviewWeek: null,
};
export const cache = {
  todos: new Map(),
  projects: new Map(),
  links: new Map(),
  habits: new Map(),
  goals: new Map(),
  events: new Map(),
  weekItems: new Map(),
  milestones: new Map(),
};
export function remember(kind, items) {
  const map = new Map();
  (items || []).forEach((item) => map.set(item.id, item));
  cache[kind] = map;
}
export function cacheProjects(items, complete = false) {
  cache.projects = new Map(items.map((item) => [item.id, item]));
  cache.projectsComplete = complete;
}
export const routes = {};
export const actions = {};
export const forms = {};
// Serialize renders so an older fetch cannot replace a later navigation.
// Merge pending refreshes, retaining any pending hash change.
let rendering = null;
let nextRender = null;
function scheduleRender(navigate) {
  nextRender = Boolean(nextRender || navigate);
  if (!rendering)
    rendering = Promise.resolve().then(async () => {
      try {
        while (nextRender !== null) {
          const change = nextRender;
          nextRender = null;
          try {
            if (change) await navigateToHash();
            else if (routes[state.route]) {
              await routes[state.route]();
              animateView();
            }
          } catch (error) {
            if (nextRender === null) throw error;
          }
        }
      } finally {
        rendering = null;
      }
    });
  return rendering;
}
export function go() {
  return scheduleRender(true);
}
export function refresh() {
  return scheduleRender(false);
}

let lastNotesHash = '#/notes';
async function navigateToHash() {
  const raw = (location.hash || '#/today').replace(/^#\/?/, '');
  const [path, queryString = ''] = raw.split('?');
  const [name, id] = path.split('/');
  const aliases = {
    overview: 'today',
    todos: 'tasks',
    sparks: 'inbox',
    kb: 'notes',
    knowledge: 'notes',
    goals: 'growth',
    habits: 'growth',
    week: 'insights',
    review: 'insights',
  };
  let route = name || 'today';
  if (name === 'project' && id) {
    state.projectId = Number(id);
    route = 'projects';
  }
  if (name === 'projects') state.projectId = null;
  if (aliases[name]) {
    route = aliases[name];
    if (name === 'habits') state.growthTab = 'habits';
    if (name === 'goals') state.growthTab = 'goals';
    if (name === 'review') state.insightTab = 'review';
    if (name === 'week') state.insightTab = 'week';
  }
  if (!routes[route]) route = 'today';
  if (state.route === 'notes' && actions['flush-note']) {
    try {
      await actions['flush-note']();
    } catch (error) {
      // A blocked hash change must not leave the URL pointing at an unopened page.
      if (nextRender !== true) history.replaceState(history.state, '', lastNotesHash);
      throw error;
    }
  }
  state.route = route;
  $$('.nav-item,.mobile-nav a').forEach((link) =>
    link.classList.toggle('active', link.dataset.route === route),
  );
  await routes[route](new URLSearchParams(queryString));
  if (route === 'notes') lastNotesHash = '#/' + raw;
  animateView();
  window.scrollTo(0, 0);
}
export function animateView() {
  const view = $('#view');
  if (!view) return;
  view.classList.remove('is-entering');
  requestAnimationFrame(() => {
    view.classList.add('is-entering');
    setTimeout(() => view.classList.remove('is-entering'), 520);
  });
}
export function hydrateIcons(root = document) {
  $$('[data-icon]', root).forEach((element) => {
    element.innerHTML = I[element.dataset.icon] || '';
  });
}
export function projectOptions(selected, includeEmpty = true) {
  return `${includeEmpty ? '<option value="">未关联项目</option>' : ''}${Array.from(
    cache.projects.values(),
  )
    .map(
      (p) =>
        `<option value="${p.id}" ${Number(selected) === p.id ? 'selected' : ''}>${esc(p.name)}</option>`,
    )
    .join('')}`;
}
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    return false;
  }
}

export function extractHeadings(source) {
  const lines = String(source || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const headings = [];
  let inCode = false;
  let idx = 0;
  for (const line of lines) {
    if (/^```/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = line.match(/^(#{1,4})\s+(.*)$/);
    if (m) {
      idx += 1;
      headings.push({ level: m[1].length, text: m[2].trim(), id: `kb-h-${idx}` });
    }
  }
  return headings;
}

export function renderMarkdown(source) {
  const inline = (text) => {
    let value = esc(text);
    value = value.replace(/`([^`]+)`/g, '<code>$1</code>');
    value = value.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
    value = value.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    value = value.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    value = value.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    return value;
  };
  const lines = String(source || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const out = [];
  let para = [];
  let headingIdx = 0;
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    }
  };
  const splitRow = (row) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flushPara();
      const lang = line.replace(/^```/, '').trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      out.push(
        `<pre>${lang ? `<span class="md-lang">${esc(lang)}</span>` : ''}<code>${esc(buf.join('\n'))}</code></pre>`,
      );
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      flushPara();
      out.push('<hr>');
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushPara();
      headingIdx += 1;
      const lvl = heading[1].length;
      out.push(`<h${lvl} id="kb-h-${headingIdx}">${inline(heading[2])}</h${lvl}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(inline(lines[i].replace(/^>\s?/, '')));
        i++;
      }
      i--;
      out.push(`<blockquote>${qLines.join('<br>')}</blockquote>`);
      continue;
    }
    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      flushPara();
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      i--;
      const thead = `<thead><tr>${headers.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_, ci) => `<td>${inline(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    // Unordered / Checklist
    if (/^\s*[-*+]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/, '');
        const check = body.match(/^\[([ xX])\]\s+(.*)$/);
        if (check) {
          const checked = check[1].toLowerCase() === 'x';
          items.push(
            `<li class="md-task ${checked ? 'done' : ''}"><span class="md-checkbox">${checked ? '✓' : ''}</span><span>${inline(check[2])}</span></li>`,
          );
        } else {
          items.push(`<li>${inline(body)}</li>`);
        }
        i++;
      }
      i--;
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`);
        i++;
      }
      i--;
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    para.push(line);
  }
  flushPara();
  return out.join('\n');
}
