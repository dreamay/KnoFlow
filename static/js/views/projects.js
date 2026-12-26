import {
  $,
  I,
  PROJECT_STATUS,
  actions,
  cache,
  cacheProjects,
  esc,
  fmtCN,
  optList,
  refresh,
  remember,
  routes,
  state,
} from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { startFocus } from '../focus.js';
import { aiQuickFillHTML, bindAIQuickFill, openProjectPlanAIModal } from '../ai.js';
import { openTaskModal, taskRowHTML } from './tasks.js';

import { wsState, filesTabHTML, versionsTabHTML, pinnedFilesCardHTML } from './projectWorkspace.js';

const APP_LABELS = {
  finder: '访达',
  vscode: 'VS Code',
  cursor: 'Cursor',
  terminal: '终端',
  xcode: 'Xcode',
};

export async function openProjectModal(project = null) {
  const isNew = !project;
  const item = project || {
    name: '',
    description: '',
    category: '工作',
    color: '#2d725f',
    status: 'active',
    target_date: '',
    progress: 0,
    next_action: '',
    local_path: '',
    preferred_app: 'finder',
  };
  openModal({
    title: isNew ? '新建项目' : '编辑项目',
    width: 620,
    html: `${isNew ? aiQuickFillHTML('例：下月底前上线移动端适配，工作类，第一步先梳理核心页面') : ''}
      <div class="field"><label class="field-label" for="projectName">项目名称</label><input class="input" id="projectName" maxlength="120" value="${esc(item.name)}" placeholder="例如：智能问数架构升级"></div>
      <div class="field"><label class="field-label" for="projectDesc">项目说明</label><textarea class="textarea" id="projectDesc" maxlength="4000" placeholder="要达成什么结果">${esc(item.description)}</textarea></div>
      <div class="field">
        <label class="field-label" for="projectLocalPath">本机工作目录（选填，绑定后可一键打开、置顶重要文件与管理版本）</label>
        <div class="lkb-path-row">
          <input class="input" id="projectLocalPath" maxlength="1000" value="${esc(item.local_path || '')}" placeholder="~/Projects/demo">
          <button class="btn btn-sm" type="button" id="projectPickDir">${I.folder}访达选择</button>
        </div>
      </div>
      <div class="form-grid">
        <div class="field"><label class="field-label" for="projectPrefApp">首选打开工具</label><select class="select" id="projectPrefApp">${optList(APP_LABELS, item.preferred_app || 'finder')}</select></div>
        <div class="field"><label class="field-label" for="projectCategory">分类</label><input class="input" id="projectCategory" maxlength="30" value="${esc(item.category)}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label class="field-label" for="projectStatus">状态</label><select class="select" id="projectStatus">${optList(PROJECT_STATUS, item.status)}</select></div>
        <div class="field"><label class="field-label" for="projectDue">目标日期</label><input class="input" type="date" id="projectDue" value="${esc(item.target_date)}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label class="field-label" for="projectNext">下一步行动</label><input class="input" id="projectNext" maxlength="500" value="${esc(item.next_action)}" placeholder="下一步具体做什么"></div>
        <div class="field"><label class="field-label" for="projectColor">识别颜色</label><input class="input" type="color" id="projectColor" value="${esc(item.color)}" style="padding:4px"></div>
      </div>
      <div class="field"><label class="field-label" for="projectProgress">进度</label><div class="range-row"><input type="range" min="0" max="100" step="5" id="projectProgress" value="${item.progress}"><span class="range-value" id="projectProgressValue">${item.progress}%</span></div></div>`,
    foot: `<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="projectSave">${isNew ? '创建项目' : '保存'}</button>`,
    onMount(element, close) {
      const range = $('#projectProgress', element);
      const value = $('#projectProgressValue', element);
      $('#projectPickDir', element).addEventListener('click', (ev) =>
        submitGuard(ev.currentTarget, async () => {
          const picked = await api('POST', '/projects/pick-dir', {});
          if (!picked.cancelled && picked.path) {
            $('#projectLocalPath', element).value = picked.path;
            if (!$('#projectName', element).value.trim() && picked.name)
              $('#projectName', element).value = picked.name;
          }
        }),
      );
      if (isNew) {
        bindAIQuickFill(element, 'project', (d) => {
          if (d.name) $('#projectName', element).value = String(d.name).slice(0, 120);
          if (d.description !== undefined)
            $('#projectDesc', element).value = String(d.description || '').slice(0, 4000);
          if (d.category) $('#projectCategory', element).value = String(d.category).slice(0, 30);
          if (d.status && PROJECT_STATUS[d.status]) $('#projectStatus', element).value = d.status;
          if (d.target_date && /^\d{4}-\d{2}-\d{2}$/.test(d.target_date))
            $('#projectDue', element).value = d.target_date;
          if (d.next_action !== undefined)
            $('#projectNext', element).value = String(d.next_action || '').slice(0, 500);
          if (d.progress != null && !Number.isNaN(Number(d.progress))) {
            const p = Math.max(0, Math.min(100, Math.round(Number(d.progress) / 5) * 5));
            range.value = p;
            value.textContent = p + '%';
          }
        });
      }
      range.addEventListener('input', () => {
        value.textContent = range.value + '%';
      });
      $('#projectStatus', element).addEventListener('change', (event) => {
        if (event.target.value === 'done') {
          range.value = 100;
          value.textContent = '100%';
        }
      });
      $('#projectSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const name = $('#projectName', element).value.trim();
          if (!name) {
            toast('请填写项目名称', 'err');
            return;
          }
          const payload = {
            name,
            description: $('#projectDesc', element).value,
            local_path: $('#projectLocalPath', element).value.trim(),
            preferred_app: $('#projectPrefApp', element).value || 'finder',
            category: $('#projectCategory', element).value,
            status: $('#projectStatus', element).value,
            target_date: $('#projectDue', element).value,
            color: $('#projectColor', element).value,
            next_action: $('#projectNext', element).value,
            progress: Number(range.value),
          };
          const saved = isNew
            ? await api('POST', '/projects', payload)
            : await api('PUT', `/projects/${project.id}`, payload);
          close();
          toast(isNew ? '项目已创建' : '项目已保存');
          state.projectId = saved.item.id;
          wsState.projectId = null;
          location.hash = `#/project/${saved.item.id}`;
          await refresh();
        }),
      );
    },
  });
}

function projectCard(project) {
  return `<article class="card project-card" data-act="open-project" data-id="${project.id}" style="--project-color:${esc(project.color)}">
    <div class="project-color-bar"></div>
    <div class="project-card-head">
      <h2>${esc(project.name)}</h2>
      <span class="status ${esc(project.status)}">${PROJECT_STATUS[project.status]}</span>
    </div>
    <p class="project-description">${esc(project.description || project.next_action || '为项目写下清晰的目标和下一步')}</p>
    ${
      project.local_path
        ? `<div class="proj-card-ws">
      <span class="proj-ws-tag">${I.folder}${project.is_git ? 'Git 工作区' : '本机目录'}${project.pinned_file_count ? ` · ${project.pinned_file_count} 核心文件` : ''}</span>
      <button class="btn btn-sm btn-ghost" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="${esc(project.preferred_app || 'finder')}" title="直接打开项目文件夹">打开目录</button>
    </div>`
        : ''
    }
    <div class="progress"><i style="width:${project.progress}%"></i></div>
    <div class="project-meta"><span>${project.task_open} / ${project.task_total} 项待办</span><span>${project.progress}%</span></div>
  </article>`;
}

function milestoneModal(projectId, item = null) {
  const isNew = !item;
  const m = item || { title: '', due_date: '', note: '', done: 0 };
  openModal({
    title: isNew ? '新建里程碑' : '编辑里程碑',
    html: `<div class="field"><label class="field-label" for="milestoneTitle">里程碑</label><input class="input" id="milestoneTitle" maxlength="200" value="${esc(m.title)}"></div>
      <div class="field"><label class="field-label" for="milestoneDue">目标日期</label><input class="input" type="date" id="milestoneDue" value="${esc(m.due_date)}"></div>
      <div class="field"><label class="field-label" for="milestoneNote">说明</label><textarea class="textarea" id="milestoneNote">${esc(m.note)}</textarea></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" id="milestoneSave" type="button">保存</button>',
    onMount(element, close) {
      $('#milestoneSave', element).addEventListener('click', () =>
        submitGuard($('#milestoneSave', element), async () => {
          const title = $('#milestoneTitle', element).value.trim();
          if (!title) return;
          const payload = {
            title,
            due_date: $('#milestoneDue', element).value,
            note: $('#milestoneNote', element).value,
          };
          if (isNew) await api('POST', `/projects/${projectId}/milestones`, payload);
          else await api('PUT', `/milestones/${item.id}`, payload);
          close();
          await refresh();
        }),
      );
    },
  });
}

function projectDetail(data) {
  const project = data.item;
  const pinnedFiles = data.pinned_files || [];
  remember('todos', data.todos);
  remember('milestones', data.milestones);
  cacheProjects([project]);
  cache.pinnedFiles = pinnedFiles;

  let body = '';
  if (state.projectTab === 'overview') {
    body = `<div class="today-grid">
      <div class="stack">
        <section class="card">
          <div class="card-head"><div class="card-title">下一步行动</div><button class="card-link" data-act="edit-project" data-id="${project.id}">编辑</button></div>
          <p>${esc(project.next_action || '尚未明确下一步')}</p>
          <button class="btn btn-primary" style="margin-top:16px" data-act="start-project-focus" data-id="${project.id}" type="button">${I.timer}开始专注</button>
        </section>
        ${pinnedFilesCardHTML(project, pinnedFiles)}
        <section class="card">
          <div class="card-head"><div class="card-title">最近完成</div></div>
          ${data.activities.length ? data.activities.map((item) => `<div class="activity"><span>${esc(item.title)}</span><time>${esc(item.happened_at.slice(0, 10))}</time></div>`).join('') : emptyHTML(I.chart, '完成的任务会出现在这里')}
        </section>
      </div>
      <section class="card">
        <div class="card-head"><div class="card-title">项目概况</div></div>
        <div class="project-stat"><span>未完成任务</span><b>${project.task_open}</b><small>共 ${project.task_total} 项任务</small></div>
        <div class="project-stat"><span>里程碑</span><b>${data.milestones.filter((m) => m.done).length} / ${data.milestones.length}</b></div>
        <div class="project-stat"><span>核心文件</span><b>${pinnedFiles.length}</b><small>${project.version_count || 0} 份版本快照</small></div>
        <div class="project-stat"><span>累计专注</span><b>${data.focus.minutes} 分钟</b><small>${data.focus.sessions} 次记录</small></div>
      </section>
    </div>`;
  } else if (state.projectTab === 'files') {
    body = filesTabHTML(project);
  } else if (state.projectTab === 'versions') {
    body = versionsTabHTML(project, pinnedFiles);
  } else if (state.projectTab === 'milestones') {
    body = `<section class="card"><div class="card-head"><div class="card-title">里程碑</div><button class="btn btn-primary btn-sm" data-act="new-milestone" data-id="${project.id}" type="button">${I.plus}新建</button></div>${data.milestones.length ? data.milestones.map((item) => `<div class="milestone"><button class="task-check ${item.done ? 'on' : ''}" data-act="toggle-milestone" data-id="${item.id}" data-done="${item.done}" type="button">${I.check}</button><div class="milestone-main"><div class="milestone-title">${esc(item.title)}</div><div class="milestone-meta">${esc(item.due_date || '未设日期')} · ${item.done ? '已完成' : '进行中'}</div></div><button class="icon-btn" data-act="edit-milestone" data-id="${item.id}" type="button">${I.edit}</button><button class="icon-btn danger" data-act="delete-milestone" data-id="${item.id}" type="button">${I.trash}</button></div>`).join('') : emptyHTML(I.flag, '用里程碑标记阶段成果')}</section>`;
  } else if (state.projectTab === 'tasks') {
    body = `<section class="card"><div class="card-head"><div class="card-title">项目任务</div><button class="btn btn-primary btn-sm" data-act="new-project-task" data-id="${project.id}" type="button">${I.plus}新建任务</button></div>${data.todos.length ? data.todos.map((task) => taskRowHTML(task)).join('') : emptyHTML(I.check, '为项目添加第一项任务')}</section>`;
  } else if (state.projectTab === 'knowledge') {
    body = `<div class="today-grid"><section class="card"><div class="card-head"><div class="card-title">关联笔记</div><a class="card-link" href="#/notes">管理笔记${I.arrow}</a></div>${data.articles.length ? data.articles.map((note) => `<div class="project-row"><div class="project-row-top"><span>${esc(note.title)}</span></div><div class="project-next">${esc(note.content.slice(0, 90))}</div></div>`).join('') : emptyHTML(I.note, '还没有关联笔记')}</section><section class="card"><div class="card-head"><div class="card-title">关联资源</div><a class="card-link" href="#/links">管理资源${I.arrow}</a></div>${data.links.length ? data.links.map((link) => `<div class="project-row"><div class="project-row-top"><span>${esc(link.name)}</span>${I.link}</div><div class="project-next">${esc(link.url)}</div></div>`).join('') : emptyHTML(I.link, '还没有关联资源')}</section></div>`;
  } else {
    body = `<section class="card"><div class="card-head"><div class="card-title">专注记录</div><button class="btn btn-primary btn-sm" data-act="start-project-focus" data-id="${project.id}" type="button">开始专注</button></div><div class="stats-grid"><div class="stat-card"><div class="stat-label">累计时长</div><div class="stat-value">${data.focus.minutes}<small>分钟</small></div></div><div class="stat-card"><div class="stat-label">专注次数</div><div class="stat-value">${data.focus.sessions}<small>次</small></div></div></div></section>`;
  }

  const prefLabel = APP_LABELS[project.preferred_app] || '访达';
  const wsBar = project.local_path
    ? `<div class="proj-ws-bar">
    <span class="proj-ws-path" title="${esc(project.local_path)}">${I.folder}<code>${esc(project.local_path)}</code></span>
    <div class="head-actions">
      <button class="btn btn-sm btn-primary" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="${esc(project.preferred_app || 'finder')}">用 ${esc(prefLabel)} 打开</button>
      ${project.preferred_app !== 'finder' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="finder">访达</button>` : ''}
      ${project.preferred_app !== 'terminal' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="terminal">终端</button>` : ''}
      ${project.preferred_app !== 'vscode' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="vscode">VS Code</button>` : ''}
      ${project.preferred_app !== 'cursor' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="cursor">Cursor</button>` : ''}
    </div>
  </div>`
    : '';

  const tabs = {
    overview: '概览',
    files: '工作文件',
    versions: project.is_git ? '版本管理 (Git)' : '版本管理',
    milestones: '里程碑',
    tasks: '任务',
    knowledge: '文档资源',
    focus: '专注',
  };

  return `<section class="card project-hero" style="--project-color:${esc(project.color)}">
      <div>
        <span class="status ${esc(project.status)}">${PROJECT_STATUS[project.status]}</span>
        <h1>${esc(project.name)}</h1>
        <p>${esc(project.description || '围绕目标组织任务、文件与版本')}</p>
        <div class="project-hero-meta">
          <span>${esc(project.category)}</span>
          <span>${esc(project.target_date ? `目标 ${fmtCN(project.target_date)}` : '持续推进')}</span>
          <span>${project.task_open} 项待办</span>
        </div>
        ${wsBar}
      </div>
      <div class="project-progress-large">
        <b>${project.progress}%</b>
        <div class="progress"><i style="width:${project.progress}%"></i></div>
        <div class="head-actions" style="margin-top:16px">
          <button class="btn btn-sm ai-btn" data-act="ai-project-plan" data-id="${project.id}" type="button">${I.sparkle}AI 规划</button>
          <button class="btn btn-sm" data-act="edit-project" data-id="${project.id}" type="button">${I.edit}编辑</button>
          <button class="btn btn-sm btn-danger" data-act="delete-project" data-id="${project.id}" type="button">删除</button>
        </div>
      </div>
    </section>
    <div class="toolbar">
      <button class="btn btn-sm" data-act="projects-back" type="button">${I.chevL}全部项目</button>
      <div class="seg detail-tabs">
        ${Object.entries(tabs)
          .map(
            ([key, label]) =>
              `<button class="${state.projectTab === key ? 'active' : ''}" data-act="project-tab" data-tab="${key}" type="button">${label}</button>`,
          )
          .join('')}
      </div>
    </div>
    ${body}`;
}

export async function renderProjects() {
  if (state.projectId) {
    const data = await api('GET', `/projects/${state.projectId}`);
    if (wsState.projectId !== state.projectId) {
      wsState.projectId = state.projectId;
      wsState.rel = '';
      wsState.listing = null;
      wsState.preview = null;
      wsState.git = null;
      wsState.versions = [];
    }
    if (data.item.local_exists) {
      if (state.projectTab === 'files') {
        wsState.listing = await api(
          'GET',
          `/projects/${state.projectId}/fs/list?rel=${encodeURIComponent(wsState.rel)}`,
        );
      } else if (state.projectTab === 'versions') {
        const [g, v] = await Promise.all([
          api('GET', `/projects/${state.projectId}/git/status`).catch(() => ({ is_git: false })),
          api('GET', `/projects/${state.projectId}/versions`).catch(() => ({ items: [] })),
        ]);
        wsState.git = g;
        wsState.versions = v.items || [];
      }
    }
    $('#view').innerHTML = projectDetail(data);
    return;
  }
  const data = await api('GET', '/projects');
  cacheProjects(data.items, true);
  const active = data.items.filter((p) => p.status === 'active');
  $('#view').innerHTML =
    `${pageHead('项目', '每个项目都有明确的下一步、本机目录与版本记录', `<button class="btn btn-primary" data-act="new-project" type="button">${I.plus}新建项目</button>`)}
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">进行中</div><div class="stat-value">${active.length}<small>个</small></div></div>
      <div class="stat-card"><div class="stat-label">待办任务</div><div class="stat-value">${data.items.reduce((sum, p) => sum + p.task_open, 0)}<small>项</small></div></div>
      <div class="stat-card"><div class="stat-label">已完成</div><div class="stat-value">${data.items.filter((p) => p.status === 'done').length}<small>个</small></div></div>
    </div>
    <div class="project-grid">${data.items.length ? data.items.map(projectCard).join('') : emptyHTML(I.folder, '创建第一个项目，把相关任务、工作目录与版本集中起来')}</div>`;
}

Object.assign(actions, {
  'new-project': () => openProjectModal(),
  'open-project': (element) => {
    state.projectId = Number(element.dataset.id);
    state.projectTab = 'overview';
    location.hash = `#/project/${state.projectId}`;
    return refresh();
  },
  'projects-back': () => {
    state.projectId = null;
    location.hash = '#/projects';
    return refresh();
  },
  'edit-project': (element) => openProjectModal(cache.projects.get(Number(element.dataset.id))),
  'delete-project': async (element) => {
    const project = cache.projects.get(Number(element.dataset.id));
    if (!project) return;
    if (
      !(await confirmDialog({
        title: '删除项目',
        text: `删除“${project.name}”后，任务、笔记、资源、日程和专注记录会保留并解除关联，里程碑与文件置顶记录将一并删除（不会删除本机原文件）。`,
      }))
    )
      return;
    await api('DELETE', `/projects/${project.id}`);
    state.projectId = null;
    location.hash = '#/projects';
    toast('项目已删除');
    await refresh();
  },
  'project-tab': (element) => {
    state.projectTab = element.dataset.tab;
    return refresh();
  },
  'new-project-task': (element) => openTaskModal(null, { project_id: Number(element.dataset.id) }),
  'new-milestone': (element) => milestoneModal(Number(element.dataset.id)),
  'edit-milestone': (element) =>
    milestoneModal(state.projectId, cache.milestones.get(Number(element.dataset.id))),
  'toggle-milestone': (element) =>
    api('PUT', `/milestones/${element.dataset.id}`, { done: element.dataset.done !== '1' }).then(
      refresh,
    ),
  'delete-milestone': async (element) => {
    if (!(await confirmDialog({ title: '删除里程碑', text: '确定删除这个里程碑吗？' }))) return;
    await api('DELETE', `/milestones/${element.dataset.id}`);
    await refresh();
  },
  'ai-project-plan': (element) => {
    const project = cache.projects.get(Number(element.dataset.id));
    if (project) return openProjectPlanAIModal(project);
  },
  'start-project-focus': (element) => {
    const project = cache.projects.get(Number(element.dataset.id));
    if (project) startFocus({ projectId: project.id, label: project.next_action || project.name });
  },
});

routes.projects = renderProjects;
