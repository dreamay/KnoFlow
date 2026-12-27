import { $, I, actions, esc, projectOptions, renderMarkdown, routes } from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { ensureProjects } from './tasks.js';
import { openNoteAIModal } from '../ai.js';

import { loadSet, saveSet } from '../storage.js';
import { createLocalLibrary } from './localLibrary.js';

const {
  localKB,
  localSidebarHTML,
  localWorkspaceHTML,
  saveLocalFile,
  loadLocalMounts,
  navigateLocal,
  openLocalFile,
  cancelLocalReads,
} = createLocalLibrary(paintView);

/* ==================== Built-in SQLite Notes State ==================== */
const kb = {
  folders: [],
  list: [],
  current: null,
  scope: 'all',
  expanded: loadSet('wb_kb_expanded'),
  mode: window.innerWidth > 1100 ? 'split' : 'edit',
  dirty: false,
  conflict: '',
  timer: null,
  saving: null,
  revision: 0,
};

function saveStatus(text) {
  const el = $('#noteSaveState');
  if (el) el.textContent = text;
}
function showConflict(error) {
  kb.conflict = error.status === 404 ? '原笔记已被删除。' : '原笔记已在其他位置修改。';
  clearTimeout(kb.timer);
  saveStatus('版本冲突');
  const panel = $('#noteConflict');
  if (panel) {
    panel.hidden = false;
    $('#noteConflictText').textContent = kb.conflict;
  }
}

function childrenOf(parentId) {
  return kb.folders.filter((f) => (f.parent_id ?? null) === (parentId ?? null));
}
function docsInFolder(folderId) {
  return kb.list.filter((n) => (n.folder_id ?? null) === (folderId ?? null));
}
function recursiveDocCount(folderId) {
  let total = docsInFolder(folderId).length;
  childrenOf(folderId).forEach((c) => {
    total += recursiveDocCount(c.id);
  });
  return total;
}
function folderOptionsHTML(selectedId, excludeId = null) {
  const excluded = new Set();
  if (excludeId != null) {
    const walk = (id) => {
      excluded.add(id);
      childrenOf(id).forEach((c) => walk(c.id));
    };
    walk(Number(excludeId));
  }
  const rows = [];
  const visit = (pid, depth) => {
    childrenOf(pid).forEach((f) => {
      if (excluded.has(f.id)) return;
      rows.push(
        `<option value="${f.id}" ${Number(selectedId) === f.id ? 'selected' : ''}>${depth > 0 ? `${'　'.repeat(depth)}└ ` : ''}${esc(f.name)}</option>`,
      );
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
  const starred = kb.list.filter((note) => note.pinned);
  return `<div class="kb-smart-views">
      <button class="kb-smart-item ${kb.scope === 'all' ? 'active' : ''}" type="button" data-act="kb-scope" data-scope="all"><span>${I.book}全部笔记</span><span class="count">${kb.list.length}</span></button>
      <button class="kb-smart-item ${kb.scope === 'pinned' ? 'active' : ''}" type="button" data-act="kb-scope" data-scope="pinned"><span>${I.pin}置顶星标</span><span class="count">${starred.length}</span></button>
    </div>
    ${kb.scope === 'pinned'
      ? `<div class="kb-flat-docs">${starred.map((note) => treeDocRowHTML(note, 0)).join('') || emptyHTML(I.pin, '还没有置顶笔记')}</div>`
      : `<div class="kb-tree-section">
      <div class="kb-tree-section-head"><span>内置目录</span><button class="kb-mini-btn" type="button" data-act="kb-new-folder">${I.folderPlus}</button></div>
      <div class="kb-tree-list">${childrenOf(null)
        .map((f) => builtinFolderBranchHTML(f, 0))
        .join('')}</div>
      <div class="kb-flat-docs">${docsInFolder(null).map((d) => treeDocRowHTML(d, 0)).join('')}</div>
    </div>`}`;
}
function builtinEditorHTML() {
  const note = kb.current;
  if (!note)
    return `<section class="card kb-workspace kb-empty-state">${emptyHTML(I.note, '新建一篇内置笔记，支持项目关联与周报汇总', `<button class="btn btn-primary" type="button" data-act="new-note">${I.plus}新建笔记</button>`)}</section>`;
  return `<section class="card kb-workspace">
    <div class="kb-topbar">
      <div class="kb-breadcrumb"><span>内置笔记</span></div>
      <div class="note-tools">
        <span class="save-state" id="noteSaveState" role="status">${kb.conflict ? '版本冲突' : kb.dirty ? '等待保存' : '已保存'}</span>
        <button class="btn btn-sm ai-btn" type="button" data-act="note-ai-write">${I.sparkle}AI 写作</button>
        <div class="seg">
          <button type="button" data-act="note-mode" data-mode="edit" class="${kb.mode === 'edit' ? 'active' : ''}">编辑</button>
          <button type="button" data-act="note-mode" data-mode="split" class="${kb.mode === 'split' ? 'active' : ''}">分屏</button>
          <button type="button" data-act="note-mode" data-mode="preview" class="${kb.mode === 'preview' ? 'active' : ''}">阅读</button>
        </div>
        <button class="icon-btn ${note.pinned ? 'is-pinned' : ''}" type="button" data-act="note-pin" aria-label="${note.pinned ? '取消置顶' : '置顶笔记'}">${I.pin}</button>
        <button class="icon-btn danger" type="button" data-act="delete-note" aria-label="删除笔记">${I.trash}</button>
      </div>
    </div>
    <div id="noteConflict" class="note-conflict" role="alert" ${kb.conflict ? '' : 'hidden'}>
      <span><strong id="noteConflictText">${esc(kb.conflict)}</strong>自动保存已暂停，当前内容还在此标签页。</span>
      <button type="button" class="btn btn-sm btn-primary" data-act="note-save-copy">另存为副本</button>
      <button type="button" class="btn btn-sm" data-act="note-reload">放弃草稿并刷新</button>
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
  if ($('#noteProject'))
    kb.current.project_id = $('#noteProject').value ? Number($('#noteProject').value) : null;
  if ($('#noteFolder'))
    kb.current.folder_id = $('#noteFolder').value ? Number($('#noteFolder').value) : null;
}
function syncEditor() {
  if (!kb.current) return;
  syncFieldsOnly();
  const preview = $('#notePreview');
  if (preview && kb.mode === 'split') preview.innerHTML = renderMarkdown(kb.current.content);
  kb.revision++;
  kb.dirty = true;
  if (kb.conflict) return;
  saveStatus('等待保存');
  clearTimeout(kb.timer);
  kb.timer = setTimeout(() => guard(saveCurrentNote), 600);
}
function saveCurrentNote() {
  clearTimeout(kb.timer);
  if (kb.saving) return kb.saving;
  if (kb.conflict) return Promise.reject(new Error('请先处理笔记版本冲突'));
  if (!kb.current || !kb.dirty) return;
  kb.saving = writeNoteChanges(kb.current)
    .catch((error) => {
      if (kb.current?.id && [404, 409].includes(error.status)) showConflict(error);
      else saveStatus('保存失败，按 ⌘/Ctrl + S 重试');
      throw error;
    })
    .finally(() => {
      kb.saving = null;
    });
  return kb.saving;
}

async function writeNoteChanges(note) {
  // All navigation and manual saves await the same queue, including edits made in flight.
  while (kb.current === note && kb.dirty) {
    const revision = kb.revision;
    saveStatus('保存中…');
    const payload = {
      revision: note.revision,
      title: note.title.trim() || '未命名文档',
      content: note.content,
      tags: note.tags,
      pinned: note.pinned ? 1 : 0,
      project_id: note.project_id || null,
      folder_id: note.folder_id || null,
    };
    const { item } = note.id
      ? await api('PUT', `/articles/${note.id}`, payload)
      : await api('POST', '/articles', payload);
    if (kb.current !== note) return;
    note.id = item.id;
    note.revision = item.revision;
    if (revision !== kb.revision) continue;
    Object.assign(note, item);
    kb.dirty = false;
    const { id, title, pinned, folder_id } = note;
    kb.list = [{ id, title, pinned, folder_id }, ...kb.list.filter((n) => n.id !== note.id)].sort(
      (a, b) => b.pinned - a.pinned,
    );
    saveStatus('已保存');
    const tree = $('#kbTreeContainer');
    if (tree && localKB.tab === 'builtin') tree.innerHTML = builtinSidebarHTML();
  }
}

function flushEdits() {
  return localKB.tab === 'local' ? saveLocalFile() : saveCurrentNote();
}

window.addEventListener?.('beforeunload', (event) => {
  if (!kb.dirty && !localKB.fileDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

function paintView() {
  const isLocal = localKB.tab === 'local';
  $('#view').innerHTML = `${pageHead(
    '知识库',
    isLocal
      ? '直接同步 Mac 本机文件夹，支持新建子目录、实时预览并调用本机应用打开任意文件'
      : '工作台内置 Markdown 笔记，支持关联项目与周报自动汇总',
    `<div class="seg">
       <button type="button" data-act="kb-tab" data-tab="local" class="${isLocal ? 'active' : ''}">本机目录库</button>
       <button type="button" data-act="kb-tab" data-tab="builtin" class="${!isLocal ? 'active' : ''}">内置笔记</button>
     </div>
     ${
       isLocal
         ? `<button class="btn btn-primary" data-act="lkb-add-mount" type="button">${I.folderPlus}添加本机文件夹</button>`
         : `<button class="btn btn-primary" data-act="new-note" type="button">${I.plus}新建笔记</button>`
     }`,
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
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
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
    ['noteTitle', 'noteContent', 'noteTags'].forEach((id) =>
      $('#' + id)?.addEventListener('input', syncEditor),
    );
    $('#noteProject')?.addEventListener('change', syncEditor);
    $('#noteFolder')?.addEventListener('change', syncEditor);
  }
}

export async function renderNotes(params) {
  cancelPendingReads();
  await flushEdits();
  await ensureProjects();
  const requestedMount = Number(params?.get('mount_id'));
  const requestedRel = params?.get('rel') || '';
  if (requestedMount) {
    localKB.tab = 'local';
    const parts = requestedRel.split('/').filter(Boolean);
    const dirRel = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    await loadLocalMounts(requestedMount);
    await navigateLocal(requestedMount, dirRel);
    if (requestedRel) await openLocalFile(requestedMount, requestedRel);
    return;
  }
  const requested = Number(params?.get('id'));
  if (requested) localKB.tab = 'builtin';
  if (localKB.tab === 'local') return loadLocalMounts();
  const [a, f] = await Promise.all([api('GET', '/articles?summary=1'), api('GET', '/kb/folders')]);
  kb.list = a.items;
  kb.folders = f.items;
  const selected = requested || kb.current?.id;
  if (kb.current && !kb.current.id && !requested) return paintView();
  const id = kb.list.find((n) => n.id === selected)?.id ?? kb.list[0]?.id;
  await selectNote(id);
}

let selection = 0;
function cancelPendingReads() {
  selection++;
  cancelLocalReads();
}

async function selectNote(id) {
  const ticket = ++selection;
  const revision = kb.revision;
  const note = id ? (await api('GET', `/articles/${id}`)).item : null;
  if (ticket !== selection || localKB.tab !== 'builtin') return;
  if (kb.dirty) await saveCurrentNote();
  if (ticket !== selection || localKB.tab !== 'builtin') return;
  if (kb.current?.id === id && revision !== kb.revision) return;
  kb.current = note;
  paintView();
}

Object.assign(actions, {
  'kb-tab': async (el) => {
    await flushEdits();
    localKB.tab = el.dataset.tab;
    await renderNotes();
  },
  /* Built-in note actions */
  'new-note': async () => {
    await flushEdits();
    localKB.tab = 'builtin';
    selection++;
    kb.current = {
      id: null,
      title: '',
      content: '',
      tags: '',
      pinned: 0,
      project_id: null,
      folder_id: null,
    };
    kb.dirty = false;
    paintView();
    $('#noteTitle')?.focus();
  },
  'new-note-in': async (el) => {
    await saveCurrentNote();
    const fid = Number(el.dataset.folderId);
    kb.expanded.add(fid);
    saveSet('wb_kb_expanded', kb.expanded);
    selection++;
    kb.current = {
      id: null,
      title: '',
      content: '',
      tags: '',
      pinned: 0,
      project_id: null,
      folder_id: fid,
    };
    kb.dirty = false;
    paintView();
    $('#noteTitle')?.focus();
  },
  'select-note': async (el) => {
    if (kb.dirty || kb.conflict) await saveCurrentNote();
    await selectNote(Number(el.dataset.id));
  },
  'save-note': flushEdits,
  'flush-note': () => {
    cancelPendingReads();
    return flushEdits();
  },
  'note-save-copy': async () => {
    if (!kb.conflict || kb.saving) return;
    const original = kb.current;
    kb.current = {
      ...original,
      id: null,
      revision: undefined,
      title: original.title.slice(0, 115) + '（副本）',
    };
    kb.conflict = '';
    kb.dirty = true;
    kb.scope = 'all';
    kb.revision++;
    paintView();
    await saveCurrentNote();
    toast('已另存副本，原笔记保持不变');
  },
  'note-reload': async () => {
    if (!kb.conflict || !(await confirmDialog({
      title: '放弃当前草稿？',
      text: '将丢弃此标签页尚未保存的编辑，重新读取笔记列表。此操作无法撤销。',
      okText: '放弃并刷新',
    }))) return;
    const current = kb.current;
    const revision = kb.revision;
    const [articles, folders] = await Promise.all([api('GET', '/articles?summary=1'), api('GET', '/kb/folders')]);
    const id = articles.items.find((item) => item.id === current.id)?.id ?? articles.items[0]?.id;
    const latest = id ? (await api('GET', `/articles/${id}`)).item : null;
    if (current !== kb.current || !kb.conflict) return;
    if (revision !== kb.revision) {
      toast('读取期间草稿已修改，已保留编辑内容', 'err');
      return;
    }
    kb.list = articles.items;
    kb.folders = folders.items;
    kb.current = latest;
    kb.conflict = '';
    kb.dirty = false;
    paintView();
  },
  'note-ai-write': () => {
    if (!kb.current) return;
    syncFieldsOnly();
    return openNoteAIModal({
      title: kb.current.title || '',
      content: kb.current.content || '',
      onApply: (mode, text) => {
        kb.current.content =
          mode === 'replace'
            ? text
            : `${
                kb.current.content
                  ? `${kb.current.content}

`
                  : ''
              }${text}`;
        kb.revision++;
        kb.dirty = true;
        paintView();
        guard(async () => {
          await saveCurrentNote();
          toast('已写入笔记并自动保存');
        });
      },
    });
  },
  'note-mode': (el) => {
    syncFieldsOnly();
    kb.mode = el.dataset.mode;
    paintView();
  },
  'note-pin': async () => {
    if (!kb.current) return;
    kb.current.pinned = kb.current.pinned ? 0 : 1;
    kb.revision++;
    kb.dirty = true;
    await saveCurrentNote();
    paintView();
  },
  'delete-note': async () => {
    await saveCurrentNote();
    const note = kb.current;
    if (!note) return;
    if (note.id) {
      if (
        !(await confirmDialog({
          title: '删除笔记',
          text: `确定删除「${note.title || '未命名文档'}」吗？`,
        }))
      )
        return;
      try {
        const query = note.revision ? '?revision=' + encodeURIComponent(note.revision) : '';
        await api('DELETE', `/articles/${note.id}${query}`);
      } catch (error) {
        if ([404, 409].includes(error.status)) showConflict(error);
        throw error;
      }
    }
    clearTimeout(kb.timer);
    kb.current = null;
    kb.dirty = false;
    await renderNotes();
  },
  'kb-scope': (el) => {
    kb.scope = el.dataset.scope;
    $('#kbTreeContainer').innerHTML = builtinSidebarHTML();
  },
  'kb-toggle-folder': (el) => {
    const id = Number(el.dataset.id);
    if (kb.expanded.has(id)) kb.expanded.delete(id);
    else kb.expanded.add(id);
    saveSet('wb_kb_expanded', kb.expanded);
    paintView();
  },
  'kb-select-folder': (el) => {
    const id = Number(el.dataset.id);
    kb.scope = id;
    if (kb.expanded.has(id)) kb.expanded.delete(id);
    else kb.expanded.add(id);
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
        $('#bfSave', modal).addEventListener('click', (ev) =>
          submitGuard(ev.currentTarget, async () => {
            const name = $('#bfName', modal).value.trim();
            if (!name) return;
            const res = await api('POST', '/kb/folders', { name, parent_id: parentId });
            if (parentId) kb.expanded.add(parentId);
            kb.expanded.add(res.item.id);
            saveSet('wb_kb_expanded', kb.expanded);
            close();
            await renderNotes();
          }),
        );
      },
    });
  },
  'kb-delete-folder': async (el) => {
    const f = kb.folders.find((x) => x.id === Number(el.dataset.id));
    if (
      !f ||
      !(await confirmDialog({
        title: '删除文件夹',
        text: `确定删除「${f.name}」吗？笔记会保留并移至上级目录。`,
      }))
    )
      return;
    await api('DELETE', `/kb/folders/${f.id}`);
    await renderNotes();
  },
});
routes.notes = renderNotes;
