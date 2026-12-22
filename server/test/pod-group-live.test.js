import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { invalidatePendingRead, beginReadInvalidation } from '../src/pending-read.js';
import { createPodGroupLive } from '../src/pod-group-live.js';

class Response extends EventEmitter {
  constructor() { super(); this.headers = {}; this.writes = []; this.writableEnded = false; this.destroyed = false; this.block = false; }
  writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); }
  write(value) { if (this.fail) throw new Error('PRIVATE_NETWORK'); this.writes.push(value); return !this.block; }
  end(value) { if (value) this.body = value; this.writableEnded = true; this.emit('close'); }
}
const entry = (kind = 'message', letter = 'a') => ({ id: (kind === 'meetup' ? 'plan' : kind) + '_' + letter.repeat(64), kind,
  ...(kind === 'comment' ? { parentId: 'post_' + 'a'.repeat(64) } : {}), isMine: false, createdAt: 1000, updatedAt: 1000, revision: 1,
  content: kind === 'meetup' ? { title: 'Meetup', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'public-venue', label: 'Shop' }, status: 'scheduled' } : { text: 'Canonical row' },
  author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = async () => { for (let n = 0; n < 10; n++) await new Promise(resolve => setImmediate(resolve)); };
const frames = response => response.writes.flatMap(text => text.split('\n\n')).filter(Boolean).map(text => JSON.parse(text.replace(/^data: /, '')));
function fixture(options = {}) {
  const calls = { verify: [], admit: [], authorize: [], entry: [] }, contexts = new Map();
  const service = { authorizeLive: async (subject, target, input) => { calls.authorize.push({ subject, target, input }); return { targetAccountId: target, data: { podId: input.podId } }; },
    liveEntry: async (subject, target, input) => { calls.entry.push({ subject, target, input }); const row = entry(input.kind, input.id.slice(-1));
      if (input.parentId) row.parentId = input.parentId; return { targetAccountId: target, data: { podId: input.podId, ...(input.parentId ? { parentId: input.parentId } : {}), entry: row } }; } };
  const config = { service, enabled: () => true,
    verifySubject: async req => { calls.verify.push(req.headers.authorization); return req.headers.authorization === 'Bearer alice' ? 'alice' : 'bob'; },
    readJson: async (req, limit) => { assert.equal(limit, 32768); return structuredClone(contexts.get(req)); },
    admit: async value => { calls.admit.push(value); return true; }, ...options };
  const live = createPodGroupLive(config);
  const request = (surface = 'conversation', body = { targetAccountId: 'acct_alice' }, podId = 'pod_live', token = 'Bearer alice') => {
    const req = new EventEmitter(); Object.assign(req, { method: 'POST', url: `/api/competitions/pods/${podId}/${surface}/events`, headers: { authorization: token, 'content-type': 'application/json' } });
    contexts.set(req, body); return req; };
  const open = async (surface, body, podId, token) => { const req = request(surface, body, podId, token), res = new Response();
    assert.equal(await live.route(req, res, new URL(req.url, 'http://local')), true); return { req, res }; };
  return { live, config, calls, service, request, open, contexts };
}

test('live subscription strictly captures an existing target and emits a payload-free ready frame', async () => {
  const f = fixture(), { res } = await f.open();
  assert.equal(res.statusCode, 200); assert.equal(res.headers['content-type'], 'text/event-stream'); assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(frames(res), [{ type: 'ready' }]); assert.equal(f.calls.admit[0].operation, 'subscribe');
  assert.deepEqual(f.calls.authorize[0], { subject: 'alice', target: 'acct_alice', input: { podId: 'pod_live', surface: 'conversation' } }); res.end();
});

test('Discussions live delivers all root kinds and only replies for the explicit original parent', async () => {
  const f = fixture(), parentId = 'plan_' + 'a'.repeat(64), root = await f.open('discussions'), thread = await f.open('discussions', { targetAccountId: 'acct_bob', parentId });
  assert.equal(root.res.statusCode, 200); assert.equal(thread.res.statusCode, 200);
  for (const kind of ['message', 'meetup', 'post']) { const row = entry(kind); f.live.publish({ podId: 'pod_live', kind, id: row.id }); }
  const child = entry('comment', 'b'); f.live.publish({ podId: 'pod_live', kind: 'comment', id: child.id, parentId });
  await settle(); assert.deepEqual(frames(root.res).filter(frame => frame.type === 'entry').map(frame => frame.entry.kind), ['message', 'meetup', 'post']);
  assert.equal(frames(thread.res).at(-1).entry.parentId, parentId);
  root.res.end(); thread.res.end();
});

test('Feed legacy thread live requires both source capabilities while ordinary post thread remains Feed only', async () => {
  const f = fixture({ enabled: surface => surface === 'feed' });
  for (const parentId of ['message_' + 'a'.repeat(64), 'plan_' + 'b'.repeat(64)]) {
    const { res } = await f.open('feed', { targetAccountId: 'acct_alice', parentId }); assert.equal(res.statusCode, 404);
  }
  const ordinary = await f.open('feed', { targetAccountId: 'acct_alice', parentId: 'post_' + 'a'.repeat(64) }); assert.equal(ordinary.res.statusCode, 200); ordinary.res.end();
});

test('live route claims only exact enabled POST paths with bearer JSON and rejects extras before source work', async () => {
  const f = fixture();
  for (const body of [null, [], {}, { targetAccountId: 'acct_alice', ownerId: 'acct_bob' }, { targetAccountId: 'acct_alice', parentId: 'post_' + 'a'.repeat(64) }]) {
    const { res } = await f.open('conversation', body); assert.equal(res.statusCode, 400); assert.equal(frames(res).length, 0);
  }
  for (const change of [req => { req.method = 'GET'; }, req => { req.headers.authorization = ''; }, req => { req.headers['content-type'] = 'text/plain'; }, req => { req.url += '?token=PRIVATE'; }]) {
    const req = f.request(); change(req); const res = new Response(); await f.live.route(req, res, new URL(req.url, 'http://local')); assert.notEqual(res.statusCode, 200);
  }
  const disabled = fixture({ enabled: () => false }); const { res } = await disabled.open(); assert.equal(res.statusCode, 404); assert.equal(disabled.calls.verify.length, 0);
  const unrelated = new Response(); assert.equal(await f.live.route({ url: '/api/other' }, unrelated, new URL('http://local/api/other')), false);
});

test('live delivery rechecks each frozen bearer and exact recipient row without sending target context on wire', async () => {
  const f = fixture(), a = await f.open(), b = await f.open('conversation', { targetAccountId: 'acct_bob' }, 'pod_live', 'Bearer bob');
  const row = entry(); assert.equal(f.live.publish({ podId: 'pod_live', kind: row.kind, id: row.id }), true); await settle();
  assert.deepEqual(frames(a.res).at(-1), { type: 'entry', entry: row }); assert.deepEqual(frames(b.res).at(-1), { type: 'entry', entry: row });
  assert.deepEqual(f.calls.entry.map(call => call.target), ['acct_alice', 'acct_bob']); assert.equal(f.calls.verify.length, 4);
  a.res.end(); b.res.end();
});

test('live feed comments reach only the exact explicit parent while top-level posts reach all feed subscriptions', async () => {
  const f = fixture(), parentA = 'post_' + 'a'.repeat(64), parentB = 'post_' + 'b'.repeat(64);
  const feed = await f.open('feed'), a = await f.open('feed', { targetAccountId: 'acct_alice', parentId: parentA }), b = await f.open('feed', { targetAccountId: 'acct_alice', parentId: parentB });
  const conversation = await f.open(), otherPod = await f.open('feed', { targetAccountId: 'acct_alice' }, 'pod_other');
  const comment = entry('comment'); f.live.publish({ podId: 'pod_live', kind: 'comment', id: comment.id, parentId: parentA }); await settle();
  assert.equal(frames(a.res).filter(frame => frame.type === 'entry').length, 1);
  for (const res of [feed.res, b.res, conversation.res, otherPod.res]) assert.equal(frames(res).length, 1);
  f.live.publish({ podId: 'pod_live', kind: 'post', id: parentB }); await settle();
  for (const res of [feed.res, a.res, b.res]) assert.equal(frames(res).at(-1).entry.kind, 'post');
  for (const item of [feed, a, b, conversation, otherPod]) item.res.end();
});

test('live drops malformed wrong-target and mismatched entry receipts instead of leaking payload', async () => {
  for (const damage of ['target', 'Pod', 'ID', 'private']) {
    const f = fixture(), original = f.service.liveEntry; f.service.liveEntry = async (...args) => { const value = await original(...args);
      if (damage === 'target') value.targetAccountId = 'acct_bob'; if (damage === 'Pod') value.data.podId = 'pod_other';
      if (damage === 'ID') value.data.entry.id = entry('message', 'b').id; if (damage === 'private') value.data.entry.secret = 'PRIVATE_SOURCE'; return value; };
    const { res } = await f.open(); f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
    assert.deepEqual(frames(res).at(-1), { type: 'missed' }); assert.equal(JSON.stringify(res.writes).includes('PRIVATE'), false); res.end();
  }
});

test('live publisher does not await slow recipient work and lost authority closes without a body', async () => {
  const f = fixture(), gate = deferred(), a = await f.open(); const original = f.service.liveEntry;
  f.service.liveEntry = async (...args) => { await gate.promise; return original(...args); };
  assert.equal(f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }), true); await settle(); assert.equal(frames(a.res).length, 1);
  a.res.end(); gate.resolve(); await settle(); assert.equal(frames(a.res).length, 1);
  const b = await f.open(); f.service.liveEntry = async () => { throw Object.assign(new Error('PRIVATE_ACCESS'), { code: 'COMPETITION_ACCESS', status: 403 }); };
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle(); assert.deepEqual(frames(b.res).at(-1), { type: 'closed' }); assert.equal(b.res.writableEnded, true);
});

test('live captures the original bearer and closes on changed or expired subjects before recipient work', async () => {
  for (const outcome of ['bob', Object.assign(new Error('PRIVATE_AUTH'), { status: 401 })]) {
    const gate = fixture({ verifySubject: async req => { assert.equal(req.headers.authorization, 'Bearer alice');
      if (gate.calls.authorize.length) { if (outcome instanceof Error) throw outcome; return outcome; } return 'alice'; } });
    const sub = await gate.open(); sub.req.headers.authorization = 'Bearer replacement';
    gate.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
    assert.deepEqual(frames(sub.res), [{ type: 'ready' }, { type: 'closed' }]); assert.equal(gate.calls.entry.length, 0);
    assert.equal(sub.res.writableEnded, true);
  }
});

test('live held handshakes report possible gaps only after exact authority succeeds', async () => {
  const gate = deferred(), f = fixture(), original = f.service.authorizeLive;
  f.service.authorizeLive = async (...args) => { await gate.promise; return original(...args); };
  const req = f.request(), res = new Response(), running = f.live.route(req, res, new URL(req.url, 'http://local'));
  await settle(); f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id });
  gate.resolve(); assert.equal(await running, true); await settle();
  assert.deepEqual(frames(res), [{ type: 'ready' }, { type: 'missed' }]); assert.equal(f.calls.entry.length, 0); assert.equal(f.calls.authorize.length, 2); res.end();
});

test('live initial authority malformed receipts and safe failures never establish a stream', async () => {
  for (const result of [null, false, { targetAccountId: 'acct_bob', data: { podId: 'pod_live' } },
    { targetAccountId: 'acct_alice', data: { podId: 'pod_other' } },
    { targetAccountId: 'acct_alice', data: { podId: 'pod_live', secret: 'PRIVATE_SOURCE' } }]) {
    const f = fixture(); f.service.authorizeLive = async () => result;
    const { res } = await f.open(); assert.equal(res.statusCode, 503); assert.deepEqual(frames(res), []); assert.equal(res.body.includes('PRIVATE'), false);
  }
  for (const [code, status] of [['ACCOUNT_TARGET_CHANGED', 409], ['COMPETITION_ACCESS', 403], ['PRIVATE_SOURCE', 503]]) {
    const f = fixture(); f.service.authorizeLive = async () => { throw Object.assign(new Error('PRIVATE_SOURCE'), { code }); };
    const { res } = await f.open(); assert.equal(res.statusCode, status); assert.equal(res.body.includes('PRIVATE'), false);
  }
});

test('live source deletion and unknown failures report missed while keeping the authorized stream usable', async () => {
  const f = fixture(), { res } = await f.open(), original = f.service.liveEntry;
  for (const error of [Object.assign(new Error('PRIVATE_DELETED'), { code: 'GROUP_CONTENT_UNAVAILABLE', status: 404 }), undefined, false]) {
    f.service.liveEntry = async () => { throw error; }; f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
    assert.deepEqual(frames(res).at(-1), { type: 'missed' }); assert.equal(res.writableEnded, false);
  }
  f.service.liveEntry = original; f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
  assert.equal(frames(res).at(-1).type, 'entry'); res.end();
});

test('live bounded backpressure coalesces overflow into missed and releases work on drain', async () => {
  const f = fixture(), { res } = await f.open(); res.block = true;
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle(); assert.equal(f.calls.entry.length, 1);
  for (let n = 1; n < 100; n++) f.live.publish({ podId: 'pod_live', kind: 'message', id: 'message_' + n.toString(16).padStart(64, '0') });
  await settle(); assert.equal(f.calls.entry.length, 1);
  res.block = false; res.emit('drain'); await settle();
  assert.equal(frames(res).some(frame => frame.type === 'missed'), true); assert.ok(f.calls.entry.length <= 21); res.end();
});

test('live bounds admitted and pending connections and frees disconnected capacity', async () => {
  const f = fixture(), all = [];
  for (let n = 0; n < 64; n++) all.push(await f.open());
  assert.equal((await f.open()).res.statusCode, 503); assert.equal(f.calls.verify.length, 64);
  all.pop().res.end(); const next = await f.open(); assert.equal(next.res.statusCode, 200);
  for (const sub of [...all, next]) sub.res.end();
  const hold = deferred(), pending = fixture({ verifySubject: () => hold.promise }), running = [];
  for (let n = 0; n < 64; n++) { const req = pending.request(), res = new Response(); running.push({ res, done: pending.live.route(req, res, new URL(req.url, 'http://local')) }); }
  assert.equal((await pending.open()).res.statusCode, 503);
  for (const sub of running) sub.res.end(); assert.equal((await pending.open()).res.statusCode, 503, 'Held verifier work must remain bounded after disconnect.');
  hold.resolve('alice'); await Promise.all(running.map(sub => sub.done));
  const recovered = await pending.open(); assert.equal(recovered.res.statusCode, 200); recovered.res.end();
});

test('live feature evaluation errors fail safely as handled responses', async () => {
  const f = fixture({ enabled: () => { throw new Error('PRIVATE_CONFIG'); } });
  const { res } = await f.open(); assert.equal(res.statusCode, 503); assert.equal(res.body.includes('PRIVATE'), false);
});

test('live registry Pod closure retires the stream instead of retrying an inaccessible scope', async () => {
  const f = fixture(), { res } = await f.open();
  f.service.liveEntry = async () => { throw Object.assign(new Error('PRIVATE_REGISTRY'), { code: 'GROUP_REGISTRY_CLOSED', status: 409 }); };
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
  assert.deepEqual(frames(res), [{ type: 'ready' }, { type: 'closed' }]); assert.equal(res.writableEnded, true);
});

test('live gap reauthorization closes when the Pod registry was closed during handshake', async () => {
  const gate = deferred(), f = fixture(), original = f.service.authorizeLive; let calls = 0;
  f.service.authorizeLive = async (...args) => { if (++calls === 1) { await gate.promise; return original(...args); }
    throw Object.assign(new Error('PRIVATE_CLOSED'), { code: 'GROUP_REGISTRY_CLOSED', status: 409 }); };
  const req = f.request(), res = new Response(), running = f.live.route(req, res, new URL(req.url, 'http://local'));
  await settle(); f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); gate.resolve(); await running; await settle();
  assert.deepEqual(frames(res), [{ type: 'ready' }, { type: 'closed' }]); assert.equal(res.writableEnded, true); assert.equal(f.calls.entry.length, 0);
});

test('live failed writes retire one subscriber without interrupting another recipient or publisher', async () => {
  const f = fixture(), broken = await f.open(), good = await f.open('conversation', { targetAccountId: 'acct_bob' }, 'pod_live', 'Bearer bob');
  broken.res.fail = true; assert.equal(f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }), true); await settle();
  assert.equal(broken.res.writableEnded, true); assert.equal(frames(good.res).at(-1).type, 'entry');
  const count = f.calls.entry.filter(call => call.target === 'acct_alice').length;
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry('message', 'b').id }); await settle();
  assert.equal(f.calls.entry.filter(call => call.target === 'acct_alice').length, count); good.res.end();
});

test('live admission denial, malformed body and disconnect cannot start recipient delivery', async () => {
  for (const [options, status] of [[{ admit: () => false }, 429], [{ admit: () => undefined }, 503],
    [{ readJson: () => { throw Object.assign(new Error('PRIVATE_BODY'), { status: 413 }); } }, 413],
    [{ readJson: () => { throw Object.assign(new Error('PRIVATE_BODY'), { status: 400 }); } }, 400]]) {
    const f = fixture(options), { res } = await f.open(); assert.equal(res.statusCode, status); assert.equal(f.calls.authorize.length, 0); assert.equal(res.body.includes('PRIVATE'), false);
  }
  const held = deferred(), f = fixture({ admit: () => held.promise }), req = f.request(), res = new Response();
  const running = f.live.route(req, res, new URL(req.url, 'http://local')); await settle(); req.emit('aborted'); held.resolve(true); await running;
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle(); assert.deepEqual(frames(res), []); assert.equal(f.calls.authorize.length, 0);
});

test('live native localhost POST streams exact SSE frames and abort suppresses later delivery', { timeout: 5000 }, async t => {
  const f = fixture({ readJson: async (req, limit) => { let text = ''; for await (const chunk of req) { text += chunk; assert.ok(Buffer.byteLength(text) <= limit); } return JSON.parse(text); } });
  const streamClosed = deferred();
  const server = createServer((req, res) => {
    res.once('close', streamClosed.resolve);
    f.live.route(req, res, new URL(req.url, 'http://local')).then(handled => {
      if (!handled) { res.writeHead(404); res.end(); }
    }).catch(error => res.destroy(error));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const abort = new AbortController(); t.after(() => abort.abort());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/competitions/pods/pod_live/conversation/events`, {
    method: 'POST', headers: { authorization: 'Bearer alice', 'content-type': 'application/json' }, body: JSON.stringify({ targetAccountId: 'acct_alice' }), signal: abort.signal });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffered = '';
  const nextFrame = async () => { while (!buffered.includes('\n\n')) { const value = await reader.read(); assert.equal(value.done, false); buffered += decoder.decode(value.value, { stream: true }); }
    const end = buffered.indexOf('\n\n'), text = buffered.slice(0, end); buffered = buffered.slice(end + 2); return JSON.parse(text.replace(/^data: /, '')); };
  assert.deepEqual(await nextFrame(), { type: 'ready' }); f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id });
  assert.deepEqual(await nextFrame(), { type: 'entry', entry: entry() }); abort.abort(); await streamClosed.promise;
  const count = f.calls.entry.length; f.live.publish({ podId: 'pod_live', kind: 'message', id: entry('message', 'b').id }); await settle(); assert.equal(f.calls.entry.length, count);
});

test('confirmed block retires both Pod streams, discards in-flight and queued events, and leaves unrelated viewers alone', async () => {
  const rows = new Map();
  const store = { async update(path, change) {
    const row = change(rows.get(path) ?? null);
    rows.set(path, row);
    return row;
  } };
  const f = fixture(), gate = deferred(), original = f.service.liveEntry;
  const unsubscribe = new MeetupInvitationBlocks(store).onBlock(f.live.retirePair);
  const writer = new MeetupInvitationBlocks(store);
  const a = await f.open('discussions'), b = await f.open('conversation', { targetAccountId: 'acct_bob' }, 'pod_live', 'Bearer bob');
  const c = await f.open('discussions', { targetAccountId: 'acct_carol' });
  f.service.liveEntry = async (...args) => { await gate.promise; return original(...args); };
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id });
  await settle();
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry('message', 'b').id });
  await assert.rejects(writer.block('acct_bob', 'acct_alice', 'Alice', 7));
  assert.equal(a.res.writableEnded, false);
  await writer.block('acct_bob', 'acct_alice', 'Alice');
  gate.resolve(); await settle();
  for (const sub of [a, b]) {
    assert.deepEqual(frames(sub.res), [{ type: 'ready' }, { type: 'closed' }]);
    assert.equal(sub.res.writableEnded, true);
  }
  assert.deepEqual(frames(c.res).map(frame => frame.type), ['ready', 'entry', 'entry']);
  const again = await f.open();
  await writer.block('acct_bob', 'acct_alice', 'Alice');
  assert.equal(again.res.writableEnded, false);
  unsubscribe();
  await writer.block('acct_alice', 'acct_carol', 'Carol');
  assert.equal(c.res.writableEnded, false);
  again.res.end(); c.res.end();
});

test('block during pending Pod subscription denies only affected viewers after authorization', async () => {
  const gate = deferred(), f = fixture(), original = f.service.authorizeLive;
  f.service.authorizeLive = async (...args) => { await gate.promise; return original(...args); };
  const a = f.open(), c = f.open('feed', { targetAccountId: 'acct_carol' });
  await settle();
  f.live.retirePair('acct_alice', 'acct_bob');
  gate.resolve();
  const { res } = await a, other = await c;
  assert.equal(res.statusCode, 403);
  assert.deepEqual(frames(res), []);
  assert.doesNotMatch(res.body, /alice|bob|block/i);
  assert.deepEqual(frames(other.res), [{ type: 'ready' }]);
  other.res.end();
});

test('hidden Pod events cause neither a missed hint nor a private entry, subsequent visible traffic is delivered', async () => {
  const f = fixture(), { res } = await f.open('discussions'), original = f.service.liveEntry;
  f.service.liveEntry = async () => { throw Object.assign(new Error('PRIVATE'), { code: 'GROUP_CONTENT_UNAVAILABLE', hiddenForViewer: true }); };
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id }); await settle();
  assert.deepEqual(frames(res), [{ type: 'ready' }]);
  f.service.liveEntry = original;
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry('message', 'b').id }); await settle();
  assert.deepEqual(frames(res).map(frame => frame.type), ['ready', 'entry']);
  res.end();
});

function openPersonal(f, target = 'acct_alice', res = new Response()) {
  const req = new EventEmitter();
  const receipt = { targetAccountId: target, data: { entries: [{ podId: 'pod_live', podName: 'Private', entry: entry() }], hasMore: false } };
  f.live.watchFeed(req, res, receipt);
  return { req, res, receipt };
}

test('personal feed sends a single receipt and closes both affected views without identifying the block', async () => {
  const f = fixture(), a = openPersonal(f), b = openPersonal(f, 'acct_bob'), c = openPersonal(f, 'acct_carol');
  assert.equal(a.res.statusCode, 200);
  assert.equal(a.res.headers['content-type'], 'text/event-stream');
  assert.equal(a.res.headers['cache-control'], 'no-store');
  f.live.publish({ podId: 'pod_live', kind: 'message', id: entry().id });
  await settle();
  assert.deepEqual(f.calls.entry, []);
  f.live.retirePair('acct_bob', 'acct_alice');
  for (const sub of [a, b]) {
    assert.deepEqual(frames(sub.res), [sub.receipt, { type: 'closed' }]);
    assert.equal(sub.res.writableEnded, true);
    assert.equal(sub.req.listenerCount('aborted'), 0);
    assert.equal(sub.res.listenerCount('close'), 0);
  }
  assert.deepEqual(frames(c.res), [c.receipt]);
  assert.equal(c.res.writableEnded, false);
  c.res.end();
});

test('personal watches share connection limits with pending and active Pod streams and release their slots', async () => {
  const gate = deferred(), f = fixture({ verifySubject: () => gate.promise });
  const opening = f.open();
  const active = Array.from({ length: 63 }, () => openPersonal(f));
  assert.ok(active.every(({ res }) => res.statusCode === 200));
  const over = openPersonal(f);
  assert.equal(over.res.statusCode, 503);
  assert.deepEqual(frames(over.res), []);
  assert.doesNotMatch(over.res.body, /acct_alice|Private|Canonical/);
  gate.resolve('alice');
  const pod = await opening;
  assert.equal(pod.res.statusCode, 200);
  assert.equal((await f.open()).res.statusCode, 503);
  active.pop().req.emit('aborted');
  active.pop().res.end();
  const extra = await f.open(), feed = openPersonal(f);
  assert.equal(extra.res.statusCode, 200);
  assert.equal(feed.res.statusCode, 200);
  assert.equal(openPersonal(f).res.statusCode, 503);
  for (const sub of [...active, extra, feed, pod]) sub.res.end();
});

test('personal watches reject invalid targets and drop disconnected, failed and backpressured recipients safely', () => {
  const f = fixture();
  const invalid = openPersonal(f, 'not_an_account');
  assert.equal(invalid.res.statusCode, 503);
  assert.deepEqual(frames(invalid.res), []);
  for (const prop of ['destroyed', 'writableEnded', 'fail']) {
    const response = new Response();
    response[prop] = true;
    const { req, res } = openPersonal(f, 'acct_alice', response);
    assert.deepEqual(frames(res), []);
    assert.equal(req.listenerCount('aborted'), 0);
    assert.equal(res.listenerCount('close'), 0);
  }
  const response = new Response();
  response.block = true;
  const blocked = openPersonal(f, 'acct_alice', response);
  const disconnected = openPersonal(f);
  disconnected.req.emit('aborted');
  f.live.retirePair('acct_alice', 'acct_bob');
  assert.deepEqual(frames(disconnected.res), [disconnected.receipt]);
  assert.deepEqual(frames(blocked.res), [blocked.receipt, { type: 'closed' }]);
  assert.equal(blocked.res.listenerCount('drain'), 0);
});

test('failed personal feed headers free the watcher without writing a private frame', () => {
  const f = fixture(), response = new Response();
  response.writeHead = () => { throw new Error('headers failed'); };
  assert.throws(() => openPersonal(f, 'acct_alice', response), /headers failed/);
  assert.equal(response.listenerCount('close'), 0);
  assert.equal(response.listenerCount('error'), 0);
  f.live.retirePair('acct_alice', 'acct_bob');
  assert.deepEqual(frames(response), []);
});

test('membership loss retires only that seat and any personal feed that includes it, without another source event', async () => {
  const f = fixture(), store = {};
  const authorize = f.service.authorizeLive;
  f.service.authorizeLive = async (subject, target, input, { watchAccess } = {}) => {
    watchAccess?.(store, [target, input.podId + '/' + target]);
    return authorize(subject, target, input);
  };
  const pod = await f.open(), other = await f.open('discussions', undefined, 'pod_other');
  const req = new EventEmitter(), res = new Response();
  const receipt = { targetAccountId: 'acct_alice', data: { entries: [], hasMore: false } };
  await f.live.openFeed(req, res, async watch => {
    watch(store, ['acct_alice', 'pod_live/acct_alice', 'pod_other/acct_alice']);
    return { status: 200, data: receipt };
  });
  invalidatePendingRead(store, 'pod_live/acct_bob');
  assert.equal(res.writableEnded, false);
  invalidatePendingRead(store, 'pod_live/acct_alice');
  assert.deepEqual(frames(pod.res), [{ type: 'ready' }, { type: 'closed' }]);
  assert.deepEqual(frames(res), [receipt, { type: 'closed' }]);
  assert.equal(other.res.writableEnded, false);
  invalidatePendingRead(store, 'acct_alice');
  assert.deepEqual(frames(other.res), [{ type: 'ready' }, { type: 'closed' }]);
  assert.equal(f.calls.authorize.length, 2);
  assert.equal(f.calls.entry.length, 0);
});

test('a membership revoked during stream authorization cannot send a ready frame or private snapshot', async () => {
  const f = fixture(), store = {}, key = 'pod_live/member_alice';
  f.service.authorizeLive = async (subject, target, input, { watchAccess }) => {
    watchAccess(store, [key]);
    invalidatePendingRead(store, key);
    return { targetAccountId: target, data: { podId: input.podId } };
  };
  const pod = await f.open('discussions');
  assert.equal(pod.res.statusCode, 403);
  assert.deepEqual(frames(pod.res), []);
  const end = beginReadInvalidation(store, key);
  const res = new Response();
  try {
    await f.live.openFeed(new EventEmitter(), res, async watch => {
      watch(store, [key]);
      return { status: 200, data: { targetAccountId: 'acct_alice', data: { entries: ['PRIVATE'] } } };
    });
  } finally { end(); }
  assert.equal(res.statusCode, 403);
  assert.deepEqual(frames(res), []);
  assert.doesNotMatch(res.body, /PRIVATE|acct_alice|member_alice/);
});

test('idle seat check and event delivery share the original grant until stream closure', async () => {
  const seat = 'b'.repeat(64);
  for (const surface of ['conversation', 'feed', 'discussions']) {
    let check, stopped = 0, delivery;
    const f = fixture({ recheck(run) { check = run; return () => { stopped++; }; } });
    const original = f.service.authorizeLive;
    f.service.authorizeLive = async (subject, target, input, hooks) => {
      if (hooks.captureSeat) hooks.captureSeat(seat);
      else assert.deepEqual(hooks, { readOnly: true, expectedSeat: seat });
      return original(subject, target, input);
    };
    f.service.liveEntry = async (subject, target, input, hooks) => {
      delivery = hooks;
      throw Object.assign(new Error('Membership changed'), { code: 'COMPETITION_ACCESS' });
    };
    const { req, res } = await f.open(surface);
    req.headers.authorization = 'Bearer changed';
    assert.equal(await check(), true);
    assert.deepEqual(f.calls.verify, ['Bearer alice', 'Bearer alice']);
    const row = entry(surface === 'feed' ? 'post' : 'message');
    f.live.publish({ podId: 'pod_live', kind: row.kind, id: row.id });
    await settle();
    assert.deepEqual(delivery, { readOnly: true, expectedSeat: seat });
    assert.deepEqual(frames(res), [{ type: 'ready' }, { type: 'closed' }]);
    assert.equal(stopped, 1);
    assert.equal(await check(), false);
    assert.equal(f.calls.authorize.length, 2);
  }
});

test('idle seat monitor cannot start without service membership proof', async () => {
  const f = fixture({ recheck() { assert.fail('Missing proof'); } });
  const { res } = await f.open();
  assert.equal(res.statusCode, 503);
  assert.deepEqual(frames(res), []);
});

test('invitation watch skips unrelated rows and emits only ready and closed on a meetup change', async () => {
  let poll, revision = 1;
  const f = fixture({ liveAudience: { enabled: true, restore() {}, open: () => ({ close() {}, current: async () => true }) },
    recheck(check) { poll = check; return () => {}; } });
  const original = f.service.authorizeLive, read = f.service.liveEntry;
  f.service.authorizeLive = async (subject, target, input, controls) => {
    controls.captureSeat('a'.repeat(64));
    return original(subject, target, input);
  };
  f.service.liveEntry = async (subject, target, input, controls) => {
    assert.deepEqual(controls, { readOnly: true, expectedSeat: 'a'.repeat(64) });
    const result = await read(subject, target, input);
    result.data.entry.revision = revision;
    return result;
  };
  const watchPlan = { id: entry('meetup').id, revision: 1 };
  const open = async (patch = {}, surface = 'conversation') => {
    const req = f.request(surface, { targetAccountId: 'acct_alice', audience: ['receipt'], watchPlan, ...patch });
    req.headers['x-pod-audience'] = '1';
    const res = new Response();
    await f.live.route(req, res, new URL(req.url, 'http://local'));
    return res;
  };
  for (const invalid of [null, { ...watchPlan, revision: 0 }, { ...watchPlan, id: entry().id }, { ...watchPlan, body: 'private' }]) {
    assert.equal((await open({ watchPlan: invalid })).statusCode, 400);
  }
  assert.equal((await open({}, 'discussions')).statusCode, 400);
  assert.equal((await open({ audience: [] })).statusCode, 400);
  assert.equal(f.calls.entry.length, 0);
  const res = await open();
  assert.deepEqual(frames(res), [{ type: 'ready' }]);
  const publish = ({ kind, id }) => f.live.publish({ podId: 'pod_live', kind, id });
  publish(entry('meetup', 'b'));
  publish(entry());
  await settle();
  assert.equal(f.calls.entry.length, 1);
  publish(entry('meetup'));
  await settle();
  assert.equal(f.calls.entry.length, 2);
  assert.equal(await poll(), true);
  revision++;
  assert.equal(await poll(), false);
  publish(entry('meetup'));
  await settle();
  assert.deepEqual(frames(res), [{ type: 'ready' }, { type: 'closed' }]);
  assert.equal((await open()).statusCode, 403);
});
