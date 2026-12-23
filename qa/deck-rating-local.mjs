// Local-only integration check. Start the separate worker first. Never opens a real account.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AccountHistory, MemoryAccountHistoryStore } from '../server/src/account-history.js';
import { createRealtimeServer } from '../server/src/app.js';
import { deckRatingFromEnvironment } from '../server/src/community-deck-rating.js';
import { Competitions } from '../server/src/competitions.js';
import { PodGroupRegistry } from '../server/src/pod-group-registry.js';
import { TrackerSetupStore } from '../server/src/tracker-setup-store.js';

const rate = deckRatingFromEnvironment(process.env);
assert(rate, 'Configure the local rating engine');
const [stock, , tuned] = JSON.parse(await readFile(process.argv[2], 'utf8'));
const text = d => ['Commander', ...d.cards.filter(c => c.commander).map(c => '1 ' + c.name),
  'Deck', ...d.cards.filter(c => !c.commander).map(c => c.quantity + ' ' + c.name)].join('\n');
const store = new MemoryAccountHistoryStore();
const history = new AccountHistory({ store });
const accountId = await history.ensureAccount('owner');
const deck = await history.createDeck(accountId, { name: 'Chaos Incarnate', commanderName: 'Kardur, Doomscourge' });
let reads = 0;
const original = store.read.bind(store);
store.read = (...args) => { reads++; return original(...args); };
const registry = new PodGroupRegistry({ store }), setups = new TrackerSetupStore({ store, authorize: () => false });
const competitions = new Competitions({ store, podContentEraser: registry, podOwnershipEnabled: false });
const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, accountHistory: history,
  accountVerifier: { verify: async () => ({ providerSubject: 'owner' }) },
  nearbyTestManifest: { areas: ['fixture-salem'], accounts: [{ providerSubject: 'owner', accountId }] },
  competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups },
  podConversationEnabled: true, podFeedEnabled: true, communitySocialTestEnabled: true, deckRating: rate });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
try {
  async function post(op, revision, extra = {}, status = 200) {
    reads = 0;
    const start = performance.now();
    const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/community/social/' + op, {
      method: 'POST', headers: { authorization: 'Bearer owner', 'x-account-target': accountId, 'content-type': 'application/json' },
      body: JSON.stringify({ deckId: deck.deckId, revision, ...extra }), signal: AbortSignal.timeout(6000) });
    assert.equal(res.status, status);
    const { data } = await res.json();
    console.log(op, revision, status, reads, 'memory reads', Math.round(performance.now() - start), 'ms');
    return data;
  }
  const save = (revision, d) => post('set-deck-list', revision, { action: 'save', text: text(d) });
  await save(0, stock);
  const before = await post('deck-rating', 1);
  assert.equal(before.rating.modeled, 0);
  assert.deepEqual(await post('deck-rating', 1), before);
  await save(1, tuned);
  await post('deck-rating', 1, {}, 409);
  const after = await post('deck-rating', 2);
  assert(after.rating.power > before.rating.power && after.rating.by8 > 0);
  assert.deepEqual(before.rating.explanation.pairs, []);
  assert.deepEqual(after.rating.explanation.pairs, [['Exquisite Blood', 'Sanguine Bond']]);
  assert.equal(after.rating.explanation.eligibleTutors, 4);
  assert(Math.abs(after.rating.explanation.points.reduce((sum, p) => sum + p, 0) - after.rating.power) < 0.503);
  assert.deepEqual(await post('deck-rating', 2), after);
  console.log('Rating before and after tuning', before.rating.power, after.rating.power);
  assert.equal((await rate('1 Sol Ring')).reason, 'commander');
  if (process.env.CHECK_RATING_RESTART) {
    console.log('stop engine');
    const { createInterface } = await import('node:readline');
    const signals = createInterface({ input: process.stdin });
    for await (const command of signals) {
      if (command === 'offline') {
        assert.equal((await post('deck-rating', 2)).rating, null);
        console.log('restart engine');
      } else if (command === 'legacy') {
        const { explanation, ...summary } = after.rating;
        assert.deepEqual(await post('deck-rating', 2), { ...after, rating: { ...summary, engine: '2.0.0' } });
        console.log('restore engine');
      } else if (command === 'ready') {
        assert.deepEqual(await post('deck-rating', 2), after);
        console.log('recovered');
        break;
      }
    }
  }
} finally {
  app.closePrivateChallengeLive();
  app.server.closeAllConnections();
  await new Promise(resolve => app.server.close(resolve));
}
