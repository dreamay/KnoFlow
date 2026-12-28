import { $, esc, projectOptions, routes } from '../core.js';
import { api, guard, submitGuard } from '../api.js';
import { confirmDialog, pageHead, toast } from '../components.js';
import { ensureProjects } from './tasks.js';

const states = {
  queued: '排队中',
  running: '采集中',
  done: '已完成',
  failed: '未完成',
  paused: '已暂停',
};
const periods = { 0: '仅一次', 6: '每 6 小时', 24: '每天', 168: '每周' };
const active = (job) => ['queued', 'running'].includes(job.status);
const formatTime = (value) => esc((value || '').replace('T', ' ').slice(0, 16));

export function jobOptions(data) {
  const body = {};
  for (const key of ['url', 'topic', 'keyword']) body[key] = data.get(key).trim();
  for (const key of ['limit', 'depth', 'delay', 'days', 'hours', 'project_id'])
    body[key] = Number(data.get(key));
  for (const key of ['archive', 'ai', 'public_dns']) body[key] = data.has(key);
  return body;
}

export function jobHTML(job) {
  const running = active(job);
  const settings = [
    periods[job.hours],
    `最多 ${job.limit} 页`,
    `深度 ${job.depth}`,
    job.days && `近 ${job.days} 天`,
    job.keyword && `包含“${job.keyword}”`,
    job.ai ? 'AI 分析' : '本地摘要',
    job.archive && '另存正文',
    job.public_dns && '公共 DNS',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<article class="research-job" data-job="${Number(job.id)}">
    <div class="web-row"><span class="research-state">${states[job.status] || '未知'}</span>
      <h3 class="card-title">${esc(job.topic || job.url)}</h3>
      <span class="web-hint">#${Number(job.id)} · ${formatTime(job.updated_at)}</span>
    </div>
    ${job.topic ? `<div class="web-hint">${esc(job.url)}</div>` : ''}
    <div class="web-hint">${esc(settings)}</div>
    <p>${esc(job.detail || '等待后台采集')}${job.next_run ? ` · 下次检查 ${formatTime(job.next_run)}` : ''}</p>
    <div class="web-row">
      ${job.report_id ? `<a class="btn btn-primary btn-sm" href="#/notes?id=${Number(job.report_id)}">打开最近报告</a>` : ''}
      ${!running ? `<button class="btn btn-sm" data-job-action="run">${job.status === 'paused' && job.hours ? '恢复监控' : '再次检查'}</button>` : ''}
      ${running || job.next_run ? `<button class="btn btn-sm" data-job-action="stop">${job.hours ? '暂停监控' : '停止采集'}</button>` : ''}
      <button class="card-link" data-job-action="remove">移除</button>
    </div>
  </article>`;
}

function createResearch() {
  const root = document.createElement('div');
  root.className = 'research';
  root.innerHTML = `${pageHead('网站研究', '从公开页面发现同站文章，将摘要和来源保存到知识库。', '<a href="#/web" class="btn">网页搜索</a>')}
  <form class="card">
    <label>入口网址<input class="input" name="url" type="url" required maxlength="4096" placeholder="https://example.org/news/" autocomplete="off"></label>
    <div class="research-grid">
      <label>包含关键词<input class="input" name="keyword" maxlength="80" placeholder="可选，匹配标题或正文"></label>
      <label>发布日期<select class="select" name="days"><option value="0">不限日期</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option></select></label>
      <label>检查频率<select class="select" name="hours">${Object.entries(periods)
        .map(([n, label]) => `<option value="${n}">${label}</option>`)
        .join('')}</select></label>
      <label>关联项目<select name="project_id" class="select"></select></label>
    </div>
    <details><summary>采集范围与网络</summary>
      <div class="research-grid">
        <label>最多访问页数<input class="input" type="number" name="limit" min="1" max="20" value="8" required></label>
        <label>链接深度<select class="select" name="depth"><option value="0">仅入口页</option><option value="1" selected>1 层</option><option value="2">2 层</option><option value="3">3 层</option></select></label>
        <label>请求间隔（秒）<input class="input" type="number" name="delay" min="2" max="60" value="2" required></label>
      </div>
      <label><input type="checkbox" name="public_dns">使用 Google 公共 DNS 查询网站域名（本机解析异常时可选）</label>
    </details>
    <div class="web-row">
      <label><input type="checkbox" name="archive" checked>另存每篇正文</label>
      <label><input type="checkbox" name="ai">使用 AI 综合分析</label>
    </div>
    <label hidden id="researchTopic">研究问题<input class="input" name="topic" maxlength="300" placeholder="例如，比较本周各篇文章的主要观点和分歧"></label>
    <p class="web-hint">默认在本机提取摘要。启用 AI 后会将研究问题、标题、日期和正文摘录发送给已配置的模型，可能产生费用。<br>
      仅填写公开网址。限定日期时会跳过日期未知的页面。定时检查仅在服务运行时执行，只为新增内容生成报告。</p>
    <div class="web-row"><button type="submit" class="btn btn-primary">开始研究</button><span class="web-hint" id="researchScope"></span></div>
  </form>
  <section class="card">
    <div class="card-head"><h2 class="card-title">研究记录</h2><button class="card-link" id="refreshResearch">刷新</button></div>
    <div id="researchJobs" aria-live="polite">正在加载…</div>
  </section>`;
  const form = $('form', root);
  const fields = form.elements;
  const list = $('#researchJobs', root);
  const submit = $('button[type="submit"]', form);
  let timer;
  let revision = 0;
  let last = '';
  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    const version = ++revision;
    const { items } = await api('GET', '/research');
    if (version !== revision || !root.isConnected) return;
    const html =
      items.map(jobHTML).join('') ||
      '<p class="web-hint">暂无记录。输入文章列表网址，或在采集范围中选择仅入口页。</p>';
    if (html !== last) {
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const job = focused?.closest('[data-job]')?.dataset.job;
      list.innerHTML = last = html;
      if (job && focused.dataset.jobAction) {
        list
          .querySelector(`[data-job="${job}"] [data-job-action="${focused.dataset.jobAction}"]`)
          ?.focus({ preventScroll: true });
      }
    }
    timer = setTimeout(() => guard(refresh), items.some(active) ? 2000 : 30000);
  }
  function update() {
    $('#researchTopic', root).hidden = !fields.ai.checked;
    fields.topic.disabled = !fields.ai.checked;
    submit.textContent = Number(fields.hours.value) ? '开始并定时检查' : '开始研究';
    $('#researchScope', root).textContent =
      `最多 ${fields.limit.value} 页 · ${fields.depth.selectedOptions[0].text} · 间隔至少 ${fields.delay.value} 秒`;
  }
  form.addEventListener('input', update);
  form.addEventListener(
    'invalid',
    () => {
      $('details', form).open = true;
    },
    true,
  );
  update();
  form.onsubmit = (event) => {
    event.preventDefault();
    return submitGuard(submit, async () => {
      const data = new FormData(form);
      if (!fields.ai.checked) data.set('topic', '');
      const { item } = await api('POST', '/research', jobOptions(data));
      toast(`研究任务 #${item.id} 已排队`);
      await refresh();
    });
  };
  list.onclick = (event) => {
    const btn = event.target.closest('[data-job-action]');
    if (!btn) return;
    const action = btn.dataset.jobAction;
    const path = '/research/' + btn.closest('[data-job]').dataset.job;
    return submitGuard(btn, async () => {
      if (action === 'remove') {
        if (
          !(await confirmDialog({
            title: '移除研究任务',
            text: '将停止后续采集。知识库中已有的报告和正文会保留。',
            okText: '移除',
          }))
        )
          return;
        await api('DELETE', path);
      } else await api('POST', path + '/' + action);
      await refresh();
    });
  };
  $('#refreshResearch', root).onclick = () => guard(refresh);
  return { root, refresh, project: fields.project_id };
}

let workspace;
routes.research = async () => {
  workspace ??= createResearch();
  $('#view').replaceChildren(workspace.root);
  await ensureProjects();
  workspace.project.innerHTML = projectOptions(workspace.project.value);
  await workspace.refresh();
};
