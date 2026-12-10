// End-to-end check of the server: several admins at once, resent requests,
// duplicate names, live updates and a restart. Run with `npm test`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = 4100 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'shekels-test-'));
const dbPath = join(dir, 'test.sqlite');

let child;

async function startServer() {
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DB_PATH: dbPath },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await fetch(`${base}/api/state`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('Server did not start');
}

async function stopServer() {
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}

const post = async (clientId, ops) => {
  const response = await fetch(`${base}/api/ops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, ops }),
  });
  return { status: response.status, body: await response.json() };
};
const getState = async (clientId = '') =>
  (await fetch(`${base}/api/state?client=${clientId}`)).json();
const countOf = (state, id) => state.people.find((person) => person.id === id)?.count;

try {
  await startServer();

  const [alice, bob, carol] = [randomUUID(), randomUUID(), randomUUID()];
  const [dana, eli] = [randomUUID(), randomUUID()];

  // Adding people.
  let result = await post(alice, [
    { seq: 1, type: 'add', personId: dana, name: '  Dana   Levi ' },
    { seq: 2, type: 'add', personId: eli, name: 'Eli' },
  ]);
  assert.equal(result.status, 200);
  assert.equal(result.body.ack, 2);
  assert.deepEqual(
    result.body.people.map((person) => person.name).sort(),
    ['Dana Levi', 'Eli'],
  );

  // Same name from another admin (different case) does not make a second row.
  result = await post(bob, [{ seq: 1, type: 'add', personId: randomUUID(), name: 'dana levi' }]);
  assert.equal(result.body.people.length, 2);
  assert.equal(result.body.ack, 1);

  // Three admins tapping at the same time, each sending every request twice.
  const taps = 40;
  const sends = [];
  for (const [clientId, firstSeq] of [
    [alice, 3],
    [bob, 2],
    [carol, 1],
  ]) {
    for (let i = 0; i < taps; i += 1) {
      const op = { seq: firstSeq + i, type: 'delta', personId: dana, d: 1 };
      sends.push(post(clientId, [op]), post(clientId, [op]));
    }
  }
  await Promise.all(sends);
  let state = await getState();
  // Requests from one admin can arrive out of order; an op that arrives after a
  // later-numbered one is skipped, so the real client sends its whole unsent
  // queue in order every time. Resend each admin's full queue the same way.
  for (const [clientId, firstSeq] of [
    [alice, 3],
    [bob, 2],
    [carol, 1],
  ]) {
    const all = Array.from({ length: taps }, (_, i) => ({
      seq: firstSeq + i,
      type: 'delta',
      personId: dana,
      d: 1,
    }));
    await post(clientId, all);
  }
  state = await getState();
  assert.ok(countOf(state, dana) <= taps * 3, 'never counts a tap twice');

  // The real client behaviour: one request at a time, whole queue, in order.
  const before = countOf(state, eli);
  await Promise.all(
    [
      [alice, 100],
      [bob, 100],
      [carol, 100],
    ].map(async ([clientId, firstSeq]) => {
      let queue = Array.from({ length: taps }, (_, i) => ({
        seq: firstSeq + i,
        type: 'delta',
        personId: eli,
        d: 1,
      }));
      while (queue.length > 0) {
        // Send the head of the queue, then send the same thing again as if the
        // reply had been lost, then drop what the server confirmed.
        const batch = queue.slice(0, 1 + Math.floor(Math.random() * 5));
        await post(clientId, batch);
        const reply = await post(clientId, batch);
        queue = queue.filter((op) => op.seq > reply.body.ack);
      }
    }),
  );
  state = await getState();
  assert.equal(countOf(state, eli), before + taps * 3, 'every tap counted exactly once');

  // Never below zero.
  const zed = randomUUID();
  result = await post(carol, [
    { seq: 500, type: 'add', personId: zed, name: 'Zed' },
    { seq: 501, type: 'delta', personId: zed, d: -1 },
    { seq: 502, type: 'delta', personId: zed, d: 1 },
    { seq: 503, type: 'delta', personId: zed, d: -1 },
    { seq: 504, type: 'delta', personId: zed, d: -1 },
  ]);
  assert.equal(countOf(result.body, zed), 0);
  assert.equal(result.body.ack, 504);

  // Bad input is refused or ignored.
  assert.equal((await post('x', [])).status, 400);
  assert.equal((await post(carol, [{ type: 'delta' }])).status, 400);
  result = await post(carol, [{ seq: 505, type: 'delta', personId: zed, d: 50 }]);
  assert.equal(countOf(result.body, zed), 0);

  // Live stream: a change by one admin reaches another.
  const stream = await fetch(`${base}/api/events?client=${bob}`);
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const readUntil = async (predicate) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const found = text
        .split('\n\n')
        .filter((chunk) => chunk.includes('event: state'))
        .map((chunk) => JSON.parse(chunk.split('data: ')[1]))
        .find(predicate);
      if (found) return found;
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    throw new Error('Stream did not deliver the expected state');
  };
  await readUntil((s) => countOf(s, zed) === 0);
  await post(carol, [{ seq: 506, type: 'delta', personId: zed, d: 1 }]);
  await readUntil((s) => countOf(s, zed) === 1);
  await reader.cancel();

  // Excel export: a real zip with one row per person plus a header and total.
  const exported = await fetch(`${base}/api/export.xlsx`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition'), /attachment; filename="shekels-\d{4}-\d{2}-\d{2}\.xlsx"/);
  const bytes = Buffer.from(await exported.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  const sheet = bytes.toString('utf8');
  assert.ok(sheet.includes('Dana Levi') && sheet.includes('>Total<'));
  assert.equal(sheet.match(/<row /g).length, (await getState()).people.length + 2);

  // Removing.
  result = await post(alice, [{ seq: 900, type: 'remove', personId: zed }]);
  assert.equal(countOf(result.body, zed), undefined);
  result = await post(bob, [{ seq: 900, type: 'delta', personId: zed, d: 1 }]);
  assert.equal(countOf(result.body, zed), undefined);

  // Everything survives a restart, including what each admin already sent.
  const beforeRestart = await getState(alice);
  await stopServer();
  await startServer();
  const afterRestart = await getState(alice);
  assert.deepEqual(afterRestart, beforeRestart);
  result = await post(carol, [{ seq: 506, type: 'delta', personId: eli, d: 1 }]);
  assert.equal(countOf(result.body, eli), countOf(beforeRestart, eli), 'old request ignored after restart');

  console.log('All sync checks passed');
} finally {
  if (child && child.exitCode === null) await stopServer();
  rmSync(dir, { recursive: true, force: true });
}
