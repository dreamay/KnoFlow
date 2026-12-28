import { $, I, cache, esc, refresh, renderMarkdown } from './core.js';
import { sourcesHTML } from './webLinks.js';
import { api } from './api.js';
import { toast } from './components.js';
import { ensureAIConfigured } from './ai.js';

const claw = {
  open: false,
  tab: 'chat', // chat | memory | skills | heartbeat
  sessions: [],
  sessionId: null,
  messages: [],
  pendingApprovals: [],
  busy: false,
  abortCtrl: null,
  liveSteps: [],
  liveText: '',
  liveThinking: false,
  memoryContent: '',
  skills: [],
  editingSkill: null,
  heartbeat: null,
};

const QUICK_PROMPTS = [
  '总结今天的日程和待办，给我排个优先顺序',
  '检查我所有绑定项目的 Git 状态，看看有哪些未提交改动',
  '查看收集箱里的记录，帮我整理并建好对应任务',
  '把下面这段会议要点拆成日程、任务和纪要：',
];

async function readSSEStream(url, payload, onEvent, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch (e) {}
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 2);
      if (!raw.startsWith('data:')) continue;
      const jsonStr = raw.slice(5).trim();
      if (!jsonStr) continue;
      let ev = null;
      try { ev = JSON.parse(jsonStr); } catch (e) { continue; }
      if (ev.error) throw new Error(ev.error);
      onEvent(ev);
    }
  }
}

function stepsHTML(steps, running = false) {
  if (!steps || !steps.length) return '';
  const okCount = steps.filter((s) => s.ok !== false).length;
  return `<details class="claw-steps" ${running ? 'open' : ''}>
    <summary class="claw-steps-head">
      <span>${running ? '正在执行步骤…' : `已执行 ${steps.length} 步操作（${okCount} 成功）`}</span>
    </summary>
    <div class="claw-steps-list">
      ${steps.map((s) => `<div class="claw-step-item ${s.running ? 'running' : (s.ok === false ? 'err' : 'ok')}">
        <span class="claw-step-dot">${s.running ? '⋯' : (s.ok === false ? '✕' : '✓')}</span>
        <div class="claw-step-body">
          <div class="claw-step-label">${esc(s.label || s.name)} <span class="claw-lvl">${esc(s.level || 'L0')}</span></div>
          ${s.name === 'research_site' && s.ok ? '<a class="card-link" data-claw-act="close" href="#/research">查看网站研究 →</a>' : ''}
          <div class="claw-step-sum">${esc(s.summary || (s.running ? '执行中…' : ''))}</div>
        </div>
      </div>`).join('')}
    </div>
  </details>`;
}

function approvalCardHTML(a) {
  const argsStr = JSON.stringify(a.args || {}, null, 2);
  return `<div class="claw-approval-card" data-approval-id="${a.id || a.approval_id}">
    <div class="claw-approval-head">
      <span class="claw-approval-badge">高危确认</span>
      <strong>${esc(a.tool_label || a.label || a.tool_name || a.name)}</strong>
    </div>
    <p class="claw-approval-note">${esc(a.risk_note || '此操作将修改本机文件、执行命令或删除数据，请确认后继续。')}</p>
    <pre class="claw-approval-args">${esc(argsStr)}</pre>
    <div class="claw-approval-actions">
      <button class="btn btn-sm" type="button" data-claw-act="reject-approval" data-aid="${a.id || a.approval_id}" ${claw.busy ? 'disabled' : ''}>拒绝</button>
      <button class="btn btn-sm btn-primary" type="button" data-claw-act="accept-approval" data-aid="${a.id || a.approval_id}" ${claw.busy ? 'disabled' : ''}>允许执行</button>
    </div>
  </div>`;
}

function answerHTML(content, steps) {
  const web = Array.isArray(steps) && steps.find((s) => s.name === 'web_search');
  if (web) {
    return `<div class="claw-bubble web-answer">${esc(content)}</div>${sourcesHTML(web.sources)}`;
  }
  return `<div class="claw-bubble md">${renderMarkdown(content || '')}</div>`;
}

function chatTabHTML() {
  const sessionOpts = claw.sessions.length
    ? claw.sessions.map((s) => `<option value="${s.id}" ${s.id === claw.sessionId ? 'selected' : ''}>${s.kind === 'heartbeat' ? '[巡检] ' : ''}${esc(s.title)}</option>`).join('')
    : '<option value="">新对话</option>';

  const msgBlocks = claw.messages.map((m) => {
    if (m.role === 'user') {
      return `<div class="claw-msg user"><div class="claw-bubble">${esc(m.content)}</div></div>`;
    }
    return `<div class="claw-msg assistant">
      ${stepsHTML(m.steps, false)}
      ${answerHTML(m.content, m.steps)}
    </div>`;
  }).join('');

  const liveBlock = (claw.busy || claw.liveSteps.length || claw.liveText)
    ? `<div class="claw-msg assistant live">
        ${stepsHTML(claw.liveSteps, true)}
        ${claw.liveThinking && !claw.liveText ? '<div class="claw-thinking">思考与规划下一步…</div>' : ''}
        ${claw.liveText ? answerHTML(claw.liveText, claw.liveSteps) : ''}
      </div>`
    : '';

  const approvalBlocks = claw.pendingApprovals.map(approvalCardHTML).join('');

  const emptyHero = !claw.messages.length && !claw.busy && !claw.pendingApprovals.length
    ? `<div class="claw-welcome">
        <div class="claw-welcome-icon">${I.sparkle}</div>
        <h3>知行台 Claw · 说句话帮你干事</h3>
        <p>可直接查/建日程与任务、整理收集箱、读本机项目与知识库文件、看 Git 改动；删除、写文件与终端命令会自动暂停等你确认。</p>
        <div class="claw-chips">
          ${QUICK_PROMPTS.map((q) => `<button type="button" class="claw-chip" data-claw-act="use-chip" data-text="${esc(q)}">${esc(q)}</button>`).join('')}
        </div>
      </div>`
    : '';

  return `<div class="claw-chat-wrap">
    <div class="claw-sess-bar">
      <select class="select claw-sess-select" id="clawSessSelect">${sessionOpts}</select>
      <button class="btn btn-sm" type="button" data-claw-act="new-session">${I.plus}新对话</button>
      ${claw.sessionId ? `<button class="icon-btn danger" type="button" data-claw-act="delete-session" title="删除当前对话">${I.trash}</button>` : ''}
    </div>
    <div class="claw-stream" id="clawStream">
      ${emptyHero}
      ${msgBlocks}
      ${liveBlock}
      ${approvalBlocks}
    </div>
    <div class="claw-composer">
      <textarea class="textarea claw-input" id="clawInput" rows="2" placeholder="输入指令，例如：帮我查明天下午有没有空，安排 1 小时评审会并建 2 个准备任务（Enter 发送，Shift+Enter 换行）" ${claw.busy ? 'disabled' : ''}></textarea>
      <div class="claw-composer-foot">
        <span class="save-state">联网问答会向必应发送本次问题，模型将读取问题与搜索摘要</span>
        ${claw.busy
          ? '<button class="btn btn-sm btn-danger" type="button" data-claw-act="stop">停止</button>'
          : `<button class="btn btn-sm" type="button" data-claw-act="web" title="用必应搜索本次问题，不执行工作台操作">${I.search}联网问答</button>
             <button class="btn btn-sm btn-primary" type="button" data-claw-act="send">发送执行</button>`}
      </div>
    </div>
  </div>`;
}

function memoryTabHTML() {
  return `<div class="claw-pane">
    <div class="claw-pane-head">
      <div>
        <h4>长期工作记忆（MEMORY.md）</h4>
        <p class="save-state">透明可编辑，每次对话自动精简注入上下文；你也可以直接对 Claw 说“记住……”。</p>
      </div>
      <button class="btn btn-sm btn-primary" type="button" data-claw-act="save-memory">保存记忆</button>
    </div>
    <textarea class="textarea claw-code-editor" id="clawMemoryEditor">${esc(claw.memoryContent)}</textarea>
  </div>`;
}

function skillsTabHTML() {
  const cur = claw.editingSkill;
  return `<div class="claw-pane">
    <div class="claw-pane-head">
      <div>
        <h4>自定义技能库（skills/*.md）</h4>
        <p class="save-state">按需加载：平时只暴露技能名和简介，匹配时由 Claw 自动读取完整规范。</p>
      </div>
      <button class="btn btn-sm btn-primary" type="button" data-claw-act="new-skill">${I.plus}新建技能</button>
    </div>
    <div class="claw-skill-list">
      ${claw.skills.map((s) => `<button type="button" class="claw-skill-item ${cur && cur.name === s.name ? 'active' : ''}" data-claw-act="edit-skill" data-name="${esc(s.name)}">
        <strong>${esc(s.name)}</strong>
        <span>${esc(s.description || '点击查看或编辑技能步骤')}</span>
      </button>`).join('')}
    </div>
    ${cur ? `<div class="claw-skill-editor-box">
      <div class="field">
        <label class="field-label" for="clawSkillName">技能名称</label>
        <input class="input" id="clawSkillName" value="${esc(cur.name)}" placeholder="例如：需求评审检查">
      </div>
      <div class="field">
        <label class="field-label" for="clawSkillContent">技能 Markdown 规则</label>
        <textarea class="textarea claw-code-editor small" id="clawSkillContent">${esc(cur.content)}</textarea>
      </div>
      <div class="head-actions" style="justify-content:flex-end">
        ${cur.isNew ? '' : `<button class="btn btn-sm btn-danger" type="button" data-claw-act="delete-skill" data-name="${esc(cur.name)}">删除技能</button>`}
        <button class="btn btn-sm btn-primary" type="button" data-claw-act="save-skill">保存技能</button>
      </div>
    </div>` : ''}
  </div>`;
}

function heartbeatTabHTML() {
  const hb = claw.heartbeat || { enabled: false, times: '09:00,18:00', last_at: '', content: '' };
  return `<div class="claw-pane">
    <div class="claw-pane-head">
      <div>
        <h4>低耗主动巡检（HEARTBEAT.md）</h4>
        <p class="save-state">到点先用 Python 代码扫描日程/任务/里程碑/Git 改动，有待处理事项才调用大模型推送通知。</p>
      </div>
      <button class="btn btn-sm ai-btn" type="button" data-claw-act="run-heartbeat">${I.sparkle}立即巡检</button>
    </div>
    <label class="acal-sync-check" style="margin-bottom:10px">
      <input type="checkbox" id="clawHbEnabled" ${hb.enabled ? 'checked' : ''}>
      <span>开启定时后台巡检（依赖后台常驻服务）</span>
    </label>
    <div class="field">
      <label class="field-label" for="clawHbTimes">每日巡检时间点（24小时制，逗号分隔）</label>
      <div class="lkb-path-row">
        <input class="input" id="clawHbTimes" value="${esc(hb.times || '09:00,18:00')}" placeholder="09:00,18:00">
        <button class="btn btn-sm btn-primary" type="button" data-claw-act="save-heartbeat">保存配置</button>
      </div>
      ${hb.last_at ? `<div class="field-hint">上次巡检：${esc(hb.last_at.replace('T', ' '))}</div>` : ''}
    </div>
    <div class="field" style="flex:1;display:flex;flex-direction:column">
      <label class="field-label" for="clawHbContent">巡检清单（HEARTBEAT.md）</label>
      <textarea class="textarea claw-code-editor small" id="clawHbContent" style="flex:1">${esc(hb.content || '')}</textarea>
    </div>
  </div>`;
}

function renderDrawer() {
  const drawer = $('#clawDrawer');
  const fab = $('#clawFab');
  if (!drawer || !fab) return;
  drawer.classList.toggle('open', claw.open);
  drawer.setAttribute('aria-hidden', claw.open ? 'false' : 'true');
  fab.classList.toggle('hidden', claw.open);
  if (!claw.open) return;

  const tabs = [
    ['chat', '对话'],
    ['memory', '记忆'],
    ['skills', '技能'],
    ['heartbeat', '巡检'],
  ];
  let body = '';
  if (claw.tab === 'chat') body = chatTabHTML();
  else if (claw.tab === 'memory') body = memoryTabHTML();
  else if (claw.tab === 'skills') body = skillsTabHTML();
  else body = heartbeatTabHTML();

  drawer.innerHTML = `<div class="claw-head">
      <div class="claw-brand">${I.sparkle}<span>知行台 Claw</span></div>
      <div class="seg claw-tabs">
        ${tabs.map(([k, l]) => `<button type="button" class="${claw.tab === k ? 'active' : ''}" data-claw-act="tab" data-tab="${k}">${l}</button>`).join('')}
      </div>
      <button class="icon-btn" type="button" data-claw-act="close" title="收起 (⌘J)">${I.x}</button>
    </div>
    <div class="claw-body">${body}</div>`;

  const stream = $('#clawStream', drawer);
  if (stream) stream.scrollTop = stream.scrollHeight;

  const sessSel = $('#clawSessSelect', drawer);
  if (sessSel) {
    sessSel.addEventListener('change', async (e) => {
      const val = Number(e.target.value);
      if (val) await loadSession(val);
    });
  }
  const input = $('#clawInput', drawer);
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendPrompt();
      }
    });
  }
}

async function loadSessions(selectFirst = false) {
  const res = await api('GET', '/claw/sessions');
  claw.sessions = res.items || [];
  if (selectFirst && !claw.sessionId && claw.sessions.length) {
    await loadSession(claw.sessions[0].id);
  }
}

async function loadSession(sid) {
  claw.sessionId = sid;
  const res = await api('GET', `/claw/sessions/${sid}/messages`);
  claw.messages = res.items || [];
  claw.pendingApprovals = res.pending_approvals || [];
  renderDrawer();
}

async function loadTabData(tab) {
  if (tab === 'chat') {
    await loadSessions(true);
  } else if (tab === 'memory') {
    const res = await api('GET', '/claw/memory');
    claw.memoryContent = res.content || '';
  } else if (tab === 'skills') {
    const res = await api('GET', '/claw/skills');
    claw.skills = res.items || [];
    if (!claw.editingSkill && claw.skills.length) {
      claw.editingSkill = { ...claw.skills[0], isNew: false };
    }
  } else if (tab === 'heartbeat') {
    claw.heartbeat = await api('GET', '/claw/heartbeat');
  }
  renderDrawer();
}

async function runStream(url, payload) {
  claw.busy = true;
  claw.liveSteps = [];
  claw.liveText = '';
  claw.liveThinking = true;
  claw.abortCtrl = new AbortController();
  renderDrawer();

  let anyMutated = false;
  try {
    await readSSEStream(url, payload, (ev) => {
      if (ev.type === 'session') {
        claw.sessionId = ev.session_id;
      } else if (ev.type === 'thinking') {
        claw.liveThinking = true;
      } else if (ev.type === 'tool_start') {
        claw.liveThinking = false;
        claw.liveSteps.push({
          call_id: ev.call_id,
          name: ev.name,
          label: ev.label,
          level: ev.level,
          running: true,
          summary: '执行中…',
        });
      } else if (ev.type === 'tool_result') {
        const found = claw.liveSteps.find((s) => s.call_id === ev.call_id);
        if (found) {
          found.running = false;
          found.ok = ev.ok;
          if (ev.sources) found.sources = ev.sources;
          found.summary = ev.summary;
        } else {
          claw.liveSteps.push({ ...ev, running: false });
        }
        if (ev.mutated) anyMutated = true;
      } else if (ev.type === 'approval_required') {
        claw.liveThinking = false;
        claw.pendingApprovals = [ev];
      } else if (ev.type === 'delta') {
        claw.liveThinking = false;
        claw.liveText += ev.content || '';
      } else if (ev.type === 'done') {
        if (ev.mutated) anyMutated = true;
      }
      renderDrawer();
    }, claw.abortCtrl.signal);
  } catch (err) {
    if (err.name !== 'AbortError') {
      toast(err.message || '执行中断', 'err');
    }
  } finally {
    claw.busy = false;
    claw.abortCtrl = null;
    claw.liveSteps = [];
    claw.liveText = '';
    claw.liveThinking = false;
    await loadSessions(false);
    if (claw.sessionId) {
      await loadSession(claw.sessionId);
    } else {
      renderDrawer();
    }
    if (anyMutated) {
      cache.projectsComplete = false;
      refresh().catch(() => {});
    }
  }
}

async function sendPrompt(customText = null, web = false) {
  if (claw.busy) return;
  const input = $('#clawInput');
  const text = (customText !== null ? customText : (input ? input.value : '')).trim();
  if (!text) {
    input?.focus();
    return toast('请先输入问题', 'err');
  }
  if (web && text.length > 300) return toast('联网问题最多 300 字', 'err');
  if (!await ensureAIConfigured() || claw.busy) return;
  if (input) input.value = '';
  claw.messages.push({ role: 'user', content: text, steps: [] });
  claw.pendingApprovals = [];
  await runStream('/api/claw/stream', { session_id: claw.sessionId, prompt: text, web });
}

export async function toggleClaw(forceOpen = null) {
  claw.open = forceOpen !== null ? Boolean(forceOpen) : !claw.open;
  renderDrawer();
  if (claw.open) {
    await loadTabData(claw.tab);
    setTimeout(() => { $('#clawInput')?.focus(); }, 60);
  }
}

export function setupClaw() {
  if ($('#clawFab')) return;
  const fab = document.createElement('button');
  fab.id = 'clawFab';
  fab.type = 'button';
  fab.className = 'claw-fab';
  fab.title = '打开知行台 Claw (⌘J)';
  fab.innerHTML = `${I.sparkle}<span>知行助手</span><kbd>⌘J</kbd>`;
  fab.addEventListener('click', () => toggleClaw(true));
  document.body.appendChild(fab);

  const drawer = document.createElement('aside');
  drawer.id = 'clawDrawer';
  drawer.className = 'claw-drawer';
  drawer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(drawer);

  drawer.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-claw-act]');
    if (!btn) return;
    const act = btn.dataset.clawAct;
    try {
      if (act === 'close') {
        toggleClaw(false);
      } else if (act === 'tab') {
        claw.tab = btn.dataset.tab;
        renderDrawer();
        await loadTabData(claw.tab);
      } else if (act === 'new-session') {
        claw.sessionId = null;
        claw.messages = [];
        claw.pendingApprovals = [];
        renderDrawer();
        $('#clawInput')?.focus();
      } else if (act === 'delete-session' && claw.sessionId) {
        await api('DELETE', `/claw/sessions/${claw.sessionId}`);
        claw.sessionId = null;
        claw.messages = [];
        claw.pendingApprovals = [];
        await loadSessions(true);
        renderDrawer();
        toast('对话已删除');
      } else if (act === 'use-chip') {
        const txt = btn.dataset.text || '';
        const input = $('#clawInput');
        if (txt.endsWith('：') || txt.endsWith(':')) {
          if (input) { input.value = txt; input.focus(); }
        } else {
          await sendPrompt(txt);
        }
      } else if (act === 'send' || act === 'web') {
        await sendPrompt(null, act === 'web');
      } else if (act === 'stop') {
        claw.abortCtrl?.abort();
      } else if (act === 'accept-approval' || act === 'reject-approval') {
        const aid = Number(btn.dataset.aid);
        const approved = act === 'accept-approval';
        claw.pendingApprovals = [];
        await runStream('/api/claw/approve-stream', { approval_id: aid, approved });
      } else if (act === 'save-memory') {
        const val = $('#clawMemoryEditor')?.value || '';
        await api('PUT', '/claw/memory', { content: val });
        claw.memoryContent = val;
        toast('长期工作记忆已保存');
      } else if (act === 'new-skill') {
        claw.editingSkill = {
          name: '',
          content: '---\ndescription: 一句话说明这个技能的用途\n---\n# 执行步骤\n\n1. \n2. \n',
          isNew: true,
        };
        renderDrawer();
      } else if (act === 'edit-skill') {
        const found = claw.skills.find((s) => s.name === btn.dataset.name);
        if (found) {
          claw.editingSkill = { ...found, isNew: false };
          renderDrawer();
        }
      } else if (act === 'save-skill') {
        const name = ($('#clawSkillName')?.value || '').trim();
        const content = $('#clawSkillContent')?.value || '';
        if (!name) { toast('请填写技能名称', 'err'); return; }
        const res = await api('POST', '/claw/skills', { name, content });
        claw.skills = res.items || [];
        claw.editingSkill = { ...res.item, isNew: false };
        renderDrawer();
        toast(`技能「${res.item.name}」已保存`);
      } else if (act === 'delete-skill') {
        const name = btn.dataset.name;
        const res = await api('POST', '/claw/skills/delete', { name });
        claw.skills = res.items || [];
        claw.editingSkill = claw.skills.length ? { ...claw.skills[0], isNew: false } : null;
        renderDrawer();
        toast('技能已删除');
      } else if (act === 'save-heartbeat') {
        claw.heartbeat = await api('PUT', '/claw/heartbeat', {
          enabled: $('#clawHbEnabled')?.checked,
          times: ($('#clawHbTimes')?.value || '09:00,18:00').trim(),
          content: $('#clawHbContent')?.value || '',
        });
        renderDrawer();
        toast('主动巡检配置已保存');
      } else if (act === 'run-heartbeat') {
        if (!await ensureAIConfigured()) return;
        btn.disabled = true;
        btn.textContent = '巡检中…';
        try {
          const res = await api('POST', '/claw/heartbeat/run', { force: true });
          if (res.skipped) {
            toast(res.reason || '当前无待提醒事项');
          } else {
            toast('巡检完成，已生成简报');
            claw.tab = 'chat';
            await loadSessions(false);
            if (res.session_id) await loadSession(res.session_id);
          }
        } finally {
          btn.disabled = false;
        }
      }
    } catch (err) {
      toast(err.message || '操作失败', 'err');
    }
  });
}
