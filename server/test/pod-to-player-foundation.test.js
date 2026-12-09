import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { digest } from '../src/competition-values.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { podGroupExportRoute } from '../src/pod-group-export-http.js';
import { PodFriendlyChallenges } from '../src/pod-friendly-challenge-service.js';
import { PodPlayerToPodChallenges } from '../src/pod-player-to-pod-challenge-service.js';
import { captureFriendlyChallengeIdentity, captureFriendlyChallengePoint, encodeFriendlyChallengePoint,
  friendlyChallengePath, friendlyChallengeRef, friendlyIdFor, ownedFriendlyChallenge,
  captureOwnedFriendlyChallenge, captureFriendlyChallengeScope, captureOwnedPlayerToPodContact,
  capturePlayerToPodHandoffScope, captureOwnedPlayerToPodHandoff, captureOwnedPodToPlayerChallenge } from '../src/pod-friendly-challenge-values.js';

const senderAccount = 'acct_source', recipientAccount = 'acct_zero_pod';
const sender = { podId: 'pod_source', memberId: 'member_host', identityId: 'identity_host', subjectKey: digest(senderAccount) };
const recipient = { kind: 'account', accountId: recipientAccount, subjectKey: digest(recipientAccount), privateLabel: 'Chosen private label' };
const identity = () => ({ podId: sender.podId, id: friendlyIdFor(sender.podId, sender, 'exact_request_01', 'pod-to-player'),
  planId: 'plan_' + 'b'.repeat(64), planRevision: 1, witness: 'c'.repeat(64), sender, recipient,
  requestId: 'exact_request_01', direction: 'pod-to-player', actingSourcePodId: sender.podId });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const authorRoot = account => 'author_' + hash({ challengePolicy: digest(account) });

class Store {
  values = new Map(); calls = []; interrupt = null;
  async read(path) {
    this.calls.push(['read', path]);
    if (this.values.has(path)) return structuredClone(this.values.get(path));
    const parts = path.replace(/\.json$/, '').split('/');
    for (let end = parts.length - 1; end > 0; end--) {
      const parent = parts.slice(0, end).join('/') + '.json';
      if (!this.values.has(parent)) continue;
      let value = this.values.get(parent);
      for (const part of parts.slice(end)) value = value?.[part];
      return structuredClone(value ?? null);
    }
    return null;
  }
  async update(path, change) {
    this.calls.push(['update', path]);
    const current = await this.read(path);
    change(structuredClone(current));
    const next = change(structuredClone(current));
    this.values.set(path, structuredClone(next));
    if (this.interrupt?.(path, next)) { this.interrupt = null; throw new Error('Synthetic lost acknowledgement'); }
    return structuredClone(next);
  }
  async page(path, { cursor = null, limit, direction }) {
    assert.equal(direction, 'asc'); this.calls.push(['page', path]);
    const rows = Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs ?? {})
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).filter(([key]) => cursor === null || key > cursor);
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
async function drain(registry, operation, target) {
  for (let step = 0; step < 600; step++) if ((await registry[operation](target, { limit: 1 })).erased) return;
  assert.fail('Bounded cleanup did not finish');
}
async function exportRows(registry, account) {
  const rows = []; let cursor = null;
  do {
    const page = await registry.finalizeOwnedExport(account, await registry.prepareOwnedExport(account, { limit: 1, cursor }));
    rows.push(...page.entries); cursor = page.nextCursor;
  } while (cursor !== null);
  return rows;
}
async function fixture() {
  const store = new Store(), registry = new PodGroupRegistry({ store, now: () => 1000 }), point = identity();
  for (const role of ['sender', 'recipient']) await registry.register(friendlyChallengeRef(point, role));
  const replies = {};
  for (const role of ['sender', 'recipient']) {
    const requestId = 'reply_request_' + role, id = 'challenge_reply_' + digest([point.id, role, requestId]);
    replies[id] = { id, role, requestId, text: role + ' independent reply', createdAt: 1000, revision: role === 'sender' ? 2 : 3 };
  }
  const raw = { schemaVersion: 1, state: 'open', version: 3, admission: point, createdAt: 1000, replies };
  store.values.set(friendlyChallengePath(point.podId, point.id), raw);
  return { store, registry, point };
}

test('new account direction has a distinct ID without changing retained personal or Pod IDs', () => {
  const args = [sender.podId, sender, 'exact_request_01'];
  assert.equal(friendlyIdFor(...args), 'challenge_' + digest([sender.podId, sender.subjectKey, args[2]]));
  assert.equal(friendlyIdFor(...args, true), 'challenge_' + digest([sender.podId, sender.subjectKey, args[2], 'player-to-pod']));
  assert.equal(friendlyIdFor(...args, 'pod-to-pod'), 'challenge_' + digest([sender.podId, sender.subjectKey, args[2], 'pod-to-pod']));
  assert.equal(friendlyIdFor(...args, 'pod-to-player'), 'challenge_' + digest([sender.podId, sender.subjectKey, args[2], 'pod-to-player']));
});

test('account participant and references are disjoint from real Pod/member bindings', () => {
  const value = captureFriendlyChallengeIdentity(identity());
  assert.deepEqual(value.recipient, recipient);
  const ref = friendlyChallengeRef(value, 'recipient');
  assert.equal(ref.kind, 'pod-to-player-challenge');
  assert.equal(ref.sourcePodId, sender.podId);
  for (const forbidden of ['podId', 'memberId', 'identityId', 'privateLabel']) assert.equal(Object.hasOwn(ref, forbidden), false);
  for (const mutation of [
    { recipient: { ...recipient, podId: 'pod_fake' } }, { recipient: { ...recipient, memberId: 'member_fake' } },
    { recipient: { ...recipient, subjectKey: digest(senderAccount) } },
    { recipient: { ...recipient, subjectKey: digest('acct_unrelated_third') } },
    { recipient: { ...recipient, privateLabel: '  silently normalized  ' } },
    { direction: 'player-to-pod' }, { actingSourcePodId: 'pod_other' },
  ]) assert.throws(() => captureFriendlyChallengeIdentity({ ...identity(), ...mutation }));
  for (const change of [{ accountId: senderAccount }, { sourcePodId: 'pod_other' }, { podId: sender.podId }, { role: 'sender' }])
    assert.throws(() => captureFriendlyChallengeScope({ ...ref, ...change }));
  assert.throws(() => captureFriendlyChallengeScope({ ...ref, kind: 'pod-friendly-challenge' }));
  assert.throws(() => captureOwnedPlayerToPodContact({ kind: 'pod-to-pod-contact', id: 'ref_' + 'a'.repeat(64),
    podId: sender.podId, enabled: true, direction: 'pod-to-player', actingSourcePodId: sender.podId }));
  assert.throws(() => capturePlayerToPodHandoffScope({ kind: 'pod-to-pod-handoff', ...sender, planId: identity().planId,
    direction: 'pod-to-player', actingSourcePodId: sender.podId }));
  assert.throws(() => captureOwnedPlayerToPodHandoff({ kind: 'pod-to-pod-handoff', id: 'ref_' + 'a'.repeat(64),
    podId: sender.podId, planId: identity().planId, planRevision: 1, direction: 'pod-to-player', actingSourcePodId: sender.podId }));
});

test('foundation enrolls both actual accounts plus source Pod and keeps creation unavailable', async () => {
  const { store, registry, point } = await fixture();
  const roots = [...store.values.keys()].filter(path => path.endsWith('/head.json')).sort();
  assert.deepEqual(roots, [sender.podId, authorRoot(senderAccount), authorRoot(recipientAccount)]
    .map(root => 'pod-group-registry-v1/' + root + '/head.json').sort());
  const refs = root => [...store.values].filter(([path]) => path.startsWith('pod-group-registry-v1/' + root + '/buckets/'))
    .flatMap(([, bucket]) => Object.values(bucket.refs));
  assert.deepEqual(refs(sender.podId).map(ref => ref.role).sort(), ['recipient', 'sender']);
  assert.deepEqual(refs(authorRoot(senderAccount)).map(ref => ref.role), ['sender']);
  assert.deepEqual(refs(authorRoot(recipientAccount)).map(ref => ref.role), ['recipient']);
  assert.ok(!JSON.stringify([...store.values]).includes('pod_fake'));
  const beforeCreate = store.calls.length;
  await assert.rejects(registry.createFriendlyChallenge({ ...point, requestId: 'unavailable_new_02',
    id: friendlyIdFor(point.podId, point.sender, 'unavailable_new_02', 'pod-to-player') }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.equal(store.calls.length, beforeCreate, 'Unavailable creation must deny before storage');
  const legacyPage = await registry.listFriendlyChallengeReferences(senderAccount, sender.podId, { limit: 8, cursor: null });
  assert.deepEqual(legacyPage.items, []);
  const crossPage = await registry.listFriendlyChallengeReferences(senderAccount, sender.podId, { limit: 8, cursor: null }, true);
  assert.deepEqual(crossPage.items, []);
});

test('owned account rows retain only deliberate own label and replies without peer identity or codes', async () => {
  const { registry, point } = await fixture();
  const source = (await exportRows(registry, senderAccount))[0], target = (await exportRows(registry, recipientAccount))[0];
  assert.equal(source.kind, 'pod-to-player-challenge'); assert.equal(target.kind, source.kind);
  assert.equal(source.privateLabel, undefined); assert.equal(target.privateLabel, recipient.privateLabel);
  assert.deepEqual(source.replies.map(row => row.text), ['sender independent reply']);
  assert.deepEqual(target.replies.map(row => row.text), ['recipient independent reply']);
  assert.ok(!JSON.stringify([source, target]).includes(recipientAccount));
  assert.deepEqual(captureOwnedPodToPlayerChallenge(target), target);
  assert.throws(() => captureOwnedPodToPlayerChallenge({ ...target, peerAccountId: senderAccount }));
  const legacy = { podId: point.podId, sender: point.sender, recipient: { podId: point.podId, memberId: 'member_legacy',
    identityId: 'identity_legacy', subjectKey: digest('acct_legacy') }, planId: point.planId, planRevision: 1,
    witness: 'd'.repeat(64), requestId: 'retained_personal_01' };
  legacy.id = friendlyIdFor(legacy.podId, legacy.sender, legacy.requestId);
  await registry.createFriendlyChallenge(legacy);
  const mixed = await exportRows(registry, senderAccount);
  assert.deepEqual(mixed.map(row => row.kind).sort(), ['pod-friendly-challenge', 'pod-to-player-challenge']);
  for (const role of ['sender', 'recipient']) {
    const owned = ownedFriendlyChallenge(captureFriendlyChallengePoint({ schemaVersion: 1, state: 'open', version: 1,
      admission: point, createdAt: 1000 }, point.podId, point.id), role, 'ref_' + 'a'.repeat(64));
    assert.throws(() => captureOwnedFriendlyChallenge(owned), 'Retained personal decoder cannot reinterpret a new direction');
  }
});

test('existing owned export service and HTTP validate the account row without exposing account identity', async () => {
  const { registry } = await fixture();
  const accounts = { async existingAccount(subject) { return subject; }, async isAccountAvailable() { return true; } };
  const service = new PodGroupOwnedExportService({ accountHistory: accounts, registry });
  let cursor = null, rows = [];
  do {
    const url = new URL('http://localhost/api/account/export/pod-content');
    const result = await podGroupExportRoute({ req: { method: 'POST', headers: { 'content-type': 'application/json' }, url: url.pathname },
      url, verifySubject: async () => recipientAccount, readBody: async () => ({ targetAccountId: recipientAccount, limit: 1, cursor }), service });
    assert.equal(result.status, 200);
    assert.deepEqual(result.headers, { 'cache-control': 'no-store' });
    rows.push(...result.data.data.entries); cursor = result.data.data.nextCursor;
  } while (cursor !== null);
  assert.equal(rows[0].privateLabel, recipient.privateLabel);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['actingSourcePodId', 'challengeId', 'createdAt', 'declined', 'direction', 'id',
    'kind', 'planId', 'planRevision', 'podId', 'privateLabel', 'replies', 'role'].sort());
});

test('legacy friendly and cross-Pod services cannot open the account direction', async () => {
  const { registry, point } = await fixture();
  const access = { authorizeFriendly() { assert.fail('No legacy membership admission for account participant'); } };
  const friendly = new PodFriendlyChallenges({ registry, access });
  await assert.rejects(friendly.open('source', senderAccount, { podId: point.podId, id: point.id }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  for (const direction of [undefined, 'pod-to-pod']) {
    const cross = new PodPlayerToPodChallenges({ registry, direction,
      accountHistory: { async existingAccount() { return senderAccount; }, async isAccountAvailable() { return true; } } });
    await assert.rejects(cross.open('source', senderAccount, { podId: point.podId, id: point.id }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  }
});

test('owned payload prepared before peer retirement is redacted by final metadata observations', { timeout: 5000 }, async () => {
  const { store, registry, point } = await fixture();
  // Freeze a policy-phase payload, then close the peer author root without
  // allowing its point erasure to finish, exactly the metadata-only race window.
  const first = await registry.finalizeOwnedExport(recipientAccount, await registry.prepareOwnedExport(recipientAccount, { limit: 20 }));
  assert.notEqual(first.nextCursor, null);
  const batch = await registry.prepareOwnedExport(recipientAccount, { limit: 20, cursor: first.nextCursor });
  let release, reached;
  const held = new Promise(resolve => { reached = resolve; }), wait = new Promise(resolve => { release = resolve; });
  const update = store.update.bind(store);
  store.update = async (path, change) => {
    if (path === friendlyChallengePath(point.podId, point.id)) { reached(); await wait; }
    return update(path, change);
  };
  const erasure = registry.eraseAuthor(senderAccount, { limit: 1 });
  await held;
  try {
    const page = await registry.finalizeOwnedExport(recipientAccount, batch);
    assert.equal(page.entries[0].state, 'participant-erased');
    assert.ok(!JSON.stringify(page).includes(recipient.privateLabel));
    assert.deepEqual(page.entries[0].replies.map(row => row.text), ['recipient independent reply']);
  } finally { release(); await erasure; }
});

for (const erased of [senderAccount, recipientAccount]) test('lost source-root tombstone acknowledgement remains resumable: ' + erased, async () => {
  const { store, registry, point } = await fixture();
  store.interrupt = (path, next) => path.startsWith('pod-group-registry-v1/' + sender.podId + '/buckets/')
    && Object.values(next?.refs ?? {}).some(ref => ref.state === 'erased');
  await assert.rejects(registry.eraseAuthor(erased, { limit: 1 }), { code: 'GROUP_REGISTRY_STORAGE' });
  await drain(registry, 'eraseAuthor', erased);
  const survivor = erased === senderAccount ? recipientAccount : senderAccount;
  assert.equal((await exportRows(registry, survivor))[0].state, 'participant-erased');
  await drain(registry, 'erasePod', point.podId);
  assert.deepEqual(await store.read(friendlyChallengePath(point.podId, point.id)), { schemaVersion: 1, state: 'erased' });
});

for (const erased of [senderAccount, recipientAccount]) test('account-first interrupted cleanup preserves survivor replies and later source-Pod drain: ' + erased, async () => {
  const { store, registry, point } = await fixture(), survivor = erased === senderAccount ? recipientAccount : senderAccount;
  store.interrupt = path => path === friendlyChallengePath(point.podId, point.id);
  let failed = false;
  for (let step = 0; step < 100 && !failed; step++) {
    try { await registry.eraseAuthor(erased, { limit: 1 }); } catch (error) { assert.equal(error.code, 'GROUP_REGISTRY_STORAGE'); failed = true; }
  }
  assert.equal(failed, true);
  await drain(registry, 'eraseAuthor', erased);
  const raw = await store.read(friendlyChallengePath(point.podId, point.id));
  assert.equal(raw.state, 'survivor');
  assert.ok(!JSON.stringify(raw).includes(recipient.privateLabel));
  const rows = await exportRows(registry, survivor);
  assert.equal(rows[0].state, 'participant-erased');
  assert.deepEqual(rows[0].replies.map(row => row.text), [erased === senderAccount ? 'recipient independent reply' : 'sender independent reply']);
  await drain(registry, 'erasePod', point.podId);
  assert.deepEqual(await store.read(friendlyChallengePath(point.podId, point.id)), { schemaVersion: 1, state: 'erased' });
  assert.deepEqual(await exportRows(registry, survivor), []);
  await assert.rejects(registry.register(friendlyChallengeRef(point, 'recipient')), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('source-Pod-first cleanup is absorbing for both account roots', async () => {
  const { store, registry, point } = await fixture();
  await drain(registry, 'erasePod', point.podId);
  for (const account of [senderAccount, recipientAccount]) {
    assert.deepEqual(await exportRows(registry, account), []);
    await drain(registry, 'eraseAuthor', account);
  }
  assert.deepEqual(await store.read(friendlyChallengePath(point.podId, point.id)), { schemaVersion: 1, state: 'erased' });
  assert.deepEqual(encodeFriendlyChallengePoint(await store.read(friendlyChallengePath(point.podId, point.id))), { schemaVersion: 1, state: 'erased' });
});
