import assert from 'node:assert/strict';
import test from 'node:test';

class Events { listeners = new Map(); addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); } removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); } emit(type) { for (const fn of this.listeners.get(type) ?? []) fn(); } }
class Node extends Events {
  constructor(tag, doc) { super(); this.tagName = tag; this.ownerDocument = doc; this.children = []; this.attributes = new Map(); this._text = ''; this.disabled = false; }
  set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); } replaceChildren(...nodes) { this._text = ''; this.children = nodes; }
  setAttribute(key, value) { this.attributes.set(key, value); } removeAttribute(key) { this.attributes.delete(key); } focus() { if (!this.disabled) this.ownerDocument.activeElement = this; }
}
const all = root => root.children.flatMap(node => [node, ...all(node)]);
const button = (f, label) => all(f.root).find(node => node.tagName === 'button' && node.textContent === label);
const flush = () => new Promise(done => setImmediate(done));
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
function fixture(opened) {
  const document = new Events(); document.defaultView = new Events(); document.createElement = tag => new Node(tag, document);
  const root = new Node('main', document), item = { id: 'notice_' + 'a'.repeat(64), createdAt: 1000, read: false };
  const page = (items = [item], nextCursor = null) => ({ targetAccountId: 'acct_alice', data: { items, nextCursor } });
  const f = { document, root, item, page, current: true, reads: [], histories: [], closes: 0, unavailable: 0 };
  f.handle = { opened: opened ?? Promise.resolve(page()), isCurrent: () => f.current, close() { f.current = false; f.closes++; },
    async history(input) { f.histories.push(input); return page([], null); }, async markRead(id) { f.reads.push(id); } };
  return f;
}
const mount = async f => (await import('./community-inbox-view.mjs')).mountCommunityInboxView({ root: f.root, handle: f.handle, onUnavailable: () => f.unavailable++ });

test('Updates view renders a semantic bounded list, quiet read state and a working mark control', async () => {
  const f = fixture(), view = await mount(f); await view.ready;
  assert.ok(all(f.root).some(node => node.tagName === 'ol'));
  assert.match(f.root.textContent, /Reply to your post/); assert.match(f.root.textContent, /Unread/);
  button(f, 'Mark as read').emit('click'); await flush();
  assert.deepEqual(f.reads, [f.item.id]); assert.match(f.root.textContent, /Read/); assert.equal(button(f, 'Mark as read'), undefined);
  view.close(); assert.equal(f.root.textContent, ''); assert.equal(f.closes, 1);
});

test('Updates view keeps an unconfirmed read visibly unread and offers retry', async () => {
  const f = fixture(); f.handle.markRead = async () => { throw new Error('PRIVATE_SOURCE'); };
  const view = await mount(f); await view.ready; button(f, 'Mark as read').emit('click'); await flush();
  assert.ok(button(f, 'Mark as read')); assert.match(f.root.textContent, /did not finish/); assert.doesNotMatch(f.root.textContent, /PRIVATE/);
  view.close();
});

test('Updates controls confirm absolute Off/category/Pod settings while preserving historical rows', async () => {
  const f = fixture(); let prefs = { mode: 'quiet', ownPostReplies: true, pods: {} }; const changes = [];
  f.handle.preferences = async () => ({ data: { preferences: structuredClone(prefs) } });
  f.handle.setPreferences = async change => { changes.push(change); if (change.mode) prefs.mode = change.mode;
    if (Object.hasOwn(change, 'ownPostReplies')) prefs.ownPostReplies = change.ownPostReplies;
    if (change.podId) prefs.pods[change.podId] = { muted: change.muted, epoch: 1 }; };
  const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
  const view = mountCommunityInboxView({ root: f.root, handle: f.handle, podNames: new Map([['pod_friday', 'Friday Pod']]) }); await view.ready;
  button(f, 'Load update settings').emit('click'); await flush();
  button(f, 'Turn Updates off').emit('click'); await flush(); assert.equal(prefs.mode, 'off'); assert.match(f.root.textContent, /Updates: Off/);
  button(f, 'Stop replies to my posts').emit('click'); await flush(); assert.equal(prefs.ownPostReplies, false);
  button(f, 'Mute Friday Pod').emit('click'); await flush(); assert.deepEqual(changes.at(-1), { podId: 'pod_friday', muted: true });
  assert.match(f.root.textContent, /Reply to your post/); assert.match(f.root.textContent, /past updates stay/); view.close();
});

test('Updates loads Pod controls only on demand and retries failed membership checks without using old names', async () => {
  const f = fixture(), changes = [];
  f.item.podId = 'pod_old';
  let loads = 0, prefs = { mode: 'quiet', ownPostReplies: true, pods: {} };
  f.handle.preferences = async () => ({ data: { preferences: structuredClone(prefs), mentionsAvailable: true } });
  f.handle.setPreferences = async change => {
    changes.push(change);
    if (change.mode) prefs.mode = change.mode;
    if (change.podId) prefs.pods[change.podId] = { muted: change.muted };
  };
  const { mountCommunityUpdatesFlow } = await import('./community-updates-flow.mjs');
  const view = mountCommunityUpdatesFlow({ root: f.root, inboxRequests: { open: () => f.handle },
    podNames: new Map([['pod_old', 'Former Pod']]),
    async loadPodNames() {
      if (++loads === 1) throw Error('private failure');
      return new Map([['pod_friday', 'Friday Pod']]);
    } });
  await view.ready;
  assert.equal(loads, 0);
  assert.match(f.root.textContent, /Former Pod/);
  button(f, 'Load update settings').emit('click'); await flush();
  assert.doesNotMatch(f.root.textContent, /Former Pod|private failure/);
  assert.match(f.root.textContent, /Could not check your Pods/);
  button(f, 'Turn Updates off').emit('click'); await flush();
  assert.deepEqual(changes, [{ mode: 'off' }]);
  assert.equal(loads, 1);
  const retry = button(f, 'Retry Pod settings');
  retry.focus(); retry.emit('click'); await flush();
  assert.equal(loads, 2);
  assert.doesNotMatch(f.root.textContent, /Former Pod|Retry Pod settings/);
  assert.match(f.root.textContent, /Updates: Off.*Mentions from Friday Pod/);
  assert.equal(f.document.activeElement, button(f, 'Mute Friday Pod'));
  button(f, 'Mute Friday Pod').emit('click'); await flush();
  assert.deepEqual(changes.at(-1), { podId: 'pod_friday', muted: true });
  assert.ok(button(f, 'Unmute Friday Pod'));
  assert.equal(loads, 2);
  view.close();
});

test('a delayed Pod settings response is discarded after account loss or closure', async () => {
  const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
  for (const lost of ['account', 'closed']) {
    const f = fixture(), pending = deferred();
    f.handle.preferences = async () => ({ data: { preferences: { mode: 'quiet', ownPostReplies: true, pods: {} } } });
    const view = mountCommunityInboxView({ root: f.root, handle: f.handle,
      loadPodNames: () => pending.promise, onUnavailable: () => f.unavailable++ });
    await view.ready;
    button(f, 'Load update settings').emit('click'); await flush();
    if (lost === 'account') f.current = false;
    else view.close();
    pending.release(new Map([['pod_old', 'Former Pod']])); await flush();
    assert.equal(f.root.textContent, '');
    assert.equal(f.closes, 1);
    assert.equal(f.unavailable, Number(lost === 'account'));
  }
});

test('Pod reply setting toggles only the chosen Pod and restores checkbox focus', async () => {
  const f = fixture(), changes = [], pods = {};
  f.handle.preferences = async () => ({ data: { podRepliesAvailable: true,
    preferences: { mode: 'quiet', ownPostReplies: true, pods: structuredClone(pods) } } });
  f.handle.setPreferences = async change => {
    changes.push(change);
    pods[change.podId] = { muted: false, ownPostReplies: change.ownPostReplies };
  };
  const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
  const view = mountCommunityInboxView({ root: f.root, handle: f.handle,
    podNames: new Map([['pod_friday', 'Friday Pod'], ['pod_sunday', 'Sunday Pod']]) });
  await view.ready;
  button(f, 'Load update settings').emit('click'); await flush();
  const checkbox = name => all(f.root).find(node => node.tagName === 'label' && node.textContent === 'Replies to my posts from ' + name).children[0];
  const friday = checkbox('Friday Pod');
  assert.equal(friday.checked, true); assert.equal(checkbox('Sunday Pod').checked, true);
  friday.focus(); friday.checked = false; friday.emit('change'); await flush();
  assert.deepEqual(changes, [{ podId: 'pod_friday', ownPostReplies: false }]);
  assert.equal(checkbox('Friday Pod').checked, false); assert.equal(checkbox('Sunday Pod').checked, true);
  assert.equal(f.document.activeElement, checkbox('Friday Pod'));
  assert.ok(button(f, 'Stop replies to my posts'));
  assert.match(f.root.textContent, /Reply to your post/);
  view.close();
});

test('Updates view replaces pages with bounded older/newer history rather than accumulating a feed', async () => {
  const f = fixture(); f.handle.opened = Promise.resolve(f.page([f.item], 'cursor_next'));
  const view = await mount(f); await view.ready; button(f, 'Older updates').emit('click'); await flush();
  assert.deepEqual(f.histories, [{ cursor: 'cursor_next', limit: 20 }]); assert.doesNotMatch(f.root.textContent, /Reply to your post/);
  assert.ok(button(f, 'Newer updates')); view.close();
});

test('Updates Mark all refreshes the same page and preserves its scroll instead of iterating only rendered rows', async () => {
  const f = fixture(); f.handle.opened = Promise.resolve(f.page([f.item], 'older_cursor')); let marks = 0;
  f.handle.markAllRead = async () => { marks++; }; const view = await mount(f); await view.ready;
  f.handle.history = async input => { f.histories.push(input); return f.page([{ ...f.item, read: marks > 0 }]); };
  button(f, 'Older updates').emit('click'); await flush(); f.root.scrollTop = 81;
  button(f, 'Mark all as read').focus(); button(f, 'Mark all as read').emit('click'); await flush();
  assert.equal(marks, 1); assert.deepEqual(f.histories.at(-1), { cursor: 'older_cursor', limit: 20 }); assert.equal(f.root.scrollTop, 81);
  assert.equal(button(f, 'Mark as read'), undefined); assert.ok(button(f, 'Newer updates'));
  assert.equal(f.document.activeElement, button(f, 'Mark all as read')); view.close();
});

test('Updates view clears private DOM on hidden and ignores a late page', async () => {
  const gate = deferred(), f = fixture(gate.promise), view = await mount(f);
  f.document.hidden = true; f.document.emit('visibilitychange'); gate.release(f.page()); await view.ready;
  assert.equal(f.root.textContent, ''); assert.equal(f.closes, 1); assert.equal(f.unavailable, 1);
});

test('Updates view Back reauthorizes the same page and restores notice focus and scroll', async () => {
  const f = fixture(), view = await mount(f); await view.ready; f.root.scrollTop = 77;
  const origin = view.suspend(f.item.id); assert.equal(f.root.textContent, ''); assert.equal(f.closes, 0);
  f.handle.history = async input => { f.histories.push(input); return f.page([{ ...f.item, read: true }]); };
  await view.resume(origin);
  assert.deepEqual(f.histories, [{ cursor: null, limit: 20 }]); assert.equal(f.root.scrollTop, 77);
  assert.equal(f.document.activeElement.tagName, 'li'); assert.equal(button(f, 'Mark as read'), undefined); view.close();
});

test('Updates Back keeps cached private rows detached until the same-A refresh completes', async () => {
  const f = fixture(), view = await mount(f); await view.ready;
  const origin = view.suspend(f.item.id), gate = deferred(); f.handle.history = () => gate.promise;
  const pending = view.resume(origin); assert.equal(f.root.textContent, '');
  gate.release(f.page([{ ...f.item, read: true }])); await pending;
  assert.match(f.root.textContent, /Reply to your post/); view.close();
});

for (const settlesBeforeBack of [true, false]) {
  test(`Updates Back keeps retained settings in sync when opening settles ${settlesBeforeBack ? 'before' : 'after'} Back`, async () => {
    const f = fixture(), opening = deferred();
    const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
    f.handle.preferences = async () => ({ data: {
      preferences: { mode: 'quiet', ownPostReplies: true, pods: {} }, mentionsAvailable: true,
    } });
    f.handle.history = async () => f.page([{ ...f.item, read: true }]);
    let origin;
    const view = mountCommunityInboxView({ root: f.root, handle: f.handle, podNames: new Map([['pod_friday', 'Friday Pod']]),
      onOpenNotice(id) { origin = view.suspend(id); return opening.promise; } });
    await view.ready;
    button(f, 'Load update settings').emit('click'); await flush();
    const quiet = button(f, 'Turn Updates off');
    const mentions = all(f.root).find(node => node.tagName === 'input');
    assert.deepEqual([quiet.disabled, mentions.disabled], [false, false]);
    button(f, 'Open reply').emit('click');
    assert.equal(f.root.textContent, '');
    assert.deepEqual([quiet.disabled, mentions.disabled], [true, true]);
    if (settlesBeforeBack) { opening.release(); await flush(); }
    await view.resume(origin);
    assert.equal(button(f, 'Turn Updates off'), quiet);
    assert.deepEqual([quiet.disabled, mentions.disabled], [!settlesBeforeBack, !settlesBeforeBack]);
    if (!settlesBeforeBack) { opening.release(); await flush(); }
    assert.deepEqual([quiet.disabled, mentions.disabled], [false, false]);
    view.close();
  });
}

async function flowFixture() {
  const f = fixture(), lease = Object.freeze({ targetAccountId: 'acct_alice' }); f.childCloses = 0; f.draft = false; f.focusedDraft = 0;
  const selection = { targetAccountId: 'acct_alice', data: { podId: 'pod_test', parentId: 'post_' + 'a'.repeat(64), selectedReplyId: 'comment_' + 'b'.repeat(64), entries: [] } }; f.selection = selection;
  f.handle.pinnedLease = () => lease; f.handle.openNotice = async () => selection;
  f.handle.history = async input => { f.histories.push(input); return f.page([{ ...f.item, read: true }]); };
  const { mountCommunityUpdatesFlow } = await import('./community-updates-flow.mjs');
  f.flow = mountCommunityUpdatesFlow({ root: f.root, inboxRequests: { open: () => f.handle },
    discussionsRequests: { fromSelection(captured, saved) { assert.equal(captured, lease); assert.equal(saved, selection); return { close() {} }; } },
    mountDiscussion(options) { f.childOptions = options; options.root.textContent = 'Canonical selected reply';
      return { ready: Promise.resolve(), hasDrafts: () => f.draft, focusDraft: () => f.focusedDraft++, close() { f.childCloses++; options.root.replaceChildren(); } }; } });
  await f.flow.ready; return f;
}

test('Updates flow opens selected Discussions and Back refreshes the same owned page and focus', async () => {
  const f = await flowFixture(); f.root.scrollTop = 55;
  button(f, 'Open reply').emit('click'); await flush(); assert.ok(f.childOptions.selectedReply);
  assert.match(f.root.textContent, /Canonical selected reply/); assert.ok(button(f, 'Back to Updates'));
  assert.equal(f.flow.back(), true); await flush();
  assert.equal(f.childCloses, 1); assert.deepEqual(f.histories, [{ cursor: null, limit: 20 }]);
  assert.equal(f.document.activeElement.tagName, 'li'); assert.equal(f.root.scrollTop, 55); assert.equal(f.flow.back(), false);
  f.flow.close(); assert.equal(f.root.textContent, '');
});

test('Updates Back keeps a child draft intact until it is posted or explicitly cleared', async () => {
  const f = await flowFixture(); button(f, 'Open reply').emit('click'); await flush(); f.draft = true;
  f.flow.back(); await flush(); assert.equal(f.childCloses, 0); assert.equal(f.focusedDraft, 1);
  assert.match(f.root.textContent, /draft is still here/); f.flow.close();
});

test('Updates flow ignores an owned target response after close', async () => {
  const f = await flowFixture(), gate = deferred(); f.handle.openNotice = () => gate.promise;
  button(f, 'Open reply').emit('click'); f.flow.close(); gate.release(f.selection); await flush();
  assert.equal(f.childOptions, undefined); assert.equal(f.root.textContent, '');
});

test('an old selected-child unavailable callback cannot retire the returned Updates page', async () => {
  const f = await flowFixture(); button(f, 'Open reply').emit('click'); await flush();
  const previous = f.childOptions; f.flow.back(); await flush(); previous.onUnavailable(); await flush();
  assert.ok(button(f, 'Open reply')); assert.equal(f.current, true); f.flow.close();
});

test('device alerts check actual Pod choices before browser permission and always allow disabling', async () => {
  const f = fixture(), changes = [], permissions = [];
  const win = f.document.defaultView;
  win.Notification = { requestPermission: async () => { permissions.push(true); return 'denied'; } };
  win.PushManager = {}; win.navigator = { serviceWorker: {} };
  const device = { enabled: true, generation: 1, categories: ['pod-mention'], publicKey: 'fixture' };
  f.handle.pushState = async () => device;
  f.handle.setPush = async (enabled, generation) => { changes.push({ enabled, generation }); return { ...device, enabled, categories: [] }; };
  f.handle.preferences = async () => ({ data: { mentionsAvailable: true, friendlyChallengesAvailable: true,
    privateInvitationsAvailable: false, podRepliesAvailable: true, preferences: { mode: 'quiet', ownPostReplies: true, pods: {
      pod_friday: { muted: true, mentions: true },
      pod_sunday: { muted: false, friendlyChallenges: true, ownPostReplies: false, privateInvitations: true },
    } } } });
  const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
  const view = mountCommunityInboxView({ root: f.root, handle: f.handle,
    podNames: new Map([['pod_friday', 'Friday Pod'], ['pod_sunday', 'Sunday Pod']]) });
  await view.ready;
  button(f, 'Load update settings').emit('click'); await flush();
  const choice = kind => all(f.root).find(node => node.value === kind);
  assert.equal(choice('pod-mention').checked, true);
  choice('pod-reply').checked = choice('pod-invitation').checked = true;
  button(f, 'Save alerts on this device').emit('click'); await flush();
  assert.match(f.root.textContent, /unmuted Pod first/);
  assert.equal(permissions.length, 0);
  choice('pod-friendly-challenge').checked = true;
  button(f, 'Save alerts on this device').emit('click'); await flush();
  assert.equal(permissions.length, 1); assert.deepEqual(changes, []);
  button(f, 'Turn off device alerts').emit('click'); await flush();
  assert.deepEqual(changes, [{ enabled: false, generation: 1 }]); view.close();
});

for (const browser of ['enrolled', 'different', 'conflict', 'signed out', 'new enrollment', 'enrolled elsewhere']) test('save alerts with an existing subscription · ' + browser, async () => {
  const f = fixture(), win = f.document.defaultView, edits = [], replacements = [];
  const device = { enabled: true, generation: 3, categories: ['pod-mention'], publicKey: 'B' + 'a'.repeat(86) };
  const saved = { ...device, generation: 4, categories: ['pod-reply'] };
  let current = { endpoint: 'fixture-current', unsubscribe: async () => { replacements.push('unsubscribe'); current = null; } };
  const manager = { getSubscription: async () => current, subscribe: async () => {
    replacements.push('subscribe'); return { endpoint: 'fixture-new' };
  } };
  win.Notification = { requestPermission: async () => 'granted' }; win.atob = atob; win.PushManager = {};
  win.navigator = { serviceWorker: { getRegistration: async () => ({ pushManager: manager }) } };
  win.crypto = { subtle: { digest: async (_, bytes) => { assert.equal(new TextDecoder().decode(bytes), 'fixture-current'); return new Uint8Array(32); } } };
  let reads = 0;
  const disabled = browser === 'new enrollment' || browser === 'enrolled elsewhere';
  f.handle.pushState = async () => {
    reads++;
    if (browser === 'enrolled elsewhere' && reads > 1) return saved;
    return disabled ? { ...device, enabled: false, categories: [] } : device;
  };
  f.handle.preferences = async () => ({ data: { preferences: { mode: 'quiet', ownPostReplies: true, pods: {} } } });
  f.handle.setPushCategories = async (...args) => {
    edits.push(args);
    if (browser === 'signed out') f.current = false;
    if (browser === 'conflict') throw { code: 'UPDATES_PUSH_CHANGED', message: 'Device alerts changed.' };
    return browser === 'enrolled' ? saved : null;
  };
  f.handle.setPush = async (...args) => { replacements.push(args); return saved; };
  const { mountCommunityInboxView } = await import('./community-inbox-view.mjs');
  const view = mountCommunityInboxView({ root: f.root, handle: f.handle, podNames: new Map([['pod_friday', 'Friday Pod']]) });
  await view.ready;
  button(f, 'Load update settings').emit('click'); await flush();
  all(f.root).find(el => el.value === 'pod-mention').checked = false;
  all(f.root).find(el => el.value === 'pod-reply').checked = true;
  button(f, 'Save alerts on this device').emit('click'); await flush();
  assert.deepEqual(edits, disabled ? [] : [[3, '0'.repeat(64), ['pod-reply']]]);
  assert.deepEqual(replacements, browser === 'different' || browser === 'new enrollment' ? ['unsubscribe', 'subscribe',
    [true, 3, { endpoint: 'fixture-new', categories: ['pod-reply'], syncGames: true }]] : []);
  if (browser === 'enrolled' || browser === 'different') assert.match(f.root.textContent, /Device alerts saved/);
  if (browser === 'conflict' || browser === 'enrolled elsewhere') assert.match(f.root.textContent, /Device alerts changed/);
  view.close();
});

test('quiet hours can be saved and cleared independently of alert enrollment and category drafts', async () => {
  const f = fixture(), changes = [];
  let device = { enabled: true, generation: 3, categories: ['pod-mention'], publicKey: 'fixture' };
  f.handle.pushState = async () => device;
  f.handle.preferences = async () => ({ data: { preferences: { mode: 'quiet', ownPostReplies: true, pods: {} } } });
  f.handle.setQuietHours = async (generation, hours) => {
    changes.push({ generation, hours });
    device = { ...device, generation: generation + 1, quietHours: hours };
    return device;
  };
  const view = await mount(f); await view.ready;
  button(f, 'Load update settings').emit('click'); await flush();
  const times = () => all(f.root).filter(el => el.type === 'time');
  const [start, end] = times();
  assert.equal(button(f, 'Turn off quiet hours').hidden, true);
  const draft = all(f.root).find(el => el.value === 'pod-reply'); draft.checked = true;
  start.value = end.value = '23:45';
  button(f, 'Save quiet hours').emit('click'); await flush();
  assert.match(f.root.textContent, /different start/); assert.deepEqual(changes, []);
  end.value = '07:15';
  button(f, 'Save quiet hours').emit('click'); await flush();
  assert.deepEqual(changes, [{ generation: 3, hours: { start: '23:45', end: '07:15', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } }]);
  assert.match(f.root.textContent, /Every day from/);
  assert.equal(times()[0].value, '23:45'); assert.equal(times()[1].value, '07:15');
  assert.equal(button(f, 'Turn off quiet hours').hidden, false);
  assert.equal(all(f.root).find(el => el.value === 'pod-reply').checked, true);
  button(f, 'Turn off quiet hours').emit('click'); await flush();
  assert.deepEqual(changes.at(-1), { generation: 4, hours: null });
  assert.equal(button(f, 'Turn off quiet hours').hidden, true);
  assert.ok(button(f, 'Turn off device alerts'));
  view.close();
});
