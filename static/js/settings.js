import { platformSections, bindPlatform } from './platform.js';
import { $, I, esc, localISO, pad2, refresh, state } from './core.js';
import { api, guard, submitGuard } from './api.js';
import { openModal, toast } from './components.js';
import { getAIConfig, openAIConfigModal } from './ai.js';
import { getRemindMinutes, setRemindMinutes } from './reminders.js';

export async function toggleTheme() {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  state.theme = theme;
  try { localStorage.setItem('wb_theme', theme); } catch (error) {}
  await api('PUT', '/settings', { theme });
  const label = $('#themeToggle span:last-child');
  if (label) label.textContent = theme === 'dark' ? '切换浅色模式' : '切换深色模式';
}

export function openSettings() {
  const remindMin = getRemindMinutes();
  openModal({
    title: '设置与数据',
    width: 620,
    html: `<section class="set-section">
        <div class="set-title">个人资料</div>
        <div class="field"><label class="field-label" for="settingsName">昵称</label><input class="input" id="settingsName" maxlength="20" value="${esc(state.userName)}"></div>
      </section>
      <section class="set-section">
        <div class="set-title">大模型配置（AI 助手）</div>
        <p class="set-desc" id="settingsAiStatus">正在读取大模型配置状态…</p>
        <div class="set-actions"><button class="btn btn-primary" type="button" id="settingsAiBtn">${I.sparkle}配置大模型</button></div>
      </section>
      <section class="set-section">
        <div class="set-title">日程会前提醒</div>
        <p class="set-desc">日程开始前自动触发 macOS 系统通知与页面提示（每个日程当天仅提醒一次）。</p>
        <div class="set-row">
          <select class="select" id="settingsRemindMin" style="max-width:200px">
            <option value="0" ${remindMin === 0 ? 'selected' : ''}>关闭会前提醒</option>
            <option value="5" ${remindMin === 5 ? 'selected' : ''}>提前 5 分钟</option>
            <option value="10" ${remindMin === 10 ? 'selected' : ''}>提前 10 分钟</option>
            <option value="15" ${remindMin === 15 ? 'selected' : ''}>提前 15 分钟</option>
            <option value="30" ${remindMin === 30 ? 'selected' : ''}>提前 30 分钟</option>
          </select>
          <button class="btn btn-sm" type="button" id="settingsNotifPerm">授权浏览器通知</button>
        </div>
      </section>
      <section class="set-section">
        <div class="set-title">macOS 启动台图标与开机静默自启</div>
        <p class="set-desc" id="settingsMacDesc">正在检测本机 macOS 桌面集成状态…</p>
        <div class="set-actions" id="settingsMacActions">
          <button class="btn btn-primary btn-sm" type="button" id="macInstallApp">安装到启动台（知行台.app）</button>
          <button class="btn btn-sm" type="button" id="macUninstallApp" hidden>移除启动台图标</button>
          <button class="btn btn-sm" type="button" id="macInstallAuto">开启开机后台静默自启</button>
          <button class="btn btn-sm btn-danger" type="button" id="macUninstallAuto" hidden>关闭开机自启</button>
        </div>
      </section>
      <section class="set-section">
        <div class="set-title">定时自动备份（每日 SQLite 快照）</div>
        <p class="set-desc" id="autoBakStatus">每天自动备份一次本机数据库，可指定到 iCloud 云盘目录实现多端防丢失。</p>
        <label class="acal-sync-check" style="margin-bottom:10px">
          <input type="checkbox" id="autoBakEnabled" checked>
          <span>开启每日自动备份</span>
        </label>
        <div class="field">
          <label class="field-label" for="autoBakDir">备份存放目录</label>
          <div class="lkb-path-row">
            <input class="input" id="autoBakDir" placeholder="默认保存在项目 data/backups 目录">
            <button class="btn btn-sm" type="button" id="autoBakPick">${I.folder}访达选择</button>
          </div>
        </div>
        <div class="set-row">
          <label class="field-label" for="autoBakKeep" style="margin:0;white-space:nowrap">保留最近快照数</label>
          <input class="input" type="number" id="autoBakKeep" min="3" max="90" value="14" style="max-width:90px">
          <button class="btn btn-sm" type="button" id="autoBakSave">保存备份设置</button>
          <button class="btn btn-sm btn-primary" type="button" id="autoBakRun">立即备份</button>
        </div>
      </section>
      ${platformSections}
      <section class="set-section">
        <div class="set-title">清新主题</div>
        <div class="set-actions"><button class="btn" type="button" id="settingsLight">清风玉露 · 浅色</button><button class="btn" type="button" id="settingsDark">静谧青岚 · 深色</button></div>
      </section>
      <section class="set-section">
        <div class="set-title">手动导入导出</div>
        <p class="set-desc">JSON 包含业务记录与内置笔记，不含本机文件、快照原件、密钥和审批。恢复前自动备份数据库，导入上限 64 MiB。</p>
        <div class="set-actions"><button class="btn" type="button" id="settingsExport">${I.download}导出 JSON</button><button class="btn" type="button" id="settingsImport">${I.upload}从备份恢复</button><input type="file" id="settingsFile" accept=".json,application/json" hidden></div>
      </section>
      <section class="set-section">
        <div class="set-title">快捷键</div>
        <div class="shortcut-list"><span><kbd>⌘ K</kbd> 全局搜索与快捷操作</span><span><kbd>⌘ S</kbd> 立即保存当前知识库文档</span><span><kbd>Esc</kbd> 关闭弹窗</span></div>
      </section>`,
    foot: '<button class="btn" type="button" data-close>关闭</button><button class="btn btn-primary" type="button" id="settingsSave">保存设置</button>',
    onMount(element, close) {
      bindPlatform(element);
      api('GET', '/settings').then((settings) => {
        $('#settingsName', element).value = settings.user_name;
        state.theme = settings.theme;
      }).catch(() => {});

      getAIConfig(true).then((cfg) => {
        const el = $('#settingsAiStatus', element);
        if (el) {
          el.textContent = cfg.configured
            ? `当前已接入：${cfg.model}（${cfg.provider}），可在全工作台调用 AI 写作与规划。`
            : '尚未配置大模型。支持 DeepSeek、通义千问、智谱 GLM、Kimi、OpenAI 及本机 Ollama。';
        }
      }).catch(() => {});

      $('#settingsAiBtn', element).addEventListener('click', () => { close(); openAIConfigModal(); });

      /* 会前提醒 */
      $('#settingsRemindMin', element).addEventListener('change', (e) => {
        setRemindMinutes(Number(e.target.value));
        toast(Number(e.target.value) ? `已设为日程开始前 ${e.target.value} 分钟提醒` : '已关闭日程会前提醒');
      });
      $('#settingsNotifPerm', element).addEventListener('click', async () => {
        if (!('Notification' in window)) { toast('当前浏览器不支持通知，仍会通过 macOS 系统通知提醒'); return; }
        const perm = await Notification.requestPermission();
        toast(perm === 'granted' ? '浏览器通知已开启' : '未获得浏览器通知权限，将使用 macOS 系统通知');
      });

      /* macOS 启动台 & 开机自启 */
      const renderMacStatus = (st) => {
        const desc = $('#settingsMacDesc', element);
        if (!st || !st.is_mac) {
          desc.textContent = '当前非 macOS 环境，无法安装启动台应用与 LaunchAgent。';
          $('#settingsMacActions', element).hidden = true;
          return;
        }
        const appBadge = st.app_installed ? '已安装至 ~/Applications/知行台.app（可在启动台和聚焦搜索直接打开）' : '尚未安装启动台图标';
        const autoBadge = st.autostart_installed ? (st.autostart_loaded ? '已开启开机后台静默自启（运行中）' : '已安装自启配置') : '尚未开启开机自启';
        desc.innerHTML = `<span class="set-badge ${st.app_installed ? 'ok' : ''}">启动台图标：${esc(appBadge)}</span><br><span class="set-badge ${st.autostart_installed ? 'ok' : ''}">后台自启：${esc(autoBadge)}</span>`;
        $('#macInstallApp', element).textContent = st.app_installed ? '重新生成启动台图标' : '安装到启动台（知行台.app）';
        $('#macUninstallApp', element).hidden = !st.app_installed;
        $('#macInstallAuto', element).textContent = st.autostart_installed ? '重新加载开机自启' : '开启开机后台静默自启';
        $('#macUninstallAuto', element).hidden = !st.autostart_installed;
      };
      api('GET', '/system/mac-status').then(renderMacStatus).catch(() => {});

      $('#macInstallApp', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/system/install-app', { port: Number(location.port) || 8765 });
        renderMacStatus(res.status);
        toast('已安装「知行台.app」，可在启动台或聚焦搜索中直接打开');
      }));
      $('#macUninstallApp', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/system/uninstall-app', {});
        renderMacStatus(res.status);
        toast('已移除启动台应用图标');
      }));
      $('#macInstallAuto', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/system/install-autostart', { port: Number(location.port) || 8765 });
        renderMacStatus(res.status);
        toast('已开启开机后台静默自启，重启电脑后会自动在后台运行');
      }));
      $('#macUninstallAuto', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/system/uninstall-autostart', {});
        renderMacStatus(res.status);
        toast('已关闭开机自启服务');
      }));

      /* 定时自动备份 */
      const renderAutoBak = (cfg) => {
        $('#autoBakEnabled', element).checked = !!cfg.enabled;
        $('#autoBakDir', element).value = cfg.dir || '';
        $('#autoBakKeep', element).value = cfg.keep_days || 14;
        const count = (cfg.files || []).length;
        const status = cfg.last_at
          ? `最近备份：${cfg.last_at.replace('T', ' ')}（目录内现有 ${count} 份快照）`
          : '开启后每天自动在后台创建一份完整 SQLite 快照，可选到 iCloud 云盘目录。';
        $('#autoBakStatus', element).textContent = status;
      };
      api('GET', '/backup/auto').then(renderAutoBak).catch(() => {});
      $('#autoBakPick', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const picked = await api('POST', '/backup/pick-dir', {});
        if (!picked.cancelled && picked.path) $('#autoBakDir', element).value = picked.path;
      }));
      $('#autoBakSave', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        await api('PUT', '/backup/auto', {
          enabled: $('#autoBakEnabled', element).checked,
          dir: $('#autoBakDir', element).value.trim(),
          keep_days: Number($('#autoBakKeep', element).value) || 14,
        });
        const fresh = await api('GET', '/backup/auto');
        renderAutoBak(fresh);
        toast('自动备份设置已保存');
      }));
      $('#autoBakRun', element).addEventListener('click', (ev) => submitGuard(ev.currentTarget, async () => {
        const res = await api('POST', '/backup/run-now', {});
        const fresh = await api('GET', '/backup/auto');
        renderAutoBak(fresh);
        toast(`备份完成（共 ${res.count || 1} 份快照）`);
      }));

      /* 主题、昵称与手动备份 */
      $('#settingsLight', element).addEventListener('click', () => { if (document.documentElement.dataset.theme !== 'light') guard(toggleTheme); });
      $('#settingsDark', element).addEventListener('click', () => { if (document.documentElement.dataset.theme !== 'dark') guard(toggleTheme); });
      $('#settingsSave', element).addEventListener('click', () => guard(async () => {
        const name = $('#settingsName', element).value.trim();
        if (!name) return;
        const result = await api('PUT', '/settings', { user_name: name });
        state.userName = result.user_name;
        close();
        toast('设置已保存');
        await refresh();
      }));
      $('#settingsExport', element).addEventListener('click', () => guard(async () => {
        const data = await api('GET', '/export');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const now = new Date();
        link.href = url;
        link.download = `workbench-backup-${localISO(now)}-${pad2(now.getHours())}${pad2(now.getMinutes())}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('备份已导出');
      }));
      const file = $('#settingsFile', element);
      $('#settingsImport', element).addEventListener('click', () => file.click());
      file.addEventListener('change', async () => {
        const selected = file.files?.[0];
        file.value = '';
        if (!selected) return;
        try {
          const parsed = JSON.parse(await selected.text());
          if (!parsed.data || typeof parsed.data !== 'object') throw new Error('格式不正确');
          const { confirmDialog } = await import('./components.js');
          const counts = [['projects', '项目'], ['todos', '任务'], ['articles', '笔记'], ['events', '日程']]
            .map(([key, label]) => `${label} ${parsed.data[key]?.length ?? '缺失'}`).join('、');
          const text = `将导入${counts}。当前业务数据将被覆盖，待审批操作和网站研究任务将清除。恢复前自动保留数据库副本。确定继续吗？`;
          if (!await confirmDialog({ title: '从备份恢复', text, okText: '覆盖并恢复' })) return;
          await api('POST', '/import', parsed);
          close();
          toast('数据已恢复');
          setTimeout(() => location.reload(), 500);
        } catch (error) {
          toast(error instanceof SyntaxError ? '备份文件不是有效的 JSON' : error.message, 'err');
        }
      });
    },
  });
}

export function openMobileMore() {
  openModal({
    title: '更多功能',
    width: 420,
    html: `<div class="shortcut-list"><a class="btn" href="#/calendar" data-close>日程日历</a><a class="btn" href="#/inbox" data-close>收集箱</a><a class="btn" href="#/links" data-close>资源导航</a><a class="btn" href="#/growth" data-close>目标与习惯</a><a class="btn" href="#/insights" data-close>周报与回顾</a><button class="btn" type="button" id="mobileTheme">切换浅色 / 深色</button></div>`,
    onMount(element) {
      $('#mobileTheme', element).addEventListener('click', () => guard(toggleTheme));
    },
  });
}
