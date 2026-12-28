import {
  $,
  $$,
  GOAL_STATUS,
  I,
  PRI,
  PROJECT_STATUS,
  STATUS,
  actions,
  esc,
  fmtCN,
  relTime,
} from './core.js';
import { api, guard } from './api.js';
import { openWeb } from './views/web.js';
import { openTaskModal } from './views/tasks.js';
import { openProjectModal } from './views/projects.js';
import { openEventModal } from './views/calendar.js';
import { openGoalModal } from './views/growth.js';

const palette = { items: [], groups: [], index: 0, timer: null, query: '', sequence: 0 };
export function openPalette() {
  if ($('#palette')) return;
  const wrap = document.createElement('div');
  wrap.className = 'palette-backdrop';
  wrap.id = 'palette';
  wrap.innerHTML = `<section class="palette" role="dialog" aria-modal="true" aria-label="全局搜索"><div class="palette-input-row">${I.search}<input class="palette-input" id="paletteInput" placeholder="搜索或输入快捷操作" autocomplete="off"><button type="button" class="btn btn-sm" id="paletteWeb">网页搜索</button><kbd>Esc</kbd></div><div class="palette-results" id="paletteResults"></div><div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span></div></section>`;
  $('#paletteRoot').appendChild(wrap);
  wrap.addEventListener('mousedown', (event) => {
    if (event.target === wrap) closePalette();
  });
  const input = $('#paletteInput');
  $('#paletteWeb').onclick = () => {
    const query = input.value.trim();
    closePalette();
    guard(() => openWeb(query));
  };
  input.addEventListener('input', () => {
    palette.query = input.value;
    clearTimeout(palette.timer);
    if (!input.value.trim()) {
      defaults();
      return;
    }
    palette.timer = setTimeout(() => search(input.value.trim()), 160);
  });
  input.addEventListener('keydown', onKey);
  defaults();
  setTimeout(() => input.focus(), 30);
}
export function closePalette() {
  clearTimeout(palette.timer);
  palette.sequence++;
  $('#palette')?.remove();
  palette.items = [];
  palette.groups = [];
  palette.index = 0;
  palette.query = '';
}
function setGroups(groups) {
  palette.items = [];
  palette.groups = [];
  groups.forEach((group) => {
    if (!group.items.length) return;
    const indexes = group.items.map((item) => {
      palette.items.push(item);
      return palette.items.length - 1;
    });
    palette.groups.push({ label: group.label, indexes });
  });
  palette.index = 0;
  paint();
}
function paint() {
  const box = $('#paletteResults');
  if (!box) return;
  if (!palette.items.length) {
    box.innerHTML = '<div class="palette-empty">没有找到匹配结果</div>';
    return;
  }
  box.innerHTML = palette.groups
    .map(
      (group) =>
        `<div class="palette-group">${esc(group.label)}</div>${group.indexes
          .map((index) => {
            const item = palette.items[index];
            return `<button class="palette-item ${index === palette.index ? 'selected' : ''}" data-index="${index}" type="button"><span class="palette-item-icon">${item.icon}</span><span class="palette-item-main"><div class="palette-item-title">${esc(item.title)}</div>${item.meta ? `<div class="palette-item-meta">${esc(item.meta)}</div>` : ''}</span><span class="palette-item-tag">${esc(item.tag || '')}</span></button>`;
          })
          .join('')}`,
    )
    .join('');
  $$('.palette-item', box).forEach((button) => {
    button.addEventListener('mouseenter', () => {
      palette.index = Number(button.dataset.index);
      select();
    });
    button.addEventListener('click', () => run(Number(button.dataset.index)));
  });
}
function select() {
  $$('.palette-item').forEach((button) =>
    button.classList.toggle('selected', Number(button.dataset.index) === palette.index),
  );
  $('.palette-item.selected')?.scrollIntoView({ block: 'nearest' });
}
function run(index) {
  const item = palette.items[index];
  if (!item) return;
  closePalette();
  guard(item.run);
}
function onKey(event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (palette.items.length) {
      palette.index =
        (palette.index + (event.key === 'ArrowDown' ? 1 : -1) + palette.items.length) %
        palette.items.length;
      select();
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    run(palette.index);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closePalette();
  }
}
function defaults() {
  const pages = [
    ['today', '今日工作台', I.home],
    ['calendar', '日程日历', I.calendar],
    ['tasks', '任务清单', I.check],
    ['projects', '全部项目', I.folder],
    ['inbox', '收集箱', I.inbox],
    ['notes', '知识库', I.book],
    ['web', '网页搜索', I.search],
    ['research', '网站研究', I.book],
    ['links', '资源导航', I.compass],
    ['growth', '目标与习惯', I.target],
    ['insights', '周报与回顾', I.chart],
  ];
  setGroups([
    {
      label: '快捷操作',
      items: [
        { icon: I.plus, title: '新建任务', tag: '操作', run: () => openTaskModal() },
        { icon: I.folder, title: '新建项目', tag: '操作', run: () => openProjectModal() },
        {
          icon: I.book,
          title: '新建知识库文档',
          tag: '操作',
          run: () => {
            location.hash = '#/notes';
            setTimeout(() => actions['new-note']?.(), 220);
          },
        },
        { icon: I.calendar, title: '新建日程', tag: '操作', run: () => openEventModal() },
        { icon: I.target, title: '新建目标', tag: '操作', run: () => openGoalModal() },
        {
          icon: I.inbox,
          title: '记录到收集箱',
          tag: '操作',
          run: () => {
            location.hash = '#/inbox';
            setTimeout(() => $('form[data-form="inbox-create"] textarea')?.focus(), 250);
          },
        },
      ],
    },
    {
      label: '前往',
      items: pages.map(([route, title, icon]) => ({
        icon,
        title,
        tag: '页面',
        run: () => {
          location.hash = '#/' + route;
        },
      })),
    },
  ]);
}
async function search(query) {
  const sequence = ++palette.sequence;
  let data;
  try {
    data = await api('GET', '/search?local=0&q=' + encodeURIComponent(query));
  } catch (error) {
    return;
  }
  if (sequence !== palette.sequence || palette.query.trim() !== query || !$('#palette')) return;
  const groups = [];
  const add = (label, items) => {
    if (items.length) groups.push({ label, items });
  };
  add(
    '项目',
    (data.projects || []).map((project) => ({
      icon: I.folder,
      title: project.name,
      meta: `${PROJECT_STATUS[project.status]} · ${project.progress}%`,
      tag: '项目',
      run: () => {
        location.hash = `#/project/${project.id}`;
      },
    })),
  );
  add(
    '任务',
    (data.todos || []).map((task) => ({
      icon: I.check,
      title: task.content,
      meta: `${STATUS[task.status]} · ${PRI[task.priority]}优先级`,
      tag: '任务',
      run: () => openTaskModal(task),
    })),
  );
  add(
    '知识库笔记',
    (data.articles || []).map((note) => ({
      icon: I.book,
      title: note.title,
      meta: relTime(note.updated_at),
      tag: '文档',
      run: () => {
        location.hash = `#/notes?id=${note.id}`;
      },
    })),
  );
  add(
    '日程',
    (data.events || []).map((event) => ({
      icon: I.calendar,
      title: event.title,
      meta: `${fmtCN(event.date)} ${event.start_time}`,
      tag: '日程',
      run: () => openEventModal(event),
    })),
  );
  add(
    '目标',
    (data.goals || []).map((goal) => ({
      icon: I.target,
      title: goal.title,
      meta: `${GOAL_STATUS[goal.status]} · ${goal.progress}%`,
      tag: '目标',
      run: () => openGoalModal(goal),
    })),
  );
  add(
    '收集箱',
    (data.sparks || []).map((note) => ({
      icon: I.inbox,
      title: note.content,
      meta: relTime(note.created_at),
      tag: '记录',
      run: () => {
        location.hash = '#/inbox';
      },
    })),
  );
  add(
    '资源',
    (data.links || []).map((link) => ({
      icon: I.link,
      title: link.name,
      meta: link.url,
      tag: '资源',
      run: () => {
        location.hash = '#/links';
      },
    })),
  );
  setGroups(groups);
  const box = $('#paletteResults');
  if (!box) return;
  const status = document.createElement('div');
  status.className = 'palette-empty';
  status.textContent = '正在搜索本机文件…';
  box.append(status);
  try {
    const local = await api('GET', '/kb/fs/search?compact=1&q=' + encodeURIComponent(query));
    if (sequence !== palette.sequence || palette.query.trim() !== query || !status.isConnected) return;
    const index = palette.index;
    add(
      '本机知识库文件',
      (local.items || []).map((f) => ({
        icon: I.folderOpen,
        title: f.name,
        meta: `${f.mount_name}${f.dir_rel ? '/' + f.dir_rel : ''}${f.snippet ? ' · ' + f.snippet : ''}`,
        tag: f.ext || '文件',
        run: () => {
          location.hash = `#/notes?mount_id=${f.mount_id}&rel=${encodeURIComponent(f.rel)}`;
        },
      })),
    );
    setGroups(groups);
    palette.index = index;
    select();
    if (local.truncated) {
      status.textContent = '部分目录仅搜索了前 2000 个文件';
      box.append(status);
    }
  } catch {
    status.textContent = '本机文件检索失败，请重新输入关键词';
  }
}
