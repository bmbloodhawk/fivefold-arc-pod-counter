import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createFriendlyChallengeLive } from '../src/pod-friendly-challenge-live.js';

const podId = 'pod_fixture', id = 'challenge_' + 'a'.repeat(64);
const path = '/api/competitions/pods/' + podId + '/conversation/friendly-challenges/' + id + '/events';
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const content = { targetAccountId: 'acct_fixture' };

async function fixture(t, config) {
  const live = createFriendlyChallengeLive({ readJson: async () => content, admit: () => true,
    verifySubject: async () => 'fixture-user', ...config });
  let incoming = 0;
  const connections = [];
  const server = createServer((req, res) => {
    const close = deferred();
    connections.push(close.promise);
    incoming++;
    res.on('close', close.release);
    void live.route(req, res, new URL(req.url, 'http://localhost'));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    live.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return { live, connections, incoming: () => incoming, connect: signal => fetch('http://127.0.0.1:' + server.address().port + path, {
    method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json' },
    body: JSON.stringify(content), signal,
  }) };
}

test('canceled handshakes keep their work limit until the old verifier calls settle', { timeout: 15000 }, async t => {
  const held = deferred(), began = deferred();
  let calls = 0;
  t.after(held.release);
  const f = await fixture(t, {
    service: { authorizeLive: async () => ({ planId: 'plan_fixture', version: 1 }) },
    verifySubject: async () => {
      calls++;
      if (calls <= 24) {
        if (calls === 24) began.release();
        await held.promise;
      }
      return 'fixture-user';
    },
  });
  const controllers = Array.from({ length: 24 }, () => new AbortController());
  const old = controllers.map(controller => f.connect(controller.signal).catch(error => error));
  await began.promise;
  assert.equal(f.incoming(), 24);
  for (const controller of controllers) controller.abort();
  await Promise.all(f.connections);
  const busy = await f.connect();
  assert.equal(busy.status, 503);
  assert.equal(calls, 24);
  await busy.arrayBuffer();
  held.release();
  await settle();
  await Promise.all(old);
  const open = await f.connect();
  assert.equal(open.status, 200);
  const reader = open.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"ready"/);
  f.live.close();
  assert.equal((await reader.read()).done, true);
  assert.equal((await f.connect()).status, 503);
});

test('a newer local authority change suppresses a held old refresh frame', { timeout: 15000 }, async t => {
  const held = deferred(), entered = deferred();
  let phase = 1;
  t.after(held.release);
  const f = await fixture(t, { service: { authorizeLive: async () => {
    const observed = phase;
    if (observed === 2) { entered.release(); await held.promise; }
    if (observed === 3) throw Object.assign(new Error(), { status: 404 });
    return { planId: 'plan_fixture', version: observed };
  } } });
  const open = await f.connect();
  const reader = open.body.getReader(), decoder = new TextDecoder();
  assert.equal(decoder.decode((await reader.read()).value), 'data: {"type":"ready"}\n\n');
  phase = 2;
  f.live.challengeChanged(podId, id);
  await entered.promise;
  phase = 3;
  f.live.podChanged(podId);
  held.release();
  assert.equal(decoder.decode((await reader.read()).value), 'data: {"type":"closed"}\n\n');
  assert.equal((await reader.read()).done, true);
});

test('an expired stream bearer ends as reconnectable transport loss', { timeout: 15000 }, async t => {
  let valid = true;
  const f = await fixture(t, {
    service: { authorizeLive: async () => ({ planId: 'plan_fixture', version: 1 }) },
    verifySubject: async () => {
      if (!valid) throw Object.assign(new Error('Expired bearer.'), { status: 401 });
      return 'fixture-user';
    },
  });
  const response = await f.connect();
  const reader = response.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"ready"/);
  valid = false;
  f.live.challengeChanged(podId, id);
  assert.equal((await reader.read()).done, true);
  valid = true;
  assert.equal((await f.connect()).status, 200);
});
