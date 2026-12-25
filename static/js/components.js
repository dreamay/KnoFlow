import { $, $$, esc, I } from './core.js';

export function toast(message, type) {
  const root = $('#toastRoot');
  if (!root) return;
  const element = document.createElement('div');
  element.className = 'toast' + (type === 'err' ? ' err' : '');
  element.textContent = message;
  root.appendChild(element);
  setTimeout(() => { element.classList.add('out'); setTimeout(() => element.remove(), 180); }, 2800);
}

export function openModal(options) {
  const previousFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-label="${esc(options.title || '对话框')}" style="max-width:${options.width || 520}px">
    <header class="modal-head"><h2>${esc(options.title || '')}</h2><button type="button" class="icon-btn" data-close aria-label="关闭">${I.x}</button></header>
    <div class="modal-body">${options.html || ''}</div>
    ${options.foot ? `<footer class="modal-foot">${options.foot}</footer>` : ''}
  </section>`;
  $('#modalRoot').appendChild(wrap);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    wrap.remove();
    if (options.onClose) options.onClose();
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab') {
      const focusable = $$('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]', wrap);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (event) => { if (event.target === wrap && options.dismissible !== false) close(); });
  $$('[data-close]', wrap).forEach((button) => button.addEventListener('click', close));
  const modal = $('.modal', wrap);
  if (options.onMount) options.onMount(modal, close);
  const first = modal.querySelector('input:not([type=hidden]):not([type=range]),textarea,select');
  if (first) setTimeout(() => first.focus(), 40);
  return { el: modal, close };
}

export function confirmDialog(options) {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title: options.title || '确认操作', width: 420,
      html: `<p class="confirm-text">${esc(options.text || '')}</p>`,
      foot: `<button class="btn" type="button" data-cancel>取消</button><button class="btn ${options.danger === false ? 'btn-primary' : 'btn-danger-solid'}" type="button" data-ok>${esc(options.okText || '确定')}</button>`,
      onMount(element, close) {
        element.querySelector('[data-cancel]').addEventListener('click', close);
        element.querySelector('[data-ok]').addEventListener('click', () => { result = true; close(); });
      },
      onClose: () => resolve(result),
    });
  });
}

export function emptyHTML(icon, text, action = '') {
  return `<div class="empty"><span class="empty-icon">${icon}</span><p>${esc(text)}</p>${action}</div>`;
}

export function pageHead(title, subtitle, actions = '') {
  return `<header class="page-head"><div><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>${actions ? `<div class="head-actions">${actions}</div>` : ''}</header>`;
}
