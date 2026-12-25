import { api } from './api.js';
import { toast } from './components.js';
import { pad2, todayStr } from './core.js';

const STORAGE_LEAD_KEY = 'wb_remind_mins';
const STORAGE_SENT_KEY = 'wb_remind_sent';

export function getRemindMinutes() {
  try {
    const raw = localStorage.getItem(STORAGE_LEAD_KEY);
    if (raw === null) return 10;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(60, n)) : 10;
  } catch (e) {
    return 10;
  }
}

export function setRemindMinutes(mins) {
  try {
    localStorage.setItem(STORAGE_LEAD_KEY, String(Math.max(0, Math.min(60, Number(mins) || 0))));
  } catch (e) {}
}

function getSentSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_SENT_KEY) || '{}');
    const today = todayStr();
    if (raw.day !== today) return new Set();
    return new Set(Array.isArray(raw.ids) ? raw.ids : []);
  } catch (e) {
    return new Set();
  }
}

function saveSentSet(set) {
  try {
    localStorage.setItem(STORAGE_SENT_KEY, JSON.stringify({ day: todayStr(), ids: Array.from(set) }));
  } catch (e) {}
}

let checking = false;

async function checkEventReminders() {
  const lead = getRemindMinutes();
  if (!lead || checking) return;
  checking = true;
  try {
    const today = todayStr();
    const res = await api('GET', `/events?from=${today}&to=${today}`);
    const events = res.items || [];
    if (!events.length) return;
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const sent = getSentSet();
    let changed = false;

    for (const ev of events) {
      if (!ev.start_time || !/^\d{2}:\d{2}/.test(ev.start_time)) continue;
      if (sent.has(ev.id)) continue;
      const [h, m] = ev.start_time.split(':').map(Number);
      const evMins = h * 60 + m;
      const diff = evMins - nowMins;
      if (diff >= 0 && diff <= lead) {
        sent.add(ev.id);
        changed = true;
        const whenText = diff === 0 ? '现在开始' : `${diff} 分钟后开始（${ev.start_time}）`;
        const locText = ev.location ? ` · ${ev.location}` : '';
        const msg = `${ev.title} — ${whenText}${locText}`;
        toast(`日程提醒：${msg}`);
        api('POST', '/calendar/notify', { title: `日程提醒 · ${ev.start_time}`, message: `${ev.title}${locText}` }).catch(() => {});
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification(`日程提醒 · ${pad2(h)}:${pad2(m)}`, { body: `${ev.title}${locText}` });
          } catch (e) {}
        }
      }
    }
    if (changed) saveSentSet(sent);
  } catch (e) {
    // ignore transient poll errors
  } finally {
    checking = false;
  }
}

let timerId = null;

export function setupReminders() {
  if (timerId) return;
  setTimeout(checkEventReminders, 4000);
  timerId = setInterval(checkEventReminders, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkEventReminders();
  });
}
