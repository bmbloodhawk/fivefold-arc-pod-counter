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
