import {
  $,
  GOAL_STATUS,
  I,
  actions,
  cache,
  diffDays,
  esc,
  fmtCN,
  optList,
  refresh,
  remember,
  routes,
  state,
  todayStr,
} from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { aiQuickFillHTML, bindAIQuickFill } from '../ai.js';

export function openGoalModal(goal = null) {
  const isNew = !goal,
    item = goal || {
      title: '',
      description: '',
      category: '成长',
      target_date: '',
      progress: 0,
      status: 'active',
    };
  openModal({
    title: isNew ? '新建目标' : '编辑目标',
    width: 560,
    html: `${isNew ? aiQuickFillHTML('例：年底前读完12本商业与技术书并写读书笔记，每月1本') : ''}<div class="field"><label class="field-label" for="goalTitle">目标</label><input class="input" id="goalTitle" maxlength="120" value="${esc(item.title)}"></div><div class="field"><label class="field-label" for="goalDesc">衡量标准与说明</label><textarea class="textarea" id="goalDesc" maxlength="2000">${esc(item.description)}</textarea></div><div class="form-grid"><div class="field"><label class="field-label" for="goalCategory">分类</label><input class="input" id="goalCategory" maxlength="20" value="${esc(item.category)}"></div><div class="field"><label class="field-label" for="goalDue">目标日期</label><input class="input" type="date" id="goalDue" value="${esc(item.target_date)}"></div></div><div class="form-grid"><div class="field"><label class="field-label" for="goalStatus">状态</label><select class="select" id="goalStatus">${optList(GOAL_STATUS, item.status)}</select></div><div class="field"><span class="field-label">进度</span><div class="range-row"><input type="range" min="0" max="100" step="5" id="goalProgress" value="${item.progress}"><span class="range-value" id="goalProgressValue">${item.progress}%</span></div></div></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="goalSave">保存</button>',
    onMount(element, close) {
      const range = $('#goalProgress', element),
        value = $('#goalProgressValue', element);
      if (isNew) {
        bindAIQuickFill(element, 'goal', (d) => {
          if (d.title) $('#goalTitle', element).value = String(d.title).slice(0, 120);
          if (d.description !== undefined)
            $('#goalDesc', element).value = String(d.description || '').slice(0, 2000);
          if (d.category) $('#goalCategory', element).value = String(d.category).slice(0, 20);
          if (d.target_date && /^\d{4}-\d{2}-\d{2}$/.test(d.target_date))
            $('#goalDue', element).value = d.target_date;
          if (d.status && GOAL_STATUS[d.status]) $('#goalStatus', element).value = d.status;
          if (d.progress != null && !Number.isNaN(Number(d.progress))) {
            const p = Math.max(0, Math.min(100, Math.round(Number(d.progress) / 5) * 5));
            range.value = p;
            value.textContent = p + '%';
          }
        });
      }
      range.addEventListener('input', () => (value.textContent = range.value + '%'));
      $('#goalStatus', element).addEventListener('change', (event) => {
        if (event.target.value === 'done') {
          range.value = 100;
          value.textContent = '100%';
        }
      });
      $('#goalSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const title = $('#goalTitle', element).value.trim();
          if (!title) return;
          const payload = {
            title,
            description: $('#goalDesc', element).value,
            category: $('#goalCategory', element).value,
            target_date: $('#goalDue', element).value,
            status: $('#goalStatus', element).value,
            progress: Number(range.value),
          };
          if (isNew) await api('POST', '/goals', payload);
          else await api('PUT', `/goals/${goal.id}`, payload);
          close();
          toast('目标已保存');
          await refresh();
        }),
      );
    },
  });
}
function goalCard(goal) {
  let due = '长期目标';
  if (goal.target_date) {
    const days = diffDays(todayStr(), goal.target_date);
    due = days > 0 ? `还有 ${days} 天` : days === 0 ? '今天截止' : `已逾期 ${-days} 天`;
  }
  return `<article class="card goal-card"><div class="card-head"><span class="card-count">${esc(goal.category)}</span><span class="status ${esc(goal.status)}">${GOAL_STATUS[goal.status]}</span></div><h2 data-act="edit-goal" data-id="${goal.id}">${esc(goal.title)}</h2><p class="goal-desc">${esc(goal.description || '明确目标的衡量标准')}</p><div class="progress"><i style="width:${goal.progress}%"></i></div><div class="goal-foot"><span>${due}</span><div><button class="icon-btn" data-act="edit-goal" data-id="${goal.id}" type="button">${I.edit}</button><button class="icon-btn danger" data-act="delete-goal" data-id="${goal.id}" type="button">${I.trash}</button></div></div></article>`;
}
export function openHabitModal(habit = null) {
  const isNew = !habit,
    item = habit || { name: '', weekly_target: 5 };
  openModal({
    title: isNew ? '新建习惯' : '编辑习惯',
    html: `<div class="field"><label class="field-label" for="habitName">习惯名称</label><input class="input" id="habitName" maxlength="30" value="${esc(item.name)}" placeholder="例如：阅读 30 分钟"></div><div class="field"><label class="field-label" for="habitTarget">每周目标</label><select class="select" id="habitTarget">${[1, 2, 3, 4, 5, 6, 7].map((days) => `<option value="${days}" ${days === item.weekly_target ? 'selected' : ''}>每周 ${days} 天</option>`).join('')}</select></div>`,
    foot: '<button class="btn" data-close type="button">取消</button><button class="btn btn-primary" id="habitSave" type="button">保存</button>',
    onMount(element, close) {
      $('#habitSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const name = $('#habitName', element).value.trim();
          if (!name) return;
          const payload = { name, weekly_target: Number($('#habitTarget', element).value) };
          if (isNew) await api('POST', '/habits', payload);
          else await api('PUT', `/habits/${habit.id}`, payload);
          close();
          toast('习惯已保存');
          await refresh();
        }),
      );
    },
  });
}
function habitCard(habit) {
  return `<article class="card habit-card"><div><div class="habit-name">${esc(habit.name)}</div><div class="habit-stats">连续 ${habit.streak} 天 · 最长 ${habit.best_streak} 天 · 本周 ${habit.week_count} / ${habit.weekly_target} 天</div></div><div class="habit-days">${habit.days.map((day) => `<div class="day-cell"><button class="day-button ${day.checked ? 'on' : ''}" data-act="toggle-habit" data-id="${habit.id}" data-day="${day.day}" type="button">${new Date(day.day + 'T00:00:00').getDate()}</button><span class="day-label">${day.today ? '今' : weekday(day.day)}</span></div>`).join('')}</div><div><button class="icon-btn" data-act="edit-habit" data-id="${habit.id}" type="button">${I.edit}</button><button class="icon-btn danger" data-act="delete-habit" data-id="${habit.id}" type="button">${I.trash}</button></div></article>`;
}
const weekday = (day) => '日一二三四五六'[new Date(day + 'T00:00:00').getDay()];
export async function renderGrowth() {
  const [goalsData, habitsData] = await Promise.all([
    api('GET', '/goals'),
    api('GET', '/habits?days=14'),
  ]);
  remember('goals', goalsData.items);
  remember('habits', habitsData.items);
  const isGoals = state.growthTab === 'goals';
  $('#view').innerHTML =
    `${pageHead('目标与习惯', '用阶段目标指引方向，用日常习惯积累结果', isGoals ? `<button class="btn btn-primary" data-act="new-goal" type="button">${I.plus}新建目标</button>` : `<button class="btn btn-primary" data-act="new-habit" type="button">${I.plus}新建习惯</button>`)}<div class="toolbar"><div class="seg"><button type="button" data-act="growth-tab" data-tab="goals" class="${isGoals ? 'active' : ''}">目标</button><button type="button" data-act="growth-tab" data-tab="habits" class="${isGoals ? '' : 'active'}">习惯</button></div></div>${isGoals ? `<div class="goal-grid">${goalsData.items.length ? goalsData.items.map(goalCard).join('') : emptyHTML(I.target, '设定这个阶段最重要的目标')}</div>` : habitsData.items.length ? habitsData.items.map(habitCard).join('') : `<div class="card">${emptyHTML(I.calendar, '建立一个想坚持的小习惯')}</div>`}`;
}
Object.assign(actions, {
  'growth-tab': (element) => {
    state.growthTab = element.dataset.tab;
    return refresh();
  },
  'new-goal': () => openGoalModal(),
  'edit-goal': (element) => openGoalModal(cache.goals.get(Number(element.dataset.id))),
  'delete-goal': async (element) => {
    const goal = cache.goals.get(Number(element.dataset.id));
    if (!goal || !(await confirmDialog({ title: '删除目标', text: `确定删除“${goal.title}”吗？` })))
      return;
    await api('DELETE', `/goals/${goal.id}`);
    await refresh();
  },
  'new-habit': () => openHabitModal(),
  'edit-habit': (element) => openHabitModal(cache.habits.get(Number(element.dataset.id))),
  'delete-habit': async (element) => {
    const habit = cache.habits.get(Number(element.dataset.id));
    if (
      !habit ||
      !(await confirmDialog({ title: '删除习惯', text: `删除“${habit.name}”会同时删除打卡记录` }))
    )
      return;
    await api('DELETE', `/habits/${habit.id}`);
    await refresh();
  },
  'toggle-habit': (element) =>
    api('POST', `/habits/${element.dataset.id}/toggle`, { day: element.dataset.day || todayStr() }).then(
      refresh,
    ),
});
routes.growth = renderGrowth;
