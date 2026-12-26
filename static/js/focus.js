import { $, $$, I, actions, esc, pad2, refresh, state } from './core.js';
import { api, guard } from './api.js';
import { toast } from './components.js';

const KEY = 'wb_focus_v3';
export const focus = {
  presets: [15, 25, 45], duration: 25, remaining: 1500, endAt: null,
  running: false, active: false, label: '', taskId: null, projectId: null,
  sessionStartedAt: null, pending: null,
};
let saving = false;

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(focus)); } catch {}
}

function load() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { return; }
  if (!saved) return;
  focus.duration = focus.presets.includes(Number(saved.duration)) ? Number(saved.duration) : 25;
  focus.remaining = Math.max(0, Number(saved.remaining ?? focus.duration * 60));
  focus.endAt = Number(saved.endAt) || null;
  focus.active = Boolean(saved.active);
  focus.pending = saved.pending || null;
  focus.running = Boolean(saved.running && focus.endAt && !focus.pending);
  focus.label = String(saved.label || '').slice(0, 60);
  focus.taskId = saved.taskId || null;
  focus.projectId = saved.projectId || null;
  focus.sessionStartedAt = saved.sessionStartedAt || null;
}

export function focusRemaining() {
  if (!focus.running) return focus.remaining;
  return Math.max(0, Math.min(focus.remaining, Math.ceil((focus.endAt - Date.now()) / 1000)));
}

export function updateFocusUI() {
  const remaining = focusRemaining();
  const time = `${pad2(Math.floor(remaining / 60))}:${pad2(remaining % 60)}`;
  const status = saving ? '正在记录' : focus.pending ? '保存失败，请重试'
    : focus.running ? '专注进行中' : focus.active ? '已暂停' : '准备开始';
  const clock = $('#focusClock');
  if (clock) clock.textContent = time;
  const statusEl = $('#focusStatus');
  if (statusEl) statusEl.textContent = status;
  const start = $('#focusStart');
  if (start) {
    start.hidden = Boolean(focus.pending);
    start.textContent = focus.running ? '暂停' : focus.active ? '继续' : '开始专注';
  }
  $('#timerRing')?.classList.toggle('running', focus.running);
  const finishButton = $('#focusFinish');
  if (finishButton) {
    finishButton.hidden = !focus.active;
    finishButton.disabled = saving;
    finishButton.textContent = saving ? '正在记录…' : focus.pending ? '重试保存' : '结束并记录';
  }
  const cancel = $('#focusCancel');
  if (cancel) {
    cancel.hidden = !focus.active;
    cancel.disabled = saving;
  }
  $$('.focus-presets .chip').forEach(button => {
    button.classList.toggle('active', Number(button.dataset.min) === focus.duration);
    button.disabled = focus.active;
  });
  const top = $('#topFocus');
  if (top) {
    top.hidden = !focus.active;
    top.textContent = `${time} · ${status}`;
  }
  document.title = focus.active ? `${time} · 知行台` : '知行台 · KnoFlow';
}

function reset() {
  Object.assign(focus, {
    running: false, active: false, endAt: null, remaining: focus.duration * 60,
    pending: null, sessionStartedAt: null, taskId: null, projectId: null, label: '',
  });
  save();
  updateFocusUI();
}

async function finish() {
  if (!focus.active || saving) return;
  if (!focus.pending) {
    const ended = focus.running ? Math.min(Date.now(), focus.endAt) : Date.now();
    focus.remaining = focusRemaining();
    const minutes = Math.floor((focus.duration * 60 - focus.remaining) / 60);
    if (minutes < 1) {
      toast('专注不足一分钟，本次未记录');
      reset();
      return;
    }
    const started = focus.sessionStartedAt || new Date(ended - minutes * 60000).toISOString();
    focus.pending = {
      session_key: started, started_at: started, ended_at: new Date(ended).toISOString(),
      minutes, label: focus.label, task_id: focus.taskId, project_id: focus.projectId,
    };
    focus.running = false;
    focus.endAt = null;
    save();
  }
  saving = true;
  updateFocusUI();
  try {
    await api('POST', '/focus', focus.pending);
    toast(`已记录 ${focus.pending.minutes} 分钟专注`);
    reset();
  } finally {
    saving = false;
    updateFocusUI();
  }
  if (state.route === 'today') await refresh();
}

function toggle() {
  if (focus.pending || saving) return;
  if (focus.running) {
    if (focusRemaining() === 0) return finish();
    focus.remaining = focusRemaining();
    focus.running = false;
    focus.endAt = null;
  } else {
    if (!focus.sessionStartedAt) focus.sessionStartedAt = new Date(Date.now()).toISOString();
    focus.endAt = Date.now() + focus.remaining * 1000;
    focus.running = true;
    focus.active = true;
  }
  save();
  updateFocusUI();
}

export function startFocus(options = {}) {
  if (focus.active) {
    toast('请先结束或取消当前专注');
    return;
  }
  focus.taskId = options.taskId || null;
  focus.projectId = options.projectId || null;
  focus.label = String(options.label || '').slice(0, 60);
  focus.remaining = focus.duration * 60;
  toggle();
  if (state.route !== 'today') location.hash = '#/today';
  else if ($('.focus-label')) $('.focus-label').textContent = focus.label || '自由专注';
}

export function focusCardHTML(){return `<section class="card focus-timer"><div class="card-head"><div class="card-title">${I.timer}专注</div><span class="card-count">${focus.duration} 分钟</span></div><div class="timer-ring ${focus.running?'running':''}" id="timerRing"><div><div class="timer-time" id="focusClock">${pad2(Math.floor(focusRemaining()/60))}:${pad2(focusRemaining()%60)}</div><div class="timer-status" id="focusStatus">准备开始</div></div></div><div class="focus-label">${esc(focus.label||'选择一项任务，或开始一段自由专注')}</div><div class="focus-presets">${focus.presets.map((minutes)=>`<button class="chip ${minutes===focus.duration?'active':''}" type="button" data-act="focus-preset" data-min="${minutes}">${minutes} 分钟</button>`).join('')}</div><div class="focus-actions"><button class="btn btn-primary" id="focusStart" type="button" data-act="focus-toggle">开始专注</button><button class="btn" id="focusFinish" type="button" data-act="focus-finish" ${focus.active?'':'hidden'}>结束并记录</button><button class="btn btn-ghost" id="focusCancel" type="button" data-act="focus-cancel" ${focus.active?'':'hidden'}>取消</button></div></section>`;}
export function setupFocus(){load();updateFocusUI();}
export function focusTick(){if(focus.running&&focus.endAt&&Date.now()>=focus.endAt){guard(finish);return;}updateFocusUI();}

Object.assign(actions,{
  'focus-toggle':()=>toggle(),
  'focus-preset':(element)=>{if(focus.active)return;focus.duration=Number(element.dataset.min);focus.remaining=focus.duration*60;save();refresh();},
  'focus-finish':()=>finish(),
  'focus-cancel':()=>{if (!saving) { reset(); return refresh(); }},
});
