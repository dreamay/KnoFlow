import { $, I, PROJECT_STATUS, actions, cache, cacheProjects, esc, fmtCN, optList, refresh, relTime, remember, renderMarkdown, routes, state } from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { startFocus } from '../focus.js';
import { aiQuickFillHTML, bindAIQuickFill, ensureAIConfigured, openProjectPlanAIModal } from '../ai.js';
import { openTaskModal, taskRowHTML } from './tasks.js';

const APP_LABELS = {
  finder: '访达',
  vscode: 'VS Code',
  cursor: 'Cursor',
  terminal: '终端',
  xcode: 'Xcode',
};

const wsState = {
  projectId: null,
  rel: '',
  listing: null,
  preview: null,
  git: null,
  versions: [],
  versionFilterRel: '',
};

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function openProjectModal(project = null) {
  const isNew = !project;
  const item = project || {
    name: '', description: '', category: '工作', color: '#2d725f',
    status: 'active', target_date: '', progress: 0, next_action: '',
    local_path: '', preferred_app: 'finder',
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
          <input class="input" id="projectLocalPath" maxlength="1000" value="${esc(item.local_path || '')}" placeholder="/Users/dreamsong/code/...">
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
      $('#projectPickDir', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const picked = await api('POST', '/projects/pick-dir', {});
        if (!picked.cancelled && picked.path) {
          $('#projectLocalPath', element).value = picked.path;
          if (!$('#projectName', element).value.trim() && picked.name) $('#projectName', element).value = picked.name;
        }
      }));
      if (isNew) {
        bindAIQuickFill(element, 'project', (d) => {
          if (d.name) $('#projectName', element).value = String(d.name).slice(0, 120);
          if (d.description !== undefined) $('#projectDesc', element).value = String(d.description || '').slice(0, 4000);
          if (d.category) $('#projectCategory', element).value = String(d.category).slice(0, 30);
          if (d.status && PROJECT_STATUS[d.status]) $('#projectStatus', element).value = d.status;
          if (d.target_date && /^\d{4}-\d{2}-\d{2}$/.test(d.target_date)) $('#projectDue', element).value = d.target_date;
          if (d.next_action !== undefined) $('#projectNext', element).value = String(d.next_action || '').slice(0, 500);
          if (d.progress != null && !Number.isNaN(Number(d.progress))) {
            const p = Math.max(0, Math.min(100, Math.round(Number(d.progress) / 5) * 5));
            range.value = p;
            value.textContent = p + '%';
          }
        });
      }
      range.addEventListener('input', () => { value.textContent = range.value + '%'; });
      $('#projectStatus', element).addEventListener('change', (event) => {
        if (event.target.value === 'done') { range.value = 100; value.textContent = '100%'; }
      });
      $('#projectSave', element).addEventListener('click', (event) => submitGuard(event.currentTarget, async () => {
        const name = $('#projectName', element).value.trim();
        if (!name) { toast('请填写项目名称', 'err'); return; }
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
        const saved = isNew ? await api('POST', '/projects', payload) : await api('PUT', `/projects/${project.id}`, payload);
        close();
        toast(isNew ? '项目已创建' : '项目已保存');
        state.projectId = saved.item.id;
        wsState.projectId = null;
        location.hash = `#/project/${saved.item.id}`;
        await refresh();
      }));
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
    ${project.local_path ? `<div class="proj-card-ws">
      <span class="proj-ws-tag">${I.folder}${project.is_git ? 'Git 工作区' : '本机目录'}${project.pinned_file_count ? ` · ${project.pinned_file_count} 核心文件` : ''}</span>
      <button class="btn btn-sm btn-ghost" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="${esc(project.preferred_app || 'finder')}" title="直接打开项目文件夹">打开目录</button>
    </div>` : ''}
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
      $('#milestoneSave', element).addEventListener('click', () => submitGuard($('#milestoneSave', element), async () => {
        const title = $('#milestoneTitle', element).value.trim();
        if (!title) return;
        const payload = { title, due_date: $('#milestoneDue', element).value, note: $('#milestoneNote', element).value };
        if (isNew) await api('POST', `/projects/${projectId}/milestones`, payload);
        else await api('PUT', `/milestones/${item.id}`, payload);
        close();
        await refresh();
      }));
    },
  });
}

function openPinFileModal(projectId, rel, currentLabel = '') {
  const defaultName = rel.split('/').pop() || rel;
  openModal({
    title: '置顶为项目核心文件',
    width: 440,
    html: `<div class="field"><label class="field-label">文件相对路径</label><input class="input" value="${esc(rel)}" disabled></div>
      <div class="field"><label class="field-label" for="pinFileLabel">备注标签（选填，例如：核心需求、报价表、入口文档）</label><input class="input" id="pinFileLabel" maxlength="80" value="${esc(currentLabel)}" placeholder="${esc(defaultName)}"></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="pinFileSave">确认置顶</button>',
    onMount(el, close) {
      $('#pinFileSave', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        await api('POST', `/projects/${projectId}/files/pin`, {
          rel_path: rel,
          label: $('#pinFileLabel', el).value.trim(),
        });
        close();
        toast('已置顶到项目核心文件');
        await refresh();
      }));
    },
  });
}

function openSaveVersionModal(projectId, rel, pinnedFiles = []) {
  const defaultRel = rel || (pinnedFiles[0]?.rel_path || '');
  openModal({
    title: '保存文档版本快照',
    width: 480,
    html: `${rel
      ? `<div class="field"><label class="field-label">目标文件</label><input class="input" id="verRelInput" value="${esc(rel)}" readonly></div>`
      : `<div class="field"><label class="field-label" for="verRelInput">选择或输入文件相对路径</label>
          ${pinnedFiles.length ? `<select class="select" id="verRelPick" style="margin-bottom:8px">${pinnedFiles.map((f) => `<option value="${esc(f.rel_path)}">${esc(f.label || f.name)} (${esc(f.rel_path)})</option>`).join('')}</select>` : ''}
          <input class="input" id="verRelInput" value="${esc(defaultRel)}" placeholder="例如：方案/需求文档.docx">
        </div>`}
      <div class="field"><label class="field-label" for="verTagInput">版本号（留空自动递增，如 v1.0 → v1.1）</label><input class="input" id="verTagInput" maxlength="40" placeholder="例如：v1.0、v2.0-评审版"></div>
      <div class="field"><label class="field-label" for="verNoteInput">版本说明（选填）</label><textarea class="textarea" id="verNoteInput" rows="2" maxlength="500" placeholder="记录本次修改要点，方便日后回溯"></textarea></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="verSaveBtn">保存快照</button>',
    onMount(el, close) {
      $('#verRelPick', el)?.addEventListener('change', (e) => { $('#verRelInput', el).value = e.target.value; });
      $('#verSaveBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const relPath = $('#verRelInput', el).value.trim();
        if (!relPath) { toast('请填写要保存版本的文件路径', 'err'); return; }
        const res = await api('POST', `/projects/${projectId}/versions`, {
          rel_path: relPath,
          version_tag: $('#verTagInput', el).value.trim(),
          note: $('#verNoteInput', el).value.trim(),
        });
        close();
        toast(`已保存版本 ${res.item.version_tag}`);
        await refresh();
      }));
    },
  });
}

function openArchiveModal(projectId) {
  openModal({
    title: '项目目录打包封版 (.zip)',
    width: 460,
    html: `<p class="set-desc">将当前项目工作目录打包为带版本号的 .zip 归档快照（自动跳过 .git、.venv、node_modules 等大缓存目录），保存在工作台本地版本库中。</p>
      <div class="field"><label class="field-label" for="archTagInput">封版标签</label><input class="input" id="archTagInput" maxlength="40" placeholder="例如：v1.0-上线封版"></div>
      <div class="field"><label class="field-label" for="archNoteInput">封版说明（选填）</label><textarea class="textarea" id="archNoteInput" rows="2" maxlength="500" placeholder="例如：阶段交付归档"></textarea></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="archSaveBtn">立即打包封版</button>',
    onMount(el, close) {
      $('#archSaveBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', `/projects/${projectId}/archive`, {
          version_tag: $('#archTagInput', el).value.trim(),
          note: $('#archNoteInput', el).value.trim(),
        });
        close();
        toast(`封版完成：共归档 ${res.file_count} 个文件`);
        await refresh();
      }));
    },
  });
}

async function openGitDiffModal(projectId, commit = '') {
  const res = await api('GET', `/projects/${projectId}/git/diff${commit ? `?commit=${encodeURIComponent(commit)}` : ''}`);
  openModal({
    title: commit ? `提交详情 · ${commit.slice(0, 7)}` : '当前未提交改动预览',
    width: 720,
    html: `<pre class="report-pre" style="font-family:var(--mono);font-size:12px">${esc(res.diff || '暂无差异内容')}</pre>`,
    foot: '<button class="btn" type="button" data-close>关闭</button>',
  });
}

function pinnedFilesCardHTML(project, pinnedFiles) {
  return `<section class="card">
    <div class="card-head">
      <div class="card-title">${I.pin}核心常用文件</div>
      ${project.local_exists ? `<button class="card-link" type="button" data-act="project-tab" data-tab="files">去目录挑选${I.arrow}</button>` : ''}
    </div>
    ${pinnedFiles.length ? `<div class="proj-pin-list">
      ${pinnedFiles.map((f) => `<div class="proj-pin-row">
        <span class="lkb-ext-badge small">${esc(f.ext)}</span>
        <div class="proj-pin-main">
          <div class="proj-pin-title">${esc(f.label || f.name)} ${f.version_count ? `<span class="set-badge ok">· ${f.version_count} 个版本</span>` : ''}</div>
          <div class="proj-pin-sub">${esc(f.rel_path)}${f.exists ? ` · ${formatBytes(f.size)}` : ' · 文件已移动或缺失'}</div>
        </div>
        <div class="head-actions">
          <button class="btn btn-sm btn-primary" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(f.rel_path)}">打开</button>
          <button class="btn btn-sm" type="button" data-act="proj-save-ver" data-id="${project.id}" data-rel="${esc(f.rel_path)}">存版本</button>
          <button class="icon-btn" type="button" data-act="proj-fs-reveal" data-id="${project.id}" data-rel="${esc(f.rel_path)}" title="访达定位">${I.folder}</button>
          <button class="icon-btn danger" type="button" data-act="proj-unpin-file" data-id="${project.id}" data-fid="${f.id}" title="取消置顶">${I.x}</button>
        </div>
      </div>`).join('')}
    </div>` : emptyHTML(I.pin, project.local_exists ? '在「工作文件」中点击星标，把高频文档置顶到这里' : '先为项目绑定本机工作目录，即可置顶常用文件')}
  </section>`;
}

function filesTabHTML(project) {
  if (!project.local_path || !project.local_exists) {
    return `<section class="card">${emptyHTML(
      I.folder,
      project.local_path ? `绑定的目录不存在：${project.local_path}` : '绑定本机工作目录后，可直接在此浏览文件、置顶常用文档并管理版本',
      `<button class="btn btn-primary" type="button" data-act="edit-project" data-id="${project.id}">${I.folder}绑定本机目录</button>`
    )}</section>`;
  }
  const listing = wsState.listing;
  if (!listing) return '<section class="card"><div class="save-state">正在读取项目目录…</div></section>';
  const { rel, breadcrumbs, dirs, files } = listing;
  const f = wsState.preview;

  return `<section class="card kb-workspace lkb-workspace" style="min-height:460px">
    <div class="kb-topbar">
      <div class="kb-breadcrumb">
        ${breadcrumbs.map((b, idx) => `${idx > 0 ? '<i class="kb-crumb-sep">/</i>' : ''}<button type="button" class="lkb-crumb-btn" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(b.rel)}">${esc(b.name)}</button>`).join('')}
      </div>
      <div class="note-tools">
        <button class="btn btn-sm" type="button" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(rel)}">刷新</button>
        <button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="finder">访达打开</button>
        <button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="terminal">终端打开</button>
      </div>
    </div>
    <div class="lkb-content-grid ${f ? 'has-preview' : ''}">
      <div class="lkb-list-pane">
        ${rel ? `<button class="lkb-row lkb-up-row" type="button" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(rel.split('/').slice(0, -1).join('/'))}">
          <span class="lkb-row-icon folder">${I.chevL}</span>
          <span class="lkb-row-name">返回上一级</span>
        </button>` : ''}
        ${dirs.map((d) => `<div class="lkb-row lkb-dir-row">
          <button class="lkb-row-main" type="button" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(d.rel)}">
            <span class="lkb-row-icon folder">${I.folder}</span>
            <span class="lkb-row-name">${esc(d.name)}</span>
            <span class="lkb-row-meta">文件夹 · ${relTime(d.mtime)}</span>
          </button>
          <div class="lkb-row-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(d.rel)}">打开</button>
          </div>
        </div>`).join('')}
        ${files.map((item) => {
          const active = f && f.rel === item.rel;
          return `<div class="lkb-row lkb-file-row ${active ? 'active' : ''}">
            <button class="lkb-row-main" type="button" data-act="proj-fs-preview" data-id="${project.id}" data-rel="${esc(item.rel)}">
              <span class="lkb-ext-badge small">${esc(item.ext)}</span>
              <span class="lkb-row-name">${item.is_pinned ? '★ ' : ''}${esc(item.name)}</span>
              <span class="lkb-row-meta">${item.version_count ? `${item.version_count}版 · ` : ''}${formatBytes(item.size)}</span>
            </button>
            <div class="lkb-row-actions">
              <button class="icon-btn ${item.is_pinned ? 'is-pinned' : ''}" type="button" data-act="${item.is_pinned ? 'proj-unpin-file' : 'proj-pin-file'}" data-id="${project.id}" data-fid="${item.pin_id || ''}" data-rel="${esc(item.rel)}" data-label="${esc(item.pin_label || '')}" title="${item.is_pinned ? '取消置顶' : '置顶为重要文件'}">${I.pin}</button>
              <button class="btn btn-sm btn-ghost" type="button" data-act="proj-save-ver" data-id="${project.id}" data-rel="${esc(item.rel)}" title="保存当前文件版本快照">存版本</button>
              <button class="btn btn-sm" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(item.rel)}">打开</button>
            </div>
          </div>`;
        }).join('')}
        ${!dirs.length && !files.length ? emptyHTML(I.folderOpen, '当前文件夹为空') : ''}
      </div>
      ${f ? `<section class="lkb-preview">
        <header class="lkb-preview-head">
          <div class="lkb-preview-title">
            <span class="lkb-ext-badge">${esc(f.ext)}</span>
            <strong>${esc(f.name)}</strong>
            <span class="save-state">${formatBytes(f.size)}</span>
          </div>
          <div class="lkb-preview-actions">
            <button class="btn btn-sm" type="button" data-act="proj-save-ver" data-id="${project.id}" data-rel="${esc(f.rel)}">存为版本</button>
            <button class="btn btn-primary btn-sm" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(f.rel)}">本机打开</button>
            <button class="icon-btn" type="button" data-act="proj-fs-close-preview">${I.x}</button>
          </div>
        </header>
        <div class="lkb-preview-body">
          ${f.kind === 'image' ? `<div class="lkb-img-wrap"><img src="${f.data_url}" alt="${esc(f.name)}"></div>` : ''}
          ${f.kind === 'markdown' ? `<article class="md">${renderMarkdown(f.content)}</article>` : ''}
          ${f.kind === 'text' ? `<pre class="report-pre" style="font-family:var(--mono);font-size:12.5px">${esc(f.content)}</pre>` : ''}
          ${f.kind === 'binary' ? `<div class="lkb-binary-card">
            <div class="lkb-binary-badge">${esc(f.ext)}</div>
            <h3>${esc(f.name)}</h3>
            <p>${formatBytes(f.size)} · 更新于 ${relTime(f.mtime)}</p>
            <div class="kb-empty-actions">
              <button class="btn btn-primary" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(f.rel)}">用本机应用打开</button>
              <button class="btn" type="button" data-act="proj-fs-reveal" data-id="${project.id}" data-rel="${esc(f.rel)}">在访达中显示</button>
            </div>
          </div>` : ''}
        </div>
      </section>` : ''}
    </div>
  </section>`;
}

function versionsTabHTML(project, pinnedFiles) {
  if (!project.local_path || !project.local_exists) {
    return `<section class="card">${emptyHTML(
      I.folder,
      '请先为项目绑定本机工作目录，即可自动启用 Git 版本面板或文档快照版本管理',
      `<button class="btn btn-primary" type="button" data-act="edit-project" data-id="${project.id}">${I.folder}绑定本机目录</button>`
    )}</section>`;
  }
  const git = wsState.git;
  const versions = wsState.versions || [];

  const gitSection = git?.is_git ? `<section class="card" style="margin-bottom:16px">
    <div class="card-head">
      <div class="card-title">Git 版本管理 <span class="ver-branch-pill">${esc(git.branch)}</span> ${git.dirty ? `<span class="priority medium">${git.changes.length} 处未提交</span>` : '<span class="set-badge ok">工作区干净</span>'}</div>
      <div class="head-actions">
        ${git.dirty ? `<button class="btn btn-sm" type="button" data-act="proj-git-diff" data-id="${project.id}">查看差异</button>` : ''}
        ${git.has_remote ? `<button class="btn btn-sm" type="button" data-act="proj-git-sync" data-id="${project.id}" data-sync="pull">拉取 Pull</button><button class="btn btn-sm" type="button" data-act="proj-git-sync" data-id="${project.id}" data-sync="push">推送 Push</button>` : ''}
        <button class="btn btn-sm" type="button" data-act="proj-refresh-ver">刷新</button>
      </div>
    </div>
    ${git.dirty ? `<div class="proj-git-commit-box">
      <div class="lkb-path-row" style="margin-bottom:10px">
        <input class="input" id="gitCommitMsg" placeholder="输入提交说明（例如：feat: 优化首页布局）">
        <button class="btn btn-sm ai-btn" type="button" data-act="proj-git-ai-msg" data-id="${project.id}">${I.sparkle}AI 生成说明</button>
        <button class="btn btn-primary btn-sm" type="button" data-act="proj-git-commit" data-id="${project.id}">提交快照</button>
      </div>
      <div class="proj-git-changes">
        ${git.changes.slice(0, 15).map((c) => `<div class="proj-git-change-item"><span class="ver-code">${esc(c.status)}</span><code>${esc(c.path)}</code></div>`).join('')}
        ${git.changes.length > 15 ? `<div class="save-state">其余 ${git.changes.length - 15} 项改动…</div>` : ''}
      </div>
    </div>` : ''}
    <div class="proj-git-log">
      <div class="field-label" style="margin-top:8px">最近提交记录（点击查看改动）</div>
      ${git.commits.length ? git.commits.map((c) => `<button type="button" class="proj-commit-row" data-act="proj-git-diff" data-id="${project.id}" data-commit="${esc(c.hash)}">
        <code class="ver-hash">${esc(c.short_hash)}</code>
        <span class="proj-commit-msg">${esc(c.subject)}</span>
        <span class="save-state">${esc(c.author)} · ${esc(c.date)}</span>
      </button>`).join('') : '<div class="save-state">尚无提交记录</div>'}
    </div>
  </section>` : '';

  const snapshotSection = `<section class="card">
    <div class="card-head">
      <div class="card-title">文档版本快照与目录封版 <span class="card-count">${versions.length}</span></div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" data-act="proj-archive" data-id="${project.id}">目录打包封版 (.zip)</button>
        <button class="btn btn-primary btn-sm" type="button" data-act="proj-save-ver" data-id="${project.id}" data-rel="">${I.plus}保存文件新版本</button>
      </div>
    </div>
    <p class="set-desc">适用于方案、PPT、表格、合同等非代码文档。历史快照独立归档在工作台本地，不污染原目录；恢复任意版本前会自动备份当前文件，确保不丢稿。</p>
    ${versions.length ? `<div class="proj-ver-list">
      ${versions.map((v) => `<div class="proj-ver-row">
        <span class="ver-tag-pill">${esc(v.version_tag)}</span>
        <div class="proj-pin-main">
          <div class="proj-pin-title">${esc(v.file_name)} <span class="save-state">· ${formatBytes(v.file_size)} · ${esc(v.created_at.replace('T', ' '))}</span></div>
          <div class="proj-pin-sub">${esc(v.note || v.rel_path)}</div>
        </div>
        <div class="head-actions">
          <button class="btn btn-sm" type="button" data-act="proj-ver-open" data-id="${project.id}" data-vid="${v.id}">打开查看</button>
          <button class="btn btn-sm btn-ghost" type="button" data-act="proj-ver-reveal" data-id="${project.id}" data-vid="${v.id}">访达</button>
          ${v.rel_path !== '__ARCHIVE__' ? `<button class="btn btn-sm btn-primary" type="button" data-act="proj-ver-restore" data-id="${project.id}" data-vid="${v.id}" data-tag="${esc(v.version_tag)}">恢复此版</button>` : ''}
          <button class="icon-btn danger" type="button" data-act="proj-ver-delete" data-id="${project.id}" data-vid="${v.id}" title="删除快照">${I.trash}</button>
        </div>
      </div>`).join('')}
    </div>` : emptyHTML(I.note, '还没有保存文档版本快照，可点右上角「保存文件新版本」或「目录打包封版」')}
  </section>`;

  return gitSection + snapshotSection;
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
  const wsBar = project.local_path ? `<div class="proj-ws-bar">
    <span class="proj-ws-path" title="${esc(project.local_path)}">${I.folder}<code>${esc(project.local_path)}</code></span>
    <div class="head-actions">
      <button class="btn btn-sm btn-primary" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="${esc(project.preferred_app || 'finder')}">用 ${esc(prefLabel)} 打开</button>
      ${project.preferred_app !== 'finder' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="finder">访达</button>` : ''}
      ${project.preferred_app !== 'terminal' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="terminal">终端</button>` : ''}
      ${project.preferred_app !== 'vscode' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="vscode">VS Code</button>` : ''}
      ${project.preferred_app !== 'cursor' ? `<button class="btn btn-sm" type="button" data-act="proj-open-ws" data-id="${project.id}" data-app="cursor">Cursor</button>` : ''}
    </div>
  </div>` : '';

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
        ${Object.entries(tabs).map(([key, label]) => `<button class="${state.projectTab === key ? 'active' : ''}" data-act="project-tab" data-tab="${key}" type="button">${label}</button>`).join('')}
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
        wsState.listing = await api('GET', `/projects/${state.projectId}/fs/list?rel=${encodeURIComponent(wsState.rel)}`);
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
  $('#view').innerHTML = `${pageHead('项目', '每个项目都有明确的下一步、本机目录与版本记录', `<button class="btn btn-primary" data-act="new-project" type="button">${I.plus}新建项目</button>`)}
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
    if (!await confirmDialog({ title: '删除项目', text: `删除“${project.name}”后，任务、笔记、资源、日程和专注记录会保留并解除关联，里程碑与文件置顶记录将一并删除（不会删除本机原文件）。` })) return;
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
  'proj-open-ws': async (element) => {
    const pid = Number(element.dataset.id);
    const app = element.dataset.app || 'finder';
    const res = await api('POST', `/projects/${pid}/open-workspace`, { app });
    toast(`已用 ${res.opened_by} 打开项目目录`);
  },
  'proj-fs-enter': async (element) => {
    wsState.rel = element.dataset.rel || '';
    wsState.preview = null;
    await refresh();
  },
  'proj-fs-preview': async (element) => {
    const pid = Number(element.dataset.id);
    const rel = element.dataset.rel || '';
    wsState.preview = await api('GET', `/projects/${pid}/fs/read?rel=${encodeURIComponent(rel)}`);
    await refresh();
  },
  'proj-fs-close-preview': () => {
    wsState.preview = null;
    return refresh();
  },
  'proj-fs-open': async (element) => {
    await api('POST', `/projects/${Number(element.dataset.id)}/fs/open`, { rel: element.dataset.rel || '', reveal: false });
    toast('已调用本机应用打开');
  },
  'proj-fs-reveal': async (element) => {
    await api('POST', `/projects/${Number(element.dataset.id)}/fs/open`, { rel: element.dataset.rel || '', reveal: true });
    toast('已在访达中定位');
  },
  'proj-pin-file': (element) => openPinFileModal(Number(element.dataset.id), element.dataset.rel || '', element.dataset.label || ''),
  'proj-unpin-file': async (element) => {
    await api('DELETE', `/projects/${Number(element.dataset.id)}/files/${Number(element.dataset.fid)}`);
    toast('已取消置顶');
    await refresh();
  },
  'proj-save-ver': (element) => openSaveVersionModal(Number(element.dataset.id), element.dataset.rel || '', cache.pinnedFiles || []),
  'proj-archive': (element) => openArchiveModal(Number(element.dataset.id)),
  'proj-refresh-ver': () => refresh(),
  'proj-ver-open': async (element) => {
    await api('POST', `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}/open`, { reveal: false });
    toast('已打开历史版本快照');
  },
  'proj-ver-reveal': async (element) => {
    await api('POST', `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}/open`, { reveal: true });
    toast('已在访达中显示快照文件');
  },
  'proj-ver-restore': async (element) => {
    const pid = Number(element.dataset.id);
    const vid = Number(element.dataset.vid);
    const tag = element.dataset.tag || '';
    if (!await confirmDialog({
      title: '恢复历史版本',
      text: `确定将工作区文件恢复为「${tag}」吗？恢复前系统会自动把当前文件另存一份快照，不用担心丢稿。`,
      okText: '确认恢复',
    })) return;
    await api('POST', `/projects/${pid}/versions/${vid}/restore`, {});
    toast(`已安全恢复到 ${tag}（当前版已自动备份）`);
    await refresh();
  },
  'proj-ver-delete': async (element) => {
    if (!await confirmDialog({ title: '删除版本快照', text: '确定删除这条历史版本快照吗？（不会影响当前工作区文件）' })) return;
    await api('DELETE', `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}`);
    toast('快照已删除');
    await refresh();
  },
  'proj-git-diff': (element) => openGitDiffModal(Number(element.dataset.id), element.dataset.commit || ''),
  'proj-git-ai-msg': async (element) => {
    if (!await ensureAIConfigured()) return;
    const pid = Number(element.dataset.id);
    const old = element.innerHTML;
    element.disabled = true;
    element.innerHTML = '生成中…';
    try {
      const diffRes = await api('GET', `/projects/${pid}/git/diff`);
      const aiRes = await api('POST', '/ai/assist', { scene: 'git_commit', context: diffRes.diff || '' });
      const msg = (aiRes.content || '').split('\n')[0].trim();
      const input = $('#gitCommitMsg');
      if (input && msg) {
        input.value = msg;
        toast('已生成提交说明，确认后点击提交');
      }
    } finally {
      element.disabled = false;
      element.innerHTML = old;
    }
  },
  'proj-git-commit': async (element) => {
    const pid = Number(element.dataset.id);
    const msg = ($('#gitCommitMsg')?.value || '').trim();
    if (!msg) { toast('请先输入提交说明或点「AI 生成说明」', 'err'); return; }
    await api('POST', `/projects/${pid}/git/commit`, { message: msg });
    toast('已提交新版本快照');
    await refresh();
  },
  'proj-git-sync': async (element) => {
    const pid = Number(element.dataset.id);
    const action = element.dataset.sync;
    const old = element.textContent;
    element.disabled = true;
    element.textContent = action === 'pull' ? '拉取中…' : '推送中…';
    try {
      await api('POST', `/projects/${pid}/git/sync`, { action });
      toast(action === 'pull' ? '拉取完成' : '推送完成');
      await refresh();
    } finally {
      element.disabled = false;
      element.textContent = old;
    }
  },
  'new-project-task': (element) => openTaskModal(null, { project_id: Number(element.dataset.id) }),
  'new-milestone': (element) => milestoneModal(Number(element.dataset.id)),
  'edit-milestone': (element) => milestoneModal(state.projectId, cache.milestones.get(Number(element.dataset.id))),
  'toggle-milestone': (element) => api('PUT', `/milestones/${element.dataset.id}`, { done: element.dataset.done !== '1' }).then(refresh),
  'delete-milestone': async (element) => {
    if (!await confirmDialog({ title: '删除里程碑', text: '确定删除这个里程碑吗？' })) return;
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
