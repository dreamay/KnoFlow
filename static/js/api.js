import { toast } from './components.js';

export async function api(method, path, body) {
  const options = { method, headers: {} };
  if (body !== undefined || method === 'POST' || method === 'PUT') {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body ?? {});
  }
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    const canRetry = method === 'GET' && attempt === 0;
    try {
      response = await fetch('/api' + path, options);
      if (!canRetry || ![502, 503, 504].includes(response.status)) break;
    } catch (error) {
      if (!canRetry) throw new Error('无法连接工作台服务，请检查网络和服务状态');
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`服务响应不完整（${response.status}），请稍后重试`);
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function guard(function_) {
  try {
    return await function_();
  } catch (error) {
    toast(error.message || '操作失败', 'err');
    return undefined;
  }
}

export async function submitGuard(button, function_) {
  if (button.disabled) return;
  button.disabled = true;
  const original = Array.from(button.childNodes);
  button.textContent = '处理中…';
  try {
    await guard(function_);
  } finally {
    button.disabled = false;
    button.replaceChildren(...original);
  }
}
