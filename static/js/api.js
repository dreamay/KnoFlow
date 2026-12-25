import { toast } from './components.js';

export async function api(method, path, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch('/api' + path, options);
  } catch (error) {
    throw new Error('无法连接本地服务，请确认 server.py 正在运行');
  }
  let data = null;
  try { data = await response.json(); } catch (error) { data = null; }
  if (!response.ok) throw new Error((data && data.error) || `请求失败（${response.status}）`);
  return data;
}

export async function guard(function_) {
  try { return await function_(); }
  catch (error) {
    console.error(error);
    toast(error.message || '操作失败', 'err');
    return undefined;
  }
}

export async function submitGuard(button, function_) {
  if (button.disabled) return;
  button.disabled = true;
  const original = button.textContent;
  button.textContent = '处理中…';
  try { await guard(function_); }
  finally { button.disabled = false; button.textContent = original; }
}
