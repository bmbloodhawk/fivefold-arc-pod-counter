import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const run = promisify(execFile);
const ledgerUrl = new URL('../src/playtest-ledger.js', import.meta.url).href;
const entryUrl = new URL('../src/index.js', import.meta.url).href;
const probe = `
  import { Server } from 'node:http';
  import { FirebasePlaytestLedger } from ${JSON.stringify(ledgerUrl)};
  FirebasePlaytestLedger.prototype.accessToken = async () => 'local-fixture-only';
  const fetchImpl = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    if (!/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(new URL(input).origin)) throw new Error('Expected loopback only');
    return fetchImpl(input, options);
  };
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, host, ready) {
    return listen.call(this, port, '127.0.0.1', async () => {
      ready();
      try {
        const origin = 'http://127.0.0.1:' + this.address().port;
        const config = await (await fetch(origin + '/api/competitions/config')).json();
        const response = await fetch(origin + '/api/community/updates/list', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        const result = JSON.stringify({ enabled: config.communityUpdatesEnabled, inboxStatus: response.status });
        console.log('UPDATES_PROBE ' + result);
      } catch (error) { console.error(error); process.exitCode = 1; } finally { this.close(); this.closeAllConnections(); }
    });
  };
  await import(${JSON.stringify(entryUrl)});
`;

test('Community Updates executable opts in to staging on/read and fails closed by default', { timeout: 120_000 }, async t => {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  for (const [appEnv, mode, enabled, configured = true] of [
    ['staging', 'on', true], ['staging', 'read', true], ['staging', undefined, false],
    ['staging', 'off', false], ['staging', 'unexpected', false], ['production', 'on', false],
    ['staging', 'on', false, false],
  ]) {
    const env = { ...process.env, NODE_OPTIONS: '', APP_ENV: appEnv, PORT: '0',
      COMPETITIONS_ENABLED: 'true', POD_CONVERSATION_MODE: 'off', POD_FEED_MODE: 'off',
      FIREBASE_PROJECT_ID: 'fixture-local', FIREBASE_DATABASE_URL: configured ? database.url : '',
      FIREBASE_SERVICE_ACCOUNT_FILE: '', FIREBASE_SERVICE_ACCOUNT_EMAIL: 'fixture',
      FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: 'fixture', DURABLE_ROOM_RECOVERY_ENABLED: 'false',
    };
    if (mode === undefined) delete env.POD_COMMUNITY_UPDATES_MODE;
    else env.POD_COMMUNITY_UPDATES_MODE = mode;
    const scenario = [appEnv, mode ?? 'unset', configured ? 'local database' : 'no database'].join(', ');
    const { stdout } = await run(process.execPath, ['--input-type=module', '--eval', probe], {
      env, windowsHide: true, timeout: 15_000, signal: t.signal,
    }).catch(cause => { throw new Error('Updates startup probe failed for ' + scenario, { cause }); });
    const value = /^UPDATES_PROBE (.+)$/m.exec(stdout)?.[1];
    assert.ok(value, 'Missing Updates startup probe result for ' + scenario + '\n' + stdout);
    assert.deepEqual(JSON.parse(value), { enabled, inboxStatus: enabled ? 401 : 404 }, scenario);
  }
});
