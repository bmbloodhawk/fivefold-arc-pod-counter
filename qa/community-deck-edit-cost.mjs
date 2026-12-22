// Local synthetic workload only. Count logical REST body bytes, excluding
// headers, transport compression, retries, cross-worker streams and billing.
import assert from 'node:assert/strict';
import { startCompetitionRestFixture } from './competition-rest-fixture.mjs';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../server/src/account-history.js';
import { FirebasePlaytestLedger } from '../server/src/playtest-ledger.js';
import { createNearbyDiscovery } from '../server/src/community-nearby-service.js';
import { createCommunitySocial } from '../server/src/community-social-http.js';

const db = await startCompetitionRestFixture();
try {
  let stats;
  const ledger = new FirebasePlaytestLedger({
    databaseUrl: db.url, clientEmail: 'fixture@example.invalid', privateKey: 'local',
    async fetchImpl(url, init) {
      assert.equal(new URL(url).origin, db.url);
      const response = await fetch(url, init);
      if (stats) {
        stats.calls++;
        if (url.includes('/private-deck-lists-v1/')) {
          if ((init.method ?? 'GET') === 'GET') {
            stats.collectionReads++;
            stats.readBytes += (await response.clone().arrayBuffer()).byteLength;
          } else {
            stats.collectionWrites++;
            stats.writeBytes += Buffer.byteLength(init.body);
          }
        }
      }
      return response;
    },
  });
  ledger.accessToken = async () => 'local-fixture-only';
  const store = accountHistoryStoreForEnvironment(ledger, 'staging');
  const history = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['author', 'peer']) {
    accounts.push({ providerSubject, accountId: await history.ensureAccount(providerSubject) });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history,
    manifest: { accounts, areas: ['fixture-salem'] } });
  const { deckLists } = createCommunitySocial(discovery);
  const { accountId } = accounts[0];
  const text = 'Commander\n1 Krenko, Mob Boss\nDeck\n'
    + Array.from({ length: 98 }, (_, i) => '1 Fictional sample card ' + i).join('\n');
  const save = (deckId, revision, card) => deckLists['set-deck-list']('author', accountId,
    { deckId, revision, action: 'save', text: text + '\n1 ' + card });
  for (let count = 1; count <= 32; count++) {
    const { deckId } = await history.createDeck(accountId, { name: 'Fixture ' + count, commanderName: 'Krenko' });
    await save(deckId, 0, 'Mountain');
    if (![1, 8, 32].includes(count)) continue;
    for (const action of ['edit', 'replay']) {
      stats = { calls: 0, collectionReads: 0, collectionWrites: 0, readBytes: 0, writeBytes: 0 };
      const { data } = await save(deckId, 1, 'Sol Ring');
      assert.deepEqual(data, { deckId, revision: 2 });
      console.log(JSON.stringify({ lists: count, action, ...stats }));
      stats = undefined;
    }
  }
} finally {
  await db.close();
}
