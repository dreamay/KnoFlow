import {
  $,
  I,
  actions,
  cacheProjects,
  esc,
  fmtCN,
  forms,
  refresh,
  remember,
  routes,
  state,
  todayStr,
  weekdayCN,
} from '../core.js';
import { api, submitGuard } from '../api.js';
import { emptyHTML, openModal, toast } from '../components.js';
import { ensureAIConfigured } from '../ai.js';
import { focusCardHTML, startFocus, updateFocusUI } from '../focus.js';
import { ensureProjects, openTaskModal, taskRowHTML } from './tasks.js';

function updateNav(data, projects, tasks) {
  const set = (id, value) => {
    const element = $('#' + id);
    if (element) element.textContent = value || '';
  };
  set('todayCount', tasks.filter((task) => !task.done).length);
  set('taskCount', data.stats.todos_total - data.stats.todos_done);
  set('projectCount', projects.length);
  set('inboxCount', data.stats.quick_count);
  const nav = $('#projectNav');
  if (nav)
    nav.innerHTML = projects
      .slice(0, 3)
      .map(
        (project) =>
          `<a class="project-nav-item" href="#/project/${project.id}" style="--project-color:${esc(project.color)}"><i></i><span>${esc(project.name)}</span><span class="nav-count">${project.progress}%</span></a>`,
      )
      .join('');
}
function eventHTML(event) {
  return `<div class="timeline-row"><span class="timeline-time">${esc(event.start_time || '全天')}</span><div class="timeline-event ${esc(event.category)}" data-act="edit-event" data-id="${event.id}"><div class="timeline-title">${esc(event.title)}</div><div class="timeline-meta">${esc(event.end_time ? `至 ${event.end_time}` : '')} ${esc(event.location || '')}</div></div></div>`;
}
function projectHTML(project) {
  return `<article class="project-row" data-act="open-project" data-id="${project.id}"><div class="project-row-top"><span>${esc(project.name)}</span><span>${project.progress}%</span></div><div class="project-next">${esc(project.next_action || '明确下一步行动')}</div><div class="progress"><i style="width:${project.progress}%"></i></div><div class="project-meta"><span>${project.task_open} 项待办 · ${project.note_count} 篇笔记</span><span>${esc(project.target_date ? fmtCN(project.target_date) : '持续推进')}</span></div></article>`;
}
async function chooseFocus() {
  const data = await api('GET', '/todos?scope=all');
  const candidates = data.items.filter((task) => !task.done && task.focus_date !== todayStr());
  openModal({
    title: '选择今日焦点',
    width: 560,
    html: candidates.length
      ? `<div class="focus-list">${candidates.map((task) => `<div class="task-row"><div class="task-main" data-act="pick-focus" data-id="${task.id}"><div class="task-title">${esc(task.content)}</div><div class="task-meta">${esc(task.due_date || '未安排')}</div></div><button class="btn btn-sm" type="button" data-act="pick-focus" data-id="${task.id}">加入今日</button></div>`).join('')}</div>`
      : emptyHTML(I.check, '没有可选择的未完成任务'),
    foot: '<button class="btn" type="button" data-close>关闭</button>',
  });
}

export async function renderToday() {
  const [data, projectsData] = await Promise.all([api('GET', '/overview'), api('GET', '/projects')]);
  state.userName = data.user_name;
  cacheProjects(projectsData.items, true);
  const projects = projectsData.items.filter((project) => project.status === 'active');
  const tasks = data.todos;
  remember('todos', tasks);
  remember('events', data.events);
  remember('habits', data.habits);
  const focusTasks = tasks.filter((task) => task.focus_date === data.today && !task.done);
  updateNav(data, projects, tasks);
  const hour = new Date().getHours(),
    greet = hour < 11 ? '上午好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const open = tasks.filter((task) => !task.done).length;
  $('#view').innerHTML =
    `<div class="today-intro"><div><div class="today-eyebrow">${esc(greet)}，${esc(state.userName)} · ${fmtCN(data.today)} ${weekdayCN(data.today)}</div><h1>今天，先完成重要的事</h1><p>${open ? `还有 ${open} 项任务待完成，保持自己的节奏` : '今日清单已清空，可以规划下一步'}</p></div><div class="head-actions"><button class="btn ai-btn" type="button" data-act="ai-daily-plan">${I.sparkle}AI 今日规划</button><button class="btn" type="button" data-act="new-task">${I.plus}新建任务</button></div></div>
  <form class="quick-capture" data-form="capture"><input name="content" id="todayCaptureInput" maxlength="2000" placeholder="输入一句话：如「明天下午3点开评审会」或「周五前交方案」，点右侧 AI 自动入库" autocomplete="off"><button class="btn ai-btn" type="button" data-act="ai-quick-capture">${I.sparkle}AI 智能入库</button><button class="btn btn-primary" type="submit">存入收集箱</button></form>
  <div class="stats-grid"><div class="stat-card"><div class="stat-label">今日任务</div><div class="stat-value">${data.stats.todos_done}<small>/ ${data.stats.todos_total}</small></div><div class="stat-note">${open} 项待完成</div></div><div class="stat-card"><div class="stat-label">活跃项目</div><div class="stat-value">${projects.length}<small>个</small></div><div class="stat-note">关注下一步行动</div></div><div class="stat-card"><div class="stat-label">今日专注</div><div class="stat-value">${data.stats.focus_today_minutes}<small>分钟</small></div><div class="stat-note">${data.stats.focus_today_sessions} 次完整记录</div></div><div class="stat-card"><div class="stat-label">今日习惯</div><div class="stat-value">${data.habits.filter((habit) => habit.checked_today).length}<small>/ ${data.habits.length}</small></div><div class="stat-note">连续 ${data.stats.best_streak} 天</div></div></div>
  <div class="today-grid"><div class="stack"><section class="card"><div class="card-head"><div class="card-title">今日焦点 <span class="card-count">${focusTasks.length} / 3</span></div><a class="card-link" href="#/tasks">全部任务${I.arrow}</a></div><div class="focus-list">${focusTasks.length ? focusTasks.map((task, index) => taskRowHTML(task, { focus: true, focusNumber: index + 1 })).join('') : emptyHTML(I.flag, '选择一到三件今天最重要的事')}</div><div class="add-row"><button class="btn btn-sm" type="button" data-act="new-focus" ${focusTasks.length >= 3 ? 'disabled' : ''}>${I.plus}新建焦点</button><button class="card-link" type="button" data-act="choose-focus" ${focusTasks.length >= 3 ? 'disabled' : ''}>从任务选择${I.arrow}</button></div></section>
  <section class="card"><div class="card-head"><div class="card-title">正在推进 <span class="card-count">${projects.length}</span></div><a class="card-link" href="#/projects">全部项目${I.arrow}</a></div>${projects.length ? projects.slice(0, 4).map(projectHTML).join('') : emptyHTML(I.folder, '创建一个项目，把任务与文档放在一起', '<button class="btn btn-primary" type="button" data-act="new-project">新建项目</button>')}</section></div>
  <div class="stack"><section class="card"><div class="card-head"><div class="card-title">接下来</div><a class="card-link" href="#/calendar">日历${I.arrow}</a></div>${data.events.length ? data.events.map(eventHTML).join('') : emptyHTML(I.calendar, '今天还没有日程', '<button class="btn" type="button" data-act="new-event">添加日程</button>')}</section>${focusCardHTML()}<section class="card"><div class="card-head"><div class="card-title">今日习惯</div><a class="card-link" href="#/habits">管理${I.arrow}</a></div>${data.habits.length ? data.habits.map((habit) => `<div class="habit-inline"><button class="habit-check ${habit.checked_today ? 'on' : ''}" type="button" data-act="toggle-habit" data-id="${habit.id}" data-day="${data.today}">${I.check}</button><span>${esc(habit.name)}</span><small class="card-count">连续 ${habit.streak} 天</small></div>`).join('') : emptyHTML(I.target, '建立一个想坚持的小习惯')}</section></div></div>`;
  updateFocusUI();
}
const capturing = new WeakSet();
async function saveCapture(input, useAI = false) {
  if (!input || capturing.has(input)) return;
  const content = input.value.trim();
  if (!content) {
    toast('请先输入一句话内容', 'err');
    input.focus();
    return;
  }
  capturing.add(input);
  try {
    if (useAI && !(await ensureAIConfigured())) return;
    const result = await api('POST', useAI ? '/ai/quick-capture' : '/quick-notes', { content });
    toast(useAI ? result.summary || `已自动归类为${result.label}` : '已放入收集箱');
    // Repainting would discard a new draft typed while the previous request was in flight.
    if (input.isConnected === false || input.value.trim() !== content) return;
    input.value = '';
    await refresh();
  } finally {
    capturing.delete(input);
  }
}

forms.capture = (form) => saveCapture(form.elements.content);
Object.assign(actions, {
  'ai-quick-capture': (element) =>
    submitGuard(element, () => saveCapture($('#todayCaptureInput'), true)),
  'new-focus': () => openTaskModal(null, { due_date: todayStr(), focus_date: todayStr() }),
  'choose-focus': () => chooseFocus(),
  'pick-focus': async (element) => {
    await api('PUT', `/todos/${element.dataset.id}`, { focus_date: todayStr() });
    element.closest('.modal-backdrop')?.querySelector('[data-close]')?.click();
    toast('已加入今日焦点');
    await refresh();
  },
  'start-free-focus': () => startFocus(),
});
routes.today = renderToday;
