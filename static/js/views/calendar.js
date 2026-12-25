import { $, EVENT_CATS, I, actions, cache, esc, fmtCN, localISO, optList, parseISO, projectOptions, refresh, remember, routes, state, todayStr, weekdayCN } from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, toast } from '../components.js';
import { aiQuickFillHTML, bindAIQuickFill } from '../ai.js';
import { ensureProjects } from './tasks.js';

/* ==================== Chinese Lunar Calendar Helper ==================== */
const LUNAR_DAYS = [
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];
const LUNAR_FESTIVALS = {
  '正月-1': '春节',
  '正月-15': '元宵',
  '五月-5': '端午',
  '七月-7': '七夕',
  '八月-15': '中秋',
  '九月-9': '重阳',
  '腊月-8': '腊八',
};
const SOLAR_FESTIVALS = {
  '1-1': '元旦',
  '5-1': '劳动节',
  '10-1': '国庆节',
};

let lunarFmt = null;
try {
  lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });
} catch (e) {}

const lunarCache = new Map();
function getLunarInfo(dateObj) {
  const iso = localISO(dateObj);
  if (lunarCache.has(iso)) return lunarCache.get(iso);
  const solarKey = `${dateObj.getMonth() + 1}-${dateObj.getDate()}`;
  let monthText = '';
  let dayNum = 0;
  if (lunarFmt) {
    try {
      const parts = lunarFmt.formatToParts(dateObj);
      monthText = (parts.find((p) => p.type === 'month')?.value || '').replace('十一月', '冬月').replace('十二月', '腊月');
      dayNum = parseInt(parts.find((p) => p.type === 'day')?.value || '0', 10) || 0;
    } catch (e) {}
  }
  const dayText = LUNAR_DAYS[dayNum] || '';
  const lunarKey = `${monthText}-${dayNum}`;
  const festival = LUNAR_FESTIVALS[lunarKey] || SOLAR_FESTIVALS[solarKey] || '';
  const label = festival || (dayNum === 1 ? monthText : dayText);
  const full = monthText && dayText ? `农历${monthText}${dayText}${festival ? ` · ${festival}` : ''}` : '';
  const info = { label, full, isMonth: dayNum === 1 && !festival, isFest: Boolean(festival) };
  lunarCache.set(iso, info);
  return info;
}

/* ==================== Apple Calendar Sync State ==================== */
let lastAutoSyncAt = 0;
let syncingApple = false;
function isAutoSyncOn() {
  try { return localStorage.getItem('wb_apple_cal_auto') === '1'; } catch (e) { return false; }
}
function setAutoSync(val) {
  try { localStorage.setItem('wb_apple_cal_auto', val ? '1' : '0'); } catch (e) {}
}

async function runAppleSync(from, to, silent = false) {
  if (syncingApple) return;
  syncingApple = true;
  const btn = $('#appleSyncBtn');
  if (btn) btn.classList.add('is-syncing');
  try {
    const res = await api('POST', '/calendar/apple-sync', { from, to });
    lastAutoSyncAt = Date.now();
    if (!silent) {
      toast(`苹果日历已同步：新增 ${res.added} 条，更新 ${res.updated} 条`);
    } else if (res.added > 0 || res.updated > 0) {
      toast(`已自动同步苹果日历（+${res.added} / 更新 ${res.updated}）`);
    }
    return res;
  } catch (err) {
    if (!silent) toast(err.message || '同步苹果日历失败', 'err');
    return null;
  } finally {
    syncingApple = false;
    if (btn) btn.classList.remove('is-syncing');
  }
}

function monthInfo(key) {
  const [year, month] = key.split('-').map(Number);
  const first = new Date(year, month - 1, 1);
  const last = new Date(year, month, 0);
  const offset = (first.getDay() + 6) % 7;
  const totalDays = offset + last.getDate();
  const weeks = Math.ceil(totalDays / 7);
  const start = new Date(year, month - 1, 1 - offset);
  const end = new Date(year, month - 1, 1 - offset + weeks * 7 - 1);
  return {
    year,
    month,
    weeks,
    start: localISO(start),
    end: localISO(end),
    title: `${year}年${month}月`,
  };
}

function shiftMonth(key, delta) {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export async function openEventModal(event = null, defaultDate = null, preset = {}) {
  await ensureProjects();
  const isNew = !event;
  const item = event || {
    title: '',
    date: defaultDate || state.calendar.selected || todayStr(),
    start_time: preset.start_time || '',
    end_time: preset.end_time || '',
    category: 'work',
    location: '',
    note: '',
    project_id: null,
  };
  openModal({
    title: isNew ? '新建日程' : '编辑日程',
    width: 560,
    html: `${isNew ? aiQuickFillHTML('例：明天下午3点到4点半在302会议室开产品评审会，讨论Q2路线图') : ''}
      <div class="field"><label class="field-label" for="eventTitle">日程标题</label><input class="input" id="eventTitle" maxlength="120" value="${esc(item.title)}" placeholder="例如：产品周会、客户沟通"></div>
      <div class="form-grid"><div class="field"><label class="field-label" for="eventDate">日期</label><input class="input" type="date" id="eventDate" value="${esc(item.date)}"></div><div class="field"><label class="field-label" for="eventCategory">分类</label><select class="select" id="eventCategory">${optList(EVENT_CATS, item.category)}</select></div></div>
      <div class="form-grid"><div class="field"><label class="field-label" for="eventStart">开始时间</label><input class="input" type="time" id="eventStart" value="${esc(item.start_time)}"></div><div class="field"><label class="field-label" for="eventEnd">结束时间</label><input class="input" type="time" id="eventEnd" value="${esc(item.end_time)}"></div></div>
      <div class="field"><label class="field-label" for="eventProject">关联项目</label><select class="select" id="eventProject">${projectOptions(item.project_id)}</select></div>
      <div class="field"><label class="field-label" for="eventLocation">地点或会议链接</label><input class="input" id="eventLocation" maxlength="120" value="${esc(item.location)}"></div>
      <div class="field"><label class="field-label" for="eventNote">备注</label><textarea class="textarea" id="eventNote" maxlength="1000">${esc(item.note)}</textarea></div>
      ${isNew ? `<label class="acal-sync-check"><input type="checkbox" id="eventSyncApple"><span>同时写入 Mac 苹果日历（Calendar）</span></label>` : (item.external_calendar ? `<div class="field-hint">已关联苹果日历：${esc(item.external_calendar)}</div>` : '')}`,
    foot: `${isNew ? '' : '<button class="btn btn-danger" type="button" id="eventDelete" style="margin-right:auto">删除</button>'}<button class="btn" data-close type="button">取消</button><button class="btn btn-primary" id="eventSave" type="button">保存</button>`,
    onMount(element, close) {
      if (isNew) {
        bindAIQuickFill(element, 'event', (d) => {
          if (d.title) $('#eventTitle', element).value = String(d.title).slice(0, 120);
          if (d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) $('#eventDate', element).value = d.date;
          if (d.start_time !== undefined) $('#eventStart', element).value = /^\d{2}:\d{2}/.test(d.start_time || '') ? d.start_time.slice(0, 5) : '';
          if (d.end_time !== undefined) $('#eventEnd', element).value = /^\d{2}:\d{2}/.test(d.end_time || '') ? d.end_time.slice(0, 5) : '';
          if (d.category && EVENT_CATS[d.category]) $('#eventCategory', element).value = d.category;
          if (d.project_id) $('#eventProject', element).value = String(d.project_id);
          if (d.location !== undefined) $('#eventLocation', element).value = String(d.location || '').slice(0, 120);
          if (d.note !== undefined) $('#eventNote', element).value = String(d.note || '').slice(0, 1000);
        });
      }
      $('#eventSave', element).addEventListener('click', (click) => submitGuard(click.currentTarget, async () => {
        const title = $('#eventTitle', element).value.trim();
        const date = $('#eventDate', element).value;
        if (!title || !date) { toast('请填写标题与日期', 'err'); return; }
        const payload = {
          title,
          date,
          start_time: $('#eventStart', element).value,
          end_time: $('#eventEnd', element).value,
          category: $('#eventCategory', element).value,
          project_id: $('#eventProject', element).value || null,
          location: $('#eventLocation', element).value,
          note: $('#eventNote', element).value,
          sync_apple: Boolean($('#eventSyncApple', element)?.checked),
        };
        if (isNew) await api('POST', '/events', payload);
        else await api('PUT', `/events/${event.id}`, payload);
        state.calendar.selected = date;
        state.calendar.monthKey = date.slice(0, 7);
        close();
        toast(payload.sync_apple ? '日程已保存并写入苹果日历' : '日程已保存');
        await refresh();
      }));
      const del = $('#eventDelete', element);
      if (del) {
        del.addEventListener('click', () => submitGuard(del, async () => {
          if (!await confirmDialog({ title: '删除日程', text: `确定删除“${event.title}”吗？` })) return;
          await api('DELETE', `/events/${event.id}`);
          close();
          await refresh();
        }));
      }
    },
  });
}

function eventChip(event) {
  return `<div class="acal-pill cat-${esc(event.category)}" data-act="edit-event" data-id="${event.id}" title="${esc(event.start_time ? event.start_time + ' ' : '')}${esc(event.title)}${event.external_calendar ? `（苹果日历：${esc(event.external_calendar)}）` : ''}">
    <i class="acal-dot"></i>
    <span class="acal-pill-title">${esc(event.title)}</span>
    ${event.start_time ? `<time class="acal-pill-time">${esc(event.start_time)}</time>` : ''}
  </div>`;
}

function taskChip(task) {
  return `<div class="acal-pill cat-task ${task.done ? 'is-done' : ''}" data-act="edit-task" data-id="${task.id}" title="截止任务：${esc(task.content)}">
    <i class="acal-dot"></i>
    <span class="acal-pill-title">${esc(task.content)}</span>
  </div>`;
}

function timeToMinutes(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function renderWeekTimeline(start, byDate, tasksByDate) {
  const startHour = 8;
  const endHour = 22;
  const hours = [];
  for (let h = startHour; h <= endHour; h++) hours.push(h);
  const hourHeight = 48;
  const today = todayStr();
  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const showNowLine = nowMins >= startHour * 60 && nowMins <= (endHour + 1) * 60;
  const nowTop = ((nowMins - startHour * 60) / 60) * hourHeight;

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = parseISO(start);
    d.setDate(d.getDate() + i);
    const iso = localISO(d);
    const lunar = getLunarInfo(d);
    const isToday = iso === today;
    const isWeekend = d.getDay() === 0 || d.getDay() === 6;
    const dayEvents = byDate.get(iso) || [];
    const allDayEvents = dayEvents.filter((e) => !e.start_time);
    const timedEvents = dayEvents.filter((e) => e.start_time);
    const dueTasks = tasksByDate.get(iso) || [];
    days.push({ d, iso, lunar, isToday, isWeekend, allDayEvents, timedEvents, dueTasks });
  }

  return `<div class="acal-week">
    <div class="acal-week-head">
      <div class="acal-week-gutter">全天</div>
      ${days.map((day) => `<button type="button" class="acal-week-dayhead ${day.isToday ? 'today' : ''} ${day.isWeekend ? 'weekend' : ''}" data-act="calendar-select" data-date="${day.iso}">
        <span class="acal-w-wd">${weekdayCN(day.iso)}</span>
        <span class="acal-w-num">${day.d.getDate()}</span>
        <span class="acal-lunar ${day.lunar.isFest ? 'is-fest' : day.lunar.isMonth ? 'is-month' : ''}">${esc(day.lunar.label)}</span>
      </button>`).join('')}
    </div>
    <div class="acal-week-allday">
      <div class="acal-week-gutter"></div>
      ${days.map((day) => `<div class="acal-allday-col ${day.isWeekend ? 'weekend' : ''}" data-date="${day.iso}">
        ${day.allDayEvents.map(eventChip).join('')}
        ${day.dueTasks.map(taskChip).join('')}
      </div>`).join('')}
    </div>
    <div class="acal-week-scroll">
      <div class="acal-week-body" style="height:${hours.length * hourHeight}px">
        <div class="acal-time-axis">
          ${hours.map((h) => `<div class="acal-hour-label" style="height:${hourHeight}px">${String(h).padStart(2, '0')}:00</div>`).join('')}
        </div>
        ${days.map((day) => `<div class="acal-day-col ${day.isWeekend ? 'weekend' : ''} ${day.isToday ? 'today' : ''}" data-date="${day.iso}">
          ${hours.map((h) => `<div class="acal-hour-slot" style="height:${hourHeight}px" data-act="week-slot-new" data-date="${day.iso}" data-hour="${h}" title="点击在 ${String(h).padStart(2, '0')}:00 新建日程"></div>`).join('')}
          ${day.isToday && showNowLine ? `<div class="acal-now-line" style="top:${nowTop}px"><i></i></div>` : ''}
          ${day.timedEvents.map((ev) => {
            const s = timeToMinutes(ev.start_time) ?? startHour * 60;
            const e = timeToMinutes(ev.end_time) ?? (s + 60);
            const clampedStart = Math.max(startHour * 60, s);
            const duration = Math.max(30, e - clampedStart);
            const top = ((clampedStart - startHour * 60) / 60) * hourHeight;
            const height = Math.max(26, (duration / 60) * hourHeight - 2);
            return `<div class="acal-timed-ev cat-${esc(ev.category)}" style="top:${top}px;height:${height}px" data-act="edit-event" data-id="${ev.id}" title="${esc(ev.start_time)} ${esc(ev.title)}">
              <div class="acal-timed-title">${esc(ev.title)}</div>
              <div class="acal-timed-meta">${esc(ev.start_time)}${ev.end_time ? ` - ${esc(ev.end_time)}` : ''}</div>
            </div>`;
          }).join('')}
        </div>`).join('')}
      </div>
    </div>
  </div>`;
}

function dayInspector(selectedISO, events, tasks) {
  const total = events.length + tasks.length;
  const lunar = getLunarInfo(parseISO(selectedISO));
  return `<aside class="acal-inspector">
    <div class="acal-insp-head">
      <div>
        <div class="acal-insp-date">${fmtCN(selectedISO)} ${weekdayCN(selectedISO)}</div>
        <div class="acal-insp-sub">${esc(lunar.full || '')}${lunar.full ? ' · ' : ''}${total ? `${total} 项安排` : '日程清爽'}</div>
      </div>
      <button class="icon-btn" data-act="new-event" data-date="${selectedISO}" type="button" title="在该日新建日程">${I.plus}</button>
    </div>
    <div class="acal-insp-body">
      ${events.length ? `<div class="acal-insp-group">
        <div class="acal-insp-label">日程</div>
        ${events.map((event) => `<div class="acal-insp-item cat-${esc(event.category)}" data-act="edit-event" data-id="${event.id}">
          <div class="acal-insp-bar"></div>
          <div class="acal-insp-main">
            <div class="acal-insp-title">${esc(event.title)}</div>
            <div class="acal-insp-meta">${esc(event.start_time ? `${event.start_time}${event.end_time ? ` – ${event.end_time}` : ''}` : '全天')} · ${esc(event.external_calendar ? `苹果日历·${event.external_calendar}` : (EVENT_CATS[event.category] || '日程'))}${event.location ? ` · ${esc(event.location)}` : ''}</div>
          </div>
        </div>`).join('')}
      </div>` : ''}
      ${tasks.length ? `<div class="acal-insp-group">
        <div class="acal-insp-label">到期任务</div>
        ${tasks.map((task) => `<div class="acal-insp-item cat-task" data-act="edit-task" data-id="${task.id}">
          <div class="acal-insp-bar"></div>
          <div class="acal-insp-main">
            <div class="acal-insp-title">${esc(task.content)}</div>
            <div class="acal-insp-meta">${task.done ? '已完成' : '待完成'}</div>
          </div>
        </div>`).join('')}
      </div>` : ''}
      ${!total ? emptyHTML(I.calendar, '双击日历格子或点击右上角添加安排', `<button class="btn btn-sm" data-act="new-event" data-date="${selectedISO}" type="button">${I.plus}添加日程</button>`) : ''}
    </div>
  </aside>`;
}

export async function renderCalendar() {
  await ensureProjects();
  const calendar = state.calendar;
  const month = monthInfo(calendar.monthKey);
  let start = month.start;
  let end = month.end;
  let titleText = month.title;

  if (calendar.mode === 'week') {
    const selected = parseISO(calendar.selected);
    const offset = (selected.getDay() + 6) % 7;
    const wStart = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() - offset);
    const wEnd = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() - offset + 6);
    start = localISO(wStart);
    end = localISO(wEnd);
    titleText = `${wStart.getFullYear()}年${wStart.getMonth() + 1}月`;
  }

  // Optional background auto-sync with macOS Apple Calendar (throttled to 5 min)
  if (isAutoSyncOn() && Date.now() - lastAutoSyncAt > 5 * 60 * 1000) {
    await runAppleSync(start, end, true);
  }

  const [eventsData, tasksData] = await Promise.all([
    api('GET', `/events?from=${start}&to=${end}`),
    api('GET', '/todos?scope=all'),
  ]);
  remember('events', eventsData.items);
  remember('todos', tasksData.items);

  const byDate = new Map();
  eventsData.items.forEach((event) => {
    if (!byDate.has(event.date)) byDate.set(event.date, []);
    byDate.get(event.date).push(event);
  });
  const tasksByDate = new Map();
  tasksData.items.filter((task) => task.due_date && task.due_date >= start && task.due_date <= end).forEach((task) => {
    if (!tasksByDate.has(task.due_date)) tasksByDate.set(task.due_date, []);
    tasksByDate.get(task.due_date).push(task);
  });

  const today = todayStr();
  const autoOn = isAutoSyncOn();
  let bodyHTML = '';

  if (calendar.mode === 'month') {
    const totalCells = month.weeks * 7;
    const cells = [];
    for (let i = 0; i < totalCells; i++) {
      const date = parseISO(month.start);
      date.setDate(date.getDate() + i);
      const iso = localISO(date);
      const lunar = getLunarInfo(date);
      const isOut = date.getMonth() + 1 !== month.month;
      const isWeekend = date.getDay() === 0 || date.getDay() === 6;
      const dayLabel = date.getDate() === 1 ? `${date.getMonth() + 1}月1日` : String(date.getDate());
      const events = byDate.get(iso) || [];
      const tasks = tasksByDate.get(iso) || [];
      const all = [...events.map(eventChip), ...tasks.map(taskChip)];
      cells.push(`<div class="cal-cell acal-cell ${isOut ? 'out' : ''} ${isWeekend ? 'weekend' : ''} ${iso === today ? 'today' : ''} ${iso === calendar.selected ? 'selected' : ''}" data-act="calendar-select" data-date="${iso}">
        <div class="acal-cell-head">
          <span class="acal-lunar ${lunar.isFest ? 'is-fest' : lunar.isMonth ? 'is-month' : ''}">${esc(lunar.label)}</span>
          <span class="acal-day-num">${dayLabel}</span>
        </div>
        <div class="acal-cell-events">${all.slice(0, 4).join('')}${all.length > 4 ? `<div class="acal-more">还有 ${all.length - 4} 项…</div>` : ''}</div>
      </div>`);
    }
    bodyHTML = `<div class="acal-split">
      <div class="acal-month">
        <div class="acal-weekdays">${['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map((d, idx) => `<span class="${idx >= 5 ? 'weekend' : ''}">${d}</span>`).join('')}</div>
        <div class="acal-grid" style="--weeks:${month.weeks}">${cells.join('')}</div>
      </div>
      ${dayInspector(calendar.selected, byDate.get(calendar.selected) || [], tasksByDate.get(calendar.selected) || [])}
    </div>`;
  } else {
    bodyHTML = renderWeekTimeline(start, byDate, tasksByDate);
  }

  $('#view').innerHTML = `<section class="card acal-shell">
    <header class="acal-toolbar">
      <div class="acal-title-group">
        <h1>${esc(titleText)}</h1>
      </div>
      <div class="seg acal-mode-seg">
        <button data-act="calendar-mode" data-mode="month" class="${calendar.mode === 'month' ? 'active' : ''}" type="button">月</button>
        <button data-act="calendar-mode" data-mode="week" class="${calendar.mode === 'week' ? 'active' : ''}" type="button">周</button>
      </div>
      <div class="acal-actions">
        <button class="btn btn-sm" id="appleSyncBtn" data-act="apple-sync" data-from="${start}" data-to="${end}" type="button" title="从 Mac 苹果日历拉取日程">${I.sync}同步苹果日历</button>
        <button class="chip ${autoOn ? 'active' : ''}" data-act="apple-auto-toggle" type="button" title="打开日历页时自动拉取苹果日历">${autoOn ? '自动同步：开' : '自动同步：关'}</button>
        <div class="acal-nav-pill">
          <button class="acal-nav-btn" data-act="${calendar.mode === 'week' ? 'week-prev' : 'calendar-prev'}" type="button" aria-label="上一周期">${I.chevL}</button>
          <button class="acal-nav-today" data-act="calendar-today" type="button">今天</button>
          <button class="acal-nav-btn" data-act="${calendar.mode === 'week' ? 'week-next' : 'calendar-next'}" type="button" aria-label="下一周期">${I.chevR}</button>
        </div>
        <button class="btn btn-primary btn-sm" data-act="new-event" type="button">${I.plus}新建日程</button>
      </div>
    </header>
    ${bodyHTML}
  </section>`;
}

Object.assign(actions, {
  'new-event': (element) => openEventModal(null, element.dataset?.date || state.calendar.selected),
  'week-slot-new': (element) => {
    const h = Number(element.dataset.hour || 9);
    const start = `${String(h).padStart(2, '0')}:00`;
    const end = `${String(Math.min(23, h + 1)).padStart(2, '0')}:00`;
    return openEventModal(null, element.dataset.date, { start_time: start, end_time: end });
  },
  'edit-event': (element) => {
    const event = cache.events.get(Number(element.dataset.id));
    if (event) return openEventModal(event);
  },
  'apple-sync': async (element) => {
    const res = await runAppleSync(element.dataset.from, element.dataset.to, false);
    if (res) await refresh();
  },
  'apple-auto-toggle': async () => {
    const next = !isAutoSyncOn();
    setAutoSync(next);
    toast(next ? '已开启：打开日历时自动同步苹果日历' : '已关闭苹果日历自动同步');
    await refresh();
  },
  'calendar-select': (element) => {
    state.calendar.selected = element.dataset.date;
    state.calendar.monthKey = element.dataset.date.slice(0, 7);
    return refresh();
  },
  'calendar-mode': (element) => {
    state.calendar.mode = element.dataset.mode;
    return refresh();
  },
  'calendar-prev': () => {
    state.calendar.monthKey = shiftMonth(state.calendar.monthKey, -1);
    return refresh();
  },
  'calendar-next': () => {
    state.calendar.monthKey = shiftMonth(state.calendar.monthKey, 1);
    return refresh();
  },
  'calendar-today': () => {
    state.calendar.selected = todayStr();
    state.calendar.monthKey = todayStr().slice(0, 7);
    return refresh();
  },
  'week-prev': () => {
    const date = parseISO(state.calendar.selected);
    date.setDate(date.getDate() - 7);
    state.calendar.selected = localISO(date);
    return refresh();
  },
  'week-next': () => {
    const date = parseISO(state.calendar.selected);
    date.setDate(date.getDate() + 7);
    state.calendar.selected = localISO(date);
    return refresh();
  },
});

routes.calendar = renderCalendar;
