import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonalMessagesRequest, mountPersonalMessages } from './community-personal-messages.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const friendId = 'a'.repeat(64), sendToken = 'b'.repeat(64), displayName = 'Kim';
const match = { choiceToken: 'c'.repeat(64), target: { kind: 'player', areaId: 'fixture-salem', listingId: 'nl_match', publicationRevision: 3 } };
const original = { messageId: 'd'.repeat(64), mine: false, text: '<img> Friday?', createdAt: 40 };
const conversation = { friendId, displayName, sendToken, canSend: true, messages: [original] };
const send = { friendId, sendToken, text: 'Count me in', requestId: 'request_id' };
function fixture(t) {
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const replies = { 'message-permissions': { permissions: [] }, 'message-reviewer': { reviewer: false }, inbox: { receive: 'matches', revision: 0, conversations: [{ friendId, displayName, updatedAt: 40 }] },
    messages: structuredClone(conversation), send: { saved: true }, receive: { saved: true }, block: { blocked: true } };
  const calls = [], streams = [];
  const handle = createPersonalMessagesRequest({
    getAccountAccess: () => lease, getAccountToken: async () => 'local-test', isAccountAccessCurrent: value => lease === value,
    async fetchImpl(url, options) {
      assert.ok(url.startsWith('/api/community/social/'));
      assert.equal(options.headers['x-account-target'], 'acct_self');
      assert.equal(options.cache, 'no-store');
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      const operation = url.split('/').at(-1);
      calls.push({ operation, body: JSON.parse(options.body), signal: options.signal });
      const result = operation === 'inbox' && calls.at(-1).body.settingsOnly
        ? replies.settings ?? { ...replies.inbox, conversations: [] } : replies[operation];
      if (!result) throw new Error('Lost acknowledgement');
      if (result instanceof Response) return result;
      const payload = { targetAccountId: lease.targetAccountId, data: result };
      if (['inbox', 'messages', 'deck-shares', 'shared-decks', 'deck-list', 'message-review', 'message-requests', 'message-permissions'].includes(operation) && !replies.plain) {
        assert.equal(options.headers.accept, 'text/event-stream');
        const body = new ReadableStream({ start(controller) {
          streams.push(controller);
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(payload) + '\n\n'));
        } });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json(payload);
    },
  }).open();
  const watch = { signal: new AbortController().signal, retire() {} };
  t.after(handle.close);
  return { handle, watch, lease, calls, replies, streams };
}

test('private snapshots pin the peer and reject stale identifiers, unexpected data and unguarded reads', async t => {
  const { handle, watch, replies, calls } = fixture(t);
  assert.deepEqual(await handle.messages(match, watch), conversation);
  assert.deepEqual(calls[0].body, match);
  assert.throws(() => handle.messages({ friendId }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  for (const bad of [{ friendId: 'acct_private' }, { friendId, accountId: 'private' }, { ...match, choiceToken: null },
    { ...match, target: { ...match.target, kind: 'pod' } }]) assert.throws(() => handle.messages(bad, watch));
  for (const patch of [{ friendId: sendToken }, { sendToken: null }, { accountId: 'private' }, { messages: [original, original] },
    { messages: [{ ...original, senderId: 'priv' }] }, { messages: [{ ...original, text: 'a'.repeat(501) }] }]) {
    replies.messages = { ...conversation, ...patch };
    await assert.rejects(handle.messages({ friendId }, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.inbox.conversations[0].preview = 'private';
  await assert.rejects(handle.inbox(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  replies.messages = conversation;
  replies.plain = true;
  await assert.rejects(handle.messages({ friendId }, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('mutations reject unauthorized fields, replay only the frozen request and stop on account change', async t => {
  const { handle, replies, calls, lease } = fixture(t);
  for (const patch of [{ sendToken: 'bad' }, { text: ' ' }, { requestId: 'bad' }, { alias: 'peer' }]) {
    assert.throws(() => handle.send({ ...send, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.throws(() => handle.receive({ receive: 'everyone', revision: 0 }));
  assert.throws(() => handle.block({ friendId }));
  replies.send = null;
  const input = { ...send };
  await assert.rejects(handle.send(input), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  input.text = 'Do not send';
  await assert.rejects(handle.block({ friendId, sendToken }), { code: 'COMMUNITY_SOCIAL_BUSY' });
  replies.send = { saved: true };
  await handle.retry();
  assert.deepEqual(calls.map(call => call.body), [send, send]);
  replies.block = Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Full' } }, { status: 409 });
  await assert.rejects(handle.block({ friendId, sendToken }), { code: 'COMMUNITY_SOCIAL_BLOCK_FULL' });
  lease.profileEpoch++;
  await assert.rejects(handle.send(send), { code: 'COMMUNITY_SOCIAL_STALE' });
});

async function screen(t, source, loadDecks, podContacts, receive = 'matches', initialPage) {
  const f = fixture(t);
  f.replies.inbox.receive = receive;
  if (initialPage === 'requests') f.replies['message-requests'] = { requests: [] };
  const doc = { defaultView: { crypto: { randomUUID: () => 'request_id' } }, createElement(tag) {
    const listeners = {};
    return { ownerDocument: doc, tag, textContent: '', children: [], value: '',
      append(...items) { items.forEach(item => { item.parent = this; this.children.push(item); }); },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() { this.parent.children = this.parent.children.filter(row => row !== this); },
      focus() { doc.focus = this; }, setAttribute(key, value) { this[key] = value; },
      addEventListener(type, fn) { listeners[type] = fn; },
      fire(type = 'click') { listeners[type]({ preventDefault() {} }); },
      tree() { return [this, ...this.children.flatMap(item => item.tree())]; },
      contains(item) { return this.tree().includes(item); },
      find(tag) { return this.tree().find(item => item.tag === tag); },
      button(name) { return this.tree().find(item => item.tag === 'button' && item.textContent === name); },
      text() { return this.tree().map(item => item.textContent).join(' '); },
    };
  } };
  const root = doc.createElement('div'), state = { back: 0, retired: 0 };
  const view = mountPersonalMessages({ root, handle: f.handle, source, loadDecks, podContacts, initialPage, onBack: () => state.back++, onUnavailable: () => state.retired++ });
  await view.ready;
  t.after(view.close);
  const type = text => { const field = root.find('textarea'); field.value = text; field.fire('input'); };
  return { ...f, root, view, state, type };
}

test('receive controls submit the current revision and history stays inside the same Community view', async t => {
  const { root, view, calls, replies, state } = await screen(t);
  const policy = root.find('select');
  assert.equal(policy.value, 'matches');
  policy.value = 'friends'; policy.fire('change');
  replies.inbox.receive = 'friends';
  root.find('form').fire('submit');
  await settle();
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(calls.find(c => c.operation === 'receive').body, { receive: 'friends', revision: 0 });
  assert.equal(root.find('select').value, 'friends');
  root.button('Kim').fire();
  await settle();
  assert.equal(root.find('img'), undefined);
  assert.match(root.text(), /<img> Friday/);
  assert.deepEqual(calls.at(-1).body, { friendId });
  view.back(); await settle();
  assert.equal(state.back, 0);
  assert.ok(root.find('select'));
  view.back();
  assert.equal(state.back, 1);
});

test('revocation retires the original stream, preserves the draft only on this device and disables stale sends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { root, type, view, replies, streams, calls, state } = await screen(t, match);
  const form = root.find('form');
  type('Private draft');
  assert.equal(view.canClose(), false);
  replies.messages = { ...conversation, displayName: 'Player 12345678', canSend: false, sendToken: null };
  streams[0].close();
  await settle();
  assert.doesNotMatch(root.text(), /Kim|Friday/);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(calls.at(-1).body, { friendId });
  assert.doesNotMatch(root.text(), /Kim/);
  assert.match(root.text(), /Friday.*Sending is unavailable/);
  assert.equal(root.find('textarea').readOnly, true);
  assert.equal(root.find('textarea').value, 'Private draft');
  assert.equal(root.button('Send'), undefined);
  form.fire('submit');
  await settle();
  assert.equal(calls.length, 2);
  view.back();
  assert.equal(state.back, 0);
  root.button('Discard draft').fire();
  await settle();
  assert.equal(view.canClose(), true);
  assert.equal(root.find('textarea'), undefined);
  view.close();
  assert.ok(calls.at(-1).signal.aborted);
  assert.equal(root.text(), '');
});

test('retries a lost send without duplicating it, then confirms a bilateral block', async t => {
  const { root, view, replies, calls, type } = await screen(t, { friendId });
  type(send.text);
  replies.send = null;
  const form = root.find('form');
  form.fire('submit'); form.fire('submit');
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(view.canClose(), false);
  replies.send = { saved: true };
  replies.messages.messages.push({ ...original, mine: true, text: send.text, messageId: friendId, createdAt: 50 });
  root.button('Retry same action').fire();
  await settle();
  assert.deepEqual(calls.slice(1, 3).map(call => call.body), [send, send]);
  assert.equal(root.find('textarea').value, '');
  root.button('Block player').fire();
  const old = root.button('Confirm block');
  view.back(); old.fire();
  assert.equal(calls.length, 4);
  root.button('Block player').fire();
  replies.messages.canSend = false;
  replies.messages.sendToken = null;
  root.button('Confirm block').fire();
  await settle();
  assert.deepEqual(calls[4].body, { friendId, sendToken });
  assert.match(root.text(), /Count me in/);
  assert.equal(root.button('Send'), undefined);
});

test('stream retirement retries a racing 409 only once, then restores a draft against fresh history', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { root, type, replies, streams, calls } = await screen(t, { friendId });
  type('Unsent text');
  replies.messages = Response.json({ error: { code: 'COMMUNITY_SOCIAL_CONFLICT', message: 'Saving' } }, { status: 409 });
  streams[0].close();
  await settle();
  assert.doesNotMatch(root.text(), /Kim|Friday/);
  t.mock.timers.tick(99);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(root.find('textarea'), undefined);
  replies.messages = { ...conversation, messages: [{ ...original, text: 'A fresh message' }] };
  t.mock.timers.tick(199);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, 3);
  assert.match(root.text(), /A fresh message/);
  assert.equal(root.find('textarea').value, 'Unsent text');
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 3);
});

test('persistent revocation conflicts stop after two attempts and closing cancels a scheduled refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const close of [false, true]) {
    const { root, view, replies, streams, calls } = await screen(t, { friendId });
    const conflict = () => Response.json({ error: { code: 'COMMUNITY_SOCIAL_CONFLICT', message: 'Conflict' } }, { status: 409 });
    streams[0].close();
    await settle();
    if (close) view.close();
    for (const delay of [100, 200, 5000]) {
      replies.messages = conflict();
      t.mock.timers.tick(delay);
      await settle();
    }
    assert.equal(calls.length, close ? 1 : 3);
    assert.doesNotMatch(root.text(), /Kim|Friday/);
    if (!close) assert.ok(root.button('Refresh messages'));
  }
});

const shareToken = 'f'.repeat(64), shareId = 'e'.repeat(64), deckId = 'deck_test', revision = 3;
const ownerList = { deckId, revision, text: '1 Sol Ring' };
const share = { friendId, canShare: true, shareToken, outgoing: null, incoming: null };
const grant = { action: 'share', friendId, shareToken, deckId, revision, requestId: 'request_id' };
const library = async ({ signal }) => ({ isCurrent: () => !signal.aborted, decks: [
  { deckId, listRevision: revision, minimum: 0, hasList: true, name: 'Tokens' },
  { deckId: 'deck_old', listRevision: revision, minimum: 1, hasList: true, name: 'Old', archived: true },
  { deckId: 'deck_cleared', listRevision: revision, minimum: 0, hasList: false, name: 'Cleared' },
] });
async function click(root, label) {
  root.button(label).fire();
  await settle();
}

test('deck snapshots require exact peer, current match, canonical text and a single permission per peer', async t => {
  const { handle, watch, replies } = fixture(t);
  for (const patch of [{ friendId: shareId }, { canShare: false, shareToken: null, incoming: { shareId, text: ownerList.text } },
    { incoming: { shareId, text: 'URL' } }, { outgoing: { deckId, revision, shareId, text: ownerList.text } }]) {
    replies['deck-shares'] = { ...share, ...patch };
    await assert.rejects(handle.deckShares(friendId, watch));
  }
  const row = { friendId, deckId, revision, shareId };
  replies['shared-decks'] = { shares: [row, row] };
  await assert.rejects(handle.sharedDecks(watch));
  for (const patch of [{ deckId: 'deck_other' }, { text: null }, { text: '1  Unknown' }]) {
    replies['deck-list'] = { ...ownerList, ...patch };
    await assert.rejects(handle.deckPreview(deckId, watch));
  }
  for (const patch of [{ text: ownerList.text }, { revision: 0 }, { shareToken: null }, { action: 'revoke' }]) {
    assert.throws(() => handle.shareDeck({ ...grant, ...patch }));
  }
});

test('deck sharing requires exact preview and confirmation, preserves draft and retries only the original permission', async t => {
  const { root, calls, replies, type } = await screen(t, match, library);
  replies['deck-shares'] = share;
  replies['deck-list'] = ownerList;
  type('unsent');
  for (const cancel of [true, false]) {
    await click(root, 'Deck lists');
    await click(root, 'Choose a deck list');
    assert.doesNotMatch(root.text(), /Old|Cleared/);
    await click(root, 'Preview Tokens');
    assert.match(root.text(), /1 Sol Ring/);
    assert.match(root.text(), /Kim/);
    assert.ok(!calls.some(c => c.operation === 'share-deck'));
    if (cancel) await click(root, 'Cancel');
  }
  await click(root, 'Confirm share');
  assert.doesNotMatch(root.text(), /1 Sol Ring/);
  replies['share-deck'] = { saved: true };
  await click(root, 'Retry same action');
  assert.deepEqual(calls.filter(c => c.operation === 'share-deck').map(c => c.body), [grant, grant]);
  assert.ok(!calls.some(c => c.operation === 'send'));
  assert.equal(root.find('textarea').value, 'unsent');
});

test('shared list and private preview retire immediately, stale confirmation cannot submit', async t => {
  const { root, calls, replies, streams } = await screen(t, match, library);
  replies['deck-shares'] = { ...share, incoming: { shareId, text: '3 Island' } };
  replies['deck-list'] = ownerList;
  await click(root, 'Deck lists');
  assert.match(root.text(), /3 Island/);
  streams.at(-1).close();
  await settle();
  assert.doesNotMatch(root.text(), /3 Island/);
  await click(root, 'Refresh messages');
  await click(root, 'Deck lists');
  await click(root, 'Choose a deck list');
  await click(root, 'Preview Tokens');
  const stale = root.button('Confirm share');
  streams.at(-1).close();
  await settle();
  stale.fire();
  assert.doesNotMatch(root.text(), /1 Sol Ring/);
  assert.ok(!calls.some(c => c.operation === 'share-deck'));
});

test('previous deck permissions are revocable after unmatch or from the inbox without a conversation', async t => {
  const outgoing = { deckId, revision, shareId };
  for (const source of [match, undefined]) {
    const { root, replies, calls } = await screen(t, source, library);
    replies['deck-shares'] = { ...share, canShare: false, shareToken: null, outgoing };
    replies['shared-decks'] = { shares: [{ friendId, ...outgoing }] };
    replies['share-deck'] = { saved: true };
    await click(root, source ? 'Deck lists' : 'Manage shared decks');
    assert.match(root.text(), /Previous permission/);
    assert.ok(!root.button('Choose a deck list'));
    await click(root, 'Revoke access');
    assert.deepEqual(calls.find(c => c.operation === 'share-deck').body, { action: 'revoke', friendId, shareId });
  }
});

test('deck picker and preview fall back to commander or Deck and Back to messages keeps the draft', async t => {
  for (const [commanderName, name] of [['Krenko', 'Krenko'], [undefined, 'Deck']]) {
    const loader = async watch => {
      const result = await library(watch);
      Object.assign(result.decks[0], { name: undefined, commanderName });
      return result;
    };
    const { root, replies, type } = await screen(t, match, loader);
    replies['deck-shares'] = share;
    replies['deck-list'] = ownerList;
    type('Still composing');
    await click(root, 'Deck lists');
    await click(root, 'Choose a deck list');
    await click(root, 'Preview ' + name);
    assert.ok(root.text().includes(name + ' · Version 3'));
    await click(root, 'Back to messages');
    assert.equal(root.find('textarea').value, 'Still composing');
    assert.doesNotMatch(root.text(), /1 Sol Ring/);
  }
});

const reportId = 'message_report_' + 'f'.repeat(64);
const summary = { reportId, reason: 'spam' };
const reportItem = { ...summary, item: { text: original.text, createdAt: original.createdAt } };

test('message reports and review projections reject extra private fields, bad IDs and unguarded text', async t => {
  const { handle, replies, watch } = fixture(t);
  const input = { friendId, messageId: original.messageId, reason: 'spam', requestId: 'request_id' };
  for (const patch of [{ text: original.text }, { friendId: 'acct_abc' }, { reason: 'misc' }, { messageId: null }]) {
    assert.throws(() => handle.reportMessage({ ...input, ...patch }));
  }
  for (const offset of [-6, 1, 6402]) assert.throws(() => handle.messageQueue(offset));
  for (const items of [[{ ...summary, text: original.text }], [summary, summary], [{ ...summary, reason: 'unknown' }]]) {
    replies['message-queue'] = { items, more: false };
    await assert.rejects(handle.messageQueue(0));
  }
  assert.throws(() => handle.messageReview(reportId));
  assert.throws(() => handle.messageReview('personal_report_' + friendId, watch));
  assert.throws(() => handle.messageReviewed({ reportId, requestId: 'request_id', text: original.text }));
  for (const patch of [{ reportId: 'message_report_' + friendId }, { item: { ...reportItem.item, author: 'Kim' } }, { friendId }]) {
    replies['message-review'] = { ...reportItem, ...patch };
    await assert.rejects(handle.messageReview(reportId, watch));
  }
  replies['message-reviewer'] = { reviewer: true, accountId: 'acct_abc' };
  await assert.rejects(handle.messageReviewer());
});

test('retained received message can be reported after block without sharing other messages or losing a draft', async t => {
  const { root, replies, calls, type, view } = await screen(t, match);
  type('Keep draft');
  replies.messages = { ...conversation, canSend: false, sendToken: null, messages: [original,
    { ...original, messageId: sendToken, text: 'My reply', mine: true }] };
  await click(root, 'Refresh messages');
  assert.equal(root.tree().filter(el => el.textContent === 'Report').length, 1);
  await click(root, 'Report');
  assert.match(root.text(), /Friday/);
  assert.doesNotMatch(root.text(), /My reply|Keep draft/);
  assert.ok(root.button('Confirm report').disabled);
  view.back(); await settle();
  assert.equal(root.find('textarea').value, 'Keep draft');
  await click(root, 'Report');
  const select = root.find('select');
  select.value = 'harassment'; select.fire('change');
  assert.ok(calls.every(c => c.operation === 'messages'));
  await click(root, 'Confirm report');
  replies['message-report'] = { saved: true };
  await click(root, 'Retry same action');
  const expected = { friendId, messageId: original.messageId, requestId: 'request_id', reason: 'harassment' };
  assert.deepEqual(calls.filter(c => c.operation === 'message-report').map(c => c.body), [expected, expected]);
  assert.match(root.text(), /Message reported/);
  assert.equal(root.find('textarea').value, 'Keep draft');
});

test('message reviewer capability gates the queue, reveals only selected text and clears it on retirement', async t => {
  const { root, replies, calls, streams } = await screen(t);
  assert.ok(!root.button('Review message reports'));
  replies['message-reviewer'] = { reviewer: true };
  replies['message-queue'] = { items: [summary], more: true };
  replies['message-review'] = reportItem;
  replies['message-reviewed'] = { state: 'reviewed' };
  await click(root, 'Refresh messages');
  await click(root, 'Review message reports');
  assert.doesNotMatch(root.text(), /Friday|Kim/);
  assert.ok(!calls.some(c => c.operation === 'message-review'));
  await click(root, 'Next reports');
  assert.deepEqual(calls.at(-1).body, { offset: 6 });
  await click(root, 'Previous reports');
  await click(root, 'Open report 1 · Spam');
  assert.match(root.text(), /Friday/);
  assert.ok(!root.find('img'));
  const stale = root.button('Mark reviewed');
  streams.at(-1).close(); await settle();
  stale.fire();
  assert.doesNotMatch(root.text(), /Friday/);
  assert.ok(!calls.some(c => c.operation === 'message-reviewed'));
  await click(root, 'Refresh messages');
  await click(root, 'Review message reports');
  await click(root, 'Open report 1 · Spam');
  await click(root, 'Mark reviewed');
  assert.deepEqual(calls.find(c => c.operation === 'message-reviewed').body, { reportId, requestId: 'request_id' });
  assert.match(root.text(), /Report marked reviewed/);
  assert.doesNotMatch(root.text(), /Friday/);
});

const podContacts = { podId: 'pod_test', name: 'Local games', version: 5, members: [{ id: 'member_kim', name: 'Kim' }] };
const request = { action: 'request', podId: 'pod_test', version: 5, memberId: 'member_kim', requestId: 'request_id' };
const contact = { friendId, displayName, podName: 'Local games', revision: 1, status: 'incoming' };

test('Pod contact request requires an active selection, sends only the versioned reference, returns to Pod via inbox', async t => {
  const { root, calls, replies, state, view } = await screen(t, undefined, undefined, podContacts);
  assert.deepEqual(calls.filter(c => c.operation === 'inbox').map(c => c.body), [{ settingsOnly: true }]);
  const send = root.button('Send message request');
  assert.ok(send.disabled);
  assert.ok(!root.find('textarea'));
  assert.ok(!root.button('Kim'));
  const select = root.find('select');
  select.value = 'member_unknown'; select.fire('change');
  assert.ok(send.disabled);
  select.value = 'member_kim'; select.fire('change');
  assert.equal(send.disabled, false);
  send.fire(); await settle();
  assert.equal(view.canClose(), false);
  replies['message-request'] = { saved: true };
  await click(root, 'Retry same action');
  assert.deepEqual(calls.filter(c => c.operation === 'message-request').map(c => c.body), [request, request]);
  assert.match(root.text(), /Message request sent/);
  assert.ok(root.button('Message requests'));
  view.back();
  assert.equal(state.back, 1);
});

test('Pod contact picker respects restrictive preferences and never indicates the target blocked a request', async t => {
  for (const setting of ['friends', 'off']) {
    const { root } = await screen(t, undefined, undefined, podContacts, setting);
    assert.ok(!root.button('Send message request'));
    await click(root, 'Message settings');
    assert.equal(root.find('select').value, setting);
  }
  const { root, replies } = await screen(t, undefined, undefined, podContacts);
  replies['message-request'] = Response.json({ error: { code: 'COMMUNITY_SOCIAL_CONFLICT', message: 'blocked' } }, { status: 409 });
  const select = root.find('select');
  select.value = 'member_kim'; select.fire('change');
  await click(root, 'Send message request');
  assert.match(root.text(), /wasn’t saved/);
  assert.doesNotMatch(root.text(), /blocked/i);
});

test('message request snapshots reject extra data, unguarded reads, duplicate peers and unversioned actions', async t => {
  const { handle, watch, replies } = fixture(t);
  assert.throws(() => handle.messageRequests());
  for (const requests of [[contact, contact], [{ ...contact, accountId: 'private' }], [{ ...contact, status: 'blocked' }],
    [{ ...contact, displayName: 'a'.repeat(81) }], [{ ...contact, podName: ' ' }], [{ ...contact, revision: 0 }]]) {
    replies['message-requests'] = { requests };
    await assert.rejects(handle.messageRequests(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  for (const patch of [{ version: 0 }, { memberId: 'acct_private' }, { text: 'hidden' }, { action: 'accept' }]) {
    assert.throws(() => handle.messageRequest({ ...request, ...patch }));
  }
  const accept = { action: 'accept', friendId, revision: 1, requestId: 'request_id' };
  for (const patch of [{ revision: 0 }, { action: 'friends' }, { alias: 'private' }]) {
    assert.throws(() => handle.messageRequest({ ...accept, ...patch }));
  }
});

test('Pod message requests accept, open one conversation and preserve drafts before disconnect', async t => {
  const { root, replies, type, calls, view } = await screen(t);
  replies['message-requests'] = { requests: [contact] };
  replies['message-request'] = { saved: true };
  await click(root, 'Message requests');
  assert.ok(!root.button('Message'));
  assert.ok(!root.find('textarea'));
  replies['message-requests'] = { requests: [{ ...contact, status: 'accepted', revision: 2 }] };
  await click(root, 'Accept');
  await click(root, 'Message');
  assert.deepEqual(calls.at(-1).body, { friendId });
  type('Save me');
  view.back();
  assert.equal(root.find('textarea').value, 'Save me');
  await click(root, 'Discard draft');
  view.back(); await settle();
  await click(root, 'Disconnect');
  await click(root, 'Confirm disconnect');
  assert.deepEqual(calls.filter(c => c.operation === 'message-request').map(c => c.body), [
    { action: 'accept', friendId, revision: 1, requestId: 'request_id' },
    { action: 'disconnect', friendId, revision: 2, requestId: 'request_id' },
  ]);
});

test('Pod request actions use the watched permission and clear immediately on retirement', async t => {
  for (const [button, action] of [['Cancel request', 'cancel'], ['Decline', 'decline'], ['Block player', 'block']]) {
    const { root, replies, calls, streams } = await screen(t);
    replies['message-requests'] = { requests: [{ ...contact, status: action === 'cancel' ? 'outgoing' : 'incoming' }] };
    replies['message-request'] = { saved: true };
    await click(root, 'Message requests');
    await click(root, button);
    if (action === 'block') await click(root, 'Confirm block');
    assert.deepEqual(calls.find(c => c.operation === 'message-request').body, { action, friendId, revision: 1, requestId: 'request_id' });
    const stale = root.button(button);
    streams.at(-1).close(); await settle();
    assert.doesNotMatch(root.text(), /Kim|Local games/);
    stale.fire();
    assert.equal(calls.filter(c => c.operation === 'message-request').length, 1);
  }
});

test('Pod picker uses standings to disambiguate duplicate names and hides unranked ambiguous recipients', async t => {
  const members = [{ id: 'member_kim', name: 'Kim', rank: 2 }, { id: 'member_peer', name: 'Kim', rank: 3 },
    { id: 'member_1', name: 'Riley' }, { id: 'member_2', name: 'Riley' }];
  const { root, calls, replies } = await screen(t, undefined, undefined, { ...podContacts, members });
  const select = root.find('select');
  assert.match(root.text(), /Kim · #2 in Pod/);
  assert.match(root.text(), /Kim · #3 in Pod/);
  assert.doesNotMatch(root.text(), /Riley/);
  select.value = 'member_1'; select.fire('change');
  assert.ok(root.button('Send message request').disabled);
  select.value = 'member_peer'; select.fire('change');
  replies['message-request'] = { saved: true };
  await click(root, 'Send message request');
  assert.deepEqual(calls.find(c => c.operation === 'message-request').body, { ...request, memberId: 'member_peer' });
  assert.match(root.text(), /Friends, matches & approved chats/);
});

test('Pod aliases allow eighty Unicode characters across message history and inbox', async t => {
  const { replies, handle, watch } = fixture(t);
  for (const len of [80, 81]) {
    const alias = '🎲'.repeat(len);
    replies.messages.displayName = replies.inbox.conversations[0].displayName = alias;
    for (const read of [() => handle.messages({ friendId }, watch), () => handle.inbox(watch)]) {
      if (len === 80) await read();
      else await assert.rejects(read());
    }
  }
});

const post = { authorRef: friendId, postId: 'personal_post_' + 'f'.repeat(64) };
const permission = { friendId, revision: 1, status: 'incoming' };
const invite = { action: 'invite', friendId, postId: post.postId, requestId: 'request_id' };

test('message permissions pin post and player, require active streams, and reject private or malformed fields', async t => {
  const { handle, replies, watch } = fixture(t);
  assert.throws(() => handle.messagePermissions());
  for (const rows of [[permission, permission], [{ ...permission, name: 'Private' }], [{ ...permission, status: 'blocked' }],
    [{ ...permission, revision: 0 }], [{ ...permission, friendId: 'acct_other' }]]) {
    replies['message-permissions'] = { permissions: rows };
    await assert.rejects(handle.messagePermissions(watch));
  }
  for (const patch of [{ action: 'accept' }, { postId: 'bad' }, { text: 'extra' }, { friendId: null }, { revision: 1 }]) {
    assert.throws(() => handle.messagePermission({ ...invite, ...patch }));
  }
  const accept = { action: 'accept', friendId, revision: 1, requestId: 'request_id' };
  for (const patch of [{ revision: -1 }, { postId: post.postId }, { action: 'block', revision: 0 }, { action: 'mute' }, { alias: 'private' }]) {
    assert.throws(() => handle.messagePermission({ ...accept, ...patch }));
  }
});

test('public post invitation sends nothing automatically, accepts no free text, retries the frozen reference and blocks repeat invites', async t => {
  const { root, replies, calls, view } = await screen(t, post);
  assert.deepEqual(calls.filter(c => c.operation === 'inbox').map(c => c.body), [{ settingsOnly: true }]);
  assert.ok(!root.find('textarea'));
  assert.match(root.text(), /Player aaaaaaaa/);
  assert.doesNotMatch(root.text(), /Kim|Friday|personal_post_/);
  assert.ok(!calls.some(c => c.operation === 'message-permission'));
  await click(root, 'Send invitation');
  assert.equal(view.canClose(), false);
  replies['message-permission'] = { saved: true };
  replies['message-permissions'] = { permissions: [{ ...permission, status: 'outgoing' }, { ...permission, friendId: sendToken }] };
  await click(root, 'Retry same action');
  assert.deepEqual(calls.filter(c => c.operation === 'message-permission').map(c => c.body), [invite, invite]);
  assert.doesNotMatch(root.text(), /bbbbbbbb/);
  assert.ok(!root.button('Send invitation'));
  assert.ok(!root.button('Message'));
  await click(root, 'Cancel invitation');
  await click(root, 'Confirm');
  assert.deepEqual(calls.filter(c => c.operation === 'message-permission').at(-1).body,
    { action: 'remove', friendId, revision: 1, requestId: 'request_id' });
});

test('message permissions stay opt-in, require approval before opening, protect drafts and explain separate access on removal', async t => {
  const { root, replies, calls, view, type } = await screen(t);
  assert.ok(!calls.some(c => c.operation === 'message-permissions'));
  replies['message-permissions'] = { permissions: [permission] };
  replies['message-permission'] = { saved: true };
  await click(root, 'Message permissions');
  assert.ok(!root.button('Message'));
  assert.ok(!root.find('textarea'));
  replies['message-permissions'] = { permissions: [{ ...permission, status: 'accepted', revision: 2 }] };
  await click(root, 'Accept');
  await click(root, 'Message');
  assert.deepEqual(calls.at(-1).body, { friendId });
  type('Draft'); view.back();
  assert.equal(root.find('textarea').value, 'Draft');
  await click(root, 'Discard draft');
  view.back(); await settle();
  await click(root, 'Remove permission');
  assert.match(root.text(), /Past messages remain available.*mutual matches.*Pod contacts/);
  await click(root, 'Confirm');
  assert.deepEqual(calls.filter(c => c.operation === 'message-permission').map(c => c.body), [
    { action: 'accept', friendId, revision: 1, requestId: 'request_id' },
    { action: 'remove', friendId, revision: 2, requestId: 'request_id' },
  ]);
});

test('message permission confirmations retire on access loss and restrictive settings disallow invitations', async t => {
  for (const receive of ['friends', 'off']) {
    const { root } = await screen(t, post, undefined, undefined, receive);
    assert.ok(!root.button('Send invitation'));
    assert.match(root.text(), /turn off invitations/);
  }
  const { root, replies, streams, calls } = await screen(t);
  replies['message-permissions'] = { permissions: [permission] };
  await click(root, 'Message permissions');
  await click(root, 'Decline');
  const stale = root.button('Confirm');
  streams.at(-1).close(); await settle();
  assert.doesNotMatch(root.text(), /aaaaaaaa/);
  stale.fire();
  assert.ok(!calls.some(c => c.operation === 'message-permission'));
});

test('receive settings reject conversation metadata and leave the full inbox separate', async t => {
  const { handle, watch, calls, replies } = fixture(t);
  replies.settings = replies.inbox;
  await assert.rejects(handle.receiveSettings(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  assert.deepEqual(calls[0].body, { settingsOnly: true });
  assert.deepEqual(await handle.inbox(watch), replies.inbox);
  assert.deepEqual(calls[1].body, {});
});

test('pending activity links recheck each request category without opening an inbox or a transcript', async t => {
  for (const page of ['requests', 'permissions']) {
    const { calls, root } = await screen(t, undefined, undefined, undefined, 'matches', page);
    assert.deepEqual(calls.map(item => item.operation), ['message-' + page]);
    assert.ok(root.button('Back to messages'));
  }
});

test('incoming invitation can be blocked without starting a conversation, with cancel and revision protection', async t => {
  const { root, calls, replies } = await screen(t);
  replies['message-permissions'] = { permissions: [permission] };
  await click(root, 'Message permissions');
  await click(root, 'Block player');
  assert.match(root.text(), /stops contact and matching in both directions/);
  await click(root, 'Go back');
  assert.ok(!calls.some(c => c.operation === 'message-permission'));
  await click(root, 'Block player');
  replies['message-permissions'] = { permissions: [] };
  replies['message-permission'] = { saved: true };
  await click(root, 'Confirm block');
  assert.match(root.text(), /Player blocked/);
  assert.ok(!root.button('Block player'));
  assert.ok(!calls.some(c => ['messages', 'send'].includes(c.operation)));
  assert.deepEqual(calls.filter(c => c.operation === 'message-permission').map(c => c.body),
    [{ action: 'block', friendId, revision: 1, requestId: 'request_id' }]);
});

test('invitation block respects capacity and retires after losing access', async t => {
  const { root, calls, replies, streams } = await screen(t);
  replies['message-permissions'] = { permissions: [permission] };
  await click(root, 'Message permissions');
  await click(root, 'Block player');
  replies['message-permission'] = Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Full' } }, { status: 409 });
  await click(root, 'Confirm block');
  assert.match(root.text(), /block list is full/);
  await click(root, 'Block player');
  const stale = root.button('Confirm block');
  streams.at(-1).close(); await settle();
  stale.fire();
  assert.equal(calls.filter(c => c.operation === 'message-permission').length, 1);
});
