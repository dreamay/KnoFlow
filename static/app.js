import { $, $$, actions, forms, go, hydrateIcons, refresh, state, todayStr, weekdayCN } from './js/core.js';
import { guard } from './js/api.js';
import { focusTick, setupFocus } from './js/focus.js';
import { setupReminders } from './js/reminders.js';
import { closePalette, openPalette } from './js/palette.js';
import { openMobileMore, openSettings, toggleTheme } from './js/settings.js';
import { setupClaw, toggleClaw } from './js/claw.js';
import './js/ai.js';
import './js/views/today.js';
import './js/views/projects.js';
import './js/views/tasks.js';
import './js/views/calendar.js';
import './js/views/inbox.js';
import './js/views/knowledge.js';
import './js/views/links.js';
import './js/views/research.js';
import './js/views/growth.js';
import './js/views/review.js';

hydrateIcons();
setupFocus();
setupReminders();
setupClaw();

document.addEventListener('click', (event) => {
  const element = event.target.closest('[data-act]');
  if (!element) return;
  const action = actions[element.dataset.act];
  if (!action) return;
  event.preventDefault();
  guard(() => action(element, event));
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const handler = forms[form.dataset.form];
  if (handler) guard(() => handler(form));
});

document.addEventListener('dblclick', (event) => {
  if (state.route === 'calendar' && !event.target.closest('.cal-event,.task-chip,.acal-pill,.acal-timed-ev')) {
    const cell = event.target.closest('[data-date].cal-cell');
    if (cell && actions['new-event']) guard(() => actions['new-event']({dataset:{date:cell.dataset.date}}));
    return;
  }
  if (state.route === 'notes') {
    const fileBtn = event.target.closest('[data-act="lkb-select-file"]');
    if (fileBtn && actions['lkb-open-native']) {
      guard(() => actions['lkb-open-native'](fileBtn));
    }
  }
});

document.addEventListener('keydown', (event) => {
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (document.querySelector('#palette')) closePalette(); else openPalette();
  }
  if (modifier && event.key.toLowerCase() === 'j') {
    event.preventDefault();
    toggleClaw();
  }
  if (modifier && event.key.toLowerCase() === 's' && state.route === 'notes') {
    event.preventDefault();
    if (actions['save-note']) guard(() => actions['save-note']());
  }
});

window.addEventListener('hashchange', () => guard(go));
$('#searchTrigger').addEventListener('click', openPalette);
$('#quickCapture').addEventListener('click', openPalette);
$('#themeToggle').addEventListener('click', () => guard(toggleTheme));
$('#settingsBtn').addEventListener('click', openSettings);
$('#avatarSettings').addEventListener('click', openSettings);
$('#mobileMore').addEventListener('click', openMobileMore);
$('#topFocus').addEventListener('click', () => { if(state.route!=='today') location.hash='#/today'; });
$('#sidebarToggle')?.addEventListener('click', () => {
  const collapsed = document.documentElement.dataset.sidebar === 'collapsed';
  if (collapsed) {
    delete document.documentElement.dataset.sidebar;
    try { localStorage.removeItem('wb_sidebar_collapsed'); } catch (e) {}
  } else {
    document.documentElement.dataset.sidebar = 'collapsed';
    try { localStorage.setItem('wb_sidebar_collapsed', '1'); } catch (e) {}
  }
});

const now = new Date();
$('#topDate').textContent = `${now.getMonth()+1}月${now.getDate()}日 · ${weekdayCN(todayStr())}`;
setInterval(focusTick, 500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) focusTick(); });
guard(go);
