import { $, I, actions, cache, esc, refresh, relTime, renderMarkdown } from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, toast } from '../components.js';
import { ensureAIConfigured } from '../ai.js';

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

function openPinFileModal(projectId, rel, currentLabel = '') {
  const defaultName = rel.split('/').pop() || rel;
  openModal({
    title: '置顶为项目核心文件',
    width: 440,
    html: `<div class="field"><label class="field-label">文件相对路径</label><input class="input" value="${esc(rel)}" disabled></div>
      <div class="field"><label class="field-label" for="pinFileLabel">备注标签（选填，例如：核心需求、报价表、入口文档）</label><input class="input" id="pinFileLabel" maxlength="80" value="${esc(currentLabel)}" placeholder="${esc(defaultName)}"></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="pinFileSave">确认置顶</button>',
    onMount(el, close) {
      $('#pinFileSave', el).addEventListener('click', (ev) =>
        submitGuard(ev.currentTarget, async () => {
          await api('POST', `/projects/${projectId}/files/pin`, {
            rel_path: rel,
            label: $('#pinFileLabel', el).value.trim(),
          });
          close();
          toast('已置顶到项目核心文件');
          await refresh();
        }),
      );
    },
  });
}

function openSaveVersionModal(projectId, rel, pinnedFiles = []) {
  const defaultRel = rel || pinnedFiles[0]?.rel_path || '';
  openModal({
    title: '保存文档版本快照',
    width: 480,
    html: `${
      rel
        ? `<div class="field"><label class="field-label">目标文件</label><input class="input" id="verRelInput" value="${esc(rel)}" readonly></div>`
        : `<div class="field"><label class="field-label" for="verRelInput">选择或输入文件相对路径</label>
          ${pinnedFiles.length ? `<select class="select" id="verRelPick" style="margin-bottom:8px">${pinnedFiles.map((f) => `<option value="${esc(f.rel_path)}">${esc(f.label || f.name)} (${esc(f.rel_path)})</option>`).join('')}</select>` : ''}
          <input class="input" id="verRelInput" value="${esc(defaultRel)}" placeholder="例如：方案/需求文档.docx">
        </div>`
    }
      <div class="field"><label class="field-label" for="verTagInput">版本号（留空自动递增，如 v1.0 → v1.1）</label><input class="input" id="verTagInput" maxlength="40" placeholder="例如：v1.0、v2.0-评审版"></div>
      <div class="field"><label class="field-label" for="verNoteInput">版本说明（选填）</label><textarea class="textarea" id="verNoteInput" rows="2" maxlength="500" placeholder="记录本次修改要点，方便日后回溯"></textarea></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="verSaveBtn">保存快照</button>',
    onMount(el, close) {
      $('#verRelPick', el)?.addEventListener('change', (e) => {
        $('#verRelInput', el).value = e.target.value;
      });
      $('#verSaveBtn', el).addEventListener('click', (ev) =>
        submitGuard(ev.currentTarget, async () => {
          const relPath = $('#verRelInput', el).value.trim();
          if (!relPath) {
            toast('请填写要保存版本的文件路径', 'err');
            return;
          }
          const res = await api('POST', `/projects/${projectId}/versions`, {
            rel_path: relPath,
            version_tag: $('#verTagInput', el).value.trim(),
            note: $('#verNoteInput', el).value.trim(),
          });
          close();
          toast(`已保存版本 ${res.item.version_tag}`);
          await refresh();
        }),
      );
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
      $('#archSaveBtn', el).addEventListener('click', (ev) =>
        submitGuard(ev.currentTarget, async () => {
          const res = await api('POST', `/projects/${projectId}/archive`, {
            version_tag: $('#archTagInput', el).value.trim(),
            note: $('#archNoteInput', el).value.trim(),
          });
          close();
          toast(`封版完成：共归档 ${res.file_count} 个文件`);
          await refresh();
        }),
      );
    },
  });
}

async function openGitDiffModal(projectId, commit = '') {
  const res = await api(
    'GET',
    `/projects/${projectId}/git/diff${commit ? `?commit=${encodeURIComponent(commit)}` : ''}`,
  );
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
    ${
      pinnedFiles.length
        ? `<div class="proj-pin-list">
      ${pinnedFiles
        .map(
          (f) => `<div class="proj-pin-row">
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
      </div>`,
        )
        .join('')}
    </div>`
        : emptyHTML(
            I.pin,
            project.local_exists
              ? '在「工作文件」中点击星标，把高频文档置顶到这里'
              : '先为项目绑定本机工作目录，即可置顶常用文件',
          )
    }
  </section>`;
}

function filesTabHTML(project) {
  if (!project.local_path || !project.local_exists) {
    return `<section class="card">${emptyHTML(
      I.folder,
      project.local_path
        ? `绑定的目录不存在：${project.local_path}`
        : '绑定本机工作目录后，可直接在此浏览文件、置顶常用文档并管理版本',
      `<button class="btn btn-primary" type="button" data-act="edit-project" data-id="${project.id}">${I.folder}绑定本机目录</button>`,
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
        ${
          rel
            ? `<button class="lkb-row lkb-up-row" type="button" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(rel.split('/').slice(0, -1).join('/'))}">
          <span class="lkb-row-icon folder">${I.chevL}</span>
          <span class="lkb-row-name">返回上一级</span>
        </button>`
            : ''
        }
        ${dirs
          .map(
            (d) => `<div class="lkb-row lkb-dir-row">
          <button class="lkb-row-main" type="button" data-act="proj-fs-enter" data-id="${project.id}" data-rel="${esc(d.rel)}">
            <span class="lkb-row-icon folder">${I.folder}</span>
            <span class="lkb-row-name">${esc(d.name)}</span>
            <span class="lkb-row-meta">文件夹 · ${relTime(d.mtime)}</span>
          </button>
          <div class="lkb-row-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(d.rel)}">打开</button>
          </div>
        </div>`,
          )
          .join('')}
        ${files
          .map((item) => {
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
          })
          .join('')}
        ${!dirs.length && !files.length ? emptyHTML(I.folderOpen, '当前文件夹为空') : ''}
      </div>
      ${
        f
          ? `<section class="lkb-preview">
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
          ${
            f.kind === 'binary'
              ? `<div class="lkb-binary-card">
            <div class="lkb-binary-badge">${esc(f.ext)}</div>
            <h3>${esc(f.name)}</h3>
            <p>${formatBytes(f.size)} · 更新于 ${relTime(f.mtime)}</p>
            <div class="kb-empty-actions">
              <button class="btn btn-primary" type="button" data-act="proj-fs-open" data-id="${project.id}" data-rel="${esc(f.rel)}">用本机应用打开</button>
              <button class="btn" type="button" data-act="proj-fs-reveal" data-id="${project.id}" data-rel="${esc(f.rel)}">在访达中显示</button>
            </div>
          </div>`
              : ''
          }
        </div>
      </section>`
          : ''
      }
    </div>
  </section>`;
}

function versionsTabHTML(project, pinnedFiles) {
  if (!project.local_path || !project.local_exists) {
    return `<section class="card">${emptyHTML(
      I.folder,
      '请先为项目绑定本机工作目录，即可自动启用 Git 版本面板或文档快照版本管理',
      `<button class="btn btn-primary" type="button" data-act="edit-project" data-id="${project.id}">${I.folder}绑定本机目录</button>`,
    )}</section>`;
  }
  const git = wsState.git;
  const versions = wsState.versions || [];

  const gitSection = git?.is_git
    ? `<section class="card" style="margin-bottom:16px">
    <div class="card-head">
      <div class="card-title">Git 版本管理 <span class="ver-branch-pill">${esc(git.branch)}</span> ${git.dirty ? `<span class="priority medium">${git.changes.length} 处未提交</span>` : '<span class="set-badge ok">工作区干净</span>'}</div>
      <div class="head-actions">
        ${git.dirty ? `<button class="btn btn-sm" type="button" data-act="proj-git-diff" data-id="${project.id}">查看差异</button>` : ''}
        ${git.has_remote ? `<button class="btn btn-sm" type="button" data-act="proj-git-sync" data-id="${project.id}" data-sync="pull">拉取 Pull</button><button class="btn btn-sm" type="button" data-act="proj-git-sync" data-id="${project.id}" data-sync="push">推送 Push</button>` : ''}
        <button class="btn btn-sm" type="button" data-act="proj-refresh-ver">刷新</button>
      </div>
    </div>
    ${
      git.dirty
        ? `<div class="proj-git-commit-box">
      <div class="lkb-path-row" style="margin-bottom:10px">
        <input class="input" id="gitCommitMsg" placeholder="输入提交说明（例如：feat: 优化首页布局）">
        <button class="btn btn-sm ai-btn" type="button" data-act="proj-git-ai-msg" data-id="${project.id}">${I.sparkle}AI 生成说明</button>
        <button class="btn btn-primary btn-sm" type="button" data-act="proj-git-commit" data-id="${project.id}">提交快照</button>
      </div>
      <div class="proj-git-changes">
        ${git.changes
          .slice(0, 15)
          .map(
            (c) =>
              `<div class="proj-git-change-item"><span class="ver-code">${esc(c.status)}</span><code>${esc(c.path)}</code></div>`,
          )
          .join('')}
        ${git.changes.length > 15 ? `<div class="save-state">其余 ${git.changes.length - 15} 项改动…</div>` : ''}
      </div>
    </div>`
        : ''
    }
    <div class="proj-git-log">
      <div class="field-label" style="margin-top:8px">最近提交记录（点击查看改动）</div>
      ${
        git.commits.length
          ? git.commits
              .map(
                (
                  c,
                ) => `<button type="button" class="proj-commit-row" data-act="proj-git-diff" data-id="${project.id}" data-commit="${esc(c.hash)}">
        <code class="ver-hash">${esc(c.short_hash)}</code>
        <span class="proj-commit-msg">${esc(c.subject)}</span>
        <span class="save-state">${esc(c.author)} · ${esc(c.date)}</span>
      </button>`,
              )
              .join('')
          : '<div class="save-state">尚无提交记录</div>'
      }
    </div>
  </section>`
    : '';

  const snapshotSection = `<section class="card">
    <div class="card-head">
      <div class="card-title">文档版本快照与目录封版 <span class="card-count">${versions.length}</span></div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" data-act="proj-archive" data-id="${project.id}">目录打包封版 (.zip)</button>
        <button class="btn btn-primary btn-sm" type="button" data-act="proj-save-ver" data-id="${project.id}" data-rel="">${I.plus}保存文件新版本</button>
      </div>
    </div>
    <p class="set-desc">适用于方案、PPT、表格、合同等非代码文档。历史快照独立归档在工作台本地，不污染原目录；恢复任意版本前会自动备份当前文件，确保不丢稿。</p>
    ${
      versions.length
        ? `<div class="proj-ver-list">
      ${versions
        .map(
          (v) => `<div class="proj-ver-row">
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
      </div>`,
        )
        .join('')}
    </div>`
        : emptyHTML(I.note, '还没有保存文档版本快照，可点右上角「保存文件新版本」或「目录打包封版」')
    }
  </section>`;

  return gitSection + snapshotSection;
}

Object.assign(actions, {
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
    await api('POST', `/projects/${Number(element.dataset.id)}/fs/open`, {
      rel: element.dataset.rel || '',
      reveal: false,
    });
    toast('已调用本机应用打开');
  },
  'proj-fs-reveal': async (element) => {
    await api('POST', `/projects/${Number(element.dataset.id)}/fs/open`, {
      rel: element.dataset.rel || '',
      reveal: true,
    });
    toast('已在访达中定位');
  },
  'proj-pin-file': (element) =>
    openPinFileModal(Number(element.dataset.id), element.dataset.rel || '', element.dataset.label || ''),
  'proj-unpin-file': async (element) => {
    await api('DELETE', `/projects/${Number(element.dataset.id)}/files/${Number(element.dataset.fid)}`);
    toast('已取消置顶');
    await refresh();
  },
  'proj-save-ver': (element) =>
    openSaveVersionModal(Number(element.dataset.id), element.dataset.rel || '', cache.pinnedFiles || []),
  'proj-archive': (element) => openArchiveModal(Number(element.dataset.id)),
  'proj-refresh-ver': () => refresh(),
  'proj-ver-open': async (element) => {
    await api(
      'POST',
      `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}/open`,
      { reveal: false },
    );
    toast('已打开历史版本快照');
  },
  'proj-ver-reveal': async (element) => {
    await api(
      'POST',
      `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}/open`,
      { reveal: true },
    );
    toast('已在访达中显示快照文件');
  },
  'proj-ver-restore': async (element) => {
    const pid = Number(element.dataset.id);
    const vid = Number(element.dataset.vid);
    const tag = element.dataset.tag || '';
    if (
      !(await confirmDialog({
        title: '恢复历史版本',
        text: `确定将工作区文件恢复为「${tag}」吗？恢复前系统会自动把当前文件另存一份快照，不用担心丢稿。`,
        okText: '确认恢复',
      }))
    )
      return;
    await api('POST', `/projects/${pid}/versions/${vid}/restore`, {});
    toast(`已安全恢复到 ${tag}（当前版已自动备份）`);
    await refresh();
  },
  'proj-ver-delete': async (element) => {
    if (
      !(await confirmDialog({
        title: '删除版本快照',
        text: '确定删除这条历史版本快照吗？（不会影响当前工作区文件）',
      }))
    )
      return;
    await api(
      'DELETE',
      `/projects/${Number(element.dataset.id)}/versions/${Number(element.dataset.vid)}`,
    );
    toast('快照已删除');
    await refresh();
  },
  'proj-git-diff': (element) =>
    openGitDiffModal(Number(element.dataset.id), element.dataset.commit || ''),
  'proj-git-ai-msg': async (element) => {
    if (!(await ensureAIConfigured())) return;
    const pid = Number(element.dataset.id);
    const old = element.innerHTML;
    element.disabled = true;
    element.innerHTML = '生成中…';
    try {
      const diffRes = await api('GET', `/projects/${pid}/git/diff`);
      const aiRes = await api('POST', '/ai/assist', {
        scene: 'git_commit',
        context: diffRes.diff || '',
      });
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
    if (!msg) {
      toast('请先输入提交说明或点「AI 生成说明」', 'err');
      return;
    }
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
});
export { wsState, filesTabHTML, versionsTabHTML, pinnedFilesCardHTML };
