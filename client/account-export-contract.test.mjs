import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateInboxExportReceipt } from '../server/src/community-inbox-owned-export-service.js';
import { ACCOUNT_EXPORT_ACCEPT, captureAccountExportManifest, completeAccountExport, validateCommunityInboxExportPage, validateCommunityInboxStatePage } from './account-export-contract.mjs';

const target = 'acct_synthetic_A', other = 'acct_synthetic_B';
const hash = value => createHash('sha256').update(value).digest('hex');
const order = row => `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
const encode = value => 'ci1.' + Buffer.from(JSON.stringify(value)).toString('base64url');
const cursorFor = (row, account = target) => encode({ recipientKey: hash(account), direction: 'desc', after: order(row) });
const request = (limit = 20, cursor = null) => ({ targetAccountId: target, limit, cursor });
const hooks = () => ({ assertCurrent() {} });
function row(n = 1, createdAt = 1000, account = target) {
  const value = { kind: 'pod-reply', podId: 'pod_synthetic', postId: 'post_' + 'a'.repeat(64),
    replyId: 'comment_' + n.toString(16).padStart(64, '0') };
  return { id: 'notice_' + hash(JSON.stringify({ recipientKey: hash(account), ...value })), ...value,
    createdAt, attention: n % 2 ? 'quiet' : 'normal', read: n % 2 === 0 };
}
const rows = count => Array.from({ length: count }, (_, i) => row(i + 1)).sort((a, b) => order(a) < order(b) ? 1 : -1);
const receipt = (items = [], nextCursor = null) => ({ targetAccountId: target, data: { items, nextCursor } });
const personal = () => ({ schemaVersion: 1, exportedAt: 1796462400000,
  history: { games: [{ gameId: 'synthetic', nested: { unchanged: [null, false, 0, 'text'] } }], winRate: null },
  decks: [{ deckId: 'synthetic', notes: 'Synthetic private note', unknownNestedField: { retained: true } }],
  preferences: { existingPreference: 'preserved' } });
const manifest = () => ({ exportVersion: 2, targetAccountId: target, export: personal(),
  sections: { podContent: true, communityInbox: true, communityInboxState: true } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('v2 requires Updates settings/activity and validates an independently bounded owned state page', async () => {
  const legacy = manifest(); delete legacy.sections.communityInboxState; assert.throws(() => captureAccountExportManifest(legacy, target));
  const { read, ...base } = row(1), operation = { ...base, state: 'pending', preferenceEpochs: { global: 0, ownPostReplies: 0, pod: 0 } };
  const preferences = { mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} };
  const cursor = account => 'cio1.' + Buffer.from(JSON.stringify({ recipientKey: hash(account), after: operation.id })).toString('base64url');
  const value = { targetAccountId: target, data: { preferences, deliveryOperations: [operation], nextCursor: cursor(target) } };
  assert.deepEqual(await validateCommunityInboxStatePage(value, request(1), hooks()), value);
  for (const mutate of [v => { v.data.nextCursor = cursor(other); }, v => { v.data.deliveryOperations[0].recipientKey = hash(target); },
    v => { v.data.preferences.pods.pod_other = { muted: true, epoch: -1 }; }]) {
    const bad = structuredClone(value); mutate(bad); await assert.rejects(validateCommunityInboxStatePage(bad, request(1), hooks()));
  }
});

test('v2 manifest captures the exact target and preserves detached schema1 personal JSON', () => {
  assert.equal(ACCOUNT_EXPORT_ACCEPT, 'application/vnd.fivefoldarc.account-export-v2+json');
  const input = manifest(), saved = captureAccountExportManifest(input, target);
  assert.deepEqual(saved, input);
  input.export.history.games[0].nested.unchanged[3] = 'mutated'; input.sections.podContent = false;
  assert.equal(saved.export.history.games[0].nested.unchanged[3], 'text');
  assert.equal(saved.sections.podContent, true);
  saved.export.decks[0].notes = 'detached';
  assert.equal(input.export.decks[0].notes, 'Synthetic private note');
});

test('manifest rejects legacy, wrong target/version, malformed schema1 and missing/unknown sections', () => {
  const changes = [
    value => ({ export: value.export }), value => ({ ...value, targetAccountId: other }),
    value => ({ ...value, exportVersion: '2' }), value => ({ ...value, extra: true }),
    value => ({ ...value, sections: { podContent: true } }),
    value => ({ ...value, sections: { ...value.sections, unknown: true } }),
    value => ({ ...value, sections: { ...value.sections, communityInbox: false } }),
    ...Object.keys(personal()).map(key => value => { delete value.export[key]; return value; }),
    ...Object.entries({ schemaVersion: 2, exportedAt: -1, history: [], decks: {}, preferences: null })
      .map(([key, bad]) => value => { value.export[key] = bad; return value; }),
  ];
  for (const change of changes) assert.throws(() => captureAccountExportManifest(change(manifest()), target), TypeError);
  for (const bad of [null, [], undefined, {}, 'acct_', 'acct_' + 'a'.repeat(101)]) {
    assert.throws(() => captureAccountExportManifest(manifest(), bad), TypeError);
  }
});

test('manifest rejects accessors without invoking them, including nested personal values', () => {
  for (const where of ['root', 'sections', 'export', 'nested']) {
    const value = manifest(); let reads = 0;
    const object = where === 'root' ? value : where === 'nested' ? value.export.decks[0] : value[where];
    const key = where === 'root' ? 'exportVersion' : where === 'sections' ? 'podContent' : where === 'export' ? 'schemaVersion' : 'notes';
    Object.defineProperty(object, key, { enumerable: true, get() { reads++; throw new Error('PRIVATE_GETTER'); } });
    assert.throws(() => captureAccountExportManifest(value, target), TypeError);
    assert.equal(reads, 0);
  }
  const cyclic = manifest(); cyclic.export.history.cycle = cyclic.export;
  assert.throws(() => captureAccountExportManifest(cyclic, target), TypeError);
});

test('every manifest container has exact own enumerable fields and correct JSON container types', () => {
  for (const location of ['root', 'sections', 'export']) {
    const sample = manifest(), object = location === 'root' ? sample : sample[location];
    for (const key of [...Object.keys(object), 'extra', Symbol('private')]) {
      const input = manifest(), changed = location === 'root' ? input : input[location];
      if (typeof key === 'symbol' || key === 'extra') changed[key] = true; else delete changed[key];
      assert.throws(() => captureAccountExportManifest(input, target), TypeError);
    }
  }
  for (const [key, values] of Object.entries({ schemaVersion: [null, '1'], exportedAt: [null, '0', NaN, Infinity, 0.1, 8640000000000001],
    history: [null, [], false], decks: [null, {}, false], preferences: [null, [], false] })) {
    for (const bad of values) { const input = manifest(); input.export[key] = bad; assert.throws(() => captureAccountExportManifest(input, target), TypeError); }
  }
  for (const exportedAt of [0, 8640000000000000]) {
    const input = manifest(); input.export.exportedAt = exportedAt;
    assert.deepEqual(captureAccountExportManifest(input, target), input);
  }
});

test('native WebCrypto matches independent node hashes and the real server validator for empty/20/multipage DTOs', async () => {
  const all = rows(23), pages = [receipt(), receipt(all.slice(0, 20), cursorFor(all[19])), receipt(all.slice(20))];
  const requests = [request(), request(), request(20, cursorFor(all[19]))];
  for (let i = 0; i < pages.length; i++) {
    const expected = validateInboxExportReceipt(pages[i], target, requests[i]);
    assert.deepEqual(await validateCommunityInboxExportPage(pages[i], requests[i], hooks()), expected);
  }
  const fullTerminal = receipt(all.slice(0, 20));
  assert.deepEqual(await validateCommunityInboxExportPage(fullTerminal, request(), hooks()), fullTerminal);
  const single = receipt([all[0]], cursorFor(all[0]));
  assert.deepEqual(await validateCommunityInboxExportPage(single, request(1), hooks()), validateInboxExportReceipt(single, target, request(1)));
});

test('page returns fresh public metadata and supports server plain null-prototype records', async () => {
  const input = receipt(rows(1));
  Object.setPrototypeOf(input, null); Object.setPrototypeOf(input.data.items[0], null);
  const saved = await validateCommunityInboxExportPage(input, request(), hooks());
  saved.data.items[0].podId = 'pod_changed';
  assert.equal(input.data.items[0].podId, 'pod_synthetic');
  assert.deepEqual(Object.keys(saved.data.items[0]), ['id', 'kind', 'podId', 'postId', 'replyId', 'createdAt', 'attention', 'read']);
});

test('page rejects missing/extra fields at every public envelope and metadata boundary', async () => {
  for (const location of ['root', 'data', 'row']) {
    const sample = receipt(rows(1));
    const object = location === 'root' ? sample : location === 'data' ? sample.data : sample.data.items[0];
    for (const key of [...Object.keys(object), 'PRIVATE_EXTRA']) {
      const input = structuredClone(sample), changed = location === 'root' ? input : location === 'data' ? input.data : input.data.items[0];
      if (key === 'PRIVATE_EXTRA') changed[key] = 'not allowed'; else delete changed[key];
      await assert.rejects(validateCommunityInboxExportPage(input, request(), hooks()), TypeError);
    }
  }
});

test('page rejects every wrong metadata type, unsafe time, malformed identifier and mismatched identity', async () => {
  const invalid = { id: [null, 'notice_' + '0'.repeat(64), 'notice_' + 'A'.repeat(64)], kind: [null, 'reply'],
    podId: [null, 'pod_', 'pod_' + 'x'.repeat(101)], postId: [0, 'post_' + 'a'.repeat(63)],
    replyId: [null, 'comment_' + 'b'.repeat(63)], createdAt: [-1, 0.5, NaN, Infinity, 8640000000000001, '1000'],
    attention: [null, 'urgent'], read: [0, 'false', null] };
  for (const [key, values] of Object.entries(invalid)) for (const bad of values) {
    const input = receipt(rows(1)); input.data.items[0][key] = bad;
    await assert.rejects(validateCommunityInboxExportPage(input, request(), hooks()), TypeError, key);
  }
  for (const createdAt of [0, 8640000000000000]) {
    const input = receipt([row(1, createdAt)]);
    assert.deepEqual(await validateCommunityInboxExportPage(input, request(), hooks()), input);
  }
  await assert.rejects(validateCommunityInboxExportPage(receipt([row(1, 1000, other)]), request(), hooks()), TypeError);
  const wrongTarget = receipt(); wrongTarget.targetAccountId = other;
  await assert.rejects(validateCommunityInboxExportPage(wrongTarget, request(), hooks()), TypeError);
});

test('page captures only dense own enumerable data rows and rejects getters without invocation', async () => {
  for (const mode of ['sparse', 'inherited', 'getter', 'hidden', 'symbol', 'row-getter']) {
    const input = receipt(rows(1)); let reads = 0;
    if (mode === 'sparse') delete input.data.items[0];
    if (mode === 'inherited') { const inherited = input.data.items[0]; delete input.data.items[0]; Object.setPrototypeOf(input.data.items, { 0: inherited }); }
    if (mode === 'getter') Object.defineProperty(input.data.items, '0', { get() { reads++; }, enumerable: true });
    if (mode === 'hidden') Object.defineProperty(input.data.items[0], 'read', { value: false, enumerable: false });
    if (mode === 'symbol') input.data.items[0][Symbol('private')] = true;
    if (mode === 'row-getter') Object.defineProperty(input.data.items[0], 'id', { get() { reads++; }, enumerable: true });
    await assert.rejects(validateCommunityInboxExportPage(input, request(), hooks()), TypeError);
    assert.equal(reads, 0);
  }
});

test('page/request/callback descriptors and container types reject before hashing or getter execution', async () => {
  let reads = 0, digests = 0;
  const options = { assertCurrent() {}, digestHex: async value => { digests++; return hash(value); } };
  for (const location of ['root', 'data', 'request', 'options']) {
    const sample = receipt(), page = request(), config = { ...options };
    const object = location === 'root' ? sample : location === 'data' ? sample.data : location === 'request' ? page : config;
    const key = Object.keys(object)[0];
    Object.defineProperty(object, key, { enumerable: true, get() { reads++; throw new Error('PRIVATE_GETTER'); } });
    await assert.rejects(validateCommunityInboxExportPage(sample, page, config), TypeError);
  }
  for (const key of Object.keys(request())) {
    const page = request(); delete page[key];
    await assert.rejects(validateCommunityInboxExportPage(receipt(), page, options), TypeError);
  }
  for (const data of [null, [], {}, { items: {}, nextCursor: null }, { items: [], nextCursor: false }]) {
    await assert.rejects(validateCommunityInboxExportPage({ targetAccountId: target, data }, request(), options), TypeError);
  }
  for (const config of [null, {}, { ...options, extra: true }, { ...options, digestHex: undefined }]) {
    await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), config), TypeError);
  }
  assert.equal(reads, 0); assert.equal(digests, 0);
});

test('page enforces captured limit, uniqueness and descending order including equal timestamps', async () => {
  const sorted = rows(2);
  for (const [input, page] of [[receipt(sorted), request(1)], [receipt([sorted[0], { ...sorted[0], createdAt: 0 }]), request()],
    [receipt([...sorted].reverse()), request()], [receipt([row(1, 1), row(2, 2)]), request()]]) {
    await assert.rejects(validateCommunityInboxExportPage(input, page, hooks()), TypeError);
  }
  for (const limit of [0, 21, 1.5, '20', undefined]) {
    await assert.rejects(validateCommunityInboxExportPage(receipt(), { ...request(), limit }, hooks()), TypeError);
  }
  for (const page of [{ ...request(), extra: true }, { ...request(), targetAccountId: other }]) {
    await assert.rejects(validateCommunityInboxExportPage(receipt(), page, hooks()), TypeError);
  }
});

test('cursor requires canonical encoding, recipient, direction and a safe exact order key', async () => {
  const item = row(), decoded = { recipientKey: hash(target), direction: 'desc', after: order(item) };
  const malformed = ['bad', 'x'.repeat(513), cursorFor(item) + '=',
    encode({ ...decoded, recipientKey: hash(other) }), encode({ ...decoded, direction: 'asc' }),
    encode({ ...decoded, after: 'i_8640000000000001_' + item.id }), encode({ ...decoded, extra: true }),
    encode({ after: decoded.after, direction: 'desc', recipientKey: hash(target) }),
    'ci1.' + Buffer.from(JSON.stringify(decoded, null, 1)).toString('base64url')];
  for (const cursor of malformed) {
    await assert.rejects(validateCommunityInboxExportPage(receipt([], cursor), request(), hooks()), TypeError);
    await assert.rejects(validateCommunityInboxExportPage(receipt(), request(20, cursor), hooks()), TypeError);
  }
});

test('physical continuation advances across filtered rows including an empty visible page', async () => {
  const sorted = rows(3), initial = cursorFor(sorted[0]), last = cursorFor(sorted[2]);
  const good = receipt(sorted.slice(1), last);
  assert.deepEqual(await validateCommunityInboxExportPage(good, request(2, initial), hooks()), good);
  for (const input of [receipt([], initial), receipt([sorted[1]], last)]) assert.deepEqual(await validateCommunityInboxExportPage(input, request(2), hooks()), input);
  for (const [input, page] of [[receipt([], initial), request(2, initial)],
    [receipt(sorted.slice(1), initial), request(2)], [receipt([sorted[0]]), request(1, initial)],
    [receipt([sorted[0]]), request(1, last)], [receipt(sorted.slice(1), cursorFor(sorted[1])), request(2, initial)]]) {
    await assert.rejects(validateCommunityInboxExportPage(input, page, hooks()), TypeError);
  }
});

for (const heldDigest of [1, 2]) test(`all DTO/request/options input is detached before held digest ${heldDigest}`, async () => {
  const input = receipt(rows(2)), page = request(2), expected = structuredClone(input);
  const gate = deferred(), entered = deferred(); let calls = 0;
  const options = { assertCurrent() {}, async digestHex(value) { if (++calls === heldDigest) { entered.resolve(); await gate.promise; } return hash(value); } };
  const pending = validateCommunityInboxExportPage(input, page, options);
  await entered.promise;
  input.targetAccountId = other; input.data.nextCursor = 'private'; input.data.items[0].podId = 'pod_changed';
  Object.defineProperty(input.data.items, '1', { get() { throw new Error('LATE_PRIVATE_GETTER'); } });
  page.targetAccountId = other; page.limit = 1; page.cursor = 'changed';
  options.assertCurrent = () => { throw new Error('CHANGED_OPTIONS'); }; options.digestHex = () => { throw false; };
  gate.resolve();
  assert.deepEqual(await pending, expected);
  assert.equal(calls, 3);
});

for (const heldDigest of [1, 2]) test(`retirement during digest ${heldDigest} blocks all later private hashing`, async () => {
  const gate = deferred(), entered = deferred(), retired = new Error('Retired'); let current = true, calls = 0;
  const pending = validateCommunityInboxExportPage(receipt(rows(3)), request(), {
    assertCurrent() { if (!current) throw retired; },
    async digestHex(value) { if (++calls === heldDigest) { entered.resolve(); await gate.promise; } return hash(value); },
  });
  const denied = assert.rejects(pending, error => error === retired);
  await entered.promise; current = false; gate.resolve(); await denied;
  assert.equal(calls, heldDigest);
});

test('retired entry and missing guard fail closed before the first digest', async () => {
  let calls = 0;
  const digestHex = async value => { calls++; return hash(value); };
  await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), { digestHex }), TypeError);
  await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), { assertCurrent: false, digestHex }), TypeError);
  const retired = new Error('Retired');
  await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), { assertCurrent() { throw retired; }, digestHex }), error => error === retired);
  for (const failure of [undefined, false]) {
    let rejected = false;
    try { await validateCommunityInboxExportPage(receipt(), request(), { assertCurrent() { throw failure; }, digestHex }); }
    catch (cause) { rejected = true; assert.equal(cause, failure); }
    assert.equal(rejected, true);
  }
  assert.equal(calls, 0);
});

test('digest failures/results are sanitized without reading private rejection properties', async () => {
  let reads = 0;
  const privateFailure = new Proxy({}, { get() { reads++; throw new Error('PRIVATE_FAILURE_ACCESS'); } });
  for (const failure of [undefined, false, privateFailure]) {
    await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), { assertCurrent() {}, digestHex() { throw failure; } }), TypeError);
  }
  const privateResult = Object.defineProperty({}, 'message', { get() { reads++; throw new Error('PRIVATE_RESULT_ACCESS'); } });
  for (const result of [undefined, false, '0'.repeat(63), 'A'.repeat(64), privateResult]) {
    await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), { assertCurrent() {}, digestHex: async () => result }), TypeError);
  }
  assert.equal(reads, 0);
});

test('retirement wins a rejecting digest and no additional hash is attempted', async () => {
  const gate = deferred(), entered = deferred(), retired = new Error('Retired'); let current = true, calls = 0;
  const pending = validateCommunityInboxExportPage(receipt(rows(2)), request(), {
    assertCurrent() { if (!current) throw retired; },
    async digestHex() { calls++; entered.resolve(); await gate.promise; throw false; },
  });
  const denied = assert.rejects(pending, error => error === retired);
  await entered.promise; current = false; gate.resolve(); await denied;
  assert.equal(calls, 1);
});

test('retirement in the final digest continuation prevents a successful stale receipt', async () => {
  const retired = new Error('Retired'); let current = true, checks = 0;
  await assert.rejects(validateCommunityInboxExportPage(receipt(rows(1)), request(), {
    assertCurrent() {
      if (!current) throw retired;
      if (++checks === 4) queueMicrotask(() => { current = false; });
    }, digestHex: async value => hash(value),
  }), error => error === retired);
});

test('twenty rows cost at most twenty-one sequential guarded digests with no hash cache', async () => {
  let calls = 0, checks = 0, active = 0;
  const options = { assertCurrent() { checks++; }, async digestHex(value) { calls++; assert.equal(++active, 1); await Promise.resolve(); active--; return hash(value); } };
  await validateCommunityInboxExportPage(receipt(rows(20)), request(), options);
  assert.equal(calls, 21); assert.ok(checks >= 42);
  await validateCommunityInboxExportPage(receipt(), request(), options);
  assert.equal(calls, 22); assert.ok(checks >= 44);
});

test('unavailable native crypto fails safely without accepting unchecked metadata', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    await assert.rejects(validateCommunityInboxExportPage(receipt(), request(), hooks()), TypeError);
  } finally { Object.defineProperty(globalThis, 'crypto', descriptor); }
});
for (const section of ['publicIntroductionReports', 'personalReports']) test(section + ' report continuations preserve complete preferences and reject a different owner, section, oversized or looping page', async () => {
  const cursor = 'r_' + 'a'.repeat(64) + '.' + 'b'.repeat(64);
  const first = { ...manifest(), reportPages: { [section]: cursor } };
  first.export.preferences[section] = [{ reportId: 'older' }];
  const page = { targetAccountId: target, section, rows: [{ reportId: 'newer' }], nextCursor: null };
  const complete = await completeAccountExport(first, target, async position => {
    assert.equal(position, '1/' + section + '/' + cursor);
    return page;
  });
  assert.deepEqual(complete.export.preferences[section].map(row => row.reportId), ['older', 'newer']);
  assert.equal(first.export.preferences[section].length, 1);
  for (const bad of [{ targetAccountId: 'acct_other' }, { section: 'nearbyPlayerReports' }, { nextCursor: cursor },
    { rows: Array(25).fill({}) }]) {
    await assert.rejects(completeAccountExport(first, target, async () => ({ ...page, ...bad })));
  }
  await assert.rejects(completeAccountExport(first, target, async () => { throw new Error('interrupted'); }), /interrupted/);
});
