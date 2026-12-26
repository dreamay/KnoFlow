import {
  $,
  I,
  PRI,
  STATUS,
  actions,
  cache,
  cacheProjects,
  diffDays,
  esc,
  fmtCN,
  forms,
  optList,
  projectOptions,
  refresh,
  remember,
  routes,
  state,
  todayStr,
  weekdayCN,
} from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { aiQuickFillHTML, bindAIQuickFill } from '../ai.js';
import { startFocus } from '../focus.js';

export async function ensureProjects() {
  if (!cache.projectsComplete) cacheProjects((await api('GET', '/projects')).items, true);
  return cache.projects;
}

export function taskDueHTML(task) {
  if (!task.due_date) return '未安排';
  if (task.done) return fmtCN(task.due_date);
  const today = todayStr();
  if (task.due_date < today) return `逾期 ${diffDays(task.due_date, today)} 天`;
  if (task.due_date === today) return '今天';
  return `${fmtCN(task.due_date)} ${weekdayCN(task.due_date)}`;
}
export function taskRowHTML(task, options = {}) {
  const project = cache.projects.get(task.project_id);
  return `<div class="task-row ${task.done ? 'is-done' : ''}" data-id="${task.id}">${options.focusNumber ? `<span class="focus-number">${String(options.focusNumber).padStart(2, '0')}</span>` : ''}<button class="task-check" type="button" data-act="toggle-task" data-id="${task.id}" data-done="${task.done}" aria-label="${task.done ? '标记未完成' : '完成任务'}">${I.check}</button><div class="task-main" data-act="edit-task" data-id="${task.id}"><div class="task-title">${esc(task.content)}</div><div class="task-meta"><span class="priority ${esc(task.priority)}">${PRI[task.priority] || '中'}优先级</span><span>${esc(taskDueHTML(task))}</span>${project ? `<span>${esc(project.name)}</span>` : ''}${task.estimate_minutes ? `<span>${task.estimate_minutes} 分钟</span>` : ''}</div></div><div class="task-actions">${options.focus ? `<button class="icon-btn" type="button" data-act="start-task-focus" data-id="${task.id}" title="开始专注" aria-label="开始专注：${esc(task.content)}">${I.timer}</button><button class="icon-btn" type="button" data-act="remove-focus" data-id="${task.id}" title="移出今日焦点">${I.x}</button>` : ''}<button class="icon-btn" type="button" data-act="edit-task" data-id="${task.id}" title="编辑">${I.edit}</button><button class="icon-btn danger" type="button" data-act="delete-task" data-id="${task.id}" title="删除">${I.trash}</button></div></div>`;
}

export async function openTaskModal(task = null, defaults = {}) {
  await ensureProjects();
  const isNew = !task;
  const item = task || {
    content: '',
    priority: 'medium',
    status: 'todo',
    due_date: todayStr(),
    project_id: null,
    focus_date: '',
    estimate_minutes: 25,
    note: '',
    ...defaults,
  };
  openModal({
    title: isNew ? '新建任务' : '编辑任务',
    width: 580,
    html: `
    ${isNew ? aiQuickFillHTML('例：本周五前完成季度汇报PPT初稿，高优先级，预计90分钟，设为今日焦点') : ''}
    <div class="field"><label class="field-label" for="taskContent">任务内容</label><textarea class="textarea" id="taskContent" maxlength="500" rows="2" placeholder="要完成什么">${esc(item.content)}</textarea></div>
    <div class="form-grid"><div class="field"><label class="field-label" for="taskProject">所属项目</label><select class="select" id="taskProject">${projectOptions(item.project_id)}</select></div><div class="field"><label class="field-label" for="taskStatus">状态</label><select class="select" id="taskStatus">${optList(STATUS, item.status)}</select></div></div>
    <div class="form-grid"><div class="field"><label class="field-label" for="taskPriority">优先级</label><select class="select" id="taskPriority">${optList(PRI, item.priority)}</select></div><div class="field"><label class="field-label" for="taskDue">截止日期</label><input class="input" type="date" id="taskDue" value="${esc(item.due_date || '')}"></div></div>
    <div class="form-grid"><div class="field"><label class="field-label" for="taskEstimate">预计分钟</label><input class="input" type="number" min="0" max="480" step="5" id="taskEstimate" value="${Number(item.estimate_minutes) || 0}"></div><div class="field"><label class="field-label" for="taskFocus">焦点日期</label><input class="input" type="date" id="taskFocus" value="${esc(item.focus_date || '')}"><div class="field-hint">每天最多三项</div></div></div>
    <div class="field"><label class="field-label" for="taskNote">备注</label><textarea class="textarea" id="taskNote" maxlength="4000" placeholder="背景、产出标准或下一步">${esc(item.note || '')}</textarea></div>`,
    foot: `${isNew ? '' : '<button class="btn btn-danger" type="button" id="taskDelete" style="margin-right:auto">删除</button>'}<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="taskSave">${isNew ? '创建任务' : '保存'}</button>`,
    onMount(element, close) {
      if (isNew) {
        bindAIQuickFill(element, 'task', (d) => {
          if (d.content) $('#taskContent', element).value = String(d.content).slice(0, 500);
          if (d.project_id) $('#taskProject', element).value = String(d.project_id);
          if (d.status && STATUS[d.status]) $('#taskStatus', element).value = d.status;
          if (d.priority && PRI[d.priority]) $('#taskPriority', element).value = d.priority;
          if (d.due_date && /^\d{4}-\d{2}-\d{2}$/.test(d.due_date))
            $('#taskDue', element).value = d.due_date;
          if (d.estimate_minutes != null && !Number.isNaN(Number(d.estimate_minutes)))
            $('#taskEstimate', element).value = Math.max(0, Math.min(480, Number(d.estimate_minutes)));
          if (d.focus_date && /^\d{4}-\d{2}-\d{2}$/.test(d.focus_date))
            $('#taskFocus', element).value = d.focus_date;
          if (d.note !== undefined) $('#taskNote', element).value = String(d.note || '').slice(0, 4000);
        });
      }
      $('#taskSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const content = $('#taskContent', element).value.trim();
          if (!content) {
            toast('请填写任务内容', 'err');
            return;
          }
          const payload = {
            content,
            project_id: $('#taskProject', element).value || null,
            status: $('#taskStatus', element).value,
            priority: $('#taskPriority', element).value,
            due_date: $('#taskDue', element).value,
            estimate_minutes: Number($('#taskEstimate', element).value),
            focus_date: $('#taskFocus', element).value,
            note: $('#taskNote', element).value,
          };
          if (isNew) await api('POST', '/todos', payload);
          else await api('PUT', `/todos/${task.id}`, payload);
          close();
          toast(isNew ? '任务已创建' : '任务已保存');
          await refresh();
        }),
      );
      const del = $('#taskDelete', element);
      if (del)
        del.addEventListener('click', () =>
          guard(async () => {
            if (!(await confirmDialog({ title: '删除任务', text: `确定删除“${task.content}”吗？` })))
              return;
            await api('DELETE', `/todos/${task.id}`);
            close();
            toast('任务已删除');
            await refresh();
          }),
        );
    },
  });
}

function taskGroups(items) {
  const today = todayStr();
  const groups = { 已逾期: [], 今天: [], 接下来: [], 已完成: [] };
  for (const task of items) {
    if (task.done) groups['已完成'].push(task);
    else if (task.due_date && task.due_date < today) groups['已逾期'].push(task);
    else if (task.due_date === today || task.focus_date === today) groups['今天'].push(task);
    else groups['接下来'].push(task);
  }
  return (
    Object.entries(groups)
      .filter(([, rows]) => rows.length)
      .map(
        ([title, rows]) => `
    <section class="task-group">
      <h2 class="task-group-title">${title} <span class="count">${rows.length}</span></h2>
      <div class="card task-list">${rows.map((task) => taskRowHTML(task)).join('')}</div>
    </section>`,
      )
      .join('') || `<div class="card">${emptyHTML(I.check, '当前视图没有任务')}</div>`
  );
}

function boardHTML(items) {
  return `<div class="kanban">${Object.entries(STATUS)
    .map(([status, label]) => {
      const list = items.filter((task) => task.status === status);
      return `<section class="kanban-col"><div class="kanban-head"><span>${label}</span><span class="count">${list.length}</span></div>${list.map((task) => `<article class="kanban-card" data-act="edit-task" data-id="${task.id}"><div class="task-title">${esc(task.content)}</div><div class="task-meta"><span>${PRI[task.priority]}优先级</span><span>${esc(taskDueHTML(task))}</span></div><div class="kanban-actions">${status !== 'done' ? `<button class="btn" type="button" data-act="cycle-task" data-id="${task.id}" data-status="${status}">${status === 'todo' ? '开始' : status === 'doing' ? '完成' : '继续'}</button>` : '<button class="btn" type="button" data-act="cycle-task" data-id="' + task.id + '" data-status="done">重新打开</button>'}</div></article>`).join('')}</section>`;
    })
    .join('')}</div>`;
}

export async function renderTasks() {
  await ensureProjects();
  const filters = state.taskFilters;
  const params = new URLSearchParams({ scope: state.todosScope });
  if (filters.project_id) params.set('project_id', filters.project_id);
  if (filters.status) params.set('status', filters.status);
  const data = await api('GET', '/todos?' + params);
  remember('todos', data.items);
  const scopes = {
    inbox: '收集任务',
    today: '今日',
    upcoming: '未来 7 天',
    all: '全部',
    done: '已完成',
  };
  $('#view').innerHTML =
    `${pageHead('任务', '把下一步写清楚，再进入专注', `<button class="btn ai-btn" type="button" data-act="ai-task-breakdown">${I.sparkle}AI 拆解任务</button><button class="btn btn-primary" type="button" data-act="new-task">${I.plus}新建任务</button>`)}<div class="toolbar"><div class="seg">${Object.entries(
      scopes,
    )
      .map(
        ([key, label]) =>
          `<button type="button" class="${state.todosScope === key ? 'active' : ''}" data-act="task-scope" data-scope="${key}">${label}</button>`,
      )
      .join(
        '',
      )}</div><div class="toolbar-group"><select class="select" id="taskProjectFilter" style="width:160px"><option value="">全部项目</option>${projectOptions('', false)}</select><div class="seg"><button type="button" data-act="task-mode" data-mode="list" class="${state.taskMode === 'list' ? 'active' : ''}">列表</button><button type="button" data-act="task-mode" data-mode="board" class="${state.taskMode === 'board' ? 'active' : ''}">看板</button></div></div></div>${state.taskMode === 'list' ? taskGroups(data.items) : boardHTML(data.items)}`;
  $('#taskProjectFilter').value = filters.project_id;
  $('#taskProjectFilter').addEventListener('change', (event) => {
    state.taskFilters.project_id = event.target.value;
    refresh();
  });
}

forms['quick-task'] = async (form) => {
  const input = form.elements.content;
  const content = input.value.trim();
  if (!content) return;
  await api('POST', '/todos', { content, due_date: todayStr(), priority: 'medium' });
  input.value = '';
  toast('任务已添加');
  await refresh();
};
Object.assign(actions, {
  'new-task': () => openTaskModal(),
  'edit-task': (element) => {
    const task = cache.todos.get(Number(element.dataset.id));
    if (task) return openTaskModal(task);
  },
  'toggle-task': (element) =>
    api('PUT', `/todos/${element.dataset.id}`, { done: element.dataset.done !== '1' }).then(refresh),
  'delete-task': async (element) => {
    const task = cache.todos.get(Number(element.dataset.id));
    if (!task) return;
    if (!(await confirmDialog({ title: '删除任务', text: `确定删除“${task.content}”吗？` }))) return;
    await api('DELETE', `/todos/${task.id}`);
    toast('任务已删除');
    await refresh();
  },
  'task-scope': (element) => {
    state.todosScope = element.dataset.scope;
    return refresh();
  },
  'task-mode': (element) => {
    state.taskMode = element.dataset.mode;
    return refresh();
  },
  'cycle-task': (element) => {
    const next = { todo: 'doing', doing: 'done', blocked: 'doing', done: 'todo' };
    return api('PUT', `/todos/${element.dataset.id}`, { status: next[element.dataset.status] }).then(
      refresh,
    );
  },
  'start-task-focus': (element) => {
    const task = cache.todos.get(Number(element.dataset.id));
    if (task) startFocus({ taskId: task.id, projectId: task.project_id, label: task.content });
  },
  'remove-focus': (element) =>
    api('PUT', `/todos/${element.dataset.id}`, { focus_date: '' }).then(refresh),
});
routes.tasks = renderTasks;
