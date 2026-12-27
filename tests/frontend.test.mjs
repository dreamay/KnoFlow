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
    if (path === '/api/articles/1' && options.method === 'GET') {
      return reply({item:{id:1,title:'Note',content:'initial',tags:'',folder_id:null}});
    }
    if (path === '/api/articles?summary=1' && options.method === 'GET') {
      reads++;
      return reply({items:[{id:1,title:'Note',folder_id:null}]});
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
  const original = {id:1,title:'old',content:'original',tags:'',folder_id:null};
  globalThis.fetch = async path => path === '/api/articles/1' ? reply({item:original})
    : reply({items: path === '/api/articles?summary=1' ? [{id:1,title:'old',folder_id:null}] : []});
  await routes.notes(new URLSearchParams('id=1'));
  globalThis.fetch = async (path, options) => {
    if (path === '/api/articles/1') return reply({item:original});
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

test('GET retries transient responses once, writes never retry', async () => {
  const { api } = await import('../static/js/api.js');
  let attempts = 0;
  globalThis.fetch = async () => ++attempts === 1
    ? { ok:false, status:503, json: async () => ({error:'unavailable'}) }
    : reply({ok:true});
  assert.deepEqual(await api('GET','/settings'),{ok:true});
  assert.equal(attempts,2);
  attempts = 0;
  await assert.rejects(api('POST','/todos',{}),/unavailable/);
  assert.equal(attempts,1);
});

test('a slower view cannot replace the latest navigation', async () => {
  const { go } = await import('../static/js/core.js');
  window.scrollTo = () => {};
  view.classList = {remove() {},add() {}};
  let release;
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  routes.first = async () => {
    await new Promise(resolve => { release = resolve; ready(); });
    view.innerHTML = 'first';
  };
  routes.last = async () => { view.innerHTML = 'last'; };
  globalThis.location = {hash:'#/first'};
  const a = go();
  await started;
  location.hash = '#/last';
  const b = go();
  release();
  await Promise.all([a,b]);
  assert.equal(view.innerHTML,'last');
});

test('today capture saves once, refreshes the page and keeps newer input', async () => {
  const { forms } = await import('../static/js/core.js');
  await import('../static/js/views/today.js');
  state.route = 'today';
  const original = routes.today;
  let renders = 0;
  let writes = 0;
  routes.today = async () => { renders++; };
  view.classList = { remove() {}, add() {} };
  const input = { value: 'first' };
  const form = { elements: { content: input } };
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/quick-notes');
    assert.equal(JSON.parse(options.body).content, 'first');
    writes++;
    return reply({});
  };
  try {
    await Promise.all([forms.capture(form), forms.capture(form)]);
    assert.equal(writes, 1);
    assert.equal(renders, 1);
    assert.equal(input.value, '');
    input.value = 'first';
    const saving = forms.capture(form);
    input.value = 'second';
    await saving;
    assert.equal(input.value, 'second');
    assert.equal(renders, 1);
    assert.equal(writes, 2);
    globalThis.fetch = async () => reply({});
    await actions['pick-focus']({dataset:{id:1}, closest:()=>null});
    assert.equal(renders, 2);
  } finally {
    routes.today = original;
  }
});

test('leaving notes discards pending detail responses', async () => {
  let release;
  globalThis.fetch = async () => new Promise(resolve => { release = resolve; });
  const loading = actions['select-note']({dataset:{id:'9'}});
  await actions['flush-note']();
  view.innerHTML = 'another page';
  release(reply({item:{id:9,title:'late note',content:'late'}}));
  await loading;
  assert.equal(view.innerHTML, 'another page');
});

test('opening a file saves edits made while the new file is loading', async () => {
  const { createLocalLibrary } = await import('../static/js/views/localLibrary.js');
  const { localKB, openLocalFile } = createLocalLibrary(() => {});
  localKB.openFile = { mount_id:1, rel:'a.md', content:'before' };
  const saved = [];
  let release;
  globalThis.fetch = async (url, options) => {
    if (options.method === 'GET') return new Promise(resolve => { release = resolve; });
    saved.push(JSON.parse(options.body).content);
    return reply({});
  };
  const load = openLocalFile(1,'b.md');
  localKB.openFile.content = 'during load';
  localKB.fileDirty = true;
  release(reply({rel:'b.md', content:'new file'}));
  await load;
  assert.deepEqual(saved,['during load']);
  assert.equal(localKB.openFile.rel,'b.md');
});

test('queued note edits use the latest server revision and a conflict can be saved as a copy', async () => {
  const field = { value: '', addEventListener(type, fn) { this.input = fn; } };
  fields['#noteContent'] = field;
  const badge = fields['#noteSaveState'] = {};
  const original = {id:11,title:'Review',content:'before',revision:'one',tags:'',folder_id:null};
  globalThis.fetch = async path => path === '/api/articles/11' ? reply({item:original})
    : reply({items: path === '/api/articles?summary=1' ? [{id:11,title:'Review'}] : []});
  await routes.notes(new URLSearchParams('id=11'));
  const writes = [];
  let release;
  globalThis.fetch = async (path, options) => {
    const data = JSON.parse(options.body);
    writes.push({method:options.method, data});
    if (writes.length === 1) {
      await new Promise(resolve => { release = resolve; });
      return reply({item:{...original,...data,revision:'two'}});
    }
    if (options.method === 'PUT') return {ok:false,status:409,json:async()=>({error:'changed'})};
    return reply({item:{...data,id:12,revision:'copy'}});
  };
  field.value = 'edit';
  field.input();
  const save = actions['save-note']();
  field.value = 'my draft';
  field.input();
  release();
  await assert.rejects(save);
  assert.deepEqual(writes.map(w=>w.data.revision), ['one','two']);
  assert.match(badge.textContent,/冲突/);
  await actions['note-save-copy']();
  assert.equal(writes[2].method,'POST');
  assert.equal(writes[2].data.content,'my draft');
  assert.equal(writes[2].data.revision,undefined);
  assert.equal(badge.textContent,'已保存');
});

test('inbox capture blocks duplicate submits and keeps a draft typed during the request', async () => {
  await import('../static/js/views/inbox.js');
  const {forms} = await import('../static/js/core.js');
  const input = {value:'first'};
  const form = {elements:{content:input}};
  let writes = 0;
  globalThis.fetch = async () => { writes++; return reply({}); };
  const capture = forms['inbox-create'];
  const saving = Promise.all([capture(form), capture(form)]);
  input.value = 'next';
  await saving;
  assert.equal(writes,1);
  assert.equal(input.value,'next');
});

test('blocked note navigation restores the URL so the target can be selected again', async () => {
  const {go} = await import('../static/js/core.js');
  const flush = actions['flush-note'];
  const old = state.route;
  state.route = 'notes';
  globalThis.location = {hash:'#/inbox'};
  globalThis.history = {replaceState(_data,_title,url) { location.hash = url; }};
  actions['flush-note'] = async () => { throw new Error('unsaved'); };
  try {
    await assert.rejects(go(), /unsaved/);
    assert.equal(state.route,'notes');
    assert.equal(location.hash,'#/notes');
  } finally {
    actions['flush-note'] = flush;
    state.route = old;
    delete globalThis.history;
  }
});

test('inbox filters repaint only results and leave the composer and search intact', async () => {
  const { renderInbox } = await import('../static/js/views/inbox.js');
  const editor = {value:'in progress'};
  const search = {value:'absent'};
  fields['#inboxDraft'] = editor;
  fields['#inboxSearch'] = search;
  fields['#inboxResults'] = {};
  fields['#inboxCount'] = {};
  const selectors = ['pending','processed','all'].map(key => `[data-act="inbox-view"][data-view="${key}"]`);
  for (const key of selectors) fields[key] = {classList:{toggle() {}}, setAttribute() {}};
  const initial = view.innerHTML;
  state.inboxQuery = search.value;
  state.inboxView = 'processed';
  globalThis.fetch = async () => reply({items:[],pending_count:4});
  try {
    await renderInbox();
    assert.equal(fields['#inboxCount'].textContent,4);
    assert.match(fields['#inboxResults'].innerHTML,/没有匹配/);
    assert.equal(view.innerHTML,initial);
    assert.equal(editor.value,'in progress');
    assert.equal(search.value,'absent');
  } finally {
    for (const key of [...selectors,'#inboxDraft','#inboxResults','#inboxSearch','#inboxCount']) delete fields[key];
    state.inboxView = 'pending';
    state.inboxQuery = '';
  }
});

test('starred list includes pinned notes inside closed folders and hides ordinary notes', async () => {
  const first = {id:1,title:'Pinned',folder_id:7,pinned:1};
  const second = {id:2,title:'Ordinary',folder_id:null,pinned:0};
  globalThis.fetch = async path => {
    if (path === '/api/articles/1') return reply({item:{...first,content:'memo',tags:''}});
    if (path === '/api/articles?summary=1') return reply({items:[first,second]});
    return reply({items:[]});
  };
  await routes.notes(new URLSearchParams('id=1'));
  const tree = fields['#kbTreeContainer'] = {};
  actions['kb-scope']({dataset:{scope:'pinned'}});
  assert.match(tree.innerHTML,/Pinned/);
  assert.doesNotMatch(tree.innerHTML,/Ordinary/);
  actions['kb-scope']({dataset:{scope:'all'}});
  assert.match(tree.innerHTML,/Ordinary/);
  delete fields['#kbTreeContainer'];
});

test('today draft survives refresh and a save in flight cannot be submitted again after remount', async () => {
  const { forms } = await import('../static/js/core.js');
  const { renderToday } = await import('../static/js/views/today.js');
  const makeInput = () => ({value:'',addEventListener(name,fn) { this[name] = fn; }});
  const original = fields['#todayCaptureInput'] = makeInput();
  let finish, writes = 0;
  globalThis.fetch = async (path, options) => {
    if (options.method === 'POST') {
      writes++;
      if (writes === 1) await new Promise(resolve => { finish = resolve; });
      return reply({});
    }
    return path === '/api/projects' ? reply({items:[]}) :
      reply({today:todayStr(),user_name:'',todos:[],events:[],habits:[],stats:{}});
  };
  await renderToday();
  original.value = 'old draft';
  original.input();
  const saving = forms.capture({elements:{content:original}});
  const replacement = fields['#todayCaptureInput'] = makeInput();
  await renderToday();
  assert.equal(replacement.value,'old draft');
  await forms.capture({elements:{content:replacement}});
  replacement.value = 'new draft';
  replacement.input();
  finish();
  await saving;
  assert.equal(writes,1);
  assert.equal(replacement.value,'new draft');
  delete fields['#todayCaptureInput'];
});
