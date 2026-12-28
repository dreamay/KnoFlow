import test from 'node:test';
import assert from 'node:assert/strict';
import { jobHTML, jobOptions } from '../static/js/views/research.js';

test('research form submits only explicit options as typed values', () => {
  const data = new Map(
    Object.entries({
      url: ' https://example.org ',
      limit: '8',
      delay: '2',
      depth: '1',
      days: '7',
      hours: '0',
      archive: 'on',
      project_id: '3',
      keyword: ' tech ',
      topic: '',
    }),
  );
  const job = jobOptions(data);
  assert.equal(job.url, 'https://example.org');
  assert.equal(job.limit, 8);
  assert.equal(job.keyword, 'tech');
  assert.equal(job.ai, false);
  assert.equal(job.archive, true);
  assert.equal(job.public_dns, false);
  assert.equal(job.project_id, 3);
  assert.equal(job.hours, 0);
});

test('research cards escape text and expose only applicable controls', () => {
  const job = {
    id: 4,
    url: 'https://example.org/',
    topic: '<script>',
    detail: '<img src=x>',
    hours: 24,
    status: 'running',
    limit: 3,
    depth: 1,
  };
  const html = jobHTML(job);
  assert.doesNotMatch(html, /<img|<script|再次检查/);
  assert.match(html, /暂停/);
  assert.match(jobHTML({ ...job, status: 'paused' }), /恢复监控/);
  const done = jobHTML({ ...job, status: 'done', report_id: 13, next_run: '2026-12-27T10:00:00' });
  assert.match(done, /#\/notes\?id=13/);
  assert.match(done, /下次检查/);
});
