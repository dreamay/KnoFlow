const el = (id) => document.getElementById(id);
const key = 'knoflow-session';
let token = sessionStorage.getItem(key);

function disconnect() {
  token = null;
  sessionStorage.removeItem(key);
  el('daily').hidden = true;
  el('tasks').replaceChildren();
  el('events').replaceChildren();
  el('pair').hidden = false;
}

async function request(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch('/api/' + path, { method, headers, body: JSON.stringify(body) });
  if (response.status === 401) disconnect();
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

async function run(control, action) {
  if (control.disabled) return;
  control.disabled = true;
  el('status').textContent = '';
  try {
    await action();
  } catch (error) {
    el('status').textContent =
      error instanceof TypeError ? '暂时无法连接主机，请稍后重试' : error.message;
  } finally {
    control.disabled = false;
  }
}

async function load() {
  const data = await request('GET', 'companion');
  if (!token) return;
  el('date').textContent = data.today;
  el('pair').hidden = true;
  el('daily').hidden = false;
  el('tasks').textContent = data.tasks.length ? '' : '今天还没有任务';
  el('events').textContent = data.events.length ? '' : '今天还没有日程';
  for (const task of data.tasks) {
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = Boolean(task.done);
    label.append(check, (task.focus_date === data.today ? '重点 · ' : '') + task.content);
    check.onchange = () =>
      run(check, async () => {
        try {
          await request('PUT', 'companion/tasks/' + task.id, { done: check.checked });
        } catch (error) {
          check.checked = !check.checked;
          throw error;
        }
      });
    el('tasks').append(label);
  }
  for (const event of data.events) {
    const line = document.createElement('p');
    line.textContent = (event.start_time || '全天') + '　' + event.title;
    el('events').append(line);
  }
}

el('pair').onsubmit = (event) => {
  event.preventDefault();
  run(el('pair').querySelector('button'), async () => {
    const result = await request('POST', 'access/pair', {
      name: el('device').value,
      code: el('code').value,
    });
    el('code').value = '';
    token = result.token;
    sessionStorage.setItem(key, token);
    await load();
  });
};
el('capture').onsubmit = (event) => {
  event.preventDefault();
  run(el('capture').querySelector('button'), async () => {
    const content = el('idea').value;
    await request('POST', 'companion/capture', { content });
    if (el('idea').value === content) el('idea').value = '';
    el('status').textContent = '已存入收集箱';
  });
};
el('theme').onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
};
el('reload').onclick = () => run(el('reload'), load);
el('logout').onclick = () =>
  run(el('logout'), async () => {
    await request('POST', 'companion/logout', {});
    disconnect();
  });
if (token) run(el('reload'), load);
