import assert from 'node:assert/strict';
import test from 'node:test';
import { startFourPlayers } from './community-four-players.mjs';

const requests = '/api/community/nearby/requests/';
const seats = '/api/community/external-attendance/';
const directions = 'Use the green door at the fictional venue.';
const content = page => page.locator('#competitionContent');
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const textbox = (scope, name) => scope.getByRole('textbox', { name, exact: true });
const close = page => page.locator('#competitionClose').click();

async function restore(page, origin, id, { firstVisit = false } = {}) {
  // Arm the account check before a new tab's first navigation. An immediate
  // reload can race the initial response and discard its body.
  const options = { waitUntil: 'domcontentloaded' };
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/account/deletion-context' && r.request().method() === 'GET'),
    firstVisit ? page.goto(origin, options) : page.reload(options),
  ]);
  assert.equal(response.status(), 200);
  const { context } = await response.json();
  assert.equal(context.available, true);
  assert.equal(context.targetAccountId, id);
  await page.getByText('Signed in', { exact: true }).waitFor();
}

async function post(page, path, control) {
  await control.waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST'),
    control.click(),
  ]);
  const result = await response.json();
  assert.equal(response.status(), 200, path + ' ' + result.error?.code);
  assert.equal(response.headers()['cache-control'], 'no-store');
  return { data: result.data, input: response.request().postDataJSON() };
}

async function hostPanel(page) {
  await button(page, 'My Pods').click();
  const scope = content(page);
  await button(scope, /Private Cedar Pod/).click();
  await button(scope, 'Discussions').click();
  const article = scope.getByRole('article').filter({ has: page.getByText('Cedar Commander', { exact: true }) });
  await button(article, 'Manage seats').click();
  const panel = page.getByRole('region', { name: 'Planned-game seats', exact: true });
  await panel.waitFor();
  return panel;
}

async function send(page, sender, target, recipient, planned, plan) {
  const scope = content(page);
  await button(page, 'Nearby').click();
  if (target === 'pod') await button(scope, 'Pods').click();
  const card = scope.getByRole('article').filter({ has: page.getByRole('heading', { name: recipient, exact: true }) });
  await button(card, 'Challenge').click();
  await button(scope, planned ? 'Invite to a planned game' : 'Set up a game').click();
  if (planned) {
    await scope.getByLabel('Plan Pod', { exact: true }).selectOption({ label: 'Private Cedar Pod' });
    await button(scope, 'Cedar Commander').click();
  }
  if (sender === 'pod') {
    await scope.getByLabel('Send as', { exact: true }).selectOption('pod');
    await scope.getByLabel('Pod to represent', { exact: true }).selectOption({ label: 'Private Cedar Pod' });
    await textbox(scope, 'Pod name shown in this request').fill('Cedar players');
  }
  await textbox(scope, 'Your private name').fill(sender === 'self' && !planned ? 'Rowan' : 'Mira');
  await textbox(scope, 'Message').fill('Would you like to play Commander?');
  await button(scope, 'Review request').click();
  await scope.getByText('To: ' + recipient, { exact: true }).waitFor();
  const { data, input } = await post(page, requests + 'send', button(scope, 'Send request'));
  assert.deepEqual(input.sender, sender === 'pod' ? { kind: sender, podId: plan.podId } : { kind: sender });
  assert.equal(input.target.kind, target);
  assert.deepEqual(input.plan, planned ? plan : undefined);
  assert.equal(data.request.status, 'pending');
  assert.equal(data.request.recipientLabel, recipient);
  assert.equal(data.request.mode, planned ? 'planned' : 'arrange');
  return data.request.id;
}

async function accept(page, id, eligible) {
  const scope = content(page);
  await button(page, 'Nearby').click();
  let list = await post(page, requests + 'pending', button(scope, 'Requests'));
  for (let i = 0; i < 4 && !list.data.requests.some(row => row.id === id); i++) {
    const cursor = list.data.nextCursor;
    assert.ok(cursor, 'Expected request is missing from the recipient inbox');
    list = await post(page, requests + 'pending', button(scope, 'More requests'));
    assert.deepEqual(list.input.cursor, cursor);
  }
  assert.ok(list.data.requests.some(row => row.id === id && row.role === 'recipient'));
  const item = scope.locator('[data-request-id="' + id + '"]');
  const opened = await post(page, requests + 'open', button(item, 'Open request'));
  assert.equal(opened.data.request.id, id);
  assert.equal(opened.data.request.status, 'pending');
  assert.equal(opened.data.request.canCheckGameSeats, undefined);
  const accepted = await post(page, requests + 'accept', button(scope, 'Accept'));
  assert.equal(accepted.data.request.id, id);
  assert.equal(accepted.data.request.status, 'accepted');
  assert.equal(Boolean(accepted.data.request.canCheckGameSeats), eligible);
  await button(scope, 'Reply').waitFor();
  assert.equal(await button(scope, 'Check game seats').count(), Number(eligible));
  const visible = JSON.stringify([opened.data, accepted.data, await scope.innerText()]);
  for (const value of [directions, 'Private Cedar location', 'Private Cedar Pod']) assert.ok(!visible.includes(value));
}

async function reply(page, peer, id, text) {
  await textbox(content(page), 'Reply').fill(text);
  const sent = await post(page, requests + 'reply', button(content(page), 'Reply'));
  assert.equal(sent.data.request.id, id);
  const refreshed = await post(peer, requests + 'open', button(content(peer), 'Refresh request'));
  assert.equal(refreshed.data.request.id, id);
  assert.equal(refreshed.data.request.replies.at(-1).text, text);
  assert.equal(refreshed.data.request.replies.at(-1).isMine, false);
  await content(peer).getByText(text, { exact: true }).waitFor();
}

async function confirmSeat(host, guest, hostPath, id) {
  const scope = content(guest);
  const first = await post(guest, seats + 'open', button(scope, 'Check game seats'));
  assert.equal(first.input.inviteId, id);
  assert.equal(first.data.seat.state, 'none');
  assert.equal(first.data.logistics, null);
  const asked = await post(guest, seats + 'change', button(scope, 'Request a seat'));
  assert.equal(asked.data.seat.state, 'requested');
  assert.equal(asked.data.logistics, null);
  await scope.getByText('Waiting for the host to confirm your seat.', { exact: true }).waitFor();
  assert.ok(!(await scope.innerText()).includes(directions));
  const panel = await hostPanel(host);
  const state = await post(host, hostPath + 'state', button(panel, 'Check seats'));
  assert.equal(state.data.occupied, 0);
  assert.equal(state.data.requests.length, 1);
  const reference = state.data.requests[0].externalId.slice(-12).toUpperCase().match(/.{4}/g).join('-');
  await scope.getByText('Your seat reference is ' + reference).waitFor();
  const confirmed = await post(host, hostPath + 'change', button(panel, 'Confirm seat for Guest ' + reference));
  assert.equal(confirmed.input.externalId, state.data.requests[0].externalId);
  assert.equal(confirmed.data.occupied, 1);
  return panel;
}

async function checkSeat(host, guest, hostPath, id) {
  const panel = await confirmSeat(host, guest, hostPath, id);
  const scope = content(guest);
  const after = await post(guest, seats + 'open', button(scope, 'Check seats'));
  assert.equal(after.data.seat.state, 'confirmed');
  assert.equal(after.data.logistics, directions);
  await scope.getByText('Private meeting details · ' + directions, { exact: true }).waitFor();
  assert.equal(await scope.getByText('Your seat reference is').count(), 0);
  const withdrawn = await post(guest, seats + 'change', button(scope, 'Withdraw seat'));
  assert.equal(withdrawn.data.seat.state, 'withdrawn');
  assert.equal(withdrawn.data.logistics, null);
  await button(scope, 'Request a seat').waitFor();
  assert.ok(!(await scope.innerText()).includes(directions));
  const released = await post(host, hostPath + 'state', button(panel, 'Check seats'));
  assert.equal(released.data.occupied, 0);
  assert.deepEqual(released.data.requests, []);
  await close(host);
}

// Desktop simulation of a background/foreground cycle with an old response in transit.
async function visibility(page, hidden) {
  await page.evaluate(value => {
    Object.defineProperties(document, {
      hidden: { configurable: true, value },
      visibilityState: { configurable: true, value: value ? 'hidden' : 'visible' },
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function secondTab(page, origin, id) {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(12000);
  await restore(tab, origin, id, { firstVisit: true });
  return tab;
}

test('A delayed seat check cannot restore private directions after withdrawal in another tab', { timeout: 150000 }, async t => {
  const { pages: { Mira, Nico }, ids, plan, origin } = await startFourPlayers(t);
  const other = await secondTab(Nico, origin, ids.Nico);
  const hostPath = '/api/competitions/pods/' + plan.podId + '/conversation/plans/' + plan.planId + '/attendance/';
  const settings = (await hostPanel(Mira)).getByRole('form', { name: 'Seat settings' });
  await settings.getByLabel('Player capacity').fill('1');
  await settings.getByLabel('Private meeting details').fill(directions);
  await post(Mira, hostPath + 'change', button(settings, 'Save seat settings'));
  await close(Mira);
  const id = await send(Mira, 'pod', 'player', 'Nico', true, plan);
  await close(Mira);
  await accept(Nico, id, true);
  await confirmSeat(Mira, Nico, hostPath, id);
  await button(other, 'Nearby').click();
  await button(content(other), 'Requests').click();
  await button(content(other).locator('[data-request-id="' + id + '"]'), 'Open request').click();
  await button(content(other), 'Check game seats').click();
  await content(other).getByText('Private meeting details · ' + directions, { exact: true }).waitFor();
  const delayed = Promise.withResolvers(), release = Promise.withResolvers();
  let reads = 0;
  await Nico.route(origin + seats + 'open', async route => {
    if (++reads > 1) return route.continue();
    const response = await route.fetch({ maxRedirects: 0 });
    delayed.resolve((await response.json()).data);
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await button(content(Nico), 'Check seats').click();
    assert.equal((await delayed.promise).logistics, directions);
    await visibility(Nico, true);
    const withdrawal = await post(other, seats + 'change', button(content(other), 'Withdraw seat'));
    assert.equal(withdrawal.data.seat.state, 'withdrawn');
    await visibility(Nico, false);
  } finally { release.resolve(); }
  await button(content(Nico), 'Check seats').waitFor();
  assert.ok(!(await content(Nico).innerText()).includes(directions), 'Stale private directions returned');
  await button(content(Nico), 'Request a seat').waitFor();
  assert.equal(reads, 2);
});

test('A returning Playing Now owner sees a withdrawal made in another tab', { timeout: 45000 }, async t => {
  const { pages: { Mira, Nico }, origin, ids } = await startFourPlayers(t, { playingNow: true });
  const other = await secondTab(Mira, origin, ids.Mira);
  await button(Mira, 'Playing Now').click();
  await button(Mira, 'Start playing now').click();
  const link = await textbox(Mira, 'Playing Now link').inputValue();
  assert.equal(new URL(link).origin, origin);
  await Nico.goto(link);
  await Nico.getByText('Playing now.', { exact: true }).waitFor();
  await visibility(Mira, true);
  await visibility(Nico, true);
  await button(other, 'Playing Now').click();
  await button(other, 'Withdraw status').click();
  await other.getByText('Your Playing Now status is off.', { exact: true }).waitFor();
  await visibility(Mira, false);
  await visibility(Nico, false);
  await Nico.getByText('This Playing Now status is unavailable.', { exact: true }).waitFor();
  assert.equal(await textbox(Mira, 'Playing Now link').count(), 0, 'Old link still offered on return');
  await Mira.getByText('Your Playing Now status is off.', { exact: true }).waitFor();
});

for (const mode of ['arrange', 'planned']) {
  test('Four local players • ' + mode + ' • all four Nearby directions', { timeout: 300000 }, async t => {
    const { pages, ids, plan, origin } = await startFourPlayers(t);
    const { Mira, Rowan, Jules, Nico } = pages;
    const planned = mode === 'planned';
    assert.equal(new Set(Object.values(pages).map(page => page.context())).size, 4);
    await Promise.all(Object.entries(pages).map(([name, page]) => restore(page, origin, ids[name])));
    const hostPath = '/api/competitions/pods/' + plan.podId + '/conversation/plans/' + plan.planId + '/attendance/';
    if (planned) {
      const settings = (await hostPanel(Mira)).getByRole('form', { name: 'Seat settings' });
      await settings.getByLabel('Player capacity').fill('1');
      await settings.getByLabel('Private meeting details').fill(directions);
      await post(Mira, hostPath + 'change', button(settings, 'Save seat settings'));
      await close(Mira);
    }

    const seen = new Set();
    for (const sender of ['self', 'pod']) for (const target of ['pod', 'player']) {
      const from = sender === 'self' && !planned ? Rowan : Mira;
      const recipient = target === 'pod' ? 'River players' : sender === 'self' ? 'Jules' : 'Nico';
      const to = recipient === 'Nico' ? Nico : Jules;
      const eligible = planned && target === 'player';
      const topic = mode + ' ' + sender + ' to ' + target;
      await t.test(topic + (eligible ? ' with host-confirmed seat and withdrawal' : ''), async () => {
        const id = await send(from, sender, target, recipient, planned, plan);
        assert.ok(!seen.has(id));
        seen.add(id);
        await accept(to, id, eligible);
        await reply(to, from, id, 'Yes to ' + topic);
        await reply(from, to, id, 'Thanks for confirming ' + topic);
        await close(from);
        if (eligible) await checkSeat(Mira, to, hostPath, id);
        await close(to);
      });
    }
    await Nico.locator('#homeSignOutButton').click();
    await Nico.getByText('Signed out', { exact: true }).waitFor();
    await Nico.reload({ waitUntil: 'domcontentloaded' });
    await Promise.all(['Mira', 'Rowan', 'Jules'].map(name => restore(pages[name], origin, ids[name])));
    await Nico.getByText('Signed out', { exact: true }).waitFor();
    assert.ok(await Nico.locator('#myGamesButton').isDisabled());
  });
}

async function publish(page, name) {
  await textbox(page, 'Public name').fill(name);
  await textbox(page, 'Short introduction').fill('We play casual precons.');
  await page.getByRole('textbox', { name: /^City or region/ }).fill('Fixture North');
  await button(page, 'Review introduction').click();
  await button(page, 'Publish introduction').click();
  await page.getByText('Introduction published.', { exact: true }).waitFor();
  const link = await textbox(page, 'Introduction link').inputValue();
  assert.equal(new URL(link).origin, new URL(page.url()).origin);
  assert.match(new URL(link).hash, /^#introduction=introduction_[a-f0-9]{64}$/);
  return link;
}

test('Private follows require fresh consent after republication and blocking is scoped to the pair', { timeout: 90000 }, async t => {
  const { pages: { Mira, Rowan, Jules, Nico }, origin, ids } = await startFourPlayers(t);
  await button(Jules, 'Public introduction').click();
  const link = await publish(Jules, 'Jules at the river');
  async function view(page) {
    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await button(page, 'Follow').waitFor();
  }
  async function saved(page, control, expected) {
    const { data } = await post(page, '/api/community/follows/saved', button(page, control));
    assert.deepEqual(data.cards.map(card => card.introduction.displayName), expected);
    if (expected.length) await button(page, 'Open introduction').waitFor();
    else await page.getByText('No active followed introductions on this page.', { exact: true }).waitFor();
  }
  await view(Nico);
  await button(Nico, 'Follow').click();
  await button(Nico, 'Unfollow').waitFor();
  await saved(Nico, 'Following', ['Jules at the river']);
  await view(Rowan);
  await saved(Rowan, 'Following', []);
  assert.equal(await publish(Jules, 'Jules weekend games'), link);
  await saved(Nico, 'Refresh following', ['Jules weekend games']);
  await button(Jules, 'Withdraw introduction').click();
  await Jules.getByText('Introduction withdrawn. It is private.', { exact: true }).waitFor();
  await saved(Nico, 'Refresh following', []);
  assert.equal(await publish(Jules, 'Jules weekend games'), link);
  await saved(Nico, 'Refresh following', []);
  await view(Nico);
  await button(Nico, 'Follow').click();
  await button(Nico, 'Unfollow').waitFor();
  await button(Nico, 'Block player').click();
  await button(Nico, 'Confirm block').click();
  await Nico.getByRole('heading', { name: 'Player blocked' }).waitFor();
  await saved(Nico, 'Following', []);
  for (const [name, player] of [['Nico', Nico], ['Jules', Jules]]) {
    await restore(player, origin, ids[name]);
    await button(player, 'Nearby').click();
    await content(player).getByText('No eligible players in this area window.', { exact: true }).waitFor();
  }
  await button(Mira, 'Nearby').click();
  for (const name of ['Nico', 'Jules']) await content(Mira).getByRole('heading', { name, exact: true }).waitFor();
});

test('Only the designated reviewer can handle an introduction report and revisit the decision', { timeout: 90000 }, async t => {
  const { pages: { Mira, Rowan, Jules, Nico }, origin, ids } = await startFourPlayers(t, { reviewIntroductions: true });
  const reports = '/api/community/introduction-reports/';
  await button(Jules, 'Public introduction').click();
  const link = await publish(Jules, 'Jules at the river');
  await Nico.goto(link);
  await button(Nico, 'Report introduction').click();
  await Nico.getByRole('radio', { name: 'Spam', exact: true }).check();
  const { data: { report: { reportId } } } = await post(Nico, reports + 'submit', button(Nico, 'Submit report'));
  const review = await textbox(Nico, 'Report review link').inputValue();
  assert.equal(new URL(review).origin, origin);
  assert.equal(new URL(review).hash, '#introduction-report=' + reportId);
  async function readReport(page, status) {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === reports + 'detail'),
      page.goto(review, { waitUntil: 'domcontentloaded' }),
    ]);
    assert.equal(response.status(), status);
    assert.equal(response.headers()['cache-control'], 'no-store');
    const body = await response.json();
    if (status === 200) {
      assert.equal(body.targetAccountId, ids.Rowan);
      for (const id of Object.values(ids)) assert.ok(!JSON.stringify(body.data).includes(id));
    }
    return body;
  }
  assert.deepEqual(await readReport(Mira, 403), {
    error: { code: 'INTRODUCTION_REPORT_FORBIDDEN', message: 'Public introduction report is unavailable.' },
  });
  await Mira.getByText('This introduction report is unavailable.', { exact: true }).waitFor();
  assert.equal(await button(Mira, 'Hide introduction').count(), 0);
  assert.equal(await button(Mira, 'Decline report').count(), 0);
  const { data: { report } } = await readReport(Rowan, 200);
  assert.equal(report.reportId, reportId);
  assert.equal(report.reason, 'spam');
  assert.equal(report.state, 'open');
  await button(Rowan, 'Hide introduction').click();
  const hidden = await post(Rowan, reports + 'decide', button(Rowan, 'Confirm hide'));
  assert.deepEqual(hidden.data.report, { reportId, state: 'hidden' });
  await restore(Rowan, origin, ids.Rowan);
  const retained = (await readReport(Rowan, 200)).data.report;
  assert.equal(retained.reportId, reportId);
  assert.equal(retained.state, 'hidden');
  await Nico.goto(link);
  await Nico.getByText(/^This introduction is unavailable\. Any earlier Follow/).waitFor();
});
