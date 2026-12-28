import { esc, localISO } from './core.js';

const engines = new Map([
  ['必应', 'https://www.bing.com/search?q='],
  ['Google', 'https://www.google.com/search?q='],
  ['百度', 'https://www.baidu.com/s?wd='],
]);

export function searchURL(engine, query) {
  if (!engines.has(engine) || !query.trim()) return '';
  return engines.get(engine) + encodeURIComponent(query.trim());
}

export function sourceURL(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function sourcesHTML(sources) {
  if (!Array.isArray(sources) || !sources.length) return '';
  return `<div class="web-sources"><strong>网页来源 · 搜索摘要</strong>${sources
    .map((item, index) => {
      const url = sourceURL(item?.url);
      if (!url) return '';
      return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">
      [${index + 1}] ${esc(item.title)} <small>${esc(new URL(url).hostname)}</small></a>`;
    })
    .join('')}</div>`;
}

export function webNote({ url, title, text, summary, project, truncated }) {
  const link = sourceURL(url).replaceAll('(', '%28').replaceAll(')', '%29');
  const sections = [
    `${link ? '[网页原文](' + link + ') · ' : ''}${localISO(new Date())} 收藏`,
    summary && '## AI 摘要\n\n' + summary,
    '## 正文' + (truncated ? '（节选）' : '') + '\n\n' + text,
  ];
  return {
    title: title.trim().slice(0, 120) || '网页摘录',
    content: sections.filter(Boolean).join('\n\n'),
    project_id: project ? Number(project) : null,
    tags: '网页收藏',
  };
}
