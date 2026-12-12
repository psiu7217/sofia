import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAppServer } from '../server.mjs';
import { sampleSubmission } from '../lib/assessment.mjs';

test('serves the page, test, result and a zero-charge simulated checkout', async (t) => {
  const server = createAppServer();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const get = (path) => fetch(`${base}${path}`);
  const post = (path, data) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });

  const page = await get('/test');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Sofia AI — Карьерный ориентир/);
  const head = await fetch(base + '/test', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const privacy = await get('/welcome/privacy.php');
  assert.equal(privacy.status, 200);
  assert.match(await privacy.text(), /Как используются ответы/);
  assert.equal((await get('/report-topics.js')).status, 200);
  const { questions } = await (await get('/api/assessment')).json();
  assert.equal(questions.length, 12);

  const { analysis, offer, example } = await (await post('/api/analysis', sampleSubmission)).json();
  assert.equal(example, false);
  assert.equal(analysis.interests[0].label, 'Исследование');
  assert.equal(analysis.evidence[0].id, 'patterns');
  assert.deepEqual(analysis.ratingCounts, [1, 3, 4, 2, 2]);
  assert.deepEqual(analysis.directions.map(({ name, trial }) => [name, Boolean(trial?.text)]), [
    ['Аналитика данных', true], ['Коммуникационный дизайн', true],
  ]);
  assert.equal((await (await get('/api/example')).json()).example, true);
  assert.equal((await post('/api/analysis', { ...sampleSubmission, answers: {} })).status, 400);

  const receipt = await (await post('/api/demo-checkout', { plan: offer.id })).json();
  assert.equal(receipt.status, 'simulated');
  assert.equal(receipt.charged, 0);
  assert.match(receipt.reference, /^[a-f0-9-]{36}$/u);
});
