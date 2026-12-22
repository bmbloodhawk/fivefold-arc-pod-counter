import assert from 'node:assert/strict';
import test from 'node:test';
import { mountIntroductionReport } from './public-introduction-report-view.mjs';
import { createIntroductionReportRequest, createComePlayReportRequest, createNearbyPlayerReportRequest,
  createNearbyPodReportRequest } from './public-introduction-report-request.mjs';

const digest = 'a'.repeat(64);
const listing = { areaId: 'fixture-salem', listingId: 'nl_peer' };
for (const [prefix, create, source] of [
  ['INTRODUCTION_REPORT', createIntroductionReportRequest, { introductionId: 'introduction_' + digest }],
  ['COME_PLAY_REPORT', createComePlayReportRequest, { comePlayId: 'come_play_' + digest }],
  ['NEARBY_PLAYER_REPORT', createNearbyPlayerReportRequest, listing],
  ['NEARBY_POD_REPORT', createNearbyPodReportRequest, listing],
]) test(prefix + ' distinguishes a full report list from changed content and lost replies', async () => {
  const lease = { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const payload = { ...source, publicationRevision: 1, reason: 'spam', requestId: 'report_fixture' };
  let result = 'LIMIT';
  const attempts = [];
  const handle = create({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture',
    async fetchImpl(path, init) {
      if (path.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      attempts.push(init.body);
      if (!result) throw new Error('Lost response');
      return Response.json({ error: { code: prefix + '_' + result, message: 'Private details' } }, { status: 409 });
    },
  }).open();
  try {
    await assert.rejects(handle.submit(payload), { code: prefix + '_LIMIT', status: 409,
      message: 'Report limit reached. This report was not submitted.' });
    assert.equal(handle.hasUncertain(), false);
    result = 'CONFLICT';
    await assert.rejects(handle.submit(payload), { code: prefix + '_CONFLICT', status: 409 });
    result = null;
    await assert.rejects(handle.submit(payload), { code: prefix + '_UNKNOWN' });
    result = 'LIMIT';
    await assert.rejects(handle.retry(), { code: prefix + '_UNKNOWN' });
    assert.equal(handle.hasUncertain(), true);
    assert.equal(attempts[3], attempts[2]);
  } finally { handle.close(); }
});
const reportId = 'nearby_pod_report_' + digest;
const source = { ...listing, publicationRevision: 1, postRef: 'b'.repeat(64) };
const report = { reportId, listingId: source.listingId, publicationRevision: 1, reason: 'spam',
  submittedAt: 123, state: 'open', canHide: true, postRef: source.postRef };
const context = { publicationRevision: 1, card: { displayName: 'Public Pod', introduction: 'Listing introduction' },
  post: { text: 'This exact post', createdAt: 120, postRef: source.postRef } };

function reportFixture(create = createNearbyPodReportRequest) {
  const account = { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const streams = [], calls = [], replies = { detail: { report }, context, submit: { report: { reportId } }, decide: { report: { reportId, state: 'hidden' } } };
  const handle = create({
    getAccountAccess: () => account, isAccountAccessCurrent: value => value === account, getAccountToken: async () => 'fixture',
    async fetchImpl(path, init) {
      const operation = path.split('/').at(-1);
      if (operation === 'capability') return Response.json({ enabled: true, syntheticOnly: false });
      calls.push({ operation, body: JSON.parse(init.body) });
      if (!replies[operation]) return Response.json({ error: { code: 'NEARBY_POD_REPORT_UNAVAILABLE', message: 'Private error' } }, { status: 404 });
      const value = { targetAccountId: account.targetAccountId, data: replies[operation] };
      if (init.headers.accept === 'text/event-stream' && !replies.ignoreStream) {
        assert.equal(operation, 'context');
        const stream = new ReadableStream({ start(controller) {
          streams.push({ controller, signal: init.signal });
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(value) + '\n\n'));
          if (replies.immediateClose) controller.close();
        } });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json(value);
    },
  }).open();
  return { handle, calls, replies, streams };
}

test('only Nearby Pod reports accept an exact opaque post reference and whole-listing decision', async () => {
  const { handle, calls, replies } = reportFixture();
  const body = { ...source, requestId: 'submit_001', reason: 'spam' };
  const decision = { reportId, requestId: 'decision_001', action: 'hide-listing' };
  for (const postRef of [null, '', digest.toUpperCase(), digest.slice(1), digest + 'a', 12]) {
    assert.throws(() => handle.submit({ ...body, postRef }), { code: 'NEARBY_POD_REPORT_INPUT' });
  }
  assert.throws(() => handle.submit({ ...body, text: 'private' }), { code: 'NEARBY_POD_REPORT_INPUT' });
  const player = reportFixture(createNearbyPlayerReportRequest).handle;
  assert.throws(() => player.submit(body), { code: 'NEARBY_PLAYER_REPORT_INPUT' });
  assert.throws(() => player.decide({ ...decision, reportId: 'nearby_player_report_' + digest }), { code: 'NEARBY_PLAYER_REPORT_INPUT' });
  assert.deepEqual(calls, []);
  await handle.submit(body);
  assert.deepEqual(calls[0], { operation: 'submit', body });
  assert.deepEqual(await handle.detail(reportId), { report });
  assert.deepEqual(await handle.context(reportId), context);
  for (const extra of [{ accountId: 'private' }, { text: 'x'.repeat(501) }, { postRef: null }, { createdAt: -1 }]) {
    replies.context = { ...context, post: { ...context.post, ...extra } };
    await assert.rejects(handle.context(reportId), { code: 'NEARBY_POD_REPORT_UNAVAILABLE' });
  }
  replies.detail = { report: { ...report, postRef: 'malformed' } };
  await assert.rejects(handle.detail(reportId), { code: 'NEARBY_POD_REPORT_UNAVAILABLE' });
  handle.close(); player.close();
});

function reportRoot() {
  const doc = { defaultView: { crypto: { randomUUID: () => 'fixture_request' }, location: { origin: 'https://example.invalid', pathname: '/' } },
    createElement(tag) {
      const events = {};
      return { tag, ownerDocument: doc, children: [], textContent: '', get childElementCount() { return this.children.length; },
        focus() {}, remove() {}, setAttribute() {}, append(...nodes) { this.children.push(...nodes); }, replaceChildren() { this.children = []; },
        addEventListener(name, fn) { events[name] = fn; }, fire(name) { events[name]({ preventDefault() {} }); },
        tree() { return [this, ...this.children.flatMap(child => child.tree())]; },
        querySelector(name) { return this.tree().find(el => el.tag === name); },
        button(text) { return this.tree().find(el => el.tag === 'button' && el.textContent === text); },
        text() { return this.tree().map(el => el.textContent).join(' '); },
      };
    } };
  return doc.createElement('main');
}
const settled = () => new Promise(resolve => setImmediate(resolve));

test('post report form explains reviewer access and sends a reference without content or member details', async () => {
  const root = reportRoot(), { handle, calls } = reportFixture();
  const postText = '<img src=test>' + 'x'.repeat(400);
  const mounted = mountIntroductionReport({ root, handle, nearbyPod: true, source, postText });
  await mounted.ready;
  assert.match(root.text(), /Report public Pod post/);
  assert.match(root.text(), /Designated reviewers/);
  assert.match(root.text(), /Pod admins don’t automatically see/);
  assert.match(root.text(), /Private Pod discussions/);
  assert.equal(root.querySelector('blockquote').textContent, postText);
  assert.equal(root.querySelector('blockquote').className, 'pod-group-text');
  root.querySelector('input').fire('change');
  root.querySelector('form').fire('submit');
  await settled();
  assert.deepEqual(calls, [{ operation: 'submit', body: { ...source, reason: 'spam', requestId: 'fixture_request' } }]);
  assert.match(root.text(), /Report submitted/);
  assert.equal(root.querySelector('blockquote'), undefined);
  handle.close();
});

test('post review requires the exact available post and explicit confirmation to hide the whole listing', async () => {
  const root = reportRoot(), { handle, calls, streams } = reportFixture();
  const mounted = mountIntroductionReport({ root, handle, nearbyPod: true, reference: { reportId } });
  await mounted.ready;
  assert.match(root.text(), /This exact post/);
  assert.doesNotMatch(root.text(), /Listing introduction/);
  root.button('Hide entire listing').fire('click');
  assert.match(root.text(), /all its public posts/);
  assert.equal(calls.length, 2);
  root.button('Confirm hide entire listing').fire('click');
  assert.equal(streams[0].signal.aborted, true);
  assert.doesNotMatch(root.text(), /This exact post/);
  await settled();
  assert.deepEqual(calls.at(-1), { operation: 'decide', body: { reportId, action: 'hide-listing', requestId: 'fixture_request' } });
  assert.doesNotMatch(root.text(), /This exact post/);
  handle.close();
});

test('post review clears stale text and cannot substitute a listing or a different post', async () => {
  const root = reportRoot(), { handle, replies } = reportFixture();
  await mountIntroductionReport({ root, handle, nearbyPod: true, reference: { reportId } }).ready;
  for (const value of [null, { ...context, publicationRevision: 2 }, { ...context, post: { ...context.post, postRef: digest } },
    { card: context.card, publicationRevision: 1 }]) {
    replies.context = value;
    root.button('Refresh report').fire('click');
    assert.doesNotMatch(root.text(), /This exact post/);
    await settled();
    assert.match(root.text(), /reported post is unavailable/);
    assert.doesNotMatch(root.text(), /This exact post|Listing introduction|Private error|Hide entire listing/);
  }
  handle.close();
});

test('reviewer retirement clears a quoted post and a pending listing confirmation without accepting a stale click', async () => {
  const root = reportRoot(), { handle, streams, calls } = reportFixture();
  const view = mountIntroductionReport({ root, handle, nearbyPod: true, reference: { reportId } });
  await view.ready;
  root.button('Hide entire listing').fire('click');
  const stale = root.button('Confirm hide entire listing');
  streams[0].controller.close();
  await settled();
  assert.doesNotMatch(root.text(), /This exact post|Confirm hide|Hide entire/);
  assert.match(root.text(), /reported post is unavailable/);
  stale.fire('click');
  await settled();
  assert.equal(calls.some(call => call.operation === 'decide'), false);
  root.button('Refresh report').fire('click');
  await settled();
  assert.match(root.text(), /This exact post/);
  root.button('Refresh report').fire('click');
  await settled();
  assert.equal(streams[1].signal.aborted, true);
  streams[1].controller.close();
  await settled();
  assert.match(root.text(), /This exact post/);
  view.close();
  assert.equal(streams[2].signal.aborted, true);
});

for (const mode of ['ignoreStream', 'immediateClose']) test('reviewers suppress a post on ' + mode, async () => {
  const root = reportRoot(), { handle, replies } = reportFixture();
  replies[mode] = true;
  const view = mountIntroductionReport({ root, handle, nearbyPod: true, reference: { reportId } });
  await view.ready;
  await settled();
  assert.match(root.text(), /reported post is unavailable/);
  assert.doesNotMatch(root.text(), /This exact post|Hide entire/);
  view.close();
});

test('ordinary Nearby listing reviews keep JSON and their original hide action', async () => {
  const root = reportRoot(), { handle, replies, streams, calls } = reportFixture();
  const { postRef, ...listingReport } = report;
  replies.detail = { report: listingReport };
  replies.context = { card: context.card, publicationRevision: 1 };
  const view = mountIntroductionReport({ root, handle, nearbyPod: true, reference: { reportId } });
  await view.ready;
  assert.equal(streams.length, 0);
  assert.match(root.text(), /Listing introduction/);
  assert.equal(root.button('Hide post'), undefined);
  assert.match(root.text(), /Serious or repeated violations/);
  root.querySelector('details').button('Hide entire listing').fire('click');
  assert.match(root.text(), /all its public posts/);
  root.button('Confirm hide entire listing').fire('click');
  await settled();
  assert.equal(calls.at(-1).body.action, 'hide');
  view.close();
});

async function postReview(detail = { ...report, canHidePost: true }) {
  const root = reportRoot(), f = reportFixture();
  f.replies.detail = { report: detail };
  const view = mountIntroductionReport({ root, handle: f.handle, nearbyPod: true, reference: { reportId } });
  await view.ready;
  return { ...f, root, view };
}

test('post-only moderation confirms the scope and retires the original controls across cancellation and fresh decisions', async () => {
  const { root, view, calls } = await postReview();
  const hide = root.button('Hide post'), decline = root.button('Decline report');
  assert.match(root.querySelector('article').className, /nearby-report-post/);
  assert.equal(root.button('Refresh report').className, 'text-action');
  assert.equal(hide.className, 'primary-action');
  assert.equal(decline.className, 'secondary-action');
  assert.equal(root.querySelector('details').button('Hide entire listing').className, 'secondary-action');
  assert.match(root.querySelector('summary').textContent, /Serious or repeated violations/);
  hide.fire('click');
  assert.match(root.text(), /permanently hides this post from Nearby/);
  assert.equal(root.button('Confirm hide entire listing'), undefined);
  const old = root.button('Confirm hide post');
  root.button('Cancel').fire('click');
  root.button('Hide post').fire('click');
  old.fire('click');
  decline.fire('click');
  await settled();
  assert.equal(calls.length, 2);
  root.button('Confirm hide post').fire('click');
  await settled();
  assert.deepEqual(calls.at(-1).body, { reportId, requestId: 'fixture_request', action: 'hide-post' });
  assert.match(root.text(), /Post hidden from Nearby/);
  assert.doesNotMatch(root.text(), /Listing hidden|This exact post/);
  view.close();
});

test('a post report can be declined directly or cleared during confirmation without leaving a usable hide control', async () => {
  const f = await postReview();
  f.root.button('Hide post').fire('click');
  const old = f.root.button('Confirm hide post');
  f.streams[0].controller.close();
  await settled();
  assert.doesNotMatch(f.root.text(), /Hide post|Confirm hide|This exact post|entire listing/);
  old.fire('click');
  f.replies.decide = { report: { reportId, state: 'declined' } };
  f.root.button('Decline report').fire('click');
  await settled();
  assert.deepEqual(f.calls.filter(c => c.operation === 'decide').map(c => c.body.action), ['decline']);
  assert.match(f.root.text(), /Report declined/);
  f.view.close();
});

test('post-only hide recovery preserves the target across a missing acknowledgement and retry', async () => {
  const { canHide, ...base } = report;
  const f = await postReview({ ...base, hideTarget: 'post', canFinishHide: true });
  f.replies.decide = {};
  f.root.button('Finish hiding post').fire('click');
  await settled();
  assert.ok(f.root.button('Retry same action'));
  f.replies.decide = { report: { reportId, state: 'hidden' } };
  f.root.button('Retry same action').fire('click');
  await settled();
  assert.deepEqual(f.calls[1].body, { reportId, action: 'finish-hide' });
  assert.deepEqual(f.calls[1].body, f.calls[2].body);
  assert.match(f.root.text(), /Post hidden from Nearby/);
  assert.equal(f.streams.length, 0);
  f.view.close();
  const done = await postReview({ ...base, hideTarget: 'post', state: 'hidden' });
  assert.match(done.root.text(), /Post hidden from Nearby/);
  assert.equal(done.root.button('Hide post'), undefined);
  done.view.close();
});

test('a post hide error prompts a refresh without keeping the old text or widening the action', async () => {
  const f = await postReview();
  f.replies.decide = null;
  f.root.button('Hide post').fire('click');
  f.root.button('Confirm hide post').fire('click');
  await settled();
  assert.match(f.root.text(), /Refresh the report/);
  assert.doesNotMatch(f.root.text(), /Private error|This exact post|Hide entire listing/);
  assert.ok(f.root.button('Refresh report'));
  f.view.close();
});

test('post moderation flags cannot authorize unexpected sources or conflicting states', async () => {
  const { handle, replies } = reportFixture();
  const { canHide, ...base } = report;
  const { postRef, ...listingReport } = report;
  for (const point of [{ ...base, canHidePost: true }, { ...report, canHidePost: false }, { ...listingReport, canHidePost: true },
    { ...report, hideTarget: 'post' }, { ...base, hideTarget: 'listing', state: 'hidden' }, { ...base, hideTarget: 'post', state: 'declined' }]) {
    replies.detail = { report: point };
    await assert.rejects(handle.detail(reportId), { code: 'NEARBY_POD_REPORT_UNAVAILABLE' });
  }
  handle.close();
});

test('an outdated pending post hide permits decline only and cannot show a replacement post', async () => {
  const { canHide, ...base } = report;
  const f = await postReview({ ...base, hideTarget: 'post' });
  assert.equal(f.streams.length, 0);
  assert.match(f.root.text(), /changed before it could be hidden/);
  assert.doesNotMatch(f.root.text(), /This exact post|Hide post|Hide entire listing|Finish hiding/);
  f.replies.decide = { report: { reportId, state: 'declined' } };
  f.root.button('Decline report').fire('click');
  await settled();
  assert.match(f.root.text(), /Report declined/);
  f.view.close();
});
