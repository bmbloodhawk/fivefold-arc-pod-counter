import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityPodContributions } from '../src/community-pod-contributions.js';

const base = '/api/community/social/';
const list = 'my-contributions', withdraw = 'withdraw-contribution';
const pointer = ({ kind, id, podId, revision, parentId }) => ({ kind, id, podId, revision, ...(parentId ? { parentId } : {}) });

async function fixture(t) {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {};
  for (const subject of ['owner', 'writer', 'outside']) ids[subject] = await accountHistory.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store }), setups = new TrackerSetupStore({ store, authorize: () => false });
  const competitions = new Competitions({ store, podContentEraser: registry });
  const { id: podId } = await competitions.createPod(ids.owner, { name: 'Secret Pod', displayName: 'Private owner' });
  const invite = await competitions.invite(ids.owner, 'pod', podId);
  const joined = await competitions.joinPod(ids.writer, invite.token, { displayName: 'Private author' });
  const manifest = { areas: ['fixture-salem'], accounts: ['owner', 'writer'].map(providerSubject =>
    ({ providerSubject, accountId: ids[providerSubject] })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const events = [];
  const service = new CommunityPodContributions(discovery, { registry, publishRemoval: event => events.push(event) });
  let serial = 0;
  async function publish(kind, text, author = 'writer', parentId, destination = podId) {
    const scope = { podId: destination, kind, ownerId: ids[author], createRequestId: 'contribute_' + ++serial, ...(parentId ? { parentId } : {}) };
    const content = kind === 'meetup' ? { title: text, startsAt: 1900000000000, timeZone: 'UTC',
      place: { kind: 'remote', label: 'Private place' }, status: 'scheduled' } : { text };
    const entry = await registry.stage(scope, content);
    await registry.publish(scope, entry.revision);
    return { scope, input: pointer({ ...entry, podId: destination, parentId }) };
  }
  async function mount(enabled = true) {
    const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, accountHistory,
      accountVerifier: { verify: async providerSubject => ({ providerSubject }) }, competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups }, nearbyTestManifest: manifest, communitySocialTestEnabled: enabled,
      podConversationEnabled: true, podFeedEnabled: true });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      app.closePrivateChallengeLive();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    });
    return async (operation, input, status = 200, subject = 'writer', target = ids[subject]) => {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + base + operation, {
        method: 'POST', headers: { authorization: 'Bearer ' + subject, 'x-account-target': target, 'content-type': 'application/json' },
        body: JSON.stringify(input), signal: AbortSignal.timeout(5000),
      });
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      if (status === 200) assert.equal(data.targetAccountId, target);
      return data.data;
    };
  }
  const leave = () => competitions.podMemberAction(ids.writer, podId, { action: 'leave' });
  const remove = () => competitions.podMemberAction(ids.owner, podId, { action: 'remove', targetId: joined.me });
  return { ids, registry, service, podId, publish, mount, leave, remove, events, store, accountHistory };
}

test('Pod contributions mounted list is owner-only, paginated and limited to published text after leave', async t => {
  const f = await fixture(t), call = await f.mount();
  const parent = await f.publish('post', 'Other author parent', 'owner');
  const long = await f.publish('comment', 'a'.repeat(239) + '🃏tail', 'writer', parent.input.id);
  const message = await f.publish('message', 'Member message');
  for (let i = 0; i < 6; i++) await f.publish('post', 'Post ' + i);
  await f.publish('meetup', 'Private meetup');
  const incomplete = { podId: f.podId, ownerId: f.ids.writer, kind: 'message', createRequestId: 'pending_text' };
  await f.registry.stage(incomplete, { text: 'Unpublished' });
  await f.registry.register({ ...incomplete, createRequestId: 'no_body_yet' });
  await f.registry.createReport(f.podId, f.ids.writer, 'private_report', { id: parent.input.id, observedRevision: 1 }, 'privacy');
  await f.leave();
  const entries = [], cursors = new Set();
  let cursor = null;
  const before = structuredClone(f.store.values);
  do {
    const page = await call(list, { cursor });
    assert.deepEqual(Object.keys(page).sort(), ['entries', 'nextCursor']);
    assert.ok(page.entries.length <= 6);
    assert.doesNotMatch(JSON.stringify(page), /Private|Secret|Unpublished|Other author|acct_|report_|plan_/);
    entries.push(...page.entries);
    cursor = page.nextCursor;
    if (cursor) {
      assert.match(cursor, /^oe1\./);
      assert.ok(!cursors.has(cursor));
      cursors.add(cursor);
    }
  } while (cursor);
  assert.ok(cursors.size > 0);
  assert.deepEqual(f.store.values, before);
  assert.equal(entries.length, 8);
  const comment = entries.find(row => row.kind === 'comment');
  assert.deepEqual(comment, { ...long.input, createdAt: comment.createdAt, text: 'a'.repeat(239) + '🃏', truncated: true });
  assert.equal(entries.find(row => row.id === message.input.id).truncated, false);
  await call(list, { cursor: [...cursors][0] }, 400, 'owner');
  for (const row of [comment, entries.find(row => row.kind === 'post'), entries.find(row => row.kind === 'message')]) {
    assert.deepEqual(await call(withdraw, pointer(row)), { removed: true });
    assert.deepEqual(await call(withdraw, pointer(row)), { removed: true });
  }
  assert.equal(await f.registry.readPublished(long.scope), null);
  assert.equal(await f.registry.readPublished(message.scope), null);
  assert.equal((await f.registry.readPublished(parent.scope)).content.text, 'Other author parent');
});

test('Pod contributions mounted withdrawal rejects stale revision, foreign account, wrong scope and disabled pilot', async t => {
  const f = await fixture(t), call = await f.mount(), off = await f.mount(false);
  const post = await f.publish('post', 'Before edit');
  const other = await f.publish('post', 'Second', 'owner');
  const comment = await f.publish('comment', 'Owned reply', 'writer', post.input.id);
  await off(list, { cursor: null }, 404);
  await off(withdraw, post.input, 404);
  await call(list, {}, 400);
  await call(list, { cursor: null, owner: f.ids.writer }, 400);
  await call(list, { cursor: null }, 403, 'outside');
  await call(withdraw, post.input, 409, 'writer', f.ids.owner);
  await call(withdraw, post.input, 409, 'owner');
  await call(withdraw, { ...post.input, podId: 'pod_other' }, 409);
  await call(withdraw, { ...post.input, kind: 'message' }, 400);
  await call(withdraw, { ...post.input, ownerId: f.ids.writer }, 400);
  await call(withdraw, { ...post.input, revision: 0 }, 400);
  await call(withdraw, { ...comment.input, parentId: other.input.id }, 409);
  await call(withdraw, { ...comment.input, parentId: undefined }, 400);
  const plan = await f.publish('meetup', 'Private plan');
  await call(withdraw, plan.input, 400);
  const found = await f.registry.resolvePublished(f.podId, post.input.id);
  await f.registry.revise(post.scope, { requestId: 'edit_before_remove', expectedRevision: 1, content: { text: 'Updated' } }, found.placement);
  await call(withdraw, post.input, 409);
  assert.equal((await f.registry.readPublished(post.scope)).content.text, 'Updated');
  assert.deepEqual(await call(withdraw, { ...post.input, revision: 2 }), { removed: true });
  assert.equal((await f.registry.readPublished(comment.scope)).content.text, 'Owned reply');
  await f.remove();
  assert.deepEqual(await call(withdraw, comment.input), { removed: true });
});

test('Pod contributions notify live viewers only after finalization and fence account replacement during lookup', async t => {
  const f = await fixture(t);
  const root = await f.publish('message', 'Parent', 'owner');
  const comment = await f.publish('comment', 'Author reply', 'writer', root.input.id);
  const remove = input => f.service[withdraw]('writer', f.ids.writer, input);
  await assert.rejects(remove({ ...comment.input, revision: 2 }), { status: 409 });
  assert.deepEqual(f.events, []);
  assert.deepEqual((await remove(comment.input)).data, { removed: true });
  assert.deepEqual((await remove(comment.input)).data, { removed: true });
  const { revision, ...event } = comment.input;
  assert.deepEqual(f.events, [event]);
  const post = await f.publish('post', 'Held through replacement');
  const resolve = f.registry.resolveRemoval.bind(f.registry);
  f.registry.resolveRemoval = async (...args) => {
    const found = await resolve(...args);
    await f.accountHistory.deleteAccount('writer');
    await f.accountHistory.ensureAccount('writer');
    return found;
  };
  await assert.rejects(remove(post.input), { code: 'ACCOUNT_TARGET_CHANGED' });
  assert.equal((await f.registry.readPublished(post.scope)).content.text, 'Held through replacement');
  assert.deepEqual(f.events, [event]);
});

test('Pod contributions enforce the revision during removal even when an edit wins after preview', async t => {
  const f = await fixture(t), message = await f.publish('message', 'First revision');
  const withdrawMessage = input => f.service[withdraw]('writer', f.ids.writer, input);
  const before = structuredClone(f.store.values);
  await assert.rejects(withdrawMessage({ ...message.input, revision: 2 }), { status: 409 });
  assert.deepEqual(f.store.values, before);
  const remove = f.registry.removePublished.bind(f.registry);
  f.registry.removePublished = async (scope, placement, revision) => {
    await f.registry.revise(scope, { requestId: 'racing_edit', expectedRevision: 1, content: { text: 'Later revision' } }, placement);
    return remove(scope, placement, revision);
  };
  await assert.rejects(withdrawMessage(message.input), { status: 409 });
  assert.equal((await f.registry.readPublished(message.scope)).content.text, 'Later revision');
  assert.deepEqual(f.events, []);
});

test('Pod contributions scope filters every page and denies out-of-scope removal without changing unscoped ownership', async t => {
  const f = await fixture(t), writer = f.ids.writer;
  const allowed = await f.publish('post', 'In scope');
  const excluded = await f.publish('message', 'Outside pilot', 'writer', undefined, 'pod_other');
  for (let i = 0; i < 6; i++) await f.publish('post', 'Outside pilot', 'writer', undefined, 'pod_other');
  await f.leave();
  const scoped = new CommunityPodContributions(Object.assign(Object.create(f.service.discovery), {
    socialScope: { allowsPod: podId => podId === f.podId },
  }), f.service.groups);
  const before = structuredClone(f.store.values);
  let cursor = null;
  const seen = new Set(), entries = [];
  do {
    const page = (await scoped[list]('writer', writer, { cursor })).data;
    entries.push(...page.entries.map(pointer));
    cursor = page.nextCursor;
    assert.ok(!seen.has(cursor));
    seen.add(cursor);
  } while (cursor);
  assert.ok(seen.size > 1);
  assert.deepEqual(entries, [allowed.input]);
  let lookups = 0;
  const resolve = f.registry.resolveRemoval.bind(f.registry);
  f.registry.resolveRemoval = (...args) => { lookups++; return resolve(...args); };
  await assert.rejects(scoped[withdraw]('writer', writer, excluded.input), { status: 403 });
  assert.equal(lookups, 0);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.store.values, before);
  assert.deepEqual((await scoped[withdraw]('writer', writer, allowed.input)).data, { removed: true });
  assert.deepEqual((await f.service[withdraw]('writer', writer, excluded.input)).data, { removed: true });
});
