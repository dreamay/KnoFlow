import { $, esc } from './core.js';
import { api, guard, submitGuard } from './api.js';
import { confirmDialog, toast } from './components.js';

export const platformSections = `
  <section class="set-section">
    <div class="set-title">完整备份与恢复</div>
    <p class="set-desc">打包数据库、文档版本、Claw 记忆、巡检清单和技能。包含密钥，未加密，请保存在可信位置。挂载目录与项目原件请另行备份。</p>
    <div class="set-actions">
      <button type="button" class="btn btn-sm btn-primary" id="bundleCreate">创建完整备份</button>
      <button type="button" class="btn btn-sm" id="bundleList">查看与恢复</button>
    </div>
    <div id="bundleItems" class="platform-list" aria-live="polite"></div>
    <p id="bundleResult" class="set-desc platform-path" role="status"></p>
  </section>
  <section class="set-section">
    <div class="set-title">浏览器配对</div>
    <p class="set-desc">仅在已开启局域网访问时使用。已配对的浏览器可查看今日任务和日程、勾选任务、写入收集箱。仅在可信网络使用，连接为明文 HTTP。</p>
    <div class="set-actions">
      <button type="button" class="btn btn-sm" id="pairCode">生成一次性配对码</button>
      <button type="button" class="btn btn-sm" id="pairList">管理已配对浏览器</button>
    </div>
    <div id="pairInfo" class="set-desc" role="status"></div>
    <div id="pairItems" class="platform-list"></div>
  </section>
  <section class="set-section">
    <div class="set-title">最近操作</div>
    <p class="set-desc">本次服务运行期间最近 100 条写入请求和请求错误，仅记录时间、来源、接口与 HTTP 状态。</p>
    <button type="button" class="btn btn-sm" id="recentOperations">查看记录</button>
    <div id="recentItems" class="platform-list"></div>
  </section>`;

export function bindPlatform(root) {
  const el = (id) => $('#' + id, root);
  const on = (id, run) =>
    el(id).addEventListener('click', (event) => submitGuard(event.currentTarget, run));
  const message = (text) => {
    el('bundleResult').textContent = text;
  };

  async function showBundles() {
    const { items, dir } = await api('GET', '/backup/bundles');
    const list = el('bundleItems');
    list.innerHTML =
      `<p class="platform-path">${esc(dir)}</p>` +
      (items
        .map(
          (item) => `
      <div><span>${esc(item.name)} · ${(item.size / 1048576).toFixed(2)} MiB</span>
      <button type="button" class="btn btn-sm" data-name="${esc(item.name)}">恢复到新目录</button></div>
    `,
        )
        .join('') || '暂无完整备份');
    list.querySelectorAll('button').forEach((button) =>
      button.addEventListener('click', () =>
        submitGuard(button, async () => {
          const name = button.dataset.name;
          if (
            !(await confirmDialog({
              title: '恢复为独立副本',
              text: `校验并解包 ${name}。当前数据库保持原样，恢复的副本不会自动启用。`,
              okText: '确认恢复',
              danger: false,
            }))
          )
            return;
          const result = await api('POST', '/backup/restore-copy', { name, confirm: true });
          message('已恢复到 ' + result.dir + '。如需查看副本，请按 README 的独立启动说明操作。');
        }),
      ),
    );
  }

  on('bundleList', showBundles);
  on('bundleCreate', async () => {
    message('');
    const result = await api('POST', '/backup/bundle');
    message('已创建 ' + result.name);
    await showBundles();
  });
  on('pairCode', async () => {
    const { code, seconds } = await api('POST', '/access/code');
    el('pairInfo').textContent = `配对码 ${code} · ${seconds / 60} 分钟内有效，限用一次`;
  });
  async function devices() {
    const { items } = await api('GET', '/access/devices');
    const list = el('pairItems');
    list.innerHTML =
      items
        .map(
          (device) => `<div><span>${esc(device.name)} · ${esc(device.created.replace('T', ' '))}</span>
      <button type="button" class="btn btn-sm btn-danger" data-id="${device.id}">撤销</button></div>`,
        )
        .join('') || '暂无已配对浏览器';
    list.querySelectorAll('button').forEach((btn) =>
      btn.addEventListener('click', () =>
        guard(async () => {
          await api('DELETE', '/access/devices/' + btn.dataset.id);
          toast('已撤销访问权限');
          await devices();
        }),
      ),
    );
  }
  on('pairList', devices);
  on('recentOperations', async () => {
    const { items } = await api('GET', '/access/log');
    el('recentItems').innerHTML =
      items
        .map(
          (row) => `<div>
      <span>${esc(row.time.replace('T', ' '))} · ${esc(row.source)}<br>${esc(row.action)}</span>
      <strong>${row.status}</strong></div>`,
        )
        .join('') || '暂无记录';
  });
}
