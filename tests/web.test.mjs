import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceURL, sourcesHTML, webNote, searchURL } from '../static/js/webLinks.js';

test('external search encodes keywords as one parameter', () => {
  for (const engine of ['Google', '百度', '必应']) {
    const url = new URL(searchURL(engine, 'a & b #中文'));
    assert.deepEqual([...url.searchParams.values()], ['a & b #中文']);
  }
});

test('source links discard executable URLs and escape labels', () => {
  assert.equal(sourceURL('javascript:alert(1)'), '');
  assert.equal(sourceURL('https://a:b@example.org'), '');
  const html = sourcesHTML([
    { url: 'https://example.org', title: '<img onerror="x">' },
    { url: 'data:text/plain,a' },
  ]);
  assert.doesNotMatch(html, /<img|data:text/);
  assert.match(html, /noopener noreferrer/);
  assert.match(html, /example.org/);
});

test('a saved web note includes attribution, summary, and the selected project', () => {
  const item = webNote({
    url: 'https://example.org/a(b)',
    title: 'Header',
    text: 'Text',
    summary: 'Brief',
    project: '5',
  });
  assert.equal(item.project_id, 5);
  assert.match(item.content, /example.org\/a%28b%29/);
  assert.match(item.content, /Brief/);
  assert.match(item.content, /Text/);
});

test('opening web search keeps the query local until submit and saves the selected document', async () => {
  const fields = {};
  const view = {
    replaceChildren(item) {
      this.child = item;
    },
  };
  const element = () => ({
    value: '',
    form: {},
    focus() {},
    setAttribute() {},
    replaceChildren() {},
    querySelectorAll() {
      return [];
    },
    addEventListener(name, fn) {
      this[name] = fn;
    },
  });
  const root = {
    ...element(),
    querySelector(sel) {
      return (fields[sel] ??= element());
    },
  };
  globalThis.document = {
    createElement: () => root,
    querySelector: (sel) => (sel === '#view' ? view : null),
  };
  globalThis.window = { addEventListener() {} };
  globalThis.location = { hash: '#/web' };
  const { cacheProjects } = await import('../static/js/core.js');
  cacheProjects([], true);
  const { openWeb } = await import('../static/js/views/web.js');
  const requests = [];
  globalThis.fetch = async (path, options) => {
    const body = JSON.parse(options.body);
    requests.push({ path, body });
    const json = async () => {
      if (path === '/api/web/search') return { items: [] };
      if (path === '/api/web/read') return { title: 'Source', url: body.url, text: 'Example text' };
      if (path === '/api/articles') return { item: { id: 12 } };
      throw new Error(path);
    };
    return { ok: true, json };
  };
  await openWeb('only local');
  const input = fields['#webQuery'];
  input.input();
  assert.equal(requests.length, 0);
  await input.form.onsubmit({ preventDefault() {} });
  assert.deepEqual(requests[0], { path: '/api/web/search', body: { query: 'only local' } });
  input.value = 'https://example.org/';
  input.input();
  await input.form.onsubmit({ preventDefault() {} });
  assert.equal(fields['#webText'].value, 'Example text');
  await fields['#webSave'].onclick();
  assert.match(requests[2].body.content, /Example text/);
  assert.match(fields['#webSaved'].innerHTML, /#\/notes\?id=12/);
  assert.ok(fields['#webSave'].disabled);
});
