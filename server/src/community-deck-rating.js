import { request } from 'node:http';
import { validRating } from '../../client/deck-rating-values.mjs';

const key = name => name.normalize('NFC').toLowerCase().replaceAll('\u2019', "'");

function rating(value, text) {
  if (!validRating(value)) return null;
  if (!value?.explanation?.pairs.length) return value;
  const names = new Set();
  for (const line of text.split('\n')) {
    const match = /^[1-9]\d{0,2} (.+)$/.exec(line);
    if (match) names.add(key(match[1]));
  }
  // Only disclose names present in this revision. An owner entering just a
  // front face should never receive an arbitrary extra suffix from the worker.
  const fronts = new Set([...names].map(name => name.split(' // ')[0]));
  const seen = new Set();
  for (const pair of value.explanation.pairs) {
    const ids = pair.map(name => key(name.split(' // ')[0]));
    const id = JSON.stringify(ids.slice().sort());
    if (ids[0] === ids[1] || seen.has(id)) return null;
    seen.add(id);
    for (const [i, name] of pair.entries()) {
      if (names.has(key(name))) continue;
      if (name.includes(' // ')) {
        if (!names.has(ids[i])) return null;
        pair[i] = name.split(' // ')[0];
      } else if (!fronts.has(ids[i])) return null;
    }
  }
  return validRating(value) ? value : null;
}

// Direct loopback only. No proxy, redirect, cookies, retry, cache or error details.
function readRating(port, token, text) {
  return new Promise(resolve => {
    const body = JSON.stringify({ schema: 1, text });
    const req = request({ hostname: '127.0.0.1', port, path: '/v1/rate', method: 'POST',
      agent: false, maxHeaderSize: 4096, headers: { authorization: 'Bearer ' + token,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
    const stop = () => { req.destroy(); resolve(null); };
    const timer = setTimeout(stop, 4000);
    req.once('close', () => { clearTimeout(timer); resolve(null); });
    req.once('error', () => resolve(null));
    req.once('response', res => {
      res.once('error', stop);
      if (res.statusCode !== 200 || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(res.headers['content-type'])
        || res.headers['content-encoding']) return stop();
      let size = 0;
      const chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 4096) return stop();
        chunks.push(chunk);
      });
      res.once('end', () => {
        try {
          const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
          resolve(rating(JSON.parse(json), text));
        } catch { resolve(null); }
      });
    });
    req.end(body);
  });
}

export function deckRatingFromEnvironment(env) {
  const port = env.FIVEFOLD_RATING_PORT, token = env.FIVEFOLD_RATING_TOKEN;
  if (typeof port !== 'string' || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535
    || typeof token !== 'string' || !/^[A-Za-z0-9._~+\/=\-]{32,512}$/.test(token)) return undefined;
  let active = 0;
  return async text => {
    if (active >= 2 || typeof text !== 'string' || !text || Buffer.byteLength(text) > 16384) return null;
    active++;
    try { return await readRating(Number(port), token, text); }
    catch { return null; }
    finally { active--; }
  };
}