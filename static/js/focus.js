import { $, $$, I, actions, esc, pad2, refresh, state } from './core.js';
import { api, guard } from './api.js';
import { toast } from './components.js';

const KEY='wb_focus_v3';
export const focus={presets:[15,25,45],duration:25,remaining:1500,endAt:null,running:false,active:false,label:'',taskId:null,projectId:null,elapsedSeconds:0,sessionStartedAt:null};

function save(){try{localStorage.setItem(KEY,JSON.stringify({...focus,endAt:focus.endAt,sessionStartedAt:focus.sessionStartedAt}));}catch(error){}}
function load(){try{const saved=JSON.parse(localStorage.getItem(KEY)||'null');if(!saved)return;focus.duration=focus.presets.includes(Number(saved.duration))?Number(saved.duration):25;focus.remaining=Math.max(0,Number(saved.remaining)||focus.duration*60);focus.endAt=Number(saved.endAt)||null;focus.running=Boolean(saved.running);focus.active=Boolean(saved.active);focus.label=String(saved.label||'').slice(0,60);focus.taskId=saved.taskId||null;focus.projectId=saved.projectId||null;focus.elapsedSeconds=Math.max(0,Number(saved.elapsedSeconds)||0);focus.sessionStartedAt=saved.sessionStartedAt||null;if(focus.running&&focus.endAt)focus.remaining=Math.max(0,Math.ceil((focus.endAt-Date.now())/1000));}catch(error){}}
export function focusRemaining(){return focus.running&&focus.endAt?Math.max(0,Math.ceil((focus.endAt-Date.now())/1000)):Math.max(0,focus.remaining);}

export function updateFocusUI(){
  const remaining=focusRemaining(),time=`${pad2(Math.floor(remaining/60))}:${pad2(remaining%60)}`;
  const clock=$('#focusClock');if(clock)clock.textContent=time;
  const status=$('#focusStatus');if(status)status.textContent=focus.running?'专注进行中':focus.active?'已暂停':'准备开始';
  const start=$('#focusStart');if(start)start.textContent=focus.running?'暂停':focus.active?'继续':'开始专注';
  const ring=$('#timerRing');if(ring)ring.classList.toggle('running',focus.running);
  const finishButton=$('#focusFinish'),cancelButton=$('#focusCancel');if(finishButton)finishButton.hidden=!focus.active;if(cancelButton)cancelButton.hidden=!focus.active;
  $$('.focus-presets .chip').forEach((button)=>{button.classList.toggle('active',Number(button.dataset.min)===focus.duration);button.disabled=focus.active;});
  const top=$('#topFocus');if(top){top.hidden=!focus.active;top.textContent=`${time} · ${focus.running?'专注中':'已暂停'}`;}
  document.title=focus.active?`${time} · 知行台`:'知行台 · KnoFlow';
}

async function recordFocus(){
  const elapsed=focus.elapsedSeconds+(focus.running&&focus.endAt?Math.max(0,(Date.now()-(focus.endAt-focus.remaining*1000))/1000):0);
  const seconds=Math.max(focus.elapsedSeconds,Math.round(elapsed));
  if(seconds<60){toast('专注不足一分钟，本次未记录');return;}
  const minutes=Math.min(240,Math.floor(seconds/60));
  const ended=new Date(),started=new Date(ended.getTime()-minutes*60000);
  await api('POST','/focus',{minutes,label:focus.label,task_id:focus.taskId,project_id:focus.projectId,started_at:started.toISOString(),ended_at:ended.toISOString()});
  toast(`已记录 ${minutes} 分钟专注`);
}
function reset(){focus.running=false;focus.active=false;focus.endAt=null;focus.remaining=focus.duration*60;focus.elapsedSeconds=0;focus.sessionStartedAt=null;focus.taskId=null;focus.projectId=null;focus.label='';save();updateFocusUI();}
async function finish(){try{await recordFocus();}finally{reset();await refresh();}}
function toggle(){
  if(focus.running){const before=focusRemaining();focus.elapsedSeconds+=Math.max(0,focus.remaining-before);focus.remaining=before;focus.running=false;focus.endAt=null;focus.active=true;}
  else{if(focus.remaining<=0)focus.remaining=focus.duration*60;if(!focus.sessionStartedAt)focus.sessionStartedAt=new Date().toISOString();focus.endAt=Date.now()+focus.remaining*1000;focus.running=true;focus.active=true;}
  save();updateFocusUI();
}
export function startFocus(options={}){if(focus.running)return;focus.taskId=options.taskId||null;focus.projectId=options.projectId||null;focus.label=String(options.label||'').slice(0,60);focus.remaining=focus.duration*60;focus.elapsedSeconds=0;focus.sessionStartedAt=null;toggle();if(state.route!=='today')location.hash='#/today';}
export function focusCardHTML(){return `<section class="card focus-timer"><div class="card-head"><div class="card-title">${I.timer}专注</div><span class="card-count">${focus.duration} 分钟</span></div><div class="timer-ring ${focus.running?'running':''}" id="timerRing"><div><div class="timer-time" id="focusClock">${pad2(Math.floor(focusRemaining()/60))}:${pad2(focusRemaining()%60)}</div><div class="timer-status" id="focusStatus">准备开始</div></div></div><div class="focus-label">${esc(focus.label||'选择一项任务，或开始一段自由专注')}</div><div class="focus-presets">${focus.presets.map((minutes)=>`<button class="chip ${minutes===focus.duration?'active':''}" type="button" data-act="focus-preset" data-min="${minutes}">${minutes} 分钟</button>`).join('')}</div><div class="focus-actions"><button class="btn btn-primary" id="focusStart" type="button" data-act="focus-toggle">开始专注</button><button class="btn" id="focusFinish" type="button" data-act="focus-finish" ${focus.active?'':'hidden'}>结束并记录</button><button class="btn btn-ghost" id="focusCancel" type="button" data-act="focus-cancel" ${focus.active?'':'hidden'}>取消</button></div></section>`;}
export function setupFocus(){load();updateFocusUI();}
export function focusTick(){if(focus.running&&focus.endAt&&Date.now()>=focus.endAt){guard(finish);return;}updateFocusUI();}

Object.assign(actions,{
  'focus-toggle':()=>toggle(),
  'focus-preset':(element)=>{if(focus.active)return;focus.duration=Number(element.dataset.min);focus.remaining=focus.duration*60;save();refresh();},
  'focus-finish':()=>finish(),
  'focus-cancel':()=>{reset();refresh();},
});
