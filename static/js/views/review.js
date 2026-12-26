import {
  $,
  I,
  STATUS,
  actions,
  cache,
  copyText,
  esc,
  fmtCN,
  forms,
  optList,
  refresh,
  remember,
  routes,
  state,
  todayStr,
  weekdayCN,
} from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { ensureAIConfigured, streamAI } from '../ai.js';

export function openWeekItemModal(item = null, weekKey = null) {
  const isNew = !item,
    data = item || { title: '', status: 'todo', progress: 0, note: '' };
  openModal({
    title: isNew ? '新建本周重点' : '编辑重点事项',
    html: `<div class="field"><label class="field-label" for="weekItemTitle">重点事项</label><input class="input" id="weekItemTitle" maxlength="200" value="${esc(data.title)}"></div><div class="form-grid"><div class="field"><label class="field-label" for="weekItemStatus">状态</label><select class="select" id="weekItemStatus">${optList(STATUS, data.status)}</select></div><div class="field"><span class="field-label">进度</span><div class="range-row"><input type="range" min="0" max="100" step="5" id="weekItemProgress" value="${data.progress}"><span class="range-value" id="weekItemProgressValue">${data.progress}%</span></div></div></div><div class="field"><label class="field-label" for="weekItemNote">产出与备注</label><textarea class="textarea" id="weekItemNote" maxlength="2000">${esc(data.note)}</textarea></div>`,
    foot: '<button class="btn" data-close type="button">取消</button><button class="btn btn-primary" id="weekItemSave" type="button">保存</button>',
    onMount(element, close) {
      const range = $('#weekItemProgress', element),
        value = $('#weekItemProgressValue', element);
      range.addEventListener('input', () => (value.textContent = range.value + '%'));
      $('#weekItemSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          const title = $('#weekItemTitle', element).value.trim();
          if (!title) return;
          const payload = {
            title,
            status: $('#weekItemStatus', element).value,
            progress: Number(range.value),
            note: $('#weekItemNote', element).value,
          };
          if (isNew)
            await api(
              'POST',
              '/week-items?week=' + encodeURIComponent(weekKey || state.weekKey || ''),
              payload,
            );
          else await api('PUT', `/week-items/${item.id}`, payload);
          close();
          await refresh();
        }),
      );
    },
  });
}
function weekRow(item) {
  return `<div class="week-item"><span class="status ${esc(item.status)}">${STATUS[item.status]}</span><div><div class="week-title" data-act="edit-week-item" data-id="${item.id}">${esc(item.title)}</div>${item.note ? `<div class="week-note">${esc(item.note)}</div>` : ''}</div><div class="week-progress"><div class="progress"><i style="width:${item.progress}%"></i></div><span>${item.progress}%</span></div><button class="icon-btn danger" data-act="delete-week-item" data-id="${item.id}" type="button">${I.trash}</button></div>`;
}
function chartHTML(days, field, unit) {
  const max = Math.max(1, ...days.map((day) => Number(day[field]) || 0));
  return `<div class="chart">${days
    .map((day) => {
      const value = Number(day[field]) || 0,
        height = value ? Math.max(5, Math.round((value / max) * 100)) : 2;
      return `<div class="chart-col ${day.date === todayStr() ? 'today' : ''}" title="${value} ${unit}"><span class="chart-value">${value || ''}</span><div class="chart-track"><i class="chart-bar" style="height:${height}%"></i></div><span class="chart-label">${weekdayCN(day.date)} ${Number(day.date.slice(-2))}</span></div>`;
    })
    .join('')}</div>`;
}
function reportText(week, stats) {
  const rows = week.items
    .map(
      (item, index) =>
        `${index + 1}. ${item.title} — ${STATUS[item.status]}（${item.progress}%）${item.note ? '\n   ' + item.note : ''}`,
    )
    .join('\n');
  const projects = (stats.project_progress || [])
    .filter(
      (project) =>
        project.tasks_done || project.milestones_done || project.focus_minutes || project.notes_created,
    )
    .map(
      (project) =>
        `- ${project.name}：完成任务 ${project.tasks_done} 项，完成里程碑 ${project.milestones_done} 个，专注 ${project.focus_minutes} 分钟，新增笔记 ${project.notes_created} 篇`,
    )
    .join('\n');
  const totals = stats.totals;
  return `本周重点（${fmtCN(week.start)} – ${fmtCN(week.end)}）\n\n${rows || '暂无重点事项'}\n\n项目进展\n${projects || '暂无项目动态'}\n\n本周数据：完成待办 ${totals.todos_completed} 项，专注 ${totals.focus_minutes} 分钟，打卡 ${totals.habit_checks} 次，新增笔记 ${totals.notes_created} 篇。`;
}
function showReport(week, stats) {
  const rawText = reportText(week, stats);
  let currentText = rawText;
  openModal({
    title: '周报文案',
    width: 680,
    html: `<div class="toolbar" style="margin-bottom:10px"><div class="seg" id="aiReportStyle"><button type="button" class="active" data-style="executive">商务汇报风</button><button type="button" data-style="concise">极简要点风</button><button type="button" data-style="reflection">深度复盘风</button></div><div class="head-actions"><button class="btn btn-sm btn-danger" id="aiStopReport" type="button" hidden>停止</button><button class="btn btn-sm ai-btn" id="aiPolishReport" type="button">${I.sparkle}AI 润色周报</button></div></div><pre class="report-pre" id="reportPre">${esc(rawText)}</pre>`,
    foot: '<button class="btn" id="resetReport" type="button" style="margin-right:auto" hidden>还原原始数据</button><button class="btn" data-close type="button">关闭</button><button class="btn btn-primary" id="copyReport" type="button">复制文案</button>',
    onMount(element, close) {
      let style = 'executive';
      let controller = null;
      const stopBtn = $('#aiStopReport', element);
      stopBtn.addEventListener('click', () => controller?.abort());
      element.querySelectorAll('#aiReportStyle button').forEach((b) =>
        b.addEventListener('click', () => {
          style = b.dataset.style;
          element
            .querySelectorAll('#aiReportStyle button')
            .forEach((x) => x.classList.toggle('active', x === b));
        }),
      );
      $('#aiPolishReport', element).addEventListener('click', (ev) =>
        submitGuard(ev.currentTarget, async () => {
          if (!(await ensureAIConfigured())) return;
          const btn = ev.currentTarget,
            old = btn.innerHTML,
            pre = $('#reportPre', element);
          btn.innerHTML = '润色中…';
          stopBtn.hidden = false;
          currentText = '';
          pre.textContent = '正在流式润色周报…';
          controller = new AbortController();
          try {
            await streamAI(
              { scene: 'weekly_report', context: rawText, style },
              {
                signal: controller.signal,
                onDelta: (_, full) => {
                  currentText = full;
                  pre.textContent = full;
                  pre.scrollTop = pre.scrollHeight;
                },
              },
            );
            $('#resetReport', element).hidden = false;
            toast('AI 已完成周报润色');
          } catch (err) {
            if (err.name === 'AbortError') {
              toast('已停止生成');
              if (!currentText) {
                currentText = rawText;
                pre.textContent = rawText;
              }
            } else throw err;
          } finally {
            controller = null;
            stopBtn.hidden = true;
            btn.innerHTML = old;
          }
        }),
      );
      $('#resetReport', element).addEventListener('click', () => {
        currentText = rawText;
        $('#reportPre', element).textContent = rawText;
        $('#resetReport', element).hidden = true;
      });
      $('#copyReport', element).addEventListener('click', async () => {
        if (await copyText(currentText)) {
          toast('周报已复制');
          close();
        } else toast('复制失败', 'err');
      });
    },
  });
}
export async function renderInsights() {
  const isWeek = state.insightTab === 'week';
  if (isWeek) {
    const week = await api(
      'GET',
      '/week' + (state.weekKey ? '?week=' + encodeURIComponent(state.weekKey) : ''),
    );
    state.weekKey = week.week_key;
    remember('weekItems', week.items);
    const stats = await api('GET', '/stats?week=' + encodeURIComponent(week.week_key));
    $('#view').innerHTML =
      `${pageHead('周报与回顾', '把一周的推进沉淀为下一次行动', `<button class="btn" data-act="week-report" type="button">${I.note}生成周报</button><button class="btn btn-primary" data-act="new-week-item" type="button">${I.plus}新建重点</button>`)}<div class="toolbar"><div class="seg"><button class="active" data-act="insight-tab" data-tab="week" type="button">周报</button><button data-act="insight-tab" data-tab="review" type="button">数据与复盘</button></div></div><section class="card week-bar"><div class="week-nav"><button class="icon-btn" data-act="insight-week-prev" type="button">${I.chevL}</button><div><div class="week-range">${fmtCN(week.start)} – ${fmtCN(week.end)}</div><div class="week-no">${week.year} 年第 ${week.week_no} 周</div></div><button class="icon-btn" data-act="insight-week-next" type="button">${I.chevR}</button></div><button class="btn btn-sm" data-act="week-carry" type="button">复制上周未完成</button></section><form class="quick-capture" data-form="week-item-create"><input name="title" maxlength="200" placeholder="添加本周重点事项"><button class="btn btn-primary" type="submit">添加</button></form><section class="card">${week.items.length ? week.items.map(weekRow).join('') : emptyHTML(I.flag, '先确定本周三到五项重点')}</section>`;
    state.weekStats = stats;
  } else {
    const stats = await api(
      'GET',
      '/stats' + (state.reviewWeek ? '?week=' + encodeURIComponent(state.reviewWeek) : ''),
    );
    state.reviewWeek = stats.week_key;
    const review = stats.review || {},
      totals = stats.totals;
    $('#view').innerHTML =
      `${pageHead('周报与回顾', '用数据回看投入，用文字明确改进')}<div class="toolbar"><div class="seg"><button data-act="insight-tab" data-tab="week" type="button">周报</button><button class="active" data-act="insight-tab" data-tab="review" type="button">数据与复盘</button></div></div><section class="card week-bar"><div class="week-nav"><button class="icon-btn" data-act="review-prev" type="button">${I.chevL}</button><div><div class="week-range">${fmtCN(stats.start)} – ${fmtCN(stats.end)}</div><div class="week-no">${stats.year} 年第 ${stats.week_no} 周</div></div><button class="icon-btn" data-act="review-next" type="button">${I.chevR}</button></div></section><div class="stats-grid"><div class="stat-card"><div class="stat-label">完成任务</div><div class="stat-value">${totals.todos_completed}<small>项</small></div><div class="stat-note">上周 ${stats.prev_totals.todos_completed} 项</div></div><div class="stat-card"><div class="stat-label">专注时长</div><div class="stat-value">${totals.focus_minutes}<small>分钟</small></div><div class="stat-note">上周 ${stats.prev_totals.focus_minutes} 分钟</div></div><div class="stat-card"><div class="stat-label">习惯打卡</div><div class="stat-value">${totals.habit_checks}<small>次</small></div><div class="stat-note">上周 ${stats.prev_totals.habit_checks} 次</div></div><div class="stat-card"><div class="stat-label">新增笔记</div><div class="stat-value">${totals.notes_created}<small>篇</small></div><div class="stat-note">上周 ${stats.prev_totals.notes_created} 篇</div></div></div><div class="review-grid"><div class="stack"><section class="card"><div class="card-head"><div class="card-title">每日专注</div></div>${chartHTML(stats.days, 'focus', '分钟')}</section><section class="card"><div class="card-head"><div class="card-title">项目进展</div></div>${
        (stats.project_progress || [])
          .filter((p) => p.tasks_done || p.focus_minutes || p.notes_created)
          .map(
            (project) =>
              `<div class="project-stat"><span>${esc(project.name)}</span><b>${project.focus_minutes} 分钟</b><small>完成 ${project.tasks_done} 项任务 · ${project.milestones_done} 个里程碑 · ${project.notes_created} 篇笔记</small></div>`,
          )
          .join('') || emptyHTML(I.folder, '本周还没有项目动态')
      }</section></div><section class="card"><div class="card-head"><div class="card-title">本周复盘</div><div class="card-head-actions"><button class="btn btn-sm ai-btn" data-act="ai-weekly-review" type="button">${I.sparkle}AI 辅助复盘</button><span class="save-state" id="reviewState">${review.updated_at ? '已保存' : ''}</span></div></div><div class="field"><label class="field-label" for="reviewWins">本周收获</label><textarea class="textarea" id="reviewWins" maxlength="4000">${esc(review.wins)}</textarea></div><div class="field"><label class="field-label" for="reviewImprovements">不足与改进</label><textarea class="textarea" id="reviewImprovements" maxlength="4000">${esc(review.improvements)}</textarea></div><div class="field"><label class="field-label" for="reviewNext">下周聚焦</label><textarea class="textarea" id="reviewNext" maxlength="4000">${esc(review.next_focus)}</textarea></div><div class="head-actions"><button class="btn btn-primary" data-act="save-review" type="button">保存复盘</button><button class="btn" data-act="next-week-focus" type="button">转为下周重点</button></div></section></div>`;
    state.reviewStats = stats;
  }
}
forms['week-item-create'] = async (form) => {
  const input = form.elements.title,
    title = input.value.trim();
  if (!title) return;
  await api('POST', '/week-items?week=' + encodeURIComponent(state.weekKey), { title });
  await refresh();
};
Object.assign(actions, {
  'insight-tab': (element) => {
    state.insightTab = element.dataset.tab;
    return refresh();
  },
  'new-week-item': () => openWeekItemModal(null, state.weekKey),
  'edit-week-item': (element) => openWeekItemModal(cache.weekItems.get(Number(element.dataset.id))),
  'delete-week-item': async (element) => {
    const item = cache.weekItems.get(Number(element.dataset.id));
    if (!item || !(await confirmDialog({ title: '删除重点事项', text: `确定删除“${item.title}”吗？` })))
      return;
    await api('DELETE', `/week-items/${item.id}`);
    await refresh();
  },
  'insight-week-prev': () => {
    state.weekKey = state.weekStats?.prev || state.weekKey;
    return refresh();
  },
  'insight-week-next': () => {
    state.weekKey = state.weekStats?.next || state.weekKey;
    return refresh();
  },
  'week-carry': async () => {
    const stats = state.weekStats;
    if (!stats) return;
    const result = await api('POST', '/week/carry-over', {
      from_week: stats.prev,
      to_week: stats.week_key,
    });
    toast(`已复制 ${result.copied} 项`);
    await refresh();
  },
  'week-report': async () => {
    const week = await api('GET', '/week?week=' + encodeURIComponent(state.weekKey));
    showReport(week, state.weekStats);
  },
  'review-prev': () => {
    state.reviewWeek = state.reviewStats.prev;
    return refresh();
  },
  'review-next': () => {
    state.reviewWeek = state.reviewStats.next;
    return refresh();
  },
  'ai-weekly-review': async (element) => {
    if (!(await ensureAIConfigured())) return;
    const stats = state.reviewStats;
    if (!stats) return;
    const old = element.innerHTML;
    element.disabled = true;
    element.innerHTML = '生成中…';
    try {
      const ctx = `周期：${stats.start} 至 ${stats.end}\n完成任务：${stats.totals.todos_completed}（上周 ${stats.prev_totals.todos_completed}）\n专注时长：${stats.totals.focus_minutes} 分钟（上周 ${stats.prev_totals.focus_minutes} 分钟）\n习惯打卡：${stats.totals.habit_checks} 次\n新增笔记：${stats.totals.notes_created} 篇\n项目进展：${(stats.project_progress || []).map((p) => `${p.name}(任务${p.tasks_done},专注${p.focus_minutes}分)`).join('；') || '无'}`;
      const res = await api('POST', '/ai/assist', { scene: 'weekly_review', context: ctx });
      const d = res.data || {};
      if (d.wins) $('#reviewWins').value = d.wins;
      if (d.improvements) $('#reviewImprovements').value = d.improvements;
      if (d.next_focus) $('#reviewNext').value = d.next_focus;
      toast('AI 已起草本周复盘，可修改后保存');
    } finally {
      element.disabled = false;
      element.innerHTML = old;
    }
  },
  'save-review': async () => {
    await api('PUT', '/week-review', {
      week: state.reviewWeek,
      wins: $('#reviewWins').value,
      improvements: $('#reviewImprovements').value,
      next_focus: $('#reviewNext').value,
    });
    toast('复盘已保存');
    $('#reviewState').textContent = '已保存';
  },
  'next-week-focus': async () => {
    const text = $('#reviewNext')?.value.trim();
    if (!text) {
      toast('请先填写下周聚焦', 'err');
      return;
    }
    await api('POST', '/week-items?week=' + encodeURIComponent(state.reviewStats.next), {
      title: text.slice(0, 200),
    });
    toast('已创建下周重点');
  },
});
routes.insights = renderInsights;
