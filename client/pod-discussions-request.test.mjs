import assert from 'node:assert/strict';
import test from 'node:test';
import { createPodDiscussionsRequest } from './pod-group-request.mjs';

const ids = { message: 'message_' + 'a'.repeat(64), post: 'post_' + 'b'.repeat(64), meetup: 'plan_' + 'c'.repeat(64), comment: 'comment_' + 'd'.repeat(64) };
const entry = (kind, parentId) => ({ id: ids[kind], kind, ...(parentId ? { parentId } : {}), isMine: true, createdAt: 1000,
  updatedAt: 1000, revision: 1, content: kind === 'meetup' ? { title: 'Meetup', startsAt: 10000, timeZone: 'UTC', place: { kind: 'remote', label: 'Service' }, status: 'scheduled' } : { text: 'Text' },
  author: { label: 'Alice' }, actions: { edit: true, cancel: kind === 'meetup', remove: true } });
function fixture() {
  const lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const sent = []; let current = true, override;
  const factory = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => current && value === lease,
    getAccountToken: async () => 'fixture-token', fetchImpl: async (path, init) => {
      sent.push({ path, ...init }); if (override) return override(path, init);
      const body = JSON.parse(init.body), parentId = /\/posts\/([^/]+)\/comments/.exec(path)?.[1];
      const data = { podId: 'pod_discussions' };
      if (path.endsWith('/open') || path.endsWith('/history')) Object.assign(data, { entries: parentId ? [entry('comment', parentId)] : [entry('message'), entry('post')], nextCursor: null,
        ...(parentId ? { parentId, parentRemoved: false } : {}) });
      else {
        const kind = parentId ? 'comment' : path.includes('/feed/') ? 'post' : body.kind ?? (path.includes(ids.meetup) ? 'meetup' : 'message');
        const row = entry(kind, parentId); row.content = body.content ?? row.content; row.revision = body.expectedRevision ? body.expectedRevision + 1 : 1;
        Object.assign(data, { entry: row, ...(parentId ? { parentId } : {}) });
      }
      return Response.json({ targetAccountId: 'acct_viewer', data }, { status: path.endsWith('/open') || path.endsWith('/history') || init.method === 'PATCH' ? 200 : 201 });
    } });
  return { factory, sent, setCurrent: value => { current = value; }, setFetch: value => { override = value; } };
}

test('Pod handoff requests keep exact private scope and retry the frozen explicit send', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const requestCode = 'pc1.' + 'a'.repeat(64) + '.' + 'b'.repeat(32), approvalCode = 'pa1.pod_receiver.' + 'c'.repeat(64);
  const plan = { planId: ids.meetup, planRevision: 1 }, revision = 'd'.repeat(64), challenge = 'challenge_' + 'e'.repeat(64);
  const respond = (data, status = 200) => Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', ...data } }, { status });
  let lose = true;
  f.setFetch(async (path, init) => {
    const body = JSON.parse(init.body); assert.equal(body.targetAccountId, 'acct_viewer');
    assert.ok(path.startsWith('/api/competitions/pods/pod_discussions/conversation/player-to-pod-challenges/'));
    if (path.endsWith('/request')) return respond({ ...plan, requestCode });
    if (path.endsWith('/review-request')) return respond({ plan: { id: ids.meetup, revision: 1, content: { title: 'Shared title', startsAt: 10000, timeZone: 'UTC', status: 'scheduled' } }, enabled: false, revision });
    if (path.endsWith('/approve-request')) return respond({ enabled: true, revision, approvalCode: approvalCode.replace('pod_receiver', 'pod_discussions') });
    if (path.endsWith('/review-approval')) return respond({ ...plan, destination: { id: 'pod_receiver', name: 'Receiving Pod' } });
    if (path.endsWith('/send-approved')) { if (lose) { lose = false; throw new Error('lost after commit'); } return respond({ id: challenge, ...plan }, 201); }
    if (path.endsWith('/open')) return respond({ id: challenge, role: 'sender', plan: { id: ids.meetup, revision: 1, content: { title: 'Shared title', startsAt: 10000, timeZone: 'UTC', status: 'scheduled' } }, replies: [] });
    throw new Error('Unexpected test route');
  });
  assert.equal((await h.playerToPod.request(plan)).data.requestCode, requestCode);
  assert.equal((await h.playerToPod.reviewRequest(requestCode)).data.enabled, false);
  assert.equal((await h.playerToPod.approve(requestCode, revision)).data.enabled, true);
  assert.equal((await h.playerToPod.reviewApproval({ ...plan, approvalCode })).data.destination.name, 'Receiving Pod');
  const input = { ...plan, approvalCode, requestId: 'private_explicit_send' };
  await assert.rejects(h.playerToPod.send(input), { code: 'POD_GROUP_UNKNOWN' });
  input.approvalCode = 'pa1.pod_changed.' + 'f'.repeat(64); input.planRevision++;
  const saved = await h.playerToPod.retry(); assert.equal(saved.data.id, challenge);
  assert.equal(f.sent.at(-1).body, f.sent.at(-2).body);
  await h.playerToPod.open(challenge, 'pod_discussions');
  assert.deepEqual(JSON.parse(f.sent.at(-1).body), { targetAccountId: 'acct_viewer', sourcePodId: 'pod_discussions' });
  h.close(); await assert.rejects(h.playerToPod.reviewRequest(requestCode), { code: 'POD_GROUP_STALE' });
});

test('Pod handoff rejects private logistics and held results from retired accounts', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const code = 'pc1.' + 'a'.repeat(64) + '.' + 'b'.repeat(32);
  const data = { podId: 'pod_discussions', plan: { id: ids.meetup, revision: 1, content: { title: 'Shared title', startsAt: 10000, timeZone: 'UTC', status: 'scheduled', place: { kind: 'private-area', label: 'Private place' } } }, enabled: false, revision: 'd'.repeat(64) };
  f.setFetch(async () => Response.json({ targetAccountId: 'acct_viewer', data }));
  await assert.rejects(h.playerToPod.reviewRequest(code), { code: 'POD_GROUP_UNAVAILABLE' });
  let release;
  const gate = new Promise(done => { release = done; });
  f.setFetch(async () => { await gate; const safe = structuredClone(data); delete safe.plan.content.place; return Response.json({ targetAccountId: 'acct_viewer', data: safe }); });
  const held = h.playerToPod.reviewRequest(code); f.setCurrent(false); release();
  await assert.rejects(held, { code: 'POD_GROUP_STALE' });
});
test('one Discussions lease combines strict mixed reads and existing root/reply write routes', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions', { limit: 2 });
  assert.deepEqual((await h.opened).data.entries.map(row => row.kind), ['message', 'post']);
  await h.history({ limit: 2, direction: 'desc' });
  await h.create({ kind: 'post', createRequestId: 'new_post_0001', content: { text: 'Text' } });
  await h.create({ kind: 'meetup', createRequestId: 'new_meetup_0001', content: entry('meetup').content });
  for (const parentId of [ids.message, ids.meetup, ids.post]) {
    await h.comments(parentId); await h.createComment(parentId, { createRequestId: 'reply_' + parentId.slice(0, 8), content: { text: 'Text' } });
  }
  assert.ok(f.sent[0].path.endsWith('/discussions/open')); assert.ok(f.sent[1].path.endsWith('/discussions/history'));
  assert.ok(f.sent[2].path.endsWith('/feed/posts')); assert.ok(f.sent[3].path.endsWith('/conversation/entries'));
  assert.equal(JSON.parse(f.sent[2].body).kind, undefined);
  h.close(); await assert.rejects(h.comments(ids.message), { code: 'POD_GROUP_STALE' });
});
test('Discussions accepts only anonymous literal-kind root markers and forward physical cursor continuations', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const cursor = key => 'pd1.' + Buffer.from(JSON.stringify({ podId: 'pod_discussions', direction: 'desc', key })).toString('base64url');
  const previous = cursor('i_0000000000002000_' + ids.message);
  f.setFetch(async () => Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', entries: [{ id: ids.meetup, kind: 'meetup', removed: true }], nextCursor: null } }));
  assert.deepEqual((await h.history()).data.entries, [{ id: ids.meetup, kind: 'meetup', removed: true }]);
  f.setFetch(async () => Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', entries: [], nextCursor: previous } }));
  await assert.rejects(h.history({ cursor: previous }), { code: 'POD_GROUP_UNAVAILABLE' });
  f.setCurrent(false); await assert.rejects(h.history(), { code: 'POD_GROUP_STALE' });
});

test('report retries keep the exact reply, reason and request ID under the existing Discussions lease', async () => {
  const f = fixture(), handle = f.factory.open('pod_discussions');
  await handle.opened;
  const input = { reason: 'privacy', requestId: 'report_request_1', observedRevision: 1, parentId: ids.message };
  let reportCalls = 0;
  f.setFetch(async path => {
    assert.ok(path.endsWith('/discussions/reports'));
    if (++reportCalls === 1) throw new Error('Lost response after commit');
    return Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions',
      report: { id: 'report_' + 'f'.repeat(64), state: 'open' } } });
  });
  await assert.rejects(handle.report(ids.comment, input), { code: 'POD_GROUP_UNKNOWN' });
  assert.deepEqual(JSON.parse(f.sent.at(-1).body), { targetAccountId: 'acct_viewer', id: ids.comment, ...input });
  input.reason = 'spam'; input.parentId = ids.meetup;
  assert.equal((await handle.retry()).data.report.state, 'open');
  assert.equal(f.sent.at(-1).body, f.sent.at(-2).body);
  handle.close();
});

test('owned game picker and frozen story retry share the existing lease and negotiate safe story rows', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened; let sourceReads = 0, lost = false;
  const snapshot = { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied' } } };
  f.setFetch(async (path, init) => {
    assert.equal(init.headers['x-pod-story-representation'], '3'); const body = JSON.parse(init.body); assert.equal(body.targetAccountId, 'acct_viewer');
    if (path.endsWith('/game-story-sources')) { sourceReads++; return Response.json({ targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_discussions', items: [{ gameId: 'game_owned', completedAt: 1000, facts: { result: 'tied' }, position: { branch: 'native', value: 1000, key: 'owned' } }], nextCursor: null } }); }
    if (!lost) { lost = true; throw new Error('UNKNOWN_AFTER_COMMIT'); }
    return Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', entry: { ...entry('post'), content: body.content, story: snapshot } } }, { status: 201 });
  });
  const page = await h.gameStorySources(); assert.equal(page.data.items[0].gameId, 'game_owned');
  const input = { kind: 'post', createRequestId: 'game_story_request', content: { text: 'Own commentary' }, story: { gameId: 'game_owned', fields: ['result'] } };
  await assert.rejects(h.create(input), { code: 'POD_GROUP_UNKNOWN' }); input.story.fields.push('commanderName'); input.content.text = 'Changed private draft';
  const saved = await h.retry(); assert.equal(saved.data.entry.content.text, 'Own commentary'); assert.deepEqual(saved.data.entry.story, snapshot); assert.equal(sourceReads, 1);
  assert.equal(f.sent.at(-1).body, f.sent.at(-2).body); h.close();
});

test('owned game picker cannot release a held source page after account retirement', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened; let release, entered;
  const gate = new Promise(done => { release = done; }), started = new Promise(done => { entered = done; });
  f.setFetch(async () => { entered(); await gate; return Response.json({ targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_discussions', items: [], nextCursor: null } }); });
  const pending = h.gameStorySources(), denied = assert.rejects(pending, { code: 'POD_GROUP_STALE' }); await started; f.setCurrent(false); release(); await denied;
});

test('owned picker continues an empty physical v2 page through the captured request', async () => {
  const { createHash } = await import('node:crypto'), f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const cursor = 'gs2.' + Buffer.from(JSON.stringify({ accountKey: createHash('sha256').update('acct_viewer').digest('hex'),
    native: { value: 1000, key: 'owned', inclusive: false }, recovered: false })).toString('base64url');
  let calls = 0;
  f.setFetch(async (_path, init) => { const body = JSON.parse(init.body); assert.equal(body.cursor, calls++ ? cursor : null);
    return Response.json({ targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_discussions', items: [], nextCursor: calls === 1 ? cursor : null } }); });
  assert.equal((await h.gameStorySources()).data.nextCursor, cursor); assert.equal((await h.gameStorySources({ cursor })).data.nextCursor, null); assert.equal(calls, 2); h.close();
});

test('My moment client negotiates typed sources and freezes whole-card intent without a narrative source request', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened; let sourceReads = 0, lost = true;
  const card = { schemaVersion: 1, id: 'arc-complete', category: 'Arc Complete', title: 'Arc Complete', variant: 0, line: 'You finished this game at the table.', fact: 'Game finished', art: 'arc-complete' };
  f.setFetch(async (path, init) => { assert.equal(init.headers['x-pod-story-representation'], '3'); const body = JSON.parse(init.body);
    if (path.endsWith('/personal-moment-sources')) { sourceReads++; return Response.json({ targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_discussions', items: [{ gameId: 'game_owned', completedAt: 1000, moment: card, position: { branch: 'native', value: 1000, key: 'owned' } }], nextCursor: null } }); }
    if (lost) { lost = false; throw new Error('Lost ACK'); }
    return Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', entry: { ...entry('post'), content: body.content,
      story: { kind: 'personal-moment', ...(body.story.selection ? { attachment: card } : {}) } } } }, { status: 201 }); });
  assert.equal((await h.personalMomentSources()).data.items[0].moment.title, card.title);
  const input = { kind: 'post', createRequestId: 'moment_card_post', content: { text: 'Own caption' }, story: { kind: 'personal-moment', selection: { gameId: 'game_owned' } } };
  await assert.rejects(h.create(input), { code: 'POD_GROUP_UNKNOWN' }); delete input.story.selection;
  const saved = await h.retry(); assert.deepEqual(saved.data.entry.story.attachment, card); assert.equal(sourceReads, 1); assert.equal(f.sent.at(-1).body, f.sent.at(-2).body);
  assert.deepEqual((await h.create({ ...input, createRequestId: 'moment_caption_only' })).data.entry.story, { kind: 'personal-moment' }); assert.equal(sourceReads, 1); h.close();
});

test('represented Pod transport binds codes, preview identities and a separate frozen send without reinterpreting personal consent', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const plan = { planId: ids.meetup, planRevision: 1 }, requestCode = 'gc1.' + 'a'.repeat(64) + '.' + 'b'.repeat(32);
  const approvalCode = 'ga1.pod_receiver.' + 'c'.repeat(64), revision = 'd'.repeat(64), id = 'challenge_' + 'e'.repeat(64);
  const representation = { direction: 'pod-to-pod', actingSourcePodId: 'pod_discussions', source: { id: 'pod_discussions', name: 'Source Pod' }, destination: { id: 'pod_receiver', name: 'Receiving Pod' } };
  const safePlan = { id: ids.meetup, revision: 1, content: { title: 'Shared title', startsAt: 10000, timeZone: 'UTC', status: 'scheduled' } };
  const respond = (data, status = 200) => Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', ...data } }, { status });
  let lose = true;
  f.setFetch(async (path, init) => {
    assert.ok(path.includes('/pod-to-pod-challenges/')); assert.equal(JSON.parse(init.body).targetAccountId, 'acct_viewer');
    if (path.endsWith('/preflight')) return respond({ ...plan, eligible: true });
    if (path.endsWith('/request')) { const { destination, ...sourceOnly } = representation; return respond({ ...plan, requestCode, representation: sourceOnly }); }
    if (path.endsWith('/review-approval')) return respond({ ...plan, destination: representation.destination, representation });
    if (path.endsWith('/send-approved')) { if (lose) { lose = false; throw new Error('lost after commit'); } return respond({ id, ...plan, representation }, 201); }
    if (path.endsWith('/pending')) return respond({ items: [{ id, sourcePodId: 'pod_discussions', role: 'sender', title: 'Shared title', startsAt: 10000 }], nextCursor: null });
    if (path.endsWith('/open')) return respond({ id, role: 'sender', plan: safePlan, representation, replies: [] });
    throw new Error('Unexpected represented test route');
  });
  assert.equal((await h.podToPod.preflight(plan)).data.eligible, true);
  assert.equal((await h.podToPod.request(plan)).data.requestCode, requestCode);
  await assert.rejects(h.playerToPod.reviewRequest(requestCode), { code: 'POD_GROUP_INPUT' });
  await assert.rejects(h.podToPod.reviewRequest(requestCode.replace('gc1.', 'pc1.')), { code: 'POD_GROUP_INPUT' });
  await assert.rejects(h.podToPod.reviewApproval({ ...plan, approvalCode: approvalCode.replace('ga1.', 'pa1.') }), { code: 'POD_GROUP_INPUT' });
  assert.deepEqual((await h.podToPod.reviewApproval({ ...plan, approvalCode })).data.representation, representation);
  const input = { ...plan, approvalCode, requestId: 'represented_explicit_send' };
  await assert.rejects(h.podToPod.send(input), { code: 'POD_GROUP_UNKNOWN' });
  assert.equal(h.podToPod.hasUncertain(), true); assert.equal(h.playerToPod.hasUncertain(), false);
  input.planRevision++; input.approvalCode = 'ga1.pod_changed.' + 'f'.repeat(64);
  const saved = await h.podToPod.retry(); assert.equal(saved.data.id, id);
  assert.equal(f.sent.at(-1).body, f.sent.at(-2).body);
  assert.equal((await h.podToPod.pending()).data.items[0].id, id);
  assert.equal((await h.podToPod.open(id, 'pod_discussions')).data.representation.source.name, 'Source Pod');
  h.close(); await assert.rejects(h.podToPod.preflight(plan), { code: 'POD_GROUP_STALE' });
});

test('represented transport denies mismatched representation, logistics, crossed cursor and a retired account result', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const plan = { planId: ids.meetup, planRevision: 1 }, approvalCode = 'ga1.pod_receiver.' + 'c'.repeat(64);
  const representation = { direction: 'pod-to-pod', actingSourcePodId: 'pod_discussions', source: { id: 'pod_discussions', name: 'Source Pod' }, destination: { id: 'pod_receiver', name: 'Receiving Pod' } };
  const valid = { targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', ...plan, destination: { ...representation.destination }, representation } };
  for (const mutate of [value => { delete value.data.representation; }, value => { value.data.representation.direction = 'player-to-pod'; },
    value => { value.data.representation.actingSourcePodId = 'pod_other'; }, value => { value.data.representation.source.id = 'pod_other'; },
    value => { value.data.representation.destination.id = 'pod_other'; }, value => { value.data.representation.source.roster = []; },
    value => { value.data.destination.name = 'Wrong approved destination'; }]) {
    const value = structuredClone(valid); mutate(value); f.setFetch(async () => Response.json(value));
    await assert.rejects(h.podToPod.reviewApproval({ ...plan, approvalCode }), { code: 'POD_GROUP_UNAVAILABLE' });
  }
  const personalCursor = 'fc1.' + Buffer.from(JSON.stringify({ podId: 'pod_discussions', cross: true, position: 'gr1.abc' })).toString('base64url');
  await assert.rejects(h.podToPod.pending(personalCursor), { code: 'POD_GROUP_INPUT' });
  let release; const gate = new Promise(done => { release = done; });
  f.setFetch(async () => { await gate; return Response.json(valid); });
  const held = h.podToPod.reviewApproval({ ...plan, approvalCode }); f.setCurrent(false); release();
  await assert.rejects(held, { code: 'POD_GROUP_STALE' });
});

test('represented browser paging binds its Pod and direction while retained personal paging keeps fc1 bytes', async () => {
  const f = fixture(), h = f.factory.open('pod_discussions'); await h.opened;
  const physical = 'fc1.' + Buffer.from(JSON.stringify({ podId: 'pod_discussions', position: 'gr1.abc', cross: true })).toString('base64url');
  const wrap = value => 'fc2.' + Buffer.from(JSON.stringify(value)).toString('base64url');
  const next = wrap({ podId: 'pod_discussions', direction: 'pod-to-pod', cursor: physical });
  f.setFetch(async (path, init) => {
    const input = JSON.parse(init.body), represented = path.includes('/pod-to-pod-challenges/');
    return Response.json({ targetAccountId: 'acct_viewer', data: { podId: 'pod_discussions', items: [], nextCursor: input.cursor === null ? represented ? next : physical : null } });
  });
  assert.equal((await h.podToPod.pending()).data.nextCursor, next);
  assert.equal((await h.podToPod.pending(next)).data.nextCursor, null);
  assert.equal((await h.playerToPod.pending()).data.nextCursor, physical);
  assert.equal((await h.playerToPod.pending(physical)).data.nextCursor, null);
  const sent = f.sent.length;
  for (const cursor of [physical, 'fc2.' + 'a'.repeat(1401), wrap({ podId: 'pod_other', direction: 'pod-to-pod', cursor: physical }),
    wrap({ podId: 'pod_discussions', direction: 'player-to-pod', cursor: physical }), wrap({ podId: 'pod_discussions', direction: 'pod-to-pod', cursor: null })]) {
    await assert.rejects(h.podToPod.pending(cursor), { code: 'POD_GROUP_INPUT' });
  }
  await assert.rejects(h.playerToPod.pending(next), { code: 'POD_GROUP_INPUT' }); assert.equal(f.sent.length, sent);
  h.close();
});
