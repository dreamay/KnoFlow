import test from 'node:test';
import assert from 'node:assert/strict';
import { actions, cacheProjects, projectOptions, routes, state, todayStr } from '../static/js/core.js';
import { ensureProjects, renderTasks } from '../static/js/views/tasks.js';
import { focus, focusTick, setupFocus } from '../static/js/focus.js';

const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) };
const view = {};
const fields = {
  '#view': view,
  '#taskProjectFilter': { addEventListener() {} },
};
globalThis.document = {
  querySelector: selector => fields[selector] || null,
  querySelectorAll: () => [],
};
globalThis.window = { innerWidth: 1440 };
globalThis.requestAnimationFrame = () => {};
await import('../static/js/views/knowledge.js');
const reply = data => ({ ok: true, json: async () => data });

test('partial project cache does not hide other choices', async () => {
  const projects = [{id:1,name:'A'}, {id:2,name:'B'}];
  cacheProjects([projects[0]]);
  globalThis.fetch = async () => reply({items:projects});
  await ensureProjects();
  assert.match(projectOptions(2), /value="2" selected/);
});

test('a future task focused today appears only once', async () => {
  const task = {id:1, content:'unique task', due_date:'2099-01-01', focus_date:todayStr(), done:0};
  globalThis.fetch = async path => reply({items:path.includes('/todos') ? [task] : []});
  await renderTasks();
  assert.equal(view.innerHTML.match(/class="task-row/g)?.length, 1);
});

test('saving during another save retains latest revision and avoids fetching all notes', async () => {
  const changes = [];
  let release;
  let reads = 0;
  const field = {value:'initial', addEventListener(type, fn) { this.input = fn; }};
  const badge = {};
  fields['#noteContent'] = field;
  fields['#noteSaveState'] = badge;
  globalThis.fetch = async (path, options) => {
    if (path === '/api/articles' && options.method === 'GET') {
      reads++;
      return reply({items:[{id:1,title:'Note',content:'initial',tags:'',folder_id:null}]});
    }
    if (options.method === 'PUT') {
      const payload = JSON.parse(options.body);
      changes.push(payload.content);
      if (changes.length === 1) await new Promise(resolve => { release = resolve; });
      return reply({item:{id:1,...payload}});
    }
    return reply({items:[]});
  };
  await routes.notes(new URLSearchParams('id=1'));
  field.value = 'first';
  field.input();
  const first = actions['save-note']();
  field.value = 'second';
  field.input();
  const second = actions['flush-note']();
  release();
  await Promise.all([first, second]);
  assert.deepEqual(changes, ['first','second']);
  assert.equal(badge.textContent, '已保存');
  assert.equal(reads, 1);
  field.value = 'third';
  field.input();
  globalThis.fetch = async () => { throw new Error('offline'); };
  await assert.rejects(actions['save-note']());
  assert.match(badge.textContent, /失败/);
  let retry;
  globalThis.fetch = async (path, options) => {
    retry = JSON.parse(options.body);
    return reply({item:{id:1,...retry}});
  };
  await actions['save-note']();
  assert.equal(retry.content, 'third');
});

test('focus survives refresh and commits only once while saving', async t => {
  state.route = 'today';
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const writes = [];
  globalThis.fetch = async (_, options) => {
    writes.push(JSON.parse(options.body));
    return reply({});
  };
  actions['focus-toggle']();
  now += 10 * 60000;
  setupFocus();
  now += 15 * 60000;
  focusTick();
  focusTick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes.map(w => w.minutes), [25]);
  assert.ok(writes[0].session_key);
  assert.equal(focus.active, false);
});

test('focus failure keeps the finished session for retry', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  actions['focus-toggle']();
  now += 120000;
  let first;
  globalThis.fetch = async (_, options) => { first = options.body; throw new Error('offline'); };
  await assert.rejects(actions['focus-finish']());
  assert.equal(focus.active, true);
  assert.equal(focus.running, false);
  setupFocus();
  now += 120000;
  let retried;
  globalThis.fetch = async (_, options) => { retried = options.body; return reply({}); };
  await actions['focus-finish']();
  assert.equal(retried, first);
  assert.equal(focus.active, false);
});

test('paused time and late timer ticks are excluded', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const posts = [];
  globalThis.fetch = async (_, options) => { posts.push(JSON.parse(options.body)); return reply({}); };
  actions['focus-toggle']();
  now += 60000;
  actions['focus-toggle']();
  now += 600000;
  actions['focus-toggle']();
  now += 60000;
  await actions['focus-finish']();
  assert.equal(posts[0].minutes, 2);
  assert.equal(Date.parse(posts[0].ended_at) - Date.parse(posts[0].started_at), 720000);
  actions['focus-toggle']();
  now += 3600000;
  await actions['focus-finish']();
  assert.equal(posts[1].minutes, 25);
});

test('new note creation and switching documents wait for the latest write', async () => {
  const writes = [];
  let release;
  fields['#noteContent'] = {value:'', addEventListener(type, fn) { this.input = fn; }};
  globalThis.fetch = async path => reply({items: path === '/api/articles'
    ? [{id:1,title:'old',content:'original',tags:'',folder_id:null}] : []});
  await routes.notes(new URLSearchParams('id=1'));
  globalThis.fetch = async (path, options) => {
    const data = JSON.parse(options.body);
    writes.push([options.method, path, data.content]);
    if (options.method === 'POST') await new Promise(resolve => { release = resolve; });
    return reply({item:{...data,id:2}});
  };
  await actions['new-note']();
  const field = fields['#noteContent'];
  field.value = 'draft';
  field.input();
  const saving = actions['save-note']();
  field.value = 'finished';
  field.input();
  const switching = actions['select-note']({dataset:{id:'1'}});
  release();
  await Promise.all([saving, switching]);
  assert.deepEqual(writes, [['POST','/api/articles','draft'],['PUT','/api/articles/2','finished']]);
  assert.match(view.innerHTML, /id="noteContent"[^>]*>original</);
});
