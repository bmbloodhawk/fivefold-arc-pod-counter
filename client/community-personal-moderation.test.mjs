import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommunityPersonalModerationRequest, mountPersonalModeration } from './community-personal-moderation.mjs';

const ref = 'a'.repeat(64), postId = 'personal_post_' + ref, replyId = 'b'.repeat(64);
const post = { authorRef: ref, postId, text: 'Original post', createdAt: 7, mine: false, audience: 'public' };
const reply = { replyId, text: '<img>reported reply', createdAt: 10, mine: false };
const summary = { reportId: 'personal_report_' + ref, reason: 'spam', submittedAt: 100, pendingHide: false };
const review = { ...summary, kind: 'reply', item: { text: reply.text, createdAt: 10 }, canHide: true, canDecline: true };
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  const doc = { defaultView: { crypto: { randomUUID: () => 'request_test' } }, createElement(tag) {
    const events = {};
    return { tag, ownerDocument: doc, children: [], textContent: '',
      append(...children) { children.forEach(child => { child.parent = this; this.children.push(child); }); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      addEventListener(name, callback) { events[name] = callback; },
      fire(name = 'click') { events[name](); },
      focus() { doc.focus = this; }, setAttribute(name, value) { this[name] = value; },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      contains(el) { return this.tree().includes(el); },
      text() { return this.tree().map(el => el.textContent).join(' '); },
      get(name) { return this.tree().find(el => el.tag === name); },
      button(text) { return this.tree().find(el => el.tag === 'button' && el.textContent === text); },
    };
  } };
  const root = doc.createElement('div'), calls = [], streams = [];
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const results = { report: { saved: true }, reviewer: { reviewer: true }, queue: { items: [summary], more: false },
    review, decide: { state: 'hidden' } };
  const state = { back: 0, unavailable: 0 };
  const handle = createCommunityPersonalModerationRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'token',
    async fetchImpl(path, init) {
      const operation = path.split('/').at(-1);
      assert.equal(path, '/api/community/social/' + operation);
      assert.equal(init.headers['x-account-target'], lease.targetAccountId);
      if (operation === 'capability') return Response.json({ enabled: true, syntheticOnly: true });
      calls.push({ operation, body: JSON.parse(init.body), signal: init.signal });
      if (state.fail === operation) throw new Error('Lost acknowledgement');
      const result = { targetAccountId: lease.targetAccountId, data: results[operation] };
      if (operation === 'review' && !state.json) {
        assert.equal(init.headers.accept, 'text/event-stream');
        return new Response(new ReadableStream({ start(controller) {
          streams.push(controller);
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(result) + '\n\n'));
        } }), { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json(result);
    },
  }).open();
  async function open(options = {}) {
    const mounted = mountPersonalModeration({ root, handle, onBack: () => state.back++, onUnavailable: () => state.unavailable++, ...options });
    t.after(mounted.close);
    await mounted.ready;
    return mounted;
  }
  function reason() { const field = root.get('select'); field.value = 'spam'; field.fire('change'); }
  const detail = async () => { root.get('button').fire(); await settle(); };
  return { open, reason, detail, calls, streams, lease, root, state, results, handle };
}

for (const target of [{ post }, { post: { ...post, mine: true }, reply }]) {
  test('report sends only identifiers for public ' + (target.reply ? 'reply' : 'post') + ' after explicit reason', async t => {
    const { open, root, calls, state, reason } = fixture(t);
    const mounted = await open(target);
    assert.equal(root.get('blockquote').textContent, (target.reply ?? post).text);
    assert.equal(root.get('img'), undefined);
    root.button('Send report').fire();
    assert.equal(calls.length, 0);
    reason();
    const stale = root.button('Send report');
    stale.fire(); stale.fire(); await settle();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, { postId, authorRef: ref, ...(target.reply ? { replyId } : {}), reason: 'spam', requestId: 'request_test' });
    assert.match(root.text(), /sent privately/);
    assert.equal(state.back, 0);
    root.button('Done').fire();
    mounted.close();
    assert.equal(state.back, 1);
    assert.equal(root.text(), '');
  });
}

test('private items, own content and unauthorized review never open or send', async t => {
  for (const request of [{ post: { ...post, audience: 'friends' }, reply }, { post: { ...post, audience: 'only-me' } },
    { post: { ...post, mine: true } }, { post, reply: { ...reply, mine: true } }, {}]) {
    const f = fixture(t);
    f.results.reviewer = { reviewer: false };
    await f.open(request);
    assert.equal(f.state.unavailable, 1);
    assert.equal(f.root.text(), '');
    assert.deepEqual(f.calls.map(call => call.operation), request.post ? [] : ['reviewer']);
  }
});

test('unknown report retries only the frozen request, then closes without looping', async t => {
  const f = fixture(t), view = await f.open({ post });
  f.state.fail = 'report';
  f.reason(); f.root.button('Send report').fire(); await settle();
  assert.equal(view.canClose(), false);
  f.state.fail = null;
  f.root.button('Retry same action').fire(); await settle();
  assert.deepEqual(f.calls[0].body, f.calls[1].body);
  assert.equal(view.canClose(), true);
  view.close(); view.close();
  assert.equal(f.state.back, 0);
});

test('review retirement clears quote and confirmation, and stale actions never dispatch', async t => {
  const f = fixture(t);
  await f.open(); await f.detail();
  const read = f.calls.at(-1);
  assert.equal(read.operation, 'review');
  assert.doesNotMatch(f.root.text(), /Checking reported item/);
  f.root.button('Hide reply').fire();
  assert.match(f.root.text(), /reported reply.*replies beneath/);
  const stale = f.root.button('Confirm hide reply');
  f.streams[0].close(); await settle();
  assert.equal(read.signal.aborted, true);
  assert.doesNotMatch(f.root.text(), /reported reply/);
  stale.fire();
  assert.equal(f.calls.at(-1).operation, 'review');
});

for (const kind of ['post', 'reply']) test('review confirms exact ' + kind + ' and closes its stream before hiding', async t => {
  const f = fixture(t);
  f.results.review = { ...review, kind };
  const view = await f.open(); await f.detail();
  const read = f.calls.at(-1);
  f.root.button('Hide ' + kind).fire();
  view.back();
  assert.equal(f.root.button('Confirm hide ' + kind), undefined);
  assert.equal(read.signal.aborted, false);
  f.root.button('Hide ' + kind).fire();
  f.root.button('Confirm hide ' + kind).fire();
  assert.equal(read.signal.aborted, true);
  assert.doesNotMatch(f.root.text(), /reported reply/);
  await settle();
  assert.deepEqual(f.calls.find(call => call.operation === 'decide').body,
    { reportId: summary.reportId, action: 'hide', requestId: 'request_test' });
  assert.match(f.root.text(), /Item hidden/);
});

test('expired source allows decline only, committed hide permits only completion', async t => {
  for (const committed of [true, false]) {
    const f = fixture(t);
    f.results.review = { ...review, pendingHide: true, item: null, canHide: committed, canDecline: !committed };
    f.results.decide = { state: committed ? 'hidden' : 'declined' };
    await f.open(); await f.detail();
    assert.equal(f.root.button('Hide reply'), undefined);
    assert.equal(f.root.button(committed ? 'Decline report' : 'Finish hide'), undefined);
    f.root.button(committed ? 'Finish hide' : 'Decline report').fire();
    f.root.button(committed ? 'Confirm finish hide' : 'Confirm decline').fire();
    await settle();
    assert.equal(f.calls.find(call => call.operation === 'decide').body.action, committed ? 'hide' : 'decline');
  }
});

test('review rejects mismatched, overbroad, disconnected or unstreamed contexts and stale sessions', async t => {
  for (const bad of [{ reportId: 'personal_report_' + replyId }, { reporterId: 'private' },
    { item: { ...review.item, author: 'private' } }, { item: null }, { reason: 'other' }, 'json']) {
    const f = fixture(t);
    if (bad === 'json') f.state.json = true;
    else f.results.review = { ...review, ...bad };
    await f.open(); await f.detail();
    assert.equal(f.root.get('blockquote'), undefined);
    assert.equal(f.root.button('Hide reply'), undefined);
    assert.equal(f.calls.at(-1).signal.aborted, true);
  }
  const f = fixture(t);
  await f.open(); await f.detail();
  f.root.button('Hide reply').fire(); f.lease.profileEpoch++;
  f.root.button('Confirm hide reply').fire();
  assert.equal(f.calls.at(-1).operation, 'review');
  assert.equal(f.root.text(), '');
  assert.equal(f.state.unavailable, 1);
});

test('review queue handles empty filtered pages and refuses unexpected identity fields', async t => {
  const f = fixture(t);
  f.results.queue = { items: [], more: true };
  await f.open();
  assert.match(f.root.text(), /No open reports on this page/);
  f.results.queue = { items: [{ ...summary, reporterId: 'private' }], more: false };
  f.root.button('Next reports').fire();
  await settle();
  assert.deepEqual(f.calls.at(-1).body, { offset: 6 });
  assert.match(f.root.text(), /Could not check reports/);
  assert.doesNotMatch(f.root.text(), /private/);
});

test('back during a slow review prevents late context or actions from appearing', async t => {
  const f = fixture(t), gate = Promise.withResolvers();
  f.handle.review = () => gate.promise;
  const view = await f.open();
  await f.detail();
  view.back();
  gate.resolve(review);
  await settle();
  assert.equal(f.root.get('blockquote'), undefined);
  assert.ok(f.root.button('Refresh reports'));
});
