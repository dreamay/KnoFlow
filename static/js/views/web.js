import { $, esc, I, projectOptions, routes } from '../core.js';
import { api, guard } from '../api.js';
import { confirmDialog, pageHead, toast } from '../components.js';
import { ensureAIConfigured, streamAI } from '../ai.js';
import { searchURL, sourceURL, webNote } from '../webLinks.js';
import { ensureProjects } from './tasks.js';

let workspace;
let pendingQuery = null;

export function openWeb(query = '') {
  pendingQuery = query;
  if (location.hash === '#/web') return renderWeb();
  location.hash = '#/web';
}

function createWorkspace() {
  const root = document.createElement('div');
  root.className = 'web-workspace';
  const el = (id) => $('#' + id, root);
  root.innerHTML = `${pageHead('网页搜索', '输入关键词搜索，或粘贴公开网址提取正文。', '<a class="btn" href="#/research">网站研究</a>')}
    <section class="card web-search">
      <form class="web-row">
        <input class="input" id="webQuery" aria-label="关键词或网址" autocomplete="off"
          placeholder="输入搜索词或 https://…" maxlength="4096" required>
        <button class="btn btn-primary" id="webSubmit" type="submit">搜索必应</button>
        <button class="btn" id="webPaste" type="button">粘贴正文</button>
      </form>
      <div class="web-row web-hint">
        <span>搜索词会发送至必应，读取网址会访问原站。</span>
        <label><input type="checkbox" id="webPublicDNS">使用 Google 公共 DNS 解析阅读网址的域名</label>
        <span id="webExternal"></span>
      </div>
      <p role="status" class="web-status" id="webStatus"></p>
    </section>
    <div class="web-grid">
      <section class="card web-results" aria-label="搜索结果">
        <div class="card-head"><h2 class="card-title">搜索结果</h2><span id="webCount" class="count"></span></div>
        <div id="webList"><p class="web-hint">搜索后，可在这里选择网页阅读。</p></div>
      </section>
      <section class="card web-reader" id="webReader" aria-label="网页阅读">
        <div class="empty" id="webIntro"><span class="empty-icon">${I.book}</span>
          <p>在这里阅读正文、生成摘要，或存入知识库。</p></div>
        <div id="webArticle" hidden>
          <div class="web-row"><h2 class="card-title">网页阅读</h2>
            <a class="card-link" id="webOriginal" target="_blank" rel="noopener noreferrer">打开原文 ↗</a>
          </div>
          <input class="input" id="webTitle" aria-label="笔记标题" maxlength="120" placeholder="笔记标题">
          <p id="webNotice" class="web-hint"></p>
          <div id="webBrief" class="web-brief" hidden></div>
          <textarea id="webText" class="textarea" aria-label="网页正文" maxlength="60000"
            placeholder="粘贴你要阅读或保存的文字…"></textarea>
          <div class="web-row">
            <select id="webProject" class="select" aria-label="关联项目"></select>
            <button class="btn ai-btn" id="webSummarize" type="button">${I.sparkle}AI 总结</button>
            <button class="btn btn-primary" id="webSave" type="button">${I.book}存入知识库</button>
          </div>
          <p class="web-hint">点击 AI 总结时，标题与前 16000 字正文会发送给已配置的模型。收藏会保留来源与已有摘要。</p>
          <div id="webSaved" role="status"></div>
        </div>
      </section>
    </div>`;
  let source = '';
  let summary = '';
  let dirty = false;
  let truncated = false;
  let busy = false;
  let saved = false;
  const query = el('webQuery');
  const text = el('webText');
  const title = el('webTitle');
  const isAddress = () => /^https?:\/\//i.test(query.value.trim());

  function updateQuery() {
    const term = query.value.trim();
    const url = sourceURL(term);
    el('webSubmit').textContent = isAddress() ? '读取正文' : '搜索必应';
    el('webExternal').innerHTML = !term
      ? ''
      : isAddress()
        ? url
          ? externalLink(url, '打开原文 ↗')
          : ''
        : '外部搜索 ' +
          ['Google', '百度', '必应'].map((name) => externalLink(searchURL(name, term), name)).join(' ');
  }

  function externalLink(url, label) {
    return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
  }

  function toggleBusy(next) {
    busy = next;
    for (const control of root.querySelectorAll('button, input, textarea, select'))
      control.disabled = next;
    el('webSave').disabled = next || saved;
    root.setAttribute('aria-busy', String(next));
  }

  async function run(status, action) {
    if (busy) return;
    toggleBusy(true);
    el('webStatus').textContent = status;
    try {
      await action();
      el('webStatus').textContent = '';
    } catch (error) {
      el('webStatus').textContent = error.message || '操作失败，请重试';
    } finally {
      toggleBusy(false);
    }
  }

  async function mayReplace() {
    return (
      !dirty ||
      confirmDialog({
        title: '替换当前内容？',
        text: '尚未收藏的编辑和摘要将丢失。可取消并先存入知识库。',
        okText: '替换',
      })
    );
  }

  function showArticle(page) {
    source = sourceURL(page.url);
    truncated = Boolean(page.truncated);
    title.value = page.title || '';
    text.value = page.text || '';
    summary = '';
    dirty = saved = false;
    el('webSaved').replaceChildren();
    el('webBrief').hidden = true;
    el('webOriginal').hidden = !source;
    if (source) el('webOriginal').href = source;
    el('webNotice').textContent = truncated ? '长文已截取前 60000 字，请打开原文查看全文。' : '';
    el('webIntro').hidden = true;
    el('webArticle').hidden = false;
    if (root.isConnected) el('webReader').scrollIntoView({ block: 'nearest' });
  }

  function read(url, result) {
    query.value = url;
    updateQuery();
    return run('正在读取网页…', async () => {
      let page;
      try {
        page = await api('POST', '/web/read', { url, public_dns: el('webPublicDNS').checked });
      } catch (error) {
        if (!dirty && !saved) {
          showArticle({ url, title: result?.title });
          el('webNotice').textContent = '可打开原文，将需要的段落粘贴到下方。';
        }
        throw error;
      }
      if (await mayReplace()) showArticle(page);
    });
  }

  function search(term) {
    return run('正在搜索必应…', async () => {
      el('webList').replaceChildren();
      el('webCount').textContent = '';
      const { items } = await api('POST', '/web/search', { query: term });
      el('webCount').textContent = items.length + ' 条';
      el('webList').innerHTML =
        items
          .map((item, index) => {
            const url = sourceURL(item.url);
            if (!url) return '';
            return `<article class="web-result">
          ${externalLink(url, new URL(url).hostname + ' ↗')}
          <button type="button" data-result="${index}" title="读取正文">${esc(item.title)}</button>
          <p>${esc(item.snippet)}</p>
        </article>`;
          })
          .join('') || '<p class="web-hint">没有找到网页，可换个关键词或尝试外部搜索。</p>';
      el('webList')
        .querySelectorAll('[data-result]')
        .forEach((button) => {
          const result = items[Number(button.dataset.result)];
          button.onclick = () => read(result.url, result);
        });
    });
  }

  query.addEventListener('input', updateQuery);
  query.form.onsubmit = (event) => {
    event.preventDefault();
    const term = query.value.trim();
    if (!term || busy) return;
    return isAddress() ? read(term) : search(term);
  };
  el('webPaste').onclick = () =>
    guard(async () => {
      if (!(await mayReplace())) return;
      showArticle({ url: sourceURL(query.value) });
      el('webStatus').textContent = '';
      toggleBusy(false);
      text.focus();
    });
  for (const input of [text, title, el('webProject')]) {
    input.addEventListener('input', () => {
      if (input !== el('webProject')) {
        summary = '';
        el('webBrief').hidden = true;
      }
      dirty = true;
      saved = false;
      el('webSave').disabled = false;
      el('webSaved').replaceChildren();
    });
  }
  el('webSummarize').onclick = () =>
    run('正在生成摘要…', async () => {
      if (!text.value.trim()) throw new Error('请先填写正文');
      if (!(await ensureAIConfigured())) return;
      const result = await streamAI({
        scene: 'web_summary',
        title: title.value,
        context: text.value.slice(0, 16000),
      });
      if (!result.content.trim()) throw new Error('模型没有返回摘要');
      summary = result.content;
      el('webBrief').textContent = summary;
      el('webBrief').hidden = false;
      dirty = true;
      saved = false;
      el('webSaved').replaceChildren();
    });
  el('webSave').onclick = () =>
    run('正在收藏…', async () => {
      if (!text.value.trim()) throw new Error('请先填写正文');
      const note = webNote({
        url: source,
        title: title.value,
        text: text.value,
        summary,
        project: el('webProject').value,
        truncated,
      });
      const { item } = await api('POST', '/articles', note);
      saved = true;
      dirty = false;
      el('webSaved').innerHTML = `已收藏 · <a href="#/notes?id=${Number(item.id)}">打开笔记 →</a>`;
      toast('已存入知识库');
    });
  window.addEventListener('beforeunload', (event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  return { root, query, updateQuery, project: el('webProject'), isBusy: () => busy };
}

async function renderWeb() {
  workspace ??= createWorkspace();
  $('#view').replaceChildren(workspace.root);
  if (pendingQuery !== null && !workspace.isBusy()) {
    workspace.query.value = pendingQuery;
    workspace.updateQuery();
    workspace.query.focus();
  }
  pendingQuery = null;
  await ensureProjects();
  workspace.project.innerHTML = projectOptions(workspace.project.value);
}

routes.web = renderWeb;
