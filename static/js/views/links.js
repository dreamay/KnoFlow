import {
  $,
  I,
  actions,
  cache,
  copyText,
  esc,
  projectOptions,
  refresh,
  remember,
  routes,
} from '../core.js';
import { api, submitGuard } from '../api.js';
import { confirmDialog, emptyHTML, openModal, pageHead, toast } from '../components.js';
import { ensureProjects } from './tasks.js';

async function openLinkModal(link = null) {
  await ensureProjects();
  const isNew = !link;
  const item = link || { name: '', url: '', description: '', group_name: '', project_id: null };
  openModal({
    title: isNew ? '添加资源' : '编辑资源',
    html: `<div class="field"><label class="field-label" for="linkName">名称</label><input class="input" id="linkName" maxlength="60" value="${esc(item.name)}"></div>
      <div class="field"><label class="field-label" for="linkUrl">网址或本地路径</label><input class="input" id="linkUrl" maxlength="1000" value="${esc(item.url)}" placeholder="https://… 或 ~/Documents"></div>
      <div class="form-grid"><div class="field"><label class="field-label" for="linkGroup">分组</label><input class="input" id="linkGroup" maxlength="30" value="${esc(item.group_name)}"></div><div class="field"><label class="field-label" for="linkProject">关联项目</label><select class="select" id="linkProject">${projectOptions(item.project_id)}</select></div></div>
      <div class="field"><label class="field-label" for="linkDesc">描述</label><input class="input" id="linkDesc" maxlength="200" value="${esc(item.description)}"></div>`,
    foot: '<button class="btn" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="linkSave">保存</button>',
    onMount(element, close) {
      $('#linkSave', element).addEventListener('click', (event) =>
        submitGuard(event.currentTarget, async () => {
          let url = $('#linkUrl', element).value.trim();
          const name = $('#linkName', element).value.trim();
          if (!name || !url) {
            toast('请填写名称与地址', 'err');
            return;
          }
          if (
            !/^https?:\/\//i.test(url) &&
            !/^(\/|~|[a-zA-Z]:\\)/.test(url) &&
            /^[^\s]+\.[^\s/]+/.test(url)
          )
            url = 'https://' + url;
          const payload = {
            name,
            url,
            group_name: $('#linkGroup', element).value || '常用',
            project_id: $('#linkProject', element).value || null,
            description: $('#linkDesc', element).value,
          };
          if (isNew) await api('POST', '/links', payload);
          else await api('PUT', `/links/${link.id}`, payload);
          close();
          toast('资源已保存');
          await refresh();
        }),
      );
    },
  });
}

function linkCard(link) {
  const isUrl = /^https?:\/\//i.test(link.url);
  const project = cache.projects.get(link.project_id);
  return `<article class="card link-card" data-act="open-link" data-id="${link.id}" tabindex="0">
    <span class="link-icon">${isUrl ? esc(link.name.charAt(0).toUpperCase()) : I.folder}</span>
    <div class="link-info">
      <div class="link-name">${esc(link.name)}</div>
      <div class="link-desc">${esc(link.description || project?.name || '')}</div>
      <div class="link-url">${esc(link.url)}</div>
    </div>
    <div class="link-actions">
      <button class="icon-btn" data-act="copy-link" data-id="${link.id}" type="button">${I.copy}</button>
      <button class="icon-btn" data-act="edit-link" data-id="${link.id}" type="button">${I.edit}</button>
      <button class="icon-btn danger" data-act="delete-link" data-id="${link.id}" type="button">${I.trash}</button>
    </div>
  </article>`;
}

export async function renderLinks() {
  await ensureProjects();
  const data = await api('GET', '/links');
  remember('links', data.items);
  const groups = new Map();
  data.items.forEach((link) => {
    const group = link.group_name || '常用';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(link);
  });
  $('#view').innerHTML =
    `${pageHead('资源导航', '高频站点、本地工程目录与核心文档一步直达', `<button class="btn btn-primary" data-act="new-link" type="button">${I.plus}添加资源</button>`)}
    ${
      Array.from(groups.entries())
        .map(
          ([group, links]) =>
            `<h2 class="section-title">${esc(group)} <span class="count">${links.length}</span></h2><div class="link-grid">${links.map(linkCard).join('')}</div>`,
        )
        .join('') || emptyHTML(I.compass, '添加常用网站或本地目录')
    }`;
}

Object.assign(actions, {
  'new-link': () => openLinkModal(),
  'edit-link': (el) => openLinkModal(cache.links.get(Number(el.dataset.id))),
  'delete-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (!link || !(await confirmDialog({ title: '删除资源', text: `确定删除「${link.name}」吗？` })))
      return;
    await api('DELETE', `/links/${link.id}`);
    await refresh();
  },
  'copy-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (link) {
      const copied = await copyText(link.url);
      toast(copied ? '地址已复制' : '复制失败', copied ? undefined : 'err');
    }
  },
  'open-link': async (el) => {
    const link = cache.links.get(Number(el.dataset.id));
    if (!link) return;
    if (/^https?:\/\//i.test(link.url)) {
      window.open(link.url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await api('POST', `/links/${link.id}/launch`);
      toast('已在系统文件管理器中打开');
    } catch (error) {
      await copyText(link.url);
      toast(`${error.message}，已复制地址`, 'err');
    }
  },
});

routes.links = renderLinks;
