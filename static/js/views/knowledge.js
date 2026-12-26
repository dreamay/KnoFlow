import { $, I, actions, cache, copyText, esc, extractHeadings, projectOptions, refresh, relTime, remember, renderMarkdown, routes } from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { ensureProjects } from './tasks.js';
import { openLocalKBAIModal, openNoteAIModal } from '../ai.js';

function loadSet(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); }
  catch (e) { return new Set(); }
}
function saveSet(key, set) {
  try { localStorage.setItem(key, JSON.stringify(Array.from(set))); } catch (e) {}
}
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ==================== Local Mounted Knowledge Base State ==================== */
const localKB = {
  tab: 'local', // 'local' | 'builtin'
  mounts: [],
  activeMountId: null,
  activeRel: '',
  listing: null, // { mount, rel, abs_path, breadcrumbs, dirs, files }
  expanded: loadSet('wb_local_kb_expanded'), // keys: `${mountId}:${rel}`
  dirCache: new Map(), // key `${mountId}:${rel}` -> dirs[]
  openFile: null, // { mount_id, rel, kind, name, abs_path, size, mtime, ext, content?, data_url? }
  fileMode: 'preview', // 'preview' | 'edit'
  fileDirty: false,
  filter: '',
};

function nodeKey(mountId, rel = '') {
  return `${mountId}:${rel || ''}`;
}

async function fetchDirChildren(mountId, rel = '', force = false) {
  const key = nodeKey(mountId, rel);
  if (!force && localKB.dirCache.has(key)) return localKB.dirCache.get(key);
  const res = await api('GET', `/kb/fs/list?mount_id=${mountId}&rel=${encodeURIComponent(rel)}`);
  localKB.dirCache.set(key, res.dirs || []);
  return res.dirs || [];
}

async function navigateLocal(mountId, rel = '', force = false) {
  localKB.activeMountId = mountId;
  localKB.activeRel = rel || '';
  localKB.filter = '';
  if (localKB.fileDirty) await saveLocalFile();
  const res = await api('GET', `/kb/fs/list?mount_id=${mountId}&rel=${encodeURIComponent(localKB.activeRel)}`);
  localKB.listing = res;
  localKB.dirCache.set(nodeKey(mountId, localKB.activeRel), res.dirs || []);
  // Auto-expand root and parent chain
  localKB.expanded.add(nodeKey(mountId, ''));
  if (localKB.activeRel) {
    const parts = localKB.activeRel.split('/');
    let acc = '';
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p;
      localKB.expanded.add(nodeKey(mountId, acc));
    }
  }
  saveSet('wb_local_kb_expanded', localKB.expanded);
  paintView();
}

async function openLocalFile(mountId, rel) {
  if (localKB.fileDirty) await saveLocalFile();
  const res = await api('GET', `/kb/fs/read?mount_id=${mountId}&rel=${encodeURIComponent(rel)}`);
  localKB.openFile = { ...res, mount_id: mountId };
  localKB.fileDirty = false;
  localKB.fileMode = res.kind === 'markdown' ? 'preview' : 'edit';
  paintView();
}

function saveLocalFile() {
  if (localKB.saving) return localKB.saving;
  const file = localKB.openFile;
  if (!file || !localKB.fileDirty) return;
  localKB.saving = writeLocalChanges(file).finally(() => { localKB.saving = null; });
  return localKB.saving;
}

async function writeLocalChanges(file) {
  while (localKB.openFile === file && localKB.fileDirty) {
    const { mount_id, rel, content, revision } = file;
    const res = await api('PUT', '/kb/fs/write', { mount_id, rel, content, revision });
    Object.assign(file, { size: res.size, mtime: res.mtime, revision: res.revision });
    if (localKB.openFile !== file) return;
    localKB.fileDirty = file.content !== content;
  }
  const badge = $('#localSaveBadge');
  if (badge) badge.textContent = '已同步到本机';
  toast('已保存到本机文件');
}

function renderLocalTreeChildren(mountId, parentRel, depth) {
  const dirs = localKB.dirCache.get(nodeKey(mountId, parentRel)) || [];
  return dirs.map((d) => {
    const key = nodeKey(mountId, d.rel);
    const isOpen = localKB.expanded.has(key);
    const isActive = localKB.activeMountId === mountId && localKB.activeRel === d.rel;
    return `<div class="kb-branch">
      <div class="kb-folder-row ${isActive ? 'active' : ''}" style="--depth:${depth}">
        <button class="kb-chevron ${isOpen ? 'open' : ''}" type="button" data-act="lkb-toggle" data-mount="${mountId}" data-rel="${esc(d.rel)}" aria-label="展开或折叠">${I.chevR}</button>
        <button class="kb-folder-main" type="button" data-act="lkb-enter" data-mount="${mountId}" data-rel="${esc(d.rel)}">
          <span class="kb-folder-icon">${isOpen ? I.folderOpen : I.folder}</span>
          <span class="kb-folder-name">${esc(d.name)}</span>
        </button>
        <div class="kb-folder-actions">
          <button class="kb-mini-btn" type="button" data-act="lkb-mkdir" data-mount="${mountId}" data-rel="${esc(d.rel)}" title="在此新建子文件夹">${I.folderPlus}</button>
          <button class="kb-mini-btn" type="button" data-act="lkb-open-native" data-mount="${mountId}" data-rel="${esc(d.rel)}" title="在访达中打开">${I.compass}</button>
        </div>
      </div>
      ${isOpen ? `<div class="kb-branch-children">${renderLocalTreeChildren(mountId, d.rel, depth + 1)}</div>` : ''}
    </div>`;
  }).join('');
}

function localSidebarHTML() {
  if (!localKB.mounts.length) {
    return `<div class="kb-tree-hint">还没有同步本机文件夹。<br>点击下方按钮，将 Mac 上的任意文件夹同步到工作台，随时浏览、新建子目录并用本机应用打开文件。</div>
      <button class="btn btn-primary btn-sm" style="width:100%;margin-top:8px" type="button" data-act="lkb-add-mount">${I.folderPlus}添加本机文件夹</button>`;
  }
  return `<div class="kb-tree-section-head">
      <span>本机同步目录</span>
      <button class="kb-mini-btn" type="button" data-act="lkb-add-mount" title="添加本机文件夹">${I.folderPlus}</button>
    </div>
    <div class="kb-tree-list">
      ${localKB.mounts.map((m) => {
        const key = nodeKey(m.id, '');
        const isOpen = localKB.expanded.has(key);
        const isActive = localKB.activeMountId === m.id && localKB.activeRel === '';
        return `<div class="kb-branch kb-mount-root">
          <div class="kb-folder-row ${isActive ? 'active' : ''}" style="--depth:0">
            <button class="kb-chevron ${isOpen ? 'open' : ''}" type="button" data-act="lkb-toggle" data-mount="${m.id}" data-rel="" aria-label="展开或折叠">${I.chevR}</button>
            <button class="kb-folder-main" type="button" data-act="lkb-enter" data-mount="${m.id}" data-rel="" title="${esc(m.root_path)}">
              <span class="kb-folder-icon">${isOpen ? I.folderOpen : I.folder}</span>
              <span class="kb-folder-name">${esc(m.name)}</span>
              ${!m.exists ? '<span class="lkb-missing">缺失</span>' : ''}
            </button>
            <div class="kb-folder-actions">
              <button class="kb-mini-btn" type="button" data-act="lkb-mkdir" data-mount="${m.id}" data-rel="" title="新建子文件夹">${I.folderPlus}</button>
              <button class="kb-mini-btn" type="button" data-act="lkb-open-native" data-mount="${m.id}" data-rel="" title="在访达中打开">${I.compass}</button>
              <button class="kb-mini-btn" type="button" data-act="lkb-rename-mount" data-id="${m.id}" title="重命名显示名">${I.edit}</button>
              <button class="kb-mini-btn danger" type="button" data-act="lkb-remove-mount" data-id="${m.id}" title="取消同步（不删除本机文件）">${I.trash}</button>
            </div>
          </div>
          ${isOpen ? `<div class="kb-branch-children">${renderLocalTreeChildren(m.id, '', 1)}</div>` : ''}
        </div>`;
      }).join('')}
    </div>`;
}

function localFilePreviewHTML() {
  const f = localKB.openFile;
  if (!f) return '';
  return `<section class="lkb-preview">
    <header class="lkb-preview-head">
      <div class="lkb-preview-title">
        <span class="lkb-ext-badge">${esc(f.ext)}</span>
        <strong title="${esc(f.abs_path)}">${esc(f.name)}</strong>
        <span class="save-state" id="localSaveBadge">${localKB.fileDirty ? '未保存' : formatBytes(f.size)}</span>
      </div>
      <div class="lkb-preview-actions">
        ${f.kind === 'markdown' ? `<div class="seg"><button type="button" data-act="lkb-file-mode" data-mode="preview" class="${localKB.fileMode === 'preview' ? 'active' : ''}">预览</button><button type="button" data-act="lkb-file-mode" data-mode="edit" class="${localKB.fileMode === 'edit' ? 'active' : ''}">编辑</button></div>` : ''}
        ${(f.kind === 'markdown' || f.kind === 'text') ? `<button class="btn btn-sm ai-btn" type="button" data-act="lkb-ai-file">${I.sparkle}AI 问此文档</button><button class="btn btn-sm ai-btn" type="button" data-act="lkb-ai-write">${I.sparkle}AI 写作</button><button class="btn btn-sm" type="button" data-act="lkb-save-file">保存</button><button class="btn btn-sm" type="button" data-act="lkb-reload-file">重新读取</button>` : ''}
        <button class="btn btn-primary btn-sm" type="button" data-act="lkb-open-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">用本机应用打开</button>
        <button class="btn btn-sm" type="button" data-act="lkb-reveal-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">访达中显示</button>
        <button class="icon-btn" type="button" data-act="lkb-close-preview" aria-label="关闭预览">${I.x}</button>
      </div>
    </header>
    <div class="lkb-preview-body">
      ${f.kind === 'image' ? `<div class="lkb-img-wrap"><img src="${f.data_url}" alt="${esc(f.name)}"></div>` : ''}
      ${f.kind === 'markdown' && localKB.fileMode === 'preview' ? `<article class="md">${renderMarkdown(f.content)}</article>` : ''}
      ${(f.kind === 'markdown' && localKB.fileMode === 'edit') || f.kind === 'text' ? `<textarea class="lkb-editor" id="localFileEditor">${esc(f.content)}</textarea>` : ''}
      ${f.kind === 'binary' ? `<div class="lkb-binary-card">
        <div class="lkb-binary-badge">${esc(f.ext)}</div>
        <h3>${esc(f.name)}</h3>
        <p>${formatBytes(f.size)} · 更新于 ${relTime(f.mtime)}</p>
        <div class="lkb-binary-path">${esc(f.abs_path)}</div>
        <div class="kb-empty-actions">
          <button class="btn btn-primary" type="button" data-act="lkb-open-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">调用本机应用程序打开</button>
          <button class="btn" type="button" data-act="lkb-reveal-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">在访达中显示</button>
        </div>
      </div>` : ''}
    </div>
  </section>`;
}

function localWorkspaceHTML() {
  if (!localKB.mounts.length || !localKB.listing) {
    return `<section class="card kb-workspace kb-empty-state">
      ${emptyHTML(I.folder, '添加一个本机文件夹，即可在工作台实时同步浏览、新建子目录并直接调用 Mac 本地应用打开文件', `<div class="kb-empty-actions"><button class="btn btn-primary" type="button" data-act="lkb-add-mount">${I.folderPlus}添加本机文件夹</button></div>`)}
    </section>`;
  }
  const { mount, rel, breadcrumbs, dirs, files } = localKB.listing;
  const q = localKB.filter.trim().toLowerCase();
  const shownDirs = q ? dirs.filter((d) => d.name.toLowerCase().includes(q)) : dirs;
  const shownFiles = q ? files.filter((f) => f.name.toLowerCase().includes(q)) : files;

  return `<section class="card kb-workspace lkb-workspace">
    <div class="kb-topbar">
      <div class="kb-breadcrumb">
        ${breadcrumbs.map((b, idx) => `${idx > 0 ? '<i class="kb-crumb-sep">/</i>' : ''}<button type="button" class="lkb-crumb-btn" data-act="lkb-enter" data-mount="${mount.id}" data-rel="${esc(b.rel)}">${esc(b.name)}</button>`).join('')}
      </div>
      <div class="note-tools">
        <div class="search-box lkb-filter">${I.search}<input class="input" id="lkbFilter" placeholder="筛选当前目录…" value="${esc(localKB.filter)}"></div>
        <button class="btn btn-sm" type="button" data-act="lkb-search">${I.search}全库搜索</button>
        <button class="btn btn-sm ai-btn" type="button" data-act="lkb-ai-dir" data-mount="${mount.id}" data-rel="${esc(rel)}">${I.sparkle}AI 问目录</button>
        <button class="btn btn-sm" type="button" data-act="lkb-mkdir" data-mount="${mount.id}" data-rel="${esc(rel)}">${I.folderPlus}新建文件夹</button>
        <button class="btn btn-sm" type="button" data-act="lkb-new-file" data-mount="${mount.id}" data-rel="${esc(rel)}">${I.plus}新建文档</button>
        <button class="btn btn-sm" type="button" data-act="lkb-refresh">刷新</button>
        <button class="btn btn-sm" type="button" data-act="lkb-open-native" data-mount="${mount.id}" data-rel="${esc(rel)}">访达打开</button>
      </div>
    </div>

    <div class="lkb-content-grid ${localKB.openFile ? 'has-preview' : ''}">
      <div class="lkb-list-pane">
        ${rel ? `<button class="lkb-row lkb-up-row" type="button" data-act="lkb-enter" data-mount="${mount.id}" data-rel="${esc(rel.split('/').slice(0, -1).join('/'))}">
          <span class="lkb-row-icon folder">${I.chevL}</span>
          <span class="lkb-row-name">返回上一级</span>
          <span class="lkb-row-meta"></span>
        </button>` : ''}

        ${shownDirs.map((d) => `<div class="lkb-row lkb-dir-row">
          <button class="lkb-row-main" type="button" data-act="lkb-enter" data-mount="${mount.id}" data-rel="${esc(d.rel)}">
            <span class="lkb-row-icon folder">${I.folder}</span>
            <span class="lkb-row-name">${esc(d.name)}</span>
            <span class="lkb-row-meta">文件夹 · ${relTime(d.mtime)}</span>
          </button>
          <div class="lkb-row-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-act="lkb-open-native" data-mount="${mount.id}" data-rel="${esc(d.rel)}">访达打开</button>
          </div>
        </div>`).join('')}

        ${shownFiles.map((f) => {
          const active = localKB.openFile && localKB.openFile.mount_id === mount.id && localKB.openFile.rel === f.rel;
          return `<div class="lkb-row lkb-file-row ${active ? 'active' : ''}">
            <button class="lkb-row-main" type="button" data-act="lkb-select-file" data-mount="${mount.id}" data-rel="${esc(f.rel)}" data-previewable="${f.is_text || f.is_image ? '1' : '0'}">
              <span class="lkb-ext-badge small">${esc(f.ext)}</span>
              <span class="lkb-row-name">${esc(f.name)}</span>
              <span class="lkb-row-meta">${formatBytes(f.size)} · ${relTime(f.mtime)}</span>
            </button>
            <div class="lkb-row-actions">
              <button class="btn btn-sm" type="button" data-act="lkb-open-native" data-mount="${mount.id}" data-rel="${esc(f.rel)}" title="使用本机默认程序打开">打开</button>
              <button class="icon-btn" type="button" data-act="lkb-reveal-native" data-mount="${mount.id}" data-rel="${esc(f.rel)}" title="在访达中显示">${I.folder}</button>
            </div>
          </div>`;
        }).join('')}

        ${!shownDirs.length && !shownFiles.length ? emptyHTML(I.folderOpen, q ? '当前目录没有匹配项' : '此文件夹为空，可点击上方新建子文件夹或 Markdown 文档') : ''}
      </div>
      ${localFilePreviewHTML()}
    </div>
  </section>`;
}

function openAddMountModal() {
  openModal({
    title: '添加本机同步文件夹',
    width: 520,
    html: `<div class="field">
        <label class="field-label" for="mountPath">本机文件夹路径</label>
        <div class="lkb-path-row">
          <input class="input" id="mountPath" placeholder="/Users/dreamsong/Documents/知识库">
          <button class="btn" type="button" id="mountPickBtn">${I.folder}从访达选择</button>
        </div>
        <div class="field-hint">工作台将实时同步该目录的文件夹与文件，不会移动或删除你的原始文件。</div>
      </div>
      <div class="field">
        <label class="field-label" for="mountName">显示名称（选填）</label>
        <input class="input" id="mountName" maxlength="60" placeholder="默认使用文件夹原名">
      </div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="mountSaveBtn">添加并同步</button>',
    onMount(el, close) {
      $('#mountPickBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const picked = await api('POST', '/kb/mounts/pick', {});
        if (picked.cancelled) return;
        $('#mountPath', el).value = picked.path;
        if (!$('#mountName', el).value.trim()) $('#mountName', el).value = picked.name;
      }));
      $('#mountSaveBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const path = $('#mountPath', el).value.trim();
        const name = $('#mountName', el).value.trim();
        if (!path) { toast('请选择或输入本机文件夹路径', 'err'); return; }
        const res = await api('POST', '/kb/mounts', { path, name });
        close();
        toast(`已同步目录「${res.item.name}」`);
        await loadLocalMounts(res.item.id);
      }));
    },
  });
}

function openMkdirModal(mountId, rel) {
  openModal({
    title: '在本机新建文件夹',
    width: 420,
    html: `<div class="field"><label class="field-label" for="mkdirName">文件夹名称</label><input class="input" id="mkdirName" maxlength="100" placeholder="例如：方案评审、产品文档、2026复盘"></div>
      <div class="field-hint">将在本机硬盘的当前目录中真实创建该文件夹，并立即同步显示在左侧目录树。</div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="mkdirSave">创建</button>',
    onMount(el, close) {
      const save = (ev) => submitGuard(ev.currentTarget || $('#mkdirSave', el), async () => {
        const name = $('#mkdirName', el).value.trim();
        if (!name) { toast('请输入文件夹名称', 'err'); return; }
        await api('POST', '/kb/fs/mkdir', { mount_id: mountId, rel, name });
        close();
        toast(`已创建文件夹「${name}」`);
        await fetchDirChildren(mountId, rel, true);
        await navigateLocal(mountId, rel, true);
      });
      $('#mkdirSave', el).addEventListener('click', save);
      $('#mkdirName', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') save(e); });
    },
  });
}

function openNewFileModal(mountId, rel) {
  openModal({
    title: '在本机新建文档',
    width: 420,
    html: `<div class="field"><label class="field-label" for="newFileName">文件名（默认 .md）</label><input class="input" id="newFileName" maxlength="100" placeholder="例如：项目架构笔记.md"></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="newFileSave">创建并打开</button>',
    onMount(el, close) {
      const save = (ev) => submitGuard(ev.currentTarget || $('#newFileSave', el), async () => {
        const name = $('#newFileName', el).value.trim();
        if (!name) { toast('请输入文件名', 'err'); return; }
        const res = await api('POST', '/kb/fs/create-file', { mount_id: mountId, rel, name });
        close();
        toast(`已创建「${res.name}」`);
        await navigateLocal(mountId, rel, true);
        await openLocalFile(mountId, res.rel);
        localKB.fileMode = 'edit';
        paintView();
      });
      $('#newFileSave', el).addEventListener('click', save);
      $('#newFileName', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') save(e); });
    },
  });
}

function openLocalKBSearchModal() {
  openModal({
    title: '本机知识库全库搜索',
    width: 640,
    html: `<div class="field">
        <div class="lkb-path-row">
          <input class="input" id="lkbSearchInput" placeholder="搜索所有同步文件夹中的文件名或文档正文…">
          <button class="btn btn-primary" type="button" id="lkbSearchBtn">${I.search}搜索</button>
        </div>
        <div class="field-hint">支持跨目录检索文件名，以及 Markdown / 文本 / 代码文件正文内容</div>
      </div>
      <div id="lkbSearchResults" class="lkb-search-list"><div class="save-state">输入关键词后回车开始检索</div></div>`,
    foot: '<button class="btn" type="button" data-close>关闭</button>',
    onMount(el, close) {
      const input = $('#lkbSearchInput', el);
      const box = $('#lkbSearchResults', el);
      const run = async () => {
        const q = input.value.trim();
        if (!q) { box.innerHTML = '<div class="save-state">请输入搜索关键词</div>'; return; }
        box.innerHTML = '<div class="save-state">正在检索本机文件…</div>';
        const res = await api('GET', `/kb/fs/search?q=${encodeURIComponent(q)}`);
        const items = res.items || [];
        if (!items.length) {
          box.innerHTML = '<div class="save-state">没有找到匹配的本机文件</div>';
          return;
        }
        box.innerHTML = items.map((item) => `<button type="button" class="lkb-search-hit" data-mount="${item.mount_id}" data-rel="${esc(item.rel)}">
          <div class="lkb-hit-head">
            <span class="lkb-ext-badge small">${esc(item.ext)}</span>
            <strong>${esc(item.name)}</strong>
            <span class="save-state">${esc(item.mount_name)} / ${esc(item.rel)}</span>
          </div>
          ${item.snippet ? `<div class="lkb-hit-snippet">${esc(item.snippet)}</div>` : ''}
        </button>`).join('');
        box.querySelectorAll('.lkb-search-hit').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const mountId = Number(btn.dataset.mount);
            const rel = btn.dataset.rel || '';
            close();
            const parts = rel.split('/');
            const dirRel = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
            await navigateLocal(mountId, dirRel, true);
            await openLocalFile(mountId, rel);
          });
        });
      };
      $('#lkbSearchBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, run));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submitGuard($('#lkbSearchBtn', el), run); });
      input.focus();
    },
  });
}

async function loadLocalMounts(preferMountId = null) {
  const data = await api('GET', '/kb/mounts');
  localKB.mounts = data.items || [];
  if (!localKB.mounts.length) {
    localKB.activeMountId = null;
    localKB.listing = null;
    localKB.openFile = null;
    paintView();
    return;
  }
  const targetId = preferMountId || (localKB.mounts.some((m) => m.id === localKB.activeMountId) ? localKB.activeMountId : localKB.mounts[0].id);
  const rel = preferMountId ? '' : localKB.activeRel;
  // Preload root folders for expanded mounts
  await Promise.all(localKB.mounts.map((m) => {
    if (localKB.expanded.has(nodeKey(m.id, '')) || m.id === targetId) {
      return fetchDirChildren(m.id, '', true).catch(() => []);
    }
    return Promise.resolve();
  }));
  await navigateLocal(targetId, rel, true);
}

/* ==================== Built-in SQLite Notes State ==================== */
const kb = {
  folders: [],
  list: [],
  current: null,
  scope: 'all',
  expanded: loadSet('wb_kb_expanded'),
  mode: window.innerWidth > 1100 ? 'split' : 'edit',
  dirty: false,
  query: '',
  timer: null,
  saving: null,
  revision: 0,
};

function saveStatus(text) {
  const el = $('#noteSaveState');
  if (el) el.textContent = text;
}
function childrenOf(parentId) { return kb.folders.filter((f) => (f.parent_id ?? null) === (parentId ?? null)); }
function docsInFolder(folderId) { return kb.list.filter((n) => (n.folder_id ?? null) === (folderId ?? null)); }
function recursiveDocCount(folderId) {
  let total = docsInFolder(folderId).length;
  childrenOf(folderId).forEach((c) => { total += recursiveDocCount(c.id); });
  return total;
}
function folderOptionsHTML(selectedId, excludeId = null) {
  const excluded = new Set();
  if (excludeId != null) {
    const walk = (id) => { excluded.add(id); childrenOf(id).forEach((c) => walk(c.id)); };
    walk(Number(excludeId));
  }
  const rows = [];
  const visit = (pid, depth) => {
    childrenOf(pid).forEach((f) => {
      if (excluded.has(f.id)) return;
      rows.push(`<option value="${f.id}" ${Number(selectedId) === f.id ? 'selected' : ''}>${depth > 0 ? `${'　'.repeat(depth)}└ ` : ''}${esc(f.name)}</option>`);
      visit(f.id, depth + 1);
    });
  };
  visit(null, 0);
  return `<option value="">未归档（根目录）</option>${rows.join('')}`;
}
function treeDocRowHTML(note, depth) {
  const active = kb.current && kb.current.id === note.id;
  return `<button class="kb-tree-doc ${active ? 'active' : ''}" type="button" data-act="select-note" data-id="${note.id}" style="--depth:${depth}">
    <span class="kb-tree-doc-icon">${note.pinned ? I.pin : I.note}</span>
    <span class="kb-tree-doc-title">${esc(note.title || '未命名文档')}</span>
  </button>`;
}
function builtinFolderBranchHTML(folder, depth = 0) {
  const isOpen = kb.expanded.has(folder.id);
  const subFolders = childrenOf(folder.id);
  const docs = docsInFolder(folder.id);
  const count = recursiveDocCount(folder.id);
  return `<div class="kb-branch">
    <div class="kb-folder-row ${kb.scope === folder.id ? 'active' : ''}" style="--depth:${depth}">
      <button class="kb-chevron ${isOpen ? 'open' : ''}" type="button" data-act="kb-toggle-folder" data-id="${folder.id}">${I.chevR}</button>
      <button class="kb-folder-main" type="button" data-act="kb-select-folder" data-id="${folder.id}">
        <span class="kb-folder-icon">${isOpen ? I.folderOpen : I.folder}</span>
        <span class="kb-folder-name">${esc(folder.name)}</span>
        <span class="kb-folder-count">${count || ''}</span>
      </button>
      <div class="kb-folder-actions">
        <button class="kb-mini-btn" type="button" data-act="new-note-in" data-folder-id="${folder.id}" title="新建文档">${I.plus}</button>
        <button class="kb-mini-btn" type="button" data-act="kb-new-folder" data-parent-id="${folder.id}" title="新建子文件夹">${I.folderPlus}</button>
        <button class="kb-mini-btn danger" type="button" data-act="kb-delete-folder" data-id="${folder.id}" title="删除">${I.trash}</button>
      </div>
    </div>
    ${isOpen ? `<div class="kb-branch-children">${subFolders.map((c) => builtinFolderBranchHTML(c, depth + 1)).join('')}${docs.map((d) => treeDocRowHTML(d, depth + 1)).join('')}</div>` : ''}
  </div>`;
}
function builtinSidebarHTML() {
  const unfiled = docsInFolder(null);
  return `<div class="kb-smart-views">
      <button class="kb-smart-item ${kb.scope === 'all' ? 'active' : ''}" type="button" data-act="kb-scope" data-scope="all"><span>${I.book}全部笔记</span><span class="count">${kb.list.length}</span></button>
      <button class="kb-smart-item ${kb.scope === 'pinned' ? 'active' : ''}" type="button" data-act="kb-scope" data-scope="pinned"><span>${I.pin}置顶星标</span><span class="count">${kb.list.filter((n) => n.pinned).length}</span></button>
    </div>
    <div class="kb-tree-section">
      <div class="kb-tree-section-head"><span>内置目录</span><button class="kb-mini-btn" type="button" data-act="kb-new-folder">${I.folderPlus}</button></div>
      <div class="kb-tree-list">${childrenOf(null).map((f) => builtinFolderBranchHTML(f, 0)).join('')}</div>
      <div class="kb-flat-docs">${unfiled.map((d) => treeDocRowHTML(d, 0)).join('')}</div>
    </div>`;
}
function builtinEditorHTML() {
  const note = kb.current;
  if (!note) return `<section class="card kb-workspace kb-empty-state">${emptyHTML(I.note, '新建一篇内置笔记，支持项目关联与周报汇总', `<button class="btn btn-primary" type="button" data-act="new-note">${I.plus}新建笔记</button>`)}</section>`;
  return `<section class="card kb-workspace">
    <div class="kb-topbar">
      <div class="kb-breadcrumb"><span>内置笔记</span></div>
      <div class="note-tools">
        <span class="save-state" id="noteSaveState">${kb.dirty ? '等待保存' : '已保存'}</span>
        <button class="btn btn-sm ai-btn" type="button" data-act="note-ai-write">${I.sparkle}AI 写作</button>
        <div class="seg">
          <button type="button" data-act="note-mode" data-mode="edit" class="${kb.mode === 'edit' ? 'active' : ''}">编辑</button>
          <button type="button" data-act="note-mode" data-mode="split" class="${kb.mode === 'split' ? 'active' : ''}">分屏</button>
          <button type="button" data-act="note-mode" data-mode="preview" class="${kb.mode === 'preview' ? 'active' : ''}">阅读</button>
        </div>
        <button class="icon-btn ${note.pinned ? 'is-pinned' : ''}" type="button" data-act="note-pin">${I.pin}</button>
        <button class="icon-btn danger" type="button" data-act="delete-note">${I.trash}</button>
      </div>
    </div>
    <div class="kb-doc-header">
      <input class="note-title" id="noteTitle" maxlength="120" placeholder="输入笔记标题…" value="${esc(note.title)}">
      <div class="kb-meta-bar">
        <label class="kb-meta-pill">${I.folder}<select class="kb-inline-select" id="noteFolder">${folderOptionsHTML(note.folder_id)}</select></label>
        <label class="kb-meta-pill">${I.flag}<select class="kb-inline-select" id="noteProject">${projectOptions(note.project_id)}</select></label>
        <label class="kb-meta-pill kb-tag-pill">${I.tag}<input id="noteTags" placeholder="标签，逗号分隔" value="${esc(note.tags)}"></label>
      </div>
    </div>
    <div class="kb-body mode-${kb.mode}">
      ${kb.mode === 'edit' ? `<textarea class="note-content" id="noteContent" placeholder="用 Markdown 记录想法与总结…">${esc(note.content)}</textarea>` : ''}
      ${kb.mode === 'split' ? `<textarea class="note-content kb-split-edit" id="noteContent">${esc(note.content)}</textarea><div class="md kb-split-preview" id="notePreview">${renderMarkdown(note.content)}</div>` : ''}
      ${kb.mode === 'preview' ? `<div class="kb-reading-wrap"><article class="md" id="notePreview">${renderMarkdown(note.content)}</article></div>` : ''}
    </div>
  </section>`;
}

function syncFieldsOnly() {
  if (!kb.current) return;
  if ($('#noteTitle')) kb.current.title = $('#noteTitle').value;
  if ($('#noteContent')) kb.current.content = $('#noteContent').value;
  if ($('#noteTags')) kb.current.tags = $('#noteTags').value;
  if ($('#noteProject')) kb.current.project_id = $('#noteProject').value ? Number($('#noteProject').value) : null;
  if ($('#noteFolder')) kb.current.folder_id = $('#noteFolder').value ? Number($('#noteFolder').value) : null;
}
function syncEditor() {
  if (!kb.current) return;
  syncFieldsOnly();
  const preview = $('#notePreview');
  if (preview && kb.mode === 'split') preview.innerHTML = renderMarkdown(kb.current.content);
  kb.revision++;
  kb.dirty = true;
  saveStatus('等待保存');
  clearTimeout(kb.timer);
  kb.timer = setTimeout(() => guard(saveCurrentNote), 600);
}
function saveCurrentNote() {
  clearTimeout(kb.timer);
  if (kb.saving) return kb.saving;
  if (!kb.current || !kb.dirty) return;
  kb.saving = writeNoteChanges(kb.current)
    .catch(error => {
      saveStatus('保存失败，按 ⌘/Ctrl + S 重试');
      throw error;
    })
    .finally(() => { kb.saving = null; });
  return kb.saving;
}

async function writeNoteChanges(note) {
  // All navigation and manual saves await the same queue, including edits made in flight.
  while (kb.current === note && kb.dirty) {
    const revision = kb.revision;
    saveStatus('保存中…');
    const payload = {
      title: note.title.trim() || '未命名文档', content: note.content, tags: note.tags,
      pinned: note.pinned ? 1 : 0, project_id: note.project_id || null, folder_id: note.folder_id || null,
    };
    const { item } = note.id
      ? await api('PUT', `/articles/${note.id}`, payload)
      : await api('POST', '/articles', payload);
    if (kb.current !== note) return;
    note.id = item.id;
    if (revision !== kb.revision) continue;
    Object.assign(note, item);
    kb.dirty = false;
    kb.list = [note, ...kb.list.filter(n => n.id !== note.id)].sort((a, b) => b.pinned - a.pinned);
    saveStatus('已保存');
    const tree = $('#kbTreeContainer');
    if (tree && localKB.tab === 'builtin') tree.innerHTML = builtinSidebarHTML();
  }
}

function flushEdits() {
  return localKB.tab === 'local' ? saveLocalFile() : saveCurrentNote();
}

window.addEventListener?.('beforeunload', event => {
  if (!kb.dirty && !localKB.fileDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

function paintView() {
  const isLocal = localKB.tab === 'local';
  $('#view').innerHTML = `${pageHead(
    '知识库',
    isLocal ? '直接同步 Mac 本机文件夹，支持新建子目录、实时预览并调用本机应用打开任意文件' : '工作台内置 Markdown 笔记，支持关联项目与周报自动汇总',
    `<div class="seg">
       <button type="button" data-act="kb-tab" data-tab="local" class="${isLocal ? 'active' : ''}">本机目录库</button>
       <button type="button" data-act="kb-tab" data-tab="builtin" class="${!isLocal ? 'active' : ''}">内置笔记</button>
     </div>
     ${isLocal
       ? `<button class="btn btn-primary" data-act="lkb-add-mount" type="button">${I.folderPlus}添加本机文件夹</button>`
       : `<button class="btn btn-primary" data-act="new-note" type="button">${I.plus}新建笔记</button>`}`
  )}
  <div class="kb-layout">
    <aside class="card kb-sidebar">
      <div id="kbTreeContainer" class="kb-tree-scroll">${isLocal ? localSidebarHTML() : builtinSidebarHTML()}</div>
    </aside>
    ${isLocal ? localWorkspaceHTML() : builtinEditorHTML()}
  </div>`;

  if (isLocal) {
    $('#lkbFilter')?.addEventListener('input', (e) => {
      localKB.filter = e.target.value;
      paintView();
      const input = $('#lkbFilter');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    });
    $('#localFileEditor')?.addEventListener('input', (e) => {
      if (localKB.openFile) {
        localKB.openFile.content = e.target.value;
        localKB.fileDirty = true;
        const badge = $('#localSaveBadge');
        if (badge) badge.textContent = '未保存';
      }
    });
  } else {
    ['noteTitle', 'noteContent', 'noteTags'].forEach((id) => $('#' + id)?.addEventListener('input', syncEditor));
    $('#noteProject')?.addEventListener('change', syncEditor);
    $('#noteFolder')?.addEventListener('change', syncEditor);
  }
}

export async function renderNotes(params) {
  await flushEdits();
  await ensureProjects();
  const requestedMount = Number(params?.get('mount_id'));
  const requestedRel = params?.get('rel') || '';
  if (requestedMount) {
    localKB.tab = 'local';
    const parts = requestedRel.split('/').filter(Boolean);
    const dirRel = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    await loadLocalMounts(requestedMount);
    await navigateLocal(requestedMount, dirRel, true);
    if (requestedRel) await openLocalFile(requestedMount, requestedRel);
    return;
  }
  const requested = Number(params?.get('id'));
  if (requested) {
    localKB.tab = 'builtin';
    const [a, f] = await Promise.all([api('GET', '/articles'), api('GET', '/kb/folders')]);
    kb.list = a.items;
    kb.folders = f.items;
    kb.current = kb.list.find((n) => n.id === requested) || kb.list[0] || null;
    paintView();
    return;
  }
  if (localKB.tab === 'local') {
    await loadLocalMounts();
  } else {
    const [a, f] = await Promise.all([api('GET', '/articles'), api('GET', '/kb/folders')]);
    kb.list = a.items;
    kb.folders = f.items;
    if (!kb.current) kb.current = kb.list[0] || null;
    paintView();
  }
}

/* ==================== Links / Resources ==================== */
async function openLinkModal(link = null) {
  await ensureProjects();
  const isNew = !link;
  const item = link || { name: '', url: '', description: '', group_name: '', project_id: null };
  openModal({
    title: isNew ? '添加资源' : '编辑资源',
    html: `<div class="field"><label class="field-label" for="linkName">名称</label><input class="input" id="linkName" maxlength="60" value="${esc(item.name)}"></div>
      <div class="field"><label class="field-label" for="linkUrl">网址或本地路径</label><input class="input" id="linkUrl" maxlength="1000" value="${esc(item.url)}" placeholder="https://… 或 /Users/…"></div>
      <div class="form-grid"><div class="field"><label class="field-label" for="linkGroup">分组</label><input class="input" id="linkGroup" maxlength="30" value="${esc(item.group_name)}"></div><div class="field"><label class="field-label" for="linkProject">关联项目</label><select class="select" id="linkProject">${projectOptions(item.project_id)}</select></div></div>
      <div class="field"><label class="field-label" for="linkDesc">描述</label><input class="input" id="linkDesc" maxlength="200" value="${esc(item.description)}"></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="linkSave">保存</button>',
    onMount(element, close) {
      $('#linkSave', element).addEventListener('click', (event) => submitGuard(event.currentTarget, async () => {
        let url = $('#linkUrl', element).value.trim();
        const name = $('#linkName', element).value.trim();
        if (!name || !url) { toast('请填写名称与地址', 'err'); return; }
        if (!/^https?:\/\//i.test(url) && !/^(\/|~|[a-zA-Z]:\\)/.test(url) && /^[^\s]+\.[^\s/]+/.test(url)) url = 'https://' + url;
        const payload = { name, url, group_name: $('#linkGroup', element).value || '常用', project_id: $('#linkProject', element).value || null, description: $('#linkDesc', element).value };
        if (isNew) await api('POST', '/links', payload);
        else await api('PUT', `/links/${link.id}`, payload);
        close();
        toast('资源已保存');
        await refresh();
      }));
    },
  });
}

function linkCard(link) {
  const isUrl = /^https?:\/\//i.test(link.url);
  const project = cache.projects.get(link.project_id);
  return `<article class="card link-card" data-act="open-link" data-id="${link.id}" tabindex="0">
    <span class="link-icon">${isUrl ? esc(link.name.charAt(0).toUpperCase()) : I.folder}</span>
    <div class="link-info">
      <div class="link-name">${esc(link.name)}</div>
      <div class="link-desc">${esc(link.description || project?.name || '')}</div>
      <div class="link-url">${esc(link.url)}</div>
    </div>
    <div class="link-actions">
      <button class="icon-btn" data-act="copy-link" data-id="${link.id}" type="button">${I.copy}</button>
      <button class="icon-btn" data-act="edit-link" data-id="${link.id}" type="button">${I.edit}</button>
      <button class="icon-btn danger" data-act="delete-link" data-id="${link.id}" type="button">${I.trash}</button>
    </div>
  </article>`;
}

export async function renderLinks() {
  await ensureProjects();
  const data = await api('GET', '/links');
  remember('links', data.items);
  const groups = new Map();
  data.items.forEach((link) => {
    const group = link.group_name || '常用';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(link);
  });
  $('#view').innerHTML = `${pageHead('资源导航', '高频站点、本地工程目录与核心文档一步直达', `<button class="btn btn-primary" data-act="new-link" type="button">${I.plus}添加资源</button>`)}
    ${Array.from(groups.entries()).map(([group, links]) => `<h2 class="section-title">${esc(group)} <span class="count">${links.length}</span></h2><div class="link-grid">${links.map(linkCard).join('')}</div>`).join('') || emptyHTML(I.compass, '添加常用网站或本地目录')}`;
}

Object.assign(actions, {
  'kb-tab': async (el) => {
    await flushEdits();
    localKB.tab = el.dataset.tab;
    await renderNotes();
  },
  'lkb-add-mount': () => openAddMountModal(),
  'lkb-rename-mount': (el) => {
    const m = localKB.mounts.find((x) => x.id === Number(el.dataset.id));
    if (!m) return;
    openModal({
      title: '重命名目录显示名',
      width: 400,
      html: `<div class="field"><label class="field-label" for="renameMountInput">显示名称（不修改本机真实目录名）</label><input class="input" id="renameMountInput" maxlength="60" value="${esc(m.name)}"></div>`,
      foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="renameMountSave">保存</button>',
      onMount(modal, close) {
        $('#renameMountSave', modal).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
          const name = $('#renameMountInput', modal).value.trim();
          if (!name) return;
          await api('PUT', `/kb/mounts/${m.id}`, { name });
          close();
          toast('显示名称已更新');
          await loadLocalMounts(m.id);
        }));
      },
    });
  },
  'lkb-remove-mount': async (el) => {
    const m = localKB.mounts.find((x) => x.id === Number(el.dataset.id));
    if (!m) return;
    if (!await confirmDialog({ title: '取消同步目录', text: `确定从工作台移除「${m.name}」吗？你的本机硬盘文件夹和文件完全不会被删除。`, okText: '移除同步' })) return;
    await saveLocalFile();
    if (localKB.openFile?.mount_id === m.id) localKB.openFile = null;
    await api('DELETE', `/kb/mounts/${m.id}`);
    toast('已取消同步');
    await loadLocalMounts();
  },
  'lkb-toggle': async (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    const key = nodeKey(mountId, rel);
    if (localKB.expanded.has(key)) {
      localKB.expanded.delete(key);
    } else {
      localKB.expanded.add(key);
      await fetchDirChildren(mountId, rel, true);
    }
    saveSet('wb_local_kb_expanded', localKB.expanded);
    paintView();
  },
  'lkb-enter': async (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    await saveLocalFile();
    localKB.openFile = null;
    await navigateLocal(mountId, rel, true);
  },
  'lkb-search': () => openLocalKBSearchModal(),
  'lkb-ai-dir': (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    const mount = localKB.mounts.find((m) => m.id === mountId);
    const label = rel ? rel.split('/').pop() : (mount?.name || '当前目录');
    return openLocalKBAIModal({ mountId, rel, isFile: false, label });
  },
  'lkb-ai-file': () => {
    const f = localKB.openFile;
    if (!f) return;
    return openLocalKBAIModal({ mountId: f.mount_id, rel: f.rel, isFile: true, label: f.name });
  },
  'lkb-mkdir': (el) => openMkdirModal(Number(el.dataset.mount), el.dataset.rel || ''),
  'lkb-new-file': (el) => openNewFileModal(Number(el.dataset.mount), el.dataset.rel || ''),
  'lkb-refresh': async () => {
    if (localKB.activeMountId) {
      await navigateLocal(localKB.activeMountId, localKB.activeRel, true);
      toast('已刷新本机目录');
    }
  },
  'lkb-select-file': async (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    if (el.dataset.previewable === '1') {
      await openLocalFile(mountId, rel);
    } else {
      await openLocalFile(mountId, rel);
    }
  },
  'lkb-open-native': async (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    await api('POST', '/kb/fs/open', { mount_id: mountId, rel, reveal: false });
    toast('已调用本机应用程序打开');
  },
  'lkb-reveal-native': async (el) => {
    const mountId = Number(el.dataset.mount);
    const rel = el.dataset.rel || '';
    await api('POST', '/kb/fs/open', { mount_id: mountId, rel, reveal: true });
    toast('已在访达中定位');
  },
  'lkb-file-mode': (el) => {
    if (localKB.openFile && $('#localFileEditor')) localKB.openFile.content = $('#localFileEditor').value;
    localKB.fileMode = el.dataset.mode;
    paintView();
  },
  'lkb-ai-write': () => {
    const f = localKB.openFile;
    if (!f) return;
    if ($('#localFileEditor')) f.content = $('#localFileEditor').value;
    return openNoteAIModal({
      title: f.name,
      content: f.content || '',
      onApply: (mode, text) => {
        f.content = mode === 'replace' ? text : `${f.content ? `${f.content}

` : ''}${text}`;
        localKB.fileDirty = true;
        localKB.fileMode = 'edit';
        paintView();
        toast('已应用 AI 内容，点击保存即可写入本机文件');
      },
    });
  },
  'lkb-save-file': () => saveLocalFile(),
  'lkb-reload-file': async () => {
    const file = localKB.openFile;
    if (!file || localKB.saving) return;
    if (localKB.fileDirty && !await confirmDialog({
      title: '重新读取文件', text: '将丢弃当前未保存的修改，请先复制需要保留的草稿。', okText: '放弃草稿并读取',
    })) return;
    const res = await api('GET', `/kb/fs/read?mount_id=${file.mount_id}&rel=${encodeURIComponent(file.rel)}`);
    if (localKB.openFile !== file) return;
    localKB.openFile = { ...res, mount_id: file.mount_id };
    localKB.fileDirty = false;
    paintView();
  },
  'lkb-close-preview': async () => {
    if (localKB.fileDirty) await saveLocalFile();
    localKB.openFile = null;
    paintView();
  },

  /* Built-in note actions */
  'new-note': async () => {
    await flushEdits();
    localKB.tab = 'builtin';
    kb.current = { id: null, title: '', content: '', tags: '', pinned: 0, project_id: null, folder_id: null };
    kb.dirty = false;
    paintView();
    $('#noteTitle')?.focus();
  },
  'new-note-in': async (el) => {
    if (kb.dirty) await saveCurrentNote();
    const fid = Number(el.dataset.folderId);
    kb.expanded.add(fid);
    saveSet('wb_kb_expanded', kb.expanded);
    kb.current = { id: null, title: '', content: '', tags: '', pinned: 0, project_id: null, folder_id: fid };
    kb.dirty = false;
    paintView();
    $('#noteTitle')?.focus();
  },
  'select-note': async (el) => {
    if (kb.dirty) await saveCurrentNote();
    kb.current = kb.list.find((n) => n.id === Number(el.dataset.id)) || null;
    paintView();
  },
  'save-note': flushEdits,
  'flush-note': flushEdits,
  'note-ai-write': () => {
    if (!kb.current) return;
    syncFieldsOnly();
    return openNoteAIModal({
      title: kb.current.title || '',
      content: kb.current.content || '',
      onApply: (mode, text) => {
        kb.current.content = mode === 'replace' ? text : `${kb.current.content ? `${kb.current.content}

` : ''}${text}`;
        kb.revision++;
        kb.dirty = true;
        paintView();
        guard(async () => { await saveCurrentNote(); toast('已写入笔记并自动保存'); });
      },
    });
  },
  'note-mode': (el) => { syncFieldsOnly(); kb.mode = el.dataset.mode; paintView(); },
  'note-pin': async () => { if (!kb.current) return; kb.current.pinned = kb.current.pinned ? 0 : 1; kb.revision++; kb.dirty = true; await saveCurrentNote(); paintView(); },
  'delete-note': async () => {
    if (kb.saving) await kb.saving;
    const note = kb.current;
    if (!note) return;
    if (note.id) {
      if (!await confirmDialog({ title: '删除笔记', text: `确定删除「${note.title || '未命名文档'}」吗？` })) return;
      await api('DELETE', `/articles/${note.id}`);
    }
    clearTimeout(kb.timer);
    kb.current = null;
    kb.dirty = false;
    await renderNotes();
  },
  'kb-scope': (el) => { kb.scope = el.dataset.scope; paintView(); },
  'kb-toggle-folder': (el) => {
    const id = Number(el.dataset.id);
    if (kb.expanded.has(id)) kb.expanded.delete(id); else kb.expanded.add(id);
    saveSet('wb_kb_expanded', kb.expanded);
    paintView();
  },
  'kb-select-folder': (el) => {
    const id = Number(el.dataset.id);
    kb.scope = id;
    if (kb.expanded.has(id)) kb.expanded.delete(id); else kb.expanded.add(id);
    saveSet('wb_kb_expanded', kb.expanded);
    paintView();
  },
  'kb-new-folder': (el) => {
    const parentId = el?.dataset?.parentId ? Number(el.dataset.parentId) : null;
    openModal({
      title: '新建内置文件夹',
      width: 400,
      html: `<div class="field"><label class="field-label" for="bfName">名称</label><input class="input" id="bfName" maxlength="60"></div>`,
      foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="bfSave">创建</button>',
      onMount(modal, close) {
        $('#bfSave', modal).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
          const name = $('#bfName', modal).value.trim();
          if (!name) return;
          const res = await api('POST', '/kb/folders', { name, parent_id: parentId });
          if (parentId) kb.expanded.add(parentId);
          kb.expanded.add(res.item.id);
          saveSet('wb_kb_expanded', kb.expanded);
          close();
          await renderNotes();
        }));
      },
    });
  },
  'kb-delete-folder': async (el) => {
    const f = kb.folders.find((x) => x.id === Number(el.dataset.id));
    if (!f || !await confirmDialog({ title: '删除文件夹', text: `确定删除「${f.name}」吗？笔记会保留并移至上级目录。` })) return;
    await api('DELETE', `/kb/folders/${f.id}`);
    await renderNotes();
  },
  'new-link': () => openLinkModal(),
  'edit-link': (el) => openLinkModal(cache.links.get(Number(el.dataset.id))),
  'delete-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (!link || !await confirmDialog({ title: '删除资源', text: `确定删除「${link.name}」吗？` })) return;
    await api('DELETE', `/links/${link.id}`);
    await refresh();
  },
  'copy-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (link) {
      const copied = await copyText(link.url);
      toast(copied ? '地址已复制' : '复制失败', copied ? undefined : 'err');
    }
  },
  'open-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (!link) return;
    if (/^https?:\/\//i.test(link.url)) { window.open(link.url, '_blank', 'noopener,noreferrer'); return; }
    try {
      await api('POST', `/links/${link.id}/launch`);
      toast('已在系统文件管理器中打开');
    } catch (error) {
      await copyText(link.url);
      toast(`${error.message}，已复制地址`, 'err');
    }
  },
});

routes.notes = renderNotes;
routes.links = renderLinks;
