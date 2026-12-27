import { $, I, actions, esc, forms, projectOptions, refresh, relTime, routes, state } from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { createCaptureDraft } from '../captureDraft.js';
import { ensureProjects } from './tasks.js';
import { openInboxTriageAIModal } from '../ai.js';

const targetNames = { todo: '任务', article: '笔记', event: '日程', milestone: '里程碑' };
async function convertModal(note) {
  await ensureProjects();
  openModal({
    title: '整理到工作台',
    width: 520,
    html: `<p class="set-desc">${esc(note.content)}</p><div class="field"><label class="field-label" for="convertTarget">转换为</label><select class="select" id="convertTarget"><option value="todo">任务</option><option value="article">笔记</option><option value="event">日程</option><option value="milestone">项目里程碑</option></select></div><div class="field"><label class="field-label" for="convertProject">关联项目</label><select class="select" id="convertProject">${projectOptions(null)}</select><div class="field-hint">转为里程碑时必须选择项目</div></div><div class="field"><label class="field-label" for="convertDate">日期</label><input class="input" type="date" id="convertDate"><div class="field-hint">任务表示截止日期，日程表示发生日期</div></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="convertSave">转换并保留来源</button>',
    onMount(element, close) {
      $('#convertSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const target = $('#convertTarget', element).value,
            project = $('#convertProject', element).value || null,
            date = $('#convertDate', element).value;
          if (target === 'milestone' && !project) {
            toast('请选择所属项目', 'err');
            return;
          }
          await api('POST', `/quick-notes/${note.id}/convert`, {
            to: target,
            project_id: project,
            due_date: date,
            date,
          });
          close();
          toast(`已转为${targetNames[target]}`);
          await refresh();
        }),
      );
    },
  });
}
const capture = createCaptureDraft('#inboxDraft');
let searchTimer;
const views = [
  ['pending', '待处理'],
  ['processed', '已处理'],
  ['all', '全部'],
];

function mountInbox() {
  $('#view').innerHTML = `${pageHead('收集箱', '先记录下来，再决定它应该去哪里')}
    <section class="card inbox-composer">
      <form data-form="inbox-create">
        <textarea class="textarea" id="inboxDraft" name="content" maxlength="2000"
          aria-label="快速记录" placeholder="此刻在想什么"></textarea>
        <div class="composer-foot"><span>⌘ / Ctrl + Enter 快速记录</span>
          <button class="btn btn-primary btn-sm" type="submit">放入收集箱</button>
        </div>
      </form>
    </section>
    <div class="toolbar">
      <div class="seg">${views.map(([key, label]) =>
        `<button type="button" data-act="inbox-view" data-view="${key}">${label}</button>`).join('')}</div>
      <div class="search-box">${I.search}<input class="input" id="inboxSearch" type="search"
        aria-label="搜索记录" placeholder="搜索记录" value="${esc(state.inboxQuery)}"></div>
    </div>
    <section class="card" id="inboxResults" aria-live="polite"></section>`;
  const composer = capture.mount();
  composer.addEventListener('keydown', (event) => {
    if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      composer.form.requestSubmit();
    }
  });
  const search = $('#inboxSearch');
  const updateSearch = (event) => {
    clearTimeout(searchTimer);
    if (event.isComposing) return;
    state.inboxQuery = search.value;
    searchTimer = setTimeout(() => {
      if (search.isConnected && state.route === 'inbox') guard(refresh);
    }, 220);
  };
  search.addEventListener('input', updateSearch);
  search.addEventListener('compositionend', updateSearch);
}

function inboxItemHTML(note) {
  const content = esc(note.content);
  const converted = note.processed_at
    ? ` · <span class="converted-tag">已转${targetNames[note.converted_type] || ''}</span>` : '';
  const attrs = `data-id="${note.id}" data-content="${content}"`;
  return `<article class="inbox-item">
    <div class="inbox-content">${content}<div class="inbox-meta">${relTime(note.created_at)}${converted}</div></div>
    <div class="inbox-actions">
      ${note.processed_at ? '' : `
        <button class="btn btn-sm ai-btn" type="button" data-act="inbox-ai-triage" ${attrs}>${I.sparkle}AI 整理</button>
        <button class="btn btn-sm" type="button" data-act="inbox-convert" ${attrs}>整理</button>`}
      <button class="icon-btn danger" type="button" aria-label="删除记录" data-act="inbox-delete" ${attrs}>${I.trash}</button>
    </div>
  </article>`;
}

export async function renderInbox() {
  clearTimeout(searchTimer);
  if (!$('#inboxResults')) mountInbox();
  const query = state.inboxQuery.trim();
  const view = state.inboxView;
  const data = await api('GET', `/quick-notes?view=${view}&q=${encodeURIComponent(query)}`);
  if (query !== state.inboxQuery.trim() || view !== state.inboxView) return;
  for (const [key] of views) {
    const button = $(`[data-act="inbox-view"][data-view="${key}"]`);
    button.classList.toggle('active', key === view);
    button.setAttribute('aria-pressed', String(key === view));
  }
  const count = $('#inboxCount');
  if (count) count.textContent = data.pending_count || '';
  const empty = query ? '没有匹配的记录' : view === 'pending' ? '收集箱已清空' : '还没有记录';
  $('#inboxResults').innerHTML = data.items.length
    ? data.items.map(inboxItemHTML).join('')
    : emptyHTML(I.inbox, empty);
}

forms['inbox-create'] = async (form) => {
  const saved = await capture.submit(form.elements.content, async (content) => {
    await api('POST', '/quick-notes', { content });
    toast('已放入收集箱');
    return true;
  });
  if (saved && state.route === 'inbox') await refresh();
};
Object.assign(actions, {
  'inbox-view': (element) => {
    state.inboxView = element.dataset.view;
    return refresh();
  },
  'inbox-ai-triage': (element) =>
    openInboxTriageAIModal({ id: Number(element.dataset.id), content: element.dataset.content }),
  'inbox-convert': (element) =>
    convertModal({ id: Number(element.dataset.id), content: element.dataset.content }),
  'inbox-delete': async (element) => {
    if (
      !(await confirmDialog({
        title: '删除记录',
        text: `确定删除“${element.dataset.content.slice(0, 60)}”吗？`,
      }))
    )
      return;
    await api('DELETE', `/quick-notes/${element.dataset.id}`);
    toast('记录已删除');
    await refresh();
  },
});
routes.inbox = renderInbox;
