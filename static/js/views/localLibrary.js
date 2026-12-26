import { $, I, actions, esc, relTime, renderMarkdown } from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, toast } from '../components.js';
import { openLocalKBAIModal, openNoteAIModal } from '../ai.js';
import { loadSet, saveSet } from '../storage.js';

export function createLocalLibrary(paintView) {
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

  let readSequence = 0;
  function cancelLocalReads() {
    readSequence++;
  }

  async function navigateLocal(mountId, rel = '') {
    const ticket = ++readSequence;
    if (localKB.fileDirty) await saveLocalFile();
    const res = await api(
      'GET',
      `/kb/fs/list?mount_id=${mountId}&rel=${encodeURIComponent(rel)}`,
    );
    if (ticket !== readSequence || localKB.tab !== 'local') return;
    localKB.activeMountId = mountId;
    localKB.activeRel = rel;
    localKB.filter = '';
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
    const ticket = ++readSequence;
    if (localKB.fileDirty) await saveLocalFile();
    const res = await api('GET', `/kb/fs/read?mount_id=${mountId}&rel=${encodeURIComponent(rel)}`);
    if (ticket !== readSequence || localKB.tab !== 'local') return;
    // The previous file stays editable while the new one is loading.
    if (localKB.fileDirty) {
      const sameFile = localKB.openFile.mount_id === mountId && localKB.openFile.rel === rel;
      await saveLocalFile();
      if (sameFile || ticket !== readSequence || localKB.tab !== 'local') return;
    }
    localKB.openFile = { ...res, mount_id: mountId };
    localKB.fileDirty = false;
    localKB.fileMode = res.kind === 'markdown' ? 'preview' : 'edit';
    paintView();
  }

  function saveLocalFile() {
    if (localKB.saving) return localKB.saving;
    const file = localKB.openFile;
    if (!file || !localKB.fileDirty) return;
    localKB.saving = writeLocalChanges(file).finally(() => {
      localKB.saving = null;
    });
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
    return dirs
      .map((d) => {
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
      })
      .join('');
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
      ${localKB.mounts
        .map((m) => {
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
        })
        .join('')}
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
        ${f.kind === 'markdown' || f.kind === 'text' ? `<button class="btn btn-sm ai-btn" type="button" data-act="lkb-ai-file">${I.sparkle}AI 问此文档</button><button class="btn btn-sm ai-btn" type="button" data-act="lkb-ai-write">${I.sparkle}AI 写作</button><button class="btn btn-sm" type="button" data-act="lkb-save-file">保存</button><button class="btn btn-sm" type="button" data-act="lkb-reload-file">重新读取</button>` : ''}
        <button class="btn btn-primary btn-sm" type="button" data-act="lkb-open-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">用本机应用打开</button>
        <button class="btn btn-sm" type="button" data-act="lkb-reveal-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">访达中显示</button>
        <button class="icon-btn" type="button" data-act="lkb-close-preview" aria-label="关闭预览">${I.x}</button>
      </div>
    </header>
    <div class="lkb-preview-body">
      ${f.kind === 'image' ? `<div class="lkb-img-wrap"><img src="${f.data_url}" alt="${esc(f.name)}"></div>` : ''}
      ${f.kind === 'markdown' && localKB.fileMode === 'preview' ? `<article class="md">${renderMarkdown(f.content)}</article>` : ''}
      ${(f.kind === 'markdown' && localKB.fileMode === 'edit') || f.kind === 'text' ? `<textarea class="lkb-editor" id="localFileEditor">${esc(f.content)}</textarea>` : ''}
      ${
        f.kind === 'binary'
          ? `<div class="lkb-binary-card">
        <div class="lkb-binary-badge">${esc(f.ext)}</div>
        <h3>${esc(f.name)}</h3>
        <p>${formatBytes(f.size)} · 更新于 ${relTime(f.mtime)}</p>
        <div class="lkb-binary-path">${esc(f.abs_path)}</div>
        <div class="kb-empty-actions">
          <button class="btn btn-primary" type="button" data-act="lkb-open-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">调用本机应用程序打开</button>
          <button class="btn" type="button" data-act="lkb-reveal-native" data-mount="${f.mount_id}" data-rel="${esc(f.rel)}">在访达中显示</button>
        </div>
      </div>`
          : ''
      }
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
        ${
          rel
            ? `<button class="lkb-row lkb-up-row" type="button" data-act="lkb-enter" data-mount="${mount.id}" data-rel="${esc(rel.split('/').slice(0, -1).join('/'))}">
          <span class="lkb-row-icon folder">${I.chevL}</span>
          <span class="lkb-row-name">返回上一级</span>
          <span class="lkb-row-meta"></span>
        </button>`
            : ''
        }

        ${shownDirs
          .map(
            (d) => `<div class="lkb-row lkb-dir-row">
          <button class="lkb-row-main" type="button" data-act="lkb-enter" data-mount="${mount.id}" data-rel="${esc(d.rel)}">
            <span class="lkb-row-icon folder">${I.folder}</span>
            <span class="lkb-row-name">${esc(d.name)}</span>
            <span class="lkb-row-meta">文件夹 · ${relTime(d.mtime)}</span>
          </button>
          <div class="lkb-row-actions">
            <button class="btn btn-sm btn-ghost" type="button" data-act="lkb-open-native" data-mount="${mount.id}" data-rel="${esc(d.rel)}">访达打开</button>
          </div>
        </div>`,
          )
          .join('')}

        ${shownFiles
          .map((f) => {
            const active =
              localKB.openFile &&
              localKB.openFile.mount_id === mount.id &&
              localKB.openFile.rel === f.rel;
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
          })
          .join('')}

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
          <input class="input" id="mountPath" placeholder="~/Documents/Notes">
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
        $('#mountPickBtn', el).addEventListener('click', (ev) =>
          submitGuard(ev.currentTarget, async () => {
            const picked = await api('POST', '/kb/mounts/pick', {});
            if (picked.cancelled) return;
            $('#mountPath', el).value = picked.path;
            if (!$('#mountName', el).value.trim()) $('#mountName', el).value = picked.name;
          }),
        );
        $('#mountSaveBtn', el).addEventListener('click', (ev) =>
          submitGuard(ev.currentTarget, async () => {
            const path = $('#mountPath', el).value.trim();
            const name = $('#mountName', el).value.trim();
            if (!path) {
              toast('请选择或输入本机文件夹路径', 'err');
              return;
            }
            const res = await api('POST', '/kb/mounts', { path, name });
            close();
            toast(`已同步目录「${res.item.name}」`);
            await loadLocalMounts(res.item.id);
          }),
        );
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
        const save = (ev) =>
          submitGuard(ev.currentTarget || $('#mkdirSave', el), async () => {
            const name = $('#mkdirName', el).value.trim();
            if (!name) {
              toast('请输入文件夹名称', 'err');
              return;
            }
            await api('POST', '/kb/fs/mkdir', { mount_id: mountId, rel, name });
            close();
            toast(`已创建文件夹「${name}」`);
            await fetchDirChildren(mountId, rel, true);
            await navigateLocal(mountId, rel);
          });
        $('#mkdirSave', el).addEventListener('click', save);
        $('#mkdirName', el).addEventListener('keydown', (e) => {
          if (e.key === 'Enter') save(e);
        });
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
        const save = (ev) =>
          submitGuard(ev.currentTarget || $('#newFileSave', el), async () => {
            const name = $('#newFileName', el).value.trim();
            if (!name) {
              toast('请输入文件名', 'err');
              return;
            }
            const res = await api('POST', '/kb/fs/create-file', { mount_id: mountId, rel, name });
            close();
            toast(`已创建「${res.name}」`);
            await navigateLocal(mountId, rel);
            await openLocalFile(mountId, res.rel);
            localKB.fileMode = 'edit';
            paintView();
          });
        $('#newFileSave', el).addEventListener('click', save);
        $('#newFileName', el).addEventListener('keydown', (e) => {
          if (e.key === 'Enter') save(e);
        });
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
          if (!q) {
            box.innerHTML = '<div class="save-state">请输入搜索关键词</div>';
            return;
          }
          box.innerHTML = '<div class="save-state">正在检索本机文件…</div>';
          const res = await api('GET', `/kb/fs/search?q=${encodeURIComponent(q)}`);
          const items = res.items || [];
          if (!items.length) {
            box.textContent = res.truncated
              ? '已搜索每个目录前 2000 个文件，未找到匹配项'
              : '没有找到匹配的本机文件';
            return;
          }
          box.innerHTML = items
            .map(
              (
                item,
              ) => `<button type="button" class="lkb-search-hit" data-mount="${item.mount_id}" data-rel="${esc(item.rel)}">
          <div class="lkb-hit-head">
            <span class="lkb-ext-badge small">${esc(item.ext)}</span>
            <strong>${esc(item.name)}</strong>
            <span class="save-state">${esc(item.mount_name)} / ${esc(item.rel)}</span>
          </div>
          ${item.snippet ? `<div class="lkb-hit-snippet">${esc(item.snippet)}</div>` : ''}
        </button>`,
            )
            .join('');
          if (res.truncated) box.append('部分目录仅搜索了前 2000 个文件');
          box.querySelectorAll('.lkb-search-hit').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const mountId = Number(btn.dataset.mount);
              const rel = btn.dataset.rel || '';
              close();
              const parts = rel.split('/');
              const dirRel = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
              await navigateLocal(mountId, dirRel);
              await openLocalFile(mountId, rel);
            });
          });
        };
        $('#lkbSearchBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, run));
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.isComposing) submitGuard($('#lkbSearchBtn', el), run);
        });
        input.focus();
      },
    });
  }

  async function loadLocalMounts(preferMountId = null) {
    const ticket = ++readSequence;
    const data = await api('GET', '/kb/mounts');
    if (ticket !== readSequence || localKB.tab !== 'local') return;
    localKB.mounts = data.items || [];
    if (!localKB.mounts.length) {
      localKB.activeMountId = null;
      localKB.listing = null;
      localKB.openFile = null;
      paintView();
      return;
    }
    const targetId =
      preferMountId ||
      (localKB.mounts.some((m) => m.id === localKB.activeMountId)
        ? localKB.activeMountId
        : localKB.mounts[0].id);
    const rel = preferMountId ? '' : localKB.activeRel;
    // Preload root folders for expanded mounts
    await Promise.all(
      localKB.mounts.map((m) => {
        if (localKB.expanded.has(nodeKey(m.id, '')) || m.id === targetId) {
          return fetchDirChildren(m.id, '', true).catch(() => []);
        }
        return Promise.resolve();
      }),
    );
    if (ticket === readSequence && localKB.tab === 'local') await navigateLocal(targetId, rel);
  }

  Object.assign(actions, {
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
          $('#renameMountSave', modal).addEventListener('click', (ev) =>
            submitGuard(ev.currentTarget, async () => {
              const name = $('#renameMountInput', modal).value.trim();
              if (!name) return;
              await api('PUT', `/kb/mounts/${m.id}`, { name });
              close();
              toast('显示名称已更新');
              await loadLocalMounts(m.id);
            }),
          );
        },
      });
    },
    'lkb-remove-mount': async (el) => {
      const m = localKB.mounts.find((x) => x.id === Number(el.dataset.id));
      if (!m) return;
      if (
        !(await confirmDialog({
          title: '取消同步目录',
          text: `确定从工作台移除「${m.name}」吗？你的本机硬盘文件夹和文件完全不会被删除。`,
          okText: '移除同步',
        }))
      )
        return;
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
      await navigateLocal(mountId, rel);
    },
    'lkb-search': () => openLocalKBSearchModal(),
    'lkb-ai-dir': (el) => {
      const mountId = Number(el.dataset.mount);
      const rel = el.dataset.rel || '';
      const mount = localKB.mounts.find((m) => m.id === mountId);
      const label = rel ? rel.split('/').pop() : mount?.name || '当前目录';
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
        await navigateLocal(localKB.activeMountId, localKB.activeRel);
        toast('已刷新本机目录');
      }
    },
    'lkb-select-file': async (el) => {
      const mountId = Number(el.dataset.mount);
      const rel = el.dataset.rel || '';
      await openLocalFile(mountId, rel);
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
      if (localKB.openFile && $('#localFileEditor'))
        localKB.openFile.content = $('#localFileEditor').value;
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
          f.content =
            mode === 'replace'
              ? text
              : `${
                  f.content
                    ? `${f.content}

`
                    : ''
                }${text}`;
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
      if (
        localKB.fileDirty &&
        !(await confirmDialog({
          title: '重新读取文件',
          text: '将丢弃当前未保存的修改，请先复制需要保留的草稿。',
          okText: '放弃草稿并读取',
        }))
      )
        return;
      const res = await api(
        'GET',
        `/kb/fs/read?mount_id=${file.mount_id}&rel=${encodeURIComponent(file.rel)}`,
      );
      if (localKB.openFile !== file) return;
      localKB.openFile = { ...res, mount_id: file.mount_id };
      localKB.fileDirty = false;
      paintView();
    },
    'lkb-close-preview': async () => {
      cancelLocalReads();
      if (localKB.fileDirty) await saveLocalFile();
      localKB.openFile = null;
      paintView();
    },
  });
  return {
    localKB,
    localSidebarHTML,
    localWorkspaceHTML,
    saveLocalFile,
    loadLocalMounts,
    navigateLocal,
    openLocalFile,
    cancelLocalReads,
  };
}
