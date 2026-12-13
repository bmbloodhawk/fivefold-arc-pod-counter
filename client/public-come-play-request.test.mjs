import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicComePlayRequest, parseComePlayFragment } from './public-come-play-request.mjs';
const id = 'come_play_' + 'a'.repeat(64), source = { podId: 'pod_fixture', planId: 'plan_' + 'b'.repeat(64), planRevision: 1 };
const card = { id, title: 'Saturday Commander', startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles', venueCaption: 'Fixture library' };
const preview = { card, expectedRevision: 0, previewDigest: 'c'.repeat(64) };
function fixture() {
  let lease = { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  let respond = () => Response.json({ enabled: true, syntheticOnly: true }); const calls = [];
  const api = createPublicComePlayRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture-only',
    fetchImpl: async (path, init) => { calls.push({ path, init }); return respond(path, init); } });
  return { api, calls, respond(fn) { respond = fn; }, retire() { lease = { ...lease }; } };
}
const receipt = data => Response.json({ targetAccountId: 'acct_viewer', data });
test('Come Play fragments are exact opaque references', () => {
  assert.equal(parseComePlayFragment('#come-play=' + id), id);
  for (const hash of ['#come-play=acct_private', '#come-play=' + id + '&invite=secret', '#come-play=' + id + '&come-play=' + id]) assert.equal(parseComePlayFragment(hash), null);
});
test('disabled capability prevents all dependent requests', async () => {
  const f = fixture(); f.respond(() => Response.json({ error: { code: 'COME_PLAY_DISABLED', message: 'Off' } }, { status: 404 }));
  const handle = f.api.open(); assert.equal(await handle.opened, null);
  await assert.rejects(handle.preview(source), { code: 'COME_PLAY_UNAVAILABLE' }); assert.equal(f.calls.length, 1);
});
test('preview is bounded and rejects private projection fields', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened; f.respond(() => receipt(preview));
  assert.deepEqual(await handle.preview(source), preview);
  for (const invalid of [{ ...card, podId: source.podId }, { ...card, timeZone: 'invalid' }]) {
    f.respond(() => receipt({ ...preview, card: invalid })); await assert.rejects(handle.preview(source), { code: 'COME_PLAY_UNAVAILABLE' });
  }
});
test('unknown publish retries exact source, preview and revision with captured account', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  const body = { ...source, expectedRevision: preview.expectedRevision, previewDigest: preview.previewDigest }; let lose = true;
  f.respond(() => { if (lose) { lose = false; throw new Error('lost ACK'); } return receipt({ card, revision: 1 }); });
  await assert.rejects(handle.publish(body), { code: 'COME_PLAY_UNKNOWN' }); body.planRevision = 2; body.previewDigest = 'd'.repeat(64);
  assert.deepEqual(await handle.retry(), { card, revision: 1 }); assert.equal(f.calls[1].init.body, f.calls[2].init.body);
  assert.equal(f.calls[2].init.headers['x-account-target'], 'acct_viewer'); assert.equal(f.calls[2].init.method, 'POST');
  f.retire(); await assert.rejects(handle.read(id), { code: 'COME_PLAY_STALE' });
});
test('exact Open and Withdraw bind response IDs and retire on account change', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened; f.respond(() => receipt({ card: { ...card, id: 'come_play_' + 'e'.repeat(64) } }));
  await assert.rejects(handle.read(id), { code: 'COME_PLAY_UNAVAILABLE' });
  f.respond(() => Response.json({ error: { code: 'ACCOUNT_TARGET_CHANGED', message: 'Changed' } }, { status: 409 }));
  await assert.rejects(handle.withdraw({ id, expectedRevision: 1 }), { code: 'COME_PLAY_STALE' }); assert.equal(handle.isCurrent(), false);
});
test('canonical titles stay literal and UTF-8 bounded; captions use canonical code-point limits', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  for (const title of [' Cafe\u0301 Commander 👩‍💻 ', '<Commander>', 'Commander\u0085night']) {
    f.respond(() => receipt({ card: { ...card, title } })); assert.equal((await handle.read(id)).card.title, title);
  }
  const venueCaption = '😀'.repeat(45); f.respond(() => receipt({ card: { ...card, venueCaption } })); assert.equal((await handle.read(id)).card.venueCaption, venueCaption);
  for (const changed of [{ title: 'é'.repeat(81) }, { title: 'Commander\u0000' }, { title: 'Commander\u007f' },
    { venueCaption: '😀'.repeat(81) }, { venueCaption: 'Cafe\u0301' }, { venueCaption: 'Two  spaces' }, { venueCaption: '<venue>' }]) {
    f.respond(() => receipt({ card: { ...card, ...changed } })); await assert.rejects(handle.read(id), { code: 'COME_PLAY_UNAVAILABLE' });
  }
});
test('linked tournament cards accept canonical event titles but no tournament credentials or source IDs', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  const tournament = { ...card, kind: 'tournament', title: '😀'.repeat(80) };
  f.respond(() => receipt({ card: tournament }));
  assert.deepEqual((await handle.read(id)).card, tournament);
  for (const changed of [{ kind: 'meetup' }, { title: '😀'.repeat(81) }, { eventId: 'event_test' }, { invite: 'private-invite' }]) {
    f.respond(() => receipt({ card: { ...tournament, ...changed } }));
    await assert.rejects(handle.read(id), { code: 'COME_PLAY_UNAVAILABLE' });
  }
});

test('staging guest and owner restrictions stay explicit and reject extra fields', async () => {
  const f = fixture(), capability = { enabled: true, syntheticOnly: false, canPublish: false };
  f.respond(() => Response.json(capability));
  const handle = f.api.open();
  assert.deepEqual(await handle.opened, capability);
  f.respond(() => receipt({ card, canRequestSeat: false }));
  assert.equal((await handle.read(id)).canRequestSeat, false);
  f.respond(() => receipt({ card, canRequestSeat: true }));
  await assert.rejects(handle.read(id), { code: 'COME_PLAY_UNAVAILABLE' });
  f.respond(() => Response.json({ ...capability, accountId: 'acct_private' }));
  await assert.rejects(f.api.open().opened, { code: 'COME_PLAY_UNAVAILABLE' });
});

test('a full block list is distinct from a changed come-play card', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Hidden detail' } }, { status: 409 }));
  await assert.rejects(handle.block({ id, blockVersion: 1 }),
    { code: 'COME_PLAY_BLOCK_FULL', message: /block list is full.*Blocked players and game hosts/i });
  assert.equal(handle.hasUncertain(), false);
});

test('blocking a host uses only the version attached to the open card', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => receipt({ card, blockVersion: 1 }));
  const { blockVersion } = await handle.read(id);
  f.respond(() => receipt({ id, blocked: true }));
  await handle.block({ id, blockVersion });
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { id, blockVersion: 1 });
  await assert.rejects(handle.block({ id, blockVersion, hostId: 'acct_other' }), { code: 'COME_PLAY_INPUT' });
});
