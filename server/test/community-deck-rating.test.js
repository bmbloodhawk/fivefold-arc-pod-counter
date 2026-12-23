import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deckRatingFromEnvironment } from '../src/community-deck-rating.js';

const token = 'x'.repeat(32);
const valid = { schema: 1, engine: '2.0.0', power: 73, interaction: 2, modeled: 3,
  by5: 16, by8: 34, confidence: 'partial' };
const config = (port, key = token) =>
  deckRatingFromEnvironment({ FIVEFOLD_RATING_PORT: port, FIVEFOLD_RATING_TOKEN: key });

async function worker(t, onRequest, text = '1 Sol Ring') {
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/rate');
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(body), { schema: 1, text });
    res.setHeader('content-type', 'application/json; charset=utf-8');
    onRequest(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const rate = config(String(server.address().port));
  return () => rate(text);
}

test('deck rating requires a fixed local port and secret and accepts only bounded exact results', async t => {
  for (const port of [undefined, '0', '65536', 'localhost:123', '80/foo', '123 ', '1e4'])
    assert.equal(config(port), undefined);
  assert.equal(config('3000', token.slice(1)), undefined);
  assert.equal(config('3000', token + '\r\n'), undefined);
  assert.equal(await config('3000')('x'.repeat(16385)), null);
  let payload;
  const call = await worker(t, res => res.end(JSON.stringify(payload)));
  for (payload of [valid, { ...valid, confidence: 'limited' },
    ...['unknown', 'commander', 'size', 'unsupported'].map(reason => ({ schema: 1, reason }))]) {
    assert.deepEqual(await call(), payload);
  }
  for (const change of [{ power: 101 }, { power: -1 }, { interaction: 0 }, { interaction: 6 }, { by5: 35 },
    { by8: 101 }, { by5: 2.2 }, { modeled: 1001 }, { modeled: '3' }, { schema: 2 }, { engine: 'test' },
    { engine: '1.02.3' }, { deckId: 'unexpected' }, { confidence: 'full' }, { reason: 'size' }]) {
    payload = { ...valid, ...change };
    assert.equal(await call(), null);
  }
  payload = { schema: 1, reason: 'invented' };
  assert.equal(await call(), null);
});

test('deck rating discards redirects, oversized streams, truncated replies and malformed JSON', async t => {
  const replies = [
    res => res.writeHead(307, { location: '/other' }).end(JSON.stringify(valid)),
    res => res.writeHead(500).end(JSON.stringify(valid)),
    res => res.writeHead(200, { 'content-type': 'text/plain' }).end(JSON.stringify(valid)),
    res => res.end(' '.repeat(4097) + JSON.stringify(valid)),
    res => res.destroy(),
    res => res.end('{'),
    res => res.end(JSON.stringify(valid)),
  ];
  const call = await worker(t, res => replies.shift()(res));
  for (let i = 0; i < 6; i++) assert.equal(await call(), null);
  assert.deepEqual(await call(), valid);
});

test('deck rating declines excess requests without queuing and releases stalled slots', { timeout: 8000 }, async t => {
  let hits = 0;
  const call = await worker(t, res => {
    if (++hits <= 2) res.write(' ');
    else res.end(JSON.stringify(valid));
  });
  const pending = [call(), call()];
  assert.equal(await call(), null);
  assert.deepEqual(await Promise.all(pending), [null, null]);
  assert.equal(hits, 2);
  assert.deepEqual(await call(), valid);
});

test('deck rating explanation binds sorted pairs to normalized owner names without extra fields', async t => {
  const explanation = { votes: [4, 4, 4, 4, 4], mana4: 65, support: 6, eligibleTutors: 2,
    disruption: [0, 100, 8, 4], pairs: [['Demonic Consultation', "Thassa's Oracle"]],
    points: [52.5, 6.5, 7.333, 2.5, 4.167] };
  const score = { ...valid, engine: '2.1.0', modeled: 1, explanation };
  let payload = score;
  const call = await worker(t, res => res.end(' '.repeat(1100) + JSON.stringify(payload)),
    'Commander\n1 Talrand\nDeck\n1 demonic consultation\n1 THASSA’S ORACLE\n1 Fire // Ice\n1 Aether');
  assert.deepEqual(await call(), score);
  for (const patch of [
    { extra: true }, { support: -1 }, { mana4: 101 }, { eligibleTutors: 2.5 },
    { votes: [5, 3, 4, 2, 0] }, { disruption: [1, 2, 3] }, { points: [52.5, 6.5, 7.3331, 2.5, 4.167] },
    { points: [52.5, 6.5, 7.333, 2.5, 5.1] }, { points: [1, 1, 1, 1, 1] },
    { pairs: [] }, { pairs: [['Commander', 'Talrand']] }, { pairs: [['Other deck', 'Talrand']] },
    { pairs: [['Fire // Fake', 'Talrand']] }, { pairs: [['Fire', 'Fire // Ice']] },
    { pairs: [['Talrand', 'Fire']] }, { pairs: [['Fire', 'Talrand', 'Aether']] },
  ]) {
    payload = { ...score, explanation: { ...explanation, ...patch } };
    assert.equal(await call(), null, JSON.stringify(patch));
  }
  payload = { ...score, explanation: { ...explanation, pairs: [['Aether // Extra', 'Fire']] } };
  assert.deepEqual((await call()).explanation.pairs, [['Aether', 'Fire']]);
  payload = { ...score, modeled: 2, explanation: { ...explanation, pairs: [['Fire', 'Talrand'], ['Fire', 'Talrand']] } };
  assert.equal(await call(), null);
  payload = { ...score, modeled: 0, explanation: { ...explanation, pairs: [] } };
  assert.equal(await call(), null);
});
