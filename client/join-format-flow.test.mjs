import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const associationSource = app.slice(app.indexOf('function currentPersonalAccess()'), app.indexOf('function retireAccountView('))
  + app.slice(app.indexOf('async function personalAccountToken('), app.indexOf('async function personalFetch('))
  + app.slice(app.indexOf('const SEAT_ASSOCIATION_NOTICE'), app.indexOf('// End account recovery host.'));
for (const format of ['commander', 'casual', 'custom']) test(`${format} join offers only the applicable final step`, () => {
  const nodes = new Map(); let step = null, submissions = 0;
  const element = () => ({ hidden: false, textContent: 'Next: commander', previousElementSibling: {}, addEventListener(type, fn) { this.click = fn; }, requestSubmit() { submissions++; } });
  const context = createContext({ joinGameFormat: format, setupDecks: [], selectedGameFormat: () => 'commander',
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); }, $$: () => [],
    dom: { createCommanderNames: element(), createDeckField: {}, joinCommanderNames: element(), joinDeckField: {}, joinSeat: {} },
    showJoinStep: next => { step = next; },
  });
  const start = app.indexOf('function updateFormatSetup()');
  runInContext(app.slice(start, app.indexOf('\n', start)), context);
  const line = app.match(/^\$\('#joinStepTwoNext'\).*$/m)?.[0]; runInContext(line, context);
  context.updateFormatSetup(); nodes.get('#joinStepThreeNext').click();
  assert.equal(nodes.get('#joinStepThreeNext').textContent, format === 'commander' ? 'Next: commander' : 'Claim this seat');
  assert.equal(step, format === 'commander' ? 4 : null); assert.equal(submissions, format === 'commander' ? 0 : 1);
});
for (const format of ['casual', 'custom']) for (const accessStatus of ['guest', 'authorized']) test(`${format} claim does not submit stale hidden partner fields from a previous Commander Table${accessStatus === 'authorized' ? ' with a paired authorized account' : ''}`, async () => {
  let submit, claimed;
  const paired = Object.freeze({ uid: 'fixture-player', token: 'paired-format-token', sessionKey: Object.freeze({}) });
  const context = createContext({ joinGameFormat: format, joinSeatRecovery: null, joinSubmitAttempt: null, joinSetupRevision: 0, uncertainJoinTables: new Map(),
    $: selector => selector === '#joinForm' ? { addEventListener(type, fn) { submit = fn; } } : { value: selector === '#podCode' ? 'ABC123' : 'P2' },
    FormData: class { get(key) { return key === 'joinCommanderCount' ? '2' : 'Player'; } },
    dom: { joinCommanderNames: {}, joinSeat: { value: 'P2' }, joinSeatView: { hidden: false }, joinSeatClaim: {} },
    commanderNamesFromForm: () => ['STALE_A', 'STALE_B'], commanderColorsFromFields: () => [['R'], ['G']],
    personalSession: paired, discoveredTarget: 'acct_format', accountDeleteView: null, pendingSeatAssociation: null, awardProfileEpoch: 0, accountHostEpoch: 0, accountViewGeneration: 0,
    competitionHub: { seatBindingIntent: () => null },
    accountRecovery: { currentAccess: () => ({ status: accessStatus, uid: paired.uid, targetAccountId: 'acct_format' }) },
    isAccountSessionCurrent: session => session?.uid === paired.uid && session.sessionKey === paired.sessionKey,
    currentAccountSession: async () => { assert.equal(accessStatus, 'authorized', 'A guest join does not request a personal token.'); return paired; },
    accountRecoveryError: code => Object.assign(new Error('Synthetic account recovery.'), { code }),
    showError(error) { throw error; }, showSharedGame() {},
    transport: { inspectRoom: async () => ({ snapshot: { seats: [{ claimed: true }, { claimed: false }] } }),
      async claimRoom(request) { claimed = { ...request, accountToken: request.accountTokenAtClaim() }; return { snapshot: {} }; } },
  });
  const joinStart = app.indexOf('function currentJoinAttempt(');
  runInContext(associationSource + '\n' + app.slice(joinStart, app.indexOf('function renderCommanderTaxDialog()', joinStart)), context);
  runInContext(app.match(/^\$\('#joinForm'\).*$/m)?.[0], context);
  await submit({ preventDefault() {}, currentTarget: {} });
  assert.equal(claimed.commanderCount, 1); assert.deepEqual([...claimed.commanderNames], ['']);
  assert.equal(claimed.commanderColors.length, 1); assert.equal(claimed.commanderColors[0].length, 0);
  assert.equal(claimed.accountToken, accessStatus === 'authorized' ? paired.token : null);
});
