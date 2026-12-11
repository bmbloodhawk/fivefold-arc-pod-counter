import assert from 'node:assert/strict';
import test from 'node:test';
import { parseStoreReference, resolveStoreReference, storeReferenceUnavailable } from './store-reference-request.mjs';

test('a fixture reference sends only the fixed account request and accepts only the exact canonical response', async () => {
  const targetAccountId = 'acct_test';
  const inputs = [
    [{ kind: 'meetup', podId: 'pod_test', planId: 'plan_test' }, { podId: 'pod_test', planId: 'plan_test', revision: 3 }],
    [{ kind: 'tournament', eventId: 'event_test' }, { eventId: 'event_test', version: 4 }]
  ];
  for (const [source, reference] of inputs) {
    const descriptor = { organizationId: 'fixture-group', venueId: 'fixture-north', grantId: 'fixture-grant', venueLinkId: 'fixture-link', source };
    const link = parseStoreReference(JSON.stringify(descriptor));
    assert.deepEqual(link, descriptor);
    assert.equal(parseStoreReference(JSON.stringify({ ...descriptor, source: { ...source, spectator: 'not-allowed' } })), null);
    const response = { targetAccountId, data: { reference } };
    const resolve = (result, status = 200) => resolveStoreReference(link, { accountToken: 'fixture-token', targetAccountId,
      async fetchImpl(path, options) {
        assert.equal(path, '/api/community/store-references');
        assert.equal(options.method, 'POST');
        assert.equal(options.cache, 'no-store');
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        assert.deepEqual(options.headers, { authorization: 'Bearer fixture-token', 'x-account-target': targetAccountId, 'content-type': 'application/json' });
        assert.deepEqual(JSON.parse(options.body), descriptor);
        return { status, text: async () => JSON.stringify(result) };
      }
    });
    assert.deepEqual(await resolve(response), reference);
    const replaced = { ...reference, ...(source.kind === 'meetup' ? { planId: 'plan_other' } : { eventId: 'event_other' }) };
    for (const wrong of [{ ...response, targetAccountId: 'acct_other' }, { ...response, data: { reference: replaced } },
      { ...response, data: { reference: { ...reference, title: 'unexpected' } } }]) {
      await assert.rejects(resolve(wrong), { message: storeReferenceUnavailable });
    }
    await assert.rejects(resolve({}, 404), { message: storeReferenceUnavailable });
  }
});
