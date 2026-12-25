import { $, I, PRI, actions, copyText, esc, projectOptions, refresh, renderMarkdown, todayStr } from './core.js';
import { api, submitGuard } from './api.js';
import { openModal, toast } from './components.js';
import { ensureProjects } from './views/tasks.js';

let cachedAIConfig = null;

export async function getAIConfig(force = false) {
  if (!force && cachedAIConfig) return cachedAIConfig;
  cachedAIConfig = await api('GET', '/ai/config');
  return cachedAIConfig;
}

export async function ensureAIConfigured() {
  const cfg = await getAIConfig();
  if (cfg.configured) return true;
  toast('请先配置大模型接口与 API Key', 'err');
  openAIConfigModal();
  return false;
}

export async function streamAI(payload, { onMeta, onDelta, signal } = {}) {
  const res = await fetch('/api/ai/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('当前浏览器不支持流式读取');
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let meta = {};
  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr || jsonStr === '[DONE]') return;
    let evt;
    try { evt = JSON.parse(jsonStr); } catch { return; }
    if (evt.error) throw new Error(evt.error);
    if (evt.meta) {
      meta = evt.meta;
      if (onMeta) onMeta(meta);
    }
    if (evt.delta) {
      full += evt.delta;
      if (onDelta) onDelta(evt.delta, full);
    }
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) processLine(line);
  }
  if (buffer.trim()) processLine(buffer);
  return { content: full, meta };
}

/* ==================== 1. 大模型配置弹窗 ==================== */
export async function openAIConfigModal(onSaved = null) {
  const cfg = await getAIConfig(true);
  const presets = cfg.presets || [];
  openModal({
    title: '大模型配置（AI 助手）',
    width: 600,
    html: `<div class="ai-status-bar ${cfg.configured ? 'ok' : 'warn'}">
        <span>${cfg.configured ? `已配置：${esc(cfg.model)}` : '尚未完成配置，填写后即可在全工作台调用大模型'}</span>
      </div>
      <div class="field">
        <label class="field-label">快捷服务商预设（OpenAI 兼容协议）</label>
        <div class="ai-presets" id="aiPresets">
          ${presets.map((p) => `<button type="button" class="chip ${cfg.provider === p.id ? 'active' : ''}" data-preset="${esc(p.id)}">${esc(p.name)}</button>`).join('')}
        </div>
        <div class="field-hint" id="aiPresetHint">${esc((presets.find((p) => p.id === cfg.provider) || {}).hint || '')}</div>
      </div>
      <div class="field">
        <label class="field-label" for="aiBaseUrl">接口地址（Base URL）</label>
        <input class="input" id="aiBaseUrl" value="${esc(cfg.base_url)}" placeholder="例如：api.deepseek.com/v1">
      </div>
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="aiModel">模型名称（Model）</label>
          <input class="input" id="aiModel" value="${esc(cfg.model)}" placeholder="例如：deepseek-chat / qwen-plus">
        </div>
        <div class="field">
          <label class="field-label" for="aiTemp">创意度（Temperature: <span id="aiTempVal">${cfg.temperature}</span>）</label>
          <div class="range-row"><input type="range" id="aiTemp" min="0" max="1.5" step="0.1" value="${cfg.temperature}"></div>
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="aiKey">API Key ${cfg.has_api_key ? `<span class="save-state">（当前已保存：${esc(cfg.api_key_masked)}，留空则保持不变）</span>` : ''}</label>
        <input class="input" type="password" id="aiKey" autocomplete="off" placeholder="${cfg.has_api_key ? '留空保持当前 Key，输入新值则覆盖' : '请输入 API Key（Ollama 本机模型可留空）'}">
      </div>
      <div class="field">
        <label class="field-label" for="aiSysPrompt">全局写作偏好（选填）</label>
        <textarea class="textarea" id="aiSysPrompt" rows="2" maxlength="1000" placeholder="例如：我是产品/技术负责人，输出风格偏向结论先行、条理清晰、商务简洁">${esc(cfg.system_prompt || '')}</textarea>
      </div>`,
    foot: `<button class="btn" type="button" id="aiTestBtn" style="margin-right:auto">${I.sparkle}测试连通性</button>
      <button class="btn" type="button" data-close>取消</button>
      <button class="btn btn-primary" type="button" id="aiSaveBtn">保存配置</button>`,
    onMount(el, close) {
      let currentProvider = cfg.provider;
      const presetMap = new Map(presets.map((p) => [p.id, p]));
      const tempInput = $('#aiTemp', el);
      tempInput.addEventListener('input', () => { $('#aiTempVal', el).textContent = tempInput.value; });

      el.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.preset;
          currentProvider = id;
          el.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b === btn));
          const p = presetMap.get(id);
          if (p) {
            if (p.base_url) $('#aiBaseUrl', el).value = p.base_url;
            if (p.model) $('#aiModel', el).value = p.model;
            $('#aiPresetHint', el).textContent = p.hint || '';
          }
        });
      });

      const gather = () => ({
        provider: currentProvider,
        base_url: $('#aiBaseUrl', el).value.trim(),
        model: $('#aiModel', el).value.trim(),
        api_key: $('#aiKey', el).value.trim(),
        temperature: Number(tempInput.value),
        system_prompt: $('#aiSysPrompt', el).value.trim(),
      });

      $('#aiTestBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/ai/test', gather());
        toast(`连接成功（${res.model}，耗时 ${res.latency_ms}ms）`);
      }));

      $('#aiSaveBtn', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const updated = await api('PUT', '/ai/config', gather());
        cachedAIConfig = updated;
        close();
        toast('大模型配置已保存');
        if (onSaved) onSaved(updated);
      }));
    },
  });
}

/* ==================== 2. 全局 AI 写作助手 ==================== */
export async function openFreeAIModal(initialPrompt = '') {
  if (!await ensureAIConfigured()) return;
  const templates = [
    { label: '写商务邮件', prompt: '请帮我起草一封专业、得体、结论先行的商务邮件，主题是：' },
    { label: '写方案框架', prompt: '请帮我起草一份结构清晰的方案文档大纲与核心要点，主题是：' },
    { label: '整理会议纪要', prompt: '请将以下零散的会议记录整理成规范的会议纪要（含核心结论、行动项、待确认问题）：\n' },
    { label: '头脑风暴', prompt: '请围绕以下主题给我 5 个有落地价值的思路和对比建议：' },
  ];
  openModal({
    title: 'AI 写作助手',
    width: 680,
    html: `<div class="ai-presets" style="margin-bottom:12px">
        ${templates.map((t, idx) => `<button type="button" class="chip" data-tpl="${idx}">${esc(t.label)}</button>`).join('')}
      </div>
      <div class="field">
        <textarea class="textarea" id="aiFreePrompt" rows="4" placeholder="告诉大模型你想写什么（如：写一封项目延期沟通邮件、起草季度规划大纲、润色一段文案…）">${esc(initialPrompt)}</textarea>
      </div>
      <div class="head-actions" style="justify-content:space-between;margin-bottom:12px">
        <button class="btn btn-sm btn-ghost" type="button" id="aiFreeConfig">${I.settings}模型设置</button>
        <div class="head-actions">
          <button class="btn btn-sm btn-danger" type="button" id="aiFreeStop" hidden>停止生成</button>
          <button class="btn btn-primary" type="button" id="aiFreeRun">${I.sparkle}开始生成</button>
        </div>
      </div>
      <div id="aiFreeResultWrap" hidden>
        <div class="ai-result-box md" id="aiFreeResult"></div>
        <div class="head-actions" style="margin-top:12px;justify-content:flex-end">
          <button class="btn btn-sm" type="button" id="aiFreeCopy">${I.copy}复制内容</button>
          <button class="btn btn-sm" type="button" id="aiFreeToInbox">${I.inbox}存入收集箱</button>
          <button class="btn btn-sm btn-primary" type="button" id="aiFreeToNote">${I.note}存为知识库笔记</button>
        </div>
      </div>`,
    foot: '<button class="btn" type="button" data-close>关闭</button>',
    onMount(el, close) {
      let lastOutput = '';
      let controller = null;
      const promptEl = $('#aiFreePrompt', el);
      const stopBtn = $('#aiFreeStop', el);
      stopBtn.addEventListener('click', () => controller?.abort());
      el.querySelectorAll('[data-tpl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          promptEl.value = templates[Number(btn.dataset.tpl)].prompt;
          promptEl.focus();
        });
      });
      $('#aiFreeConfig', el).addEventListener('click', () => { controller?.abort(); close(); openAIConfigModal(() => openFreeAIModal(promptEl.value)); });
      $('#aiFreeRun', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const prompt = promptEl.value.trim();
        if (!prompt) { toast('请先输入写作要求', 'err'); return; }
        const btn = ev.currentTarget;
        const old = btn.innerHTML;
        const box = $('#aiFreeResult', el);
        btn.innerHTML = '生成中…';
        stopBtn.hidden = false;
        $('#aiFreeResultWrap', el).hidden = false;
        box.innerHTML = '<div class="save-state">正在流式生成…</div>';
        lastOutput = '';
        controller = new AbortController();
        try {
          await streamAI({ scene: 'free', prompt }, {
            signal: controller.signal,
            onDelta: (_, full) => {
              lastOutput = full;
              box.innerHTML = renderMarkdown(full);
              box.scrollTop = box.scrollHeight;
            },
          });
        } catch (err) {
          if (err.name === 'AbortError') toast('已停止生成');
          else throw err;
        } finally {
          controller = null;
          stopBtn.hidden = true;
          btn.innerHTML = old;
        }
      }));
      $('#aiFreeCopy', el).addEventListener('click', async () => {
        if (await copyText(lastOutput)) toast('已复制到剪贴板');
      });
      $('#aiFreeToInbox', el).addEventListener('click', async () => {
        if (!lastOutput) return;
        await api('POST', '/quick-notes', { content: lastOutput.slice(0, 2000) });
        toast('已放入收集箱');
      });
      $('#aiFreeToNote', el).addEventListener('click', async () => {
        if (!lastOutput) return;
        const firstLine = (lastOutput.split('\n').find((l) => l.trim()) || 'AI 生成文档').replace(/^#+\s*/, '').slice(0, 60);
        await api('POST', '/articles', { title: firstLine, content: lastOutput, tags: 'AI辅助' });
        close();
        toast('已保存为知识库内置笔记');
      });
    },
  });
}

/* ==================== 3. 知识库文档 AI 写作 ==================== */
export async function openNoteAIModal({ title = '', content = '', onApply }) {
  if (!await ensureAIConfigured()) return;
  const modes = [
    { id: 'note_draft', label: '起草正文', desc: '根据标题或要求生成结构化 Markdown 文档' },
    { id: 'note_continue', label: '智能续写', desc: '顺着现有内容自然续写下一段' },
    { id: 'note_polish', label: '润色改写', desc: '优化逻辑结构与文字表达，保留原意' },
    { id: 'note_summary', label: '提炼摘要', desc: '总结核心结论、要点与待定风险' },
    { id: 'note_todos', label: '提取行动项', desc: '从文档中抽取可执行的任务清单' },
    { id: 'note_translate', label: '中英互译', desc: '专业地道翻译并保留 Markdown 排版' },
  ];
  let activeMode = content.trim() ? 'note_polish' : 'note_draft';
  openModal({
    title: '知识库 AI 写作辅助',
    width: 680,
    html: `<div class="ai-presets" id="aiNoteModes" style="margin-bottom:10px">
        ${modes.map((m) => `<button type="button" class="chip ${m.id === activeMode ? 'active' : ''}" data-mode="${m.id}">${m.label}</button>`).join('')}
      </div>
      <div class="field-hint" id="aiNoteHint" style="margin-bottom:12px">${modes.find((m) => m.id === activeMode).desc}</div>
      <div class="field">
        <label class="field-label" for="aiNotePrompt">补充要求（选填）</label>
        <input class="input" id="aiNotePrompt" placeholder="例如：偏向技术评审视角、控制在 500 字以内、增加对比表格…">
      </div>
      <div class="head-actions" style="justify-content:flex-end;margin-bottom:12px">
        <button class="btn btn-sm btn-danger" type="button" id="aiNoteStop" hidden>停止生成</button>
        <button class="btn btn-primary" type="button" id="aiNoteRun">${I.sparkle}生成内容</button>
      </div>
      <div id="aiNoteOutWrap" hidden>
        <div class="ai-result-box md" id="aiNoteOut"></div>
        <div class="head-actions" style="margin-top:12px;justify-content:flex-end">
          <button class="btn btn-sm" type="button" id="aiNoteCopy">${I.copy}复制</button>
          <button class="btn btn-sm" type="button" id="aiNoteAppend">追加到文末</button>
          <button class="btn btn-sm btn-primary" type="button" id="aiNoteReplace">替换全文</button>
        </div>
      </div>`,
    foot: '<button class="btn" type="button" data-close>关闭</button>',
    onMount(el, close) {
      let generated = '';
      let controller = null;
      const stopBtn = $('#aiNoteStop', el);
      stopBtn.addEventListener('click', () => controller?.abort());
      el.querySelectorAll('[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeMode = btn.dataset.mode;
          el.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
          $('#aiNoteHint', el).textContent = modes.find((m) => m.id === activeMode)?.desc || '';
        });
      });
      $('#aiNoteRun', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const btn = ev.currentTarget;
        const old = btn.innerHTML;
        const box = $('#aiNoteOut', el);
        btn.innerHTML = '生成中…';
        stopBtn.hidden = false;
        $('#aiNoteOutWrap', el).hidden = false;
        box.innerHTML = '<div class="save-state">正在流式生成…</div>';
        generated = '';
        controller = new AbortController();
        try {
          await streamAI({
            scene: activeMode,
            title,
            context: content,
            prompt: $('#aiNotePrompt', el).value.trim(),
          }, {
            signal: controller.signal,
            onDelta: (_, full) => {
              generated = full;
              box.innerHTML = renderMarkdown(full);
              box.scrollTop = box.scrollHeight;
            },
          });
        } catch (err) {
          if (err.name === 'AbortError') toast('已停止生成');
          else throw err;
        } finally {
          controller = null;
          stopBtn.hidden = true;
          btn.innerHTML = old;
        }
      }));
      $('#aiNoteCopy', el).addEventListener('click', async () => {
        if (await copyText(generated)) toast('已复制');
      });
      $('#aiNoteAppend', el).addEventListener('click', () => {
        if (!generated) return;
        onApply('append', generated);
        close();
      });
      $('#aiNoteReplace', el).addEventListener('click', () => {
        if (!generated) return;
        onApply('replace', generated);
        close();
      });
    },
  });
}

/* ==================== 4. 今日工作台：AI 今日规划 ==================== */
export async function openDailyPlanAIModal() {
  if (!await ensureAIConfigured()) return;
  openModal({
    title: 'AI 今日行动规划',
    width: 640,
    html: `<div class="field">
        <label class="field-label" for="aiDailyPrompt">今天的特殊情况或侧重点（选填）</label>
        <div class="lkb-path-row">
          <input class="input" id="aiDailyPrompt" placeholder="例如：下午 3 点要外出，上午想集中攻克方案文档">
          <button class="btn btn-sm btn-danger" type="button" id="aiDailyStop" hidden>停止</button>
          <button class="btn btn-primary" type="button" id="aiDailyRun">${I.sparkle}生成规划</button>
        </div>
      </div>
      <div id="aiDailyOut" class="ai-result-box md"><div class="save-state">点击「生成规划」，大模型将结合你今天的日程、未完成任务和活跃项目给出行动建议。</div></div>`,
    foot: `<button class="btn" type="button" id="aiDailyCopy" hidden>${I.copy}复制规划</button><button class="btn" type="button" data-close>关闭</button>`,
    onMount(el) {
      let resultText = '';
      let controller = null;
      const stopBtn = $('#aiDailyStop', el);
      const box = $('#aiDailyOut', el);
      stopBtn.addEventListener('click', () => controller?.abort());
      const run = async (btn) => {
        const old = btn.innerHTML;
        btn.innerHTML = '分析中…';
        stopBtn.hidden = false;
        resultText = '';
        box.innerHTML = '<div class="save-state">正在读取今日日程、任务与活跃项目并流式生成规划…</div>';
        controller = new AbortController();
        try {
          await streamAI({
            scene: 'daily_plan',
            prompt: $('#aiDailyPrompt', el).value.trim(),
          }, {
            signal: controller.signal,
            onDelta: (_, full) => {
              resultText = full;
              box.innerHTML = renderMarkdown(full);
              box.scrollTop = box.scrollHeight;
            },
          });
          if (resultText) $('#aiDailyCopy', el).hidden = false;
        } catch (err) {
          if (err.name === 'AbortError') toast('已停止生成');
          else throw err;
        } finally {
          controller = null;
          stopBtn.hidden = true;
          btn.innerHTML = old;
        }
      };
      const btn = $('#aiDailyRun', el);
      btn.addEventListener('click', (ev) => submitGuard(ev.currentTarget, () => run(ev.currentTarget)));
      $('#aiDailyCopy', el).addEventListener('click', async () => {
        if (resultText && await copyText(resultText)) toast('今日规划已复制');
      });
      submitGuard(btn, () => run(btn));
    },
  });
}

/* ==================== 5. 任务清单：AI 任务拆解 ==================== */
export async function openTaskBreakdownAIModal({ defaultGoal = '', defaultProjectId = null } = {}) {
  if (!await ensureAIConfigured()) return;
  await ensureProjects();
  openModal({
    title: 'AI 任务拆解',
    width: 620,
    html: `<div class="field">
        <label class="field-label" for="aiTaskGoal">输入一个大任务或阶段目标</label>
        <textarea class="textarea" id="aiTaskGoal" rows="2" placeholder="例如：本周五前完成个人工作台 v2 上线发布准备">${esc(defaultGoal)}</textarea>
      </div>
      <div class="form-grid">
        <div class="field"><label class="field-label" for="aiTaskProj">归属项目（选填）</label><select class="select" id="aiTaskProj">${projectOptions(defaultProjectId)}</select></div>
        <div class="field"><label class="field-label" for="aiTaskDue">默认截止日期</label><input class="input" type="date" id="aiTaskDue" value="${todayStr()}"></div>
      </div>
      <div class="head-actions" style="justify-content:flex-end;margin-bottom:12px">
        <button class="btn btn-primary" type="button" id="aiTaskRun">${I.sparkle}智能拆解</button>
      </div>
      <div id="aiTaskListWrap" hidden>
        <div class="field-label">勾选需要创建的子任务</div>
        <div id="aiTaskList" class="ai-checklist"></div>
      </div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="aiTaskImport" hidden>批量创建选中任务</button>',
    onMount(el, close) {
      let generatedTasks = [];
      $('#aiTaskRun', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const goal = $('#aiTaskGoal', el).value.trim();
        if (!goal) { toast('请先输入要拆解的目标', 'err'); return; }
        const btn = ev.currentTarget;
        const old = btn.innerHTML;
        btn.innerHTML = '拆解中…';
        try {
          const res = await api('POST', '/ai/assist', { scene: 'task_breakdown', prompt: goal });
          generatedTasks = Array.isArray(res.data) ? res.data : [];
          if (!generatedTasks.length) { toast('未生成有效子任务，请重试', 'err'); return; }
          $('#aiTaskList', el).innerHTML = generatedTasks.map((t, i) => `<label class="ai-check-item">
            <input type="checkbox" checked data-idx="${i}">
            <div class="ai-check-main">
              <div>${esc(t.content || '')}</div>
              <small>${PRI[t.priority] || '中'}优先级 · 预计 ${Number(t.estimate_minutes) || 25} 分钟</small>
            </div>
          </label>`).join('');
          $('#aiTaskListWrap', el).hidden = false;
          $('#aiTaskImport', el).hidden = false;
        } finally {
          btn.innerHTML = old;
        }
      }));

      $('#aiTaskImport', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const checked = Array.from(el.querySelectorAll('#aiTaskList input:checked')).map((i) => generatedTasks[Number(i.dataset.idx)]);
        if (!checked.length) { toast('请至少勾选一项任务', 'err'); return; }
        const project_id = $('#aiTaskProj', el).value || null;
        const due_date = $('#aiTaskDue', el).value || '';
        for (const t of checked) {
          await api('POST', '/todos', {
            content: String(t.content || '').slice(0, 500),
            priority: ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium',
            estimate_minutes: Number(t.estimate_minutes) || 25,
            project_id,
            due_date,
          });
        }
        close();
        toast(`已批量创建 ${checked.length} 项任务`);
        await refresh();
      }));
    },
  });
}

/* ==================== 6. 项目推进：AI 项目规划 ==================== */
export async function openProjectPlanAIModal(project) {
  if (!await ensureAIConfigured()) return;
  openModal({
    title: `AI 规划项目 · ${project.name}`,
    width: 640,
    html: `<div class="field">
        <label class="field-label" for="aiProjPrompt">补充规划要求（选填）</label>
        <div class="lkb-path-row">
          <input class="input" id="aiProjPrompt" placeholder="例如：希望 4 周内上线 MVP，优先关注核心流程">
          <button class="btn btn-primary" type="button" id="aiProjRun">${I.sparkle}生成方案</button>
        </div>
      </div>
      <div id="aiProjResult" hidden>
        <div class="field"><div class="field-label">建议下一步行动</div><input class="input" id="aiProjNext"></div>
        <div class="field"><div class="field-label">阶段里程碑（勾选写入）</div><div id="aiProjMilestones" class="ai-checklist"></div></div>
        <div class="field"><div class="field-label">首批任务（勾选写入）</div><div id="aiProjTodos" class="ai-checklist"></div></div>
      </div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="aiProjApply" hidden>一键写入项目</button>',
    onMount(el, close) {
      let plan = null;
      $('#aiProjRun', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const btn = ev.currentTarget;
        const old = btn.innerHTML;
        btn.innerHTML = '规划中…';
        try {
          const res = await api('POST', '/ai/assist', {
            scene: 'project_plan',
            title: project.name,
            context: project.description || '',
            prompt: $('#aiProjPrompt', el).value.trim(),
          });
          plan = res.data || {};
          $('#aiProjNext', el).value = plan.next_action || '';
          const ms = Array.isArray(plan.milestones) ? plan.milestones : [];
          const ts = Array.isArray(plan.todos) ? plan.todos : [];
          $('#aiProjMilestones', el).innerHTML = ms.map((m, i) => `<label class="ai-check-item">
            <input type="checkbox" checked data-ms="${i}">
            <div class="ai-check-main"><div>${esc(m.title || '')}</div>${m.note ? `<small>${esc(m.note)}</small>` : ''}</div>
          </label>`).join('');
          $('#aiProjTodos', el).innerHTML = ts.map((t, i) => `<label class="ai-check-item">
            <input type="checkbox" checked data-td="${i}">
            <div class="ai-check-main"><div>${esc(t.content || '')}</div><small>${PRI[t.priority] || '中'}优先级 · 约 ${Number(t.estimate_minutes) || 30} 分钟</small></div>
          </label>`).join('');
          $('#aiProjResult', el).hidden = false;
          $('#aiProjApply', el).hidden = false;
        } finally {
          btn.innerHTML = old;
        }
      }));

      $('#aiProjApply', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        if (!plan) return;
        const nextAction = $('#aiProjNext', el).value.trim();
        if (nextAction) await api('PUT', `/projects/${project.id}`, { next_action: nextAction });
        const msList = Array.from(el.querySelectorAll('[data-ms]:checked')).map((i) => plan.milestones[Number(i.dataset.ms)]);
        for (const m of msList) {
          await api('POST', `/projects/${project.id}/milestones`, { title: m.title, note: m.note || '' });
        }
        const tdList = Array.from(el.querySelectorAll('[data-td]:checked')).map((i) => plan.todos[Number(i.dataset.td)]);
        for (const t of tdList) {
          await api('POST', '/todos', {
            content: t.content,
            priority: ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium',
            estimate_minutes: Number(t.estimate_minutes) || 30,
            project_id: project.id,
          });
        }
        close();
        toast(`已写入 ${msList.length} 个里程碑与 ${tdList.length} 项任务`);
        await refresh();
      }));
    },
  });
}

/* ==================== 7. 收集箱：AI 智能整理 ==================== */
export async function openInboxTriageAIModal(note) {
  if (!await ensureAIConfigured()) return;
  const targetLabel = { todo: '任务清单', article: '知识库笔记', event: '日程日历' };
  openModal({
    title: 'AI 智能整理收集箱',
    width: 540,
    html: `<p class="set-desc">原始记录：${esc(note.content)}</p>
      <div id="aiTriageBody"><div class="save-state">正在分析归类并提炼内容…</div></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="aiTriageConfirm" hidden>确认转换入库</button>',
    onMount(el, close) {
      let suggestion = null;
      (async () => {
        try {
          const res = await api('POST', '/ai/assist', { scene: 'inbox_triage', context: note.content });
          suggestion = res.data || {};
          const target = ['todo', 'article', 'event'].includes(suggestion.target) ? suggestion.target : 'todo';
          $('#aiTriageBody', el).innerHTML = `<div class="ai-status-bar ok" style="margin-bottom:12px">建议转为：<strong>${targetLabel[target]}</strong>${suggestion.reason ? ` — ${esc(suggestion.reason)}` : ''}</div>
            <div class="field"><label class="field-label" for="aiTriTarget">目标类型</label>
              <select class="select" id="aiTriTarget">
                <option value="todo" ${target === 'todo' ? 'selected' : ''}>任务</option>
                <option value="article" ${target === 'article' ? 'selected' : ''}>知识库笔记</option>
                <option value="event" ${target === 'event' ? 'selected' : ''}>日程</option>
              </select>
            </div>
            <div class="field"><label class="field-label" for="aiTriTitle">提炼标题</label><input class="input" id="aiTriTitle" value="${esc(suggestion.title || '')}"></div>
            <div class="field"><label class="field-label" for="aiTriContent">整理后正文 / 备注</label><textarea class="textarea" id="aiTriContent" rows="4">${esc(suggestion.content || note.content)}</textarea></div>`;
          $('#aiTriageConfirm', el).hidden = false;
        } catch (err) {
          $('#aiTriageBody', el).innerHTML = `<div class="ai-status-bar warn">${esc(err.message || 'AI 分析失败')}</div>`;
        }
      })();

      $('#aiTriageConfirm', el).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const target = $('#aiTriTarget', el).value;
        const title = $('#aiTriTitle', el).value.trim() || note.content.slice(0, 60);
        const content = $('#aiTriContent', el).value.trim();
        await api('POST', `/quick-notes/${note.id}/convert`, {
          to: target,
          title,
          content,
          priority: suggestion?.priority || 'medium',
          due_date: todayStr(),
          date: todayStr(),
        });
        close();
        toast(`已通过 AI 整理并转为${targetLabel[target]}`);
        await refresh();
      }));
    },
  });
}

/* ==================== 8. 通用弹窗：AI 一句话智能填表 ==================== */
export function aiQuickFillHTML(placeholder = '一句话描述内容，AI 自动填充下方所有字段…') {
  return `<div class="ai-fill-bar">
    <div class="ai-fill-head">${I.sparkle}<span>AI 一句话自动填表</span><small>输入后回车或点击填充，确认无误再保存</small></div>
    <div class="ai-fill-row">
      <input class="input" type="text" data-ai-fill-input placeholder="${esc(placeholder)}">
      <button class="btn ai-btn" type="button" data-ai-fill-btn>${I.sparkle}智能填充</button>
    </div>
  </div>`;
}

export function bindAIQuickFill(modalEl, type, onFill) {
  const input = modalEl.querySelector('[data-ai-fill-input]');
  const btn = modalEl.querySelector('[data-ai-fill-btn]');
  if (!input || !btn) return;
  const run = async () => {
    const prompt = input.value.trim();
    if (!prompt) { toast('请先输入一句话描述', 'err'); input.focus(); return; }
    if (!await ensureAIConfigured()) return;
    const oldHTML = btn.innerHTML;
    btn.innerHTML = '解析中…';
    try {
      const res = await api('POST', '/ai/assist', { scene: 'form_fill', style: type, prompt });
      const data = res.data || {};
      onFill(data);
      modalEl.querySelectorAll('.input, .select, .textarea').forEach((el) => {
        if (el !== input && el.value) {
          el.classList.remove('ai-filled');
          void el.offsetWidth;
          el.classList.add('ai-filled');
        }
      });
      toast('AI 已自动填充，确认无误后点击保存');
    } finally {
      btn.innerHTML = oldHTML;
    }
  };
  btn.addEventListener('click', (ev) => submitGuard(ev.currentTarget, run));
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      submitGuard(btn, run);
    }
  });
}

/* ==================== 9. 本机知识库：AI 资料问答 ==================== */
export async function openLocalKBAIModal({ mountId, rel = '', isFile = false, label = '' }) {
  if (!await ensureAIConfigured()) return;
  const scopeTitle = label || (isFile ? '当前文档' : '当前目录');
  const quickQs = isFile
    ? ['总结这份文档的核心结论与要点', '提取文档中的所有待办事项和风险点', '用通俗语言解释这份文档的关键内容']
    : ['汇总这个目录下各份文档的核心主题', '帮我找出这些资料里的关键结论与行动项', '对比梳理目录中提到的不同方案'];
  openModal({
    title: `AI 问答 · ${scopeTitle}`,
    width: 680,
    html: `<div class="ai-presets" style="margin-bottom:10px">
        ${quickQs.map((q, i) => `<button type="button" class="chip" data-kbq="${i}">${esc(q)}</button>`).join('')}
      </div>
      <div class="field">
        <div class="lkb-path-row">
          <input class="input" id="aiKbPrompt" placeholder="针对${esc(scopeTitle)}的本地资料提问…">
          <button class="btn btn-sm btn-danger" type="button" id="aiKbStop" hidden>停止</button>
          <button class="btn btn-primary" type="button" id="aiKbRun">${I.sparkle}提问</button>
        </div>
      </div>
      <div id="aiKbFiles" class="ai-files-bar" hidden></div>
      <div id="aiKbResultWrap" hidden>
        <div class="ai-result-box md" id="aiKbResult"></div>
        <div class="head-actions" style="margin-top:12px;justify-content:flex-end">
          <button class="btn btn-sm" type="button" id="aiKbCopy">${I.copy}复制回答</button>
          <button class="btn btn-sm btn-primary" type="button" id="aiKbToNote">${I.note}存为内置笔记</button>
        </div>
      </div>`,
    foot: '<button class="btn" type="button" data-close>关闭</button>',
    onMount(el, close) {
      let answer = '';
      let controller = null;
      const input = $('#aiKbPrompt', el);
      const stopBtn = $('#aiKbStop', el);
      const runBtn = $('#aiKbRun', el);
      stopBtn.addEventListener('click', () => controller?.abort());
      const ask = async () => {
        const prompt = input.value.trim();
        if (!prompt) { toast('请先输入问题', 'err'); input.focus(); return; }
        const old = runBtn.innerHTML;
        const box = $('#aiKbResult', el);
        const filesBar = $('#aiKbFiles', el);
        runBtn.innerHTML = '检索中…';
        stopBtn.hidden = false;
        $('#aiKbResultWrap', el).hidden = false;
        box.innerHTML = '<div class="save-state">正在读取本机资料并流式生成回答…</div>';
        answer = '';
        controller = new AbortController();
        try {
          await streamAI({ scene: 'kb_qa', mount_id: mountId, rel, is_file: isFile, prompt }, {
            signal: controller.signal,
            onMeta: (meta) => {
              if (Array.isArray(meta.files) && meta.files.length) {
                filesBar.hidden = false;
                filesBar.innerHTML = `已参考 ${meta.files.length} 份本机资料：${meta.files.map((f) => `<span>${esc(f)}</span>`).join('')}`;
              }
            },
            onDelta: (_, full) => {
              answer = full;
              box.innerHTML = renderMarkdown(full);
              box.scrollTop = box.scrollHeight;
            },
          });
        } catch (err) {
          if (err.name === 'AbortError') toast('已停止生成');
          else throw err;
        } finally {
          controller = null;
          stopBtn.hidden = true;
          runBtn.innerHTML = old;
        }
      };
      el.querySelectorAll('[data-kbq]').forEach((b) => {
        b.addEventListener('click', () => {
          input.value = quickQs[Number(b.dataset.kbq)];
          submitGuard(runBtn, ask);
        });
      });
      runBtn.addEventListener('click', () => submitGuard(runBtn, ask));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitGuard(runBtn, ask); }
      });
      $('#aiKbCopy', el).addEventListener('click', async () => {
        if (answer && await copyText(answer)) toast('已复制到剪贴板');
      });
      $('#aiKbToNote', el).addEventListener('click', async () => {
        if (!answer) return;
        await api('POST', '/articles', {
          title: `AI 资料问答：${(input.value.trim() || scopeTitle).slice(0, 48)}`,
          content: `> 问题：${input.value.trim()}\n\n${answer}`,
          tags: 'AI问答,知识库',
        });
        close();
        toast('已保存为知识库内置笔记');
      });
    },
  });
}

Object.assign(actions, {
  'ai-config': () => openAIConfigModal(),
  'ai-assistant': () => openFreeAIModal(),
  'ai-daily-plan': () => openDailyPlanAIModal(),
  'ai-task-breakdown': () => openTaskBreakdownAIModal(),
});
