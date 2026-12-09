import { friendlyChallengeId, friendlyPodId } from './pod-friendly-challenge-values.js';

const path = /^\/api\/competitions\/pods\/([^/]+)\/conversation\/friendly-challenges\/([^/]+)\/events(?:\/.*)?$/;
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const accountId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const maxStreams = 24, recheckMs = 20_000, bodyLimit = 1024;
const unavailable = reason => [401, 403, 404].includes(reason?.status)
  || ['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'IDENTITY_CLOSED', 'GROUP_REGISTRY_CLOSED'].includes(reason?.code);
function deny(res, status, code) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: { code, message: status === 401 ? 'Sign in to open this challenge.' : 'This challenge is unavailable.' } }));
  return true;
}

// Process-local signals only schedule checks. The durable thread revision and
// current exact audience authorize every frame, including cross-process checks.
export function createFriendlyChallengeLive({ service, verifySubject, readJson, admit }) {
  const streams = new Set();
  let heartbeat, work = 0, shuttingDown = false;
  function drop(stream) {
    if (!streams.delete(stream)) return;
    stream.res.off('close', stream.drop);
    stream.res.off('error', stream.drop);
    stream.res.off('drain', stream.drain);
    stream.req.off('aborted', stream.drop);
    if (!streams.size) { clearInterval(heartbeat); heartbeat = undefined; }
  }
  function frame(stream, type) {
    if (!streams.has(stream) || stream.res.destroyed || stream.res.writableEnded) return;
    const text = type ? 'data: ' + JSON.stringify({ type }) + '\n\n' : ': keepalive\n\n';
    try {
      stream.blocked = !stream.res.write(text);
      if (stream.blocked) stream.blockedAt = performance.now();
    }
    catch { drop(stream); }
  }
  function finish(stream, closed) {
    if (!streams.has(stream)) return;
    if (closed) frame(stream, 'closed');
    drop(stream);
    stream.res.end();
  }
  async function authority(stream) {
    let subject;
    try { subject = await verifySubject(stream.authorization); }
    catch (error) {
      // A long-lived bearer can expire while its browser account is still
      // current. Let Refresh acquire a fresh token and reauthorize the thread.
      if (error?.status === 401) throw new Error('Live verification needs a fresh connection.');
      throw error;
    }
    if (typeof subject !== 'string' || !subject.trim()) throw new Error('Live verification is unavailable.');
    if (subject !== stream.subject) throw Object.assign(new Error(), { status: 403 });
    return service.authorizeLive(subject, stream.target, { podId: stream.podId, id: stream.id });
  }
  function wake() {
    for (const stream of streams) {
      if (work >= maxStreams) break;
      void pump(stream);
    }
  }
  async function pump(stream) {
    if (!stream.ready || !stream.dirty || stream.busy || stream.blocked || !streams.has(stream) || work >= maxStreams) return;
    stream.busy = true;
    work++;
    const ping = stream.ping, authorityEpoch = stream.authorityEpoch;
    stream.dirty = stream.ping = false;
    try {
      const current = await authority(stream);
      if (!streams.has(stream) || stream.authorityEpoch !== authorityEpoch) return;
      const changed = current.version !== stream.version;
      stream.version = current.version;
      if (changed) frame(stream, 'refresh');
      else if (ping) frame(stream);
    } catch (error) { finish(stream, unavailable(error)); }
    finally {
      stream.busy = false;
      work--;
      wake();
    }
  }
  function schedule(predicate, { ping = false, authorityChanged = false } = {}) {
    for (const stream of streams) {
      if (!predicate(stream)) continue;
      if (ping && stream.blocked && performance.now() - stream.blockedAt >= recheckMs) {
        drop(stream);
        stream.res.destroy();
        continue;
      }
      if (authorityChanged) stream.authorityEpoch++;
      stream.dirty = true;
      stream.ping ||= ping;
    }
    wake();
  }
  async function route(req, res, url) {
    const match = path.exec(url.pathname);
    if (!match) return false;
    if (!service) return deny(res, 404, 'GROUP_ROUTE_UNAVAILABLE');
    if (shuttingDown) return deny(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    const [, podId, id] = match;
    if (req.url !== url.pathname || url.search || !url.pathname.endsWith('/events')
      || url.pathname !== '/api/competitions/pods/' + podId + '/conversation/friendly-challenges/' + id + '/events'
      || !friendlyPodId(podId) || !friendlyChallengeId(id)) return deny(res, 400, 'GROUP_HTTP_INPUT');
    if (req.method !== 'POST') return deny(res, 405, 'GROUP_HTTP_METHOD');
    const bearer = req.headers.authorization;
    if (typeof bearer !== 'string' || !/^Bearer [^\s]+$/i.test(bearer)) return deny(res, 401, 'GROUP_AUTH_REQUIRED');
    if (!media.test(String(req.headers['content-type'] ?? '').trim())) return deny(res, 415, 'GROUP_HTTP_MEDIA_TYPE');
    if (streams.size >= maxStreams || work >= maxStreams) return deny(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    const stream = { req, res, podId, id, authorityEpoch: 0, authorization: Object.freeze({ headers: Object.freeze({ authorization: bearer }) }) };
    stream.drop = () => drop(stream);
    stream.drain = () => { stream.blocked = false; void pump(stream); };
    streams.add(stream);
    work++;
    res.on('close', stream.drop); res.on('error', stream.drop); res.on('drain', stream.drain); req.on('aborted', stream.drop);
    try {
      stream.subject = await verifySubject(stream.authorization);
      if (!streams.has(stream)) return true;
      if (typeof stream.subject !== 'string' || !stream.subject.trim()) return deny(res, 401, 'GROUP_AUTH_REQUIRED');
      const allowed = await admit({ req, subject: stream.subject, podId, operation: 'subscribe' });
      if (!streams.has(stream)) return true;
      if (allowed !== true) return deny(res, allowed === false ? 429 : 503, allowed === false ? 'GROUP_HTTP_RATE_LIMIT' : 'GROUP_HTTP_UNAVAILABLE');
      if (Number(req.headers['content-length']) > bodyLimit) return deny(res, 413, 'GROUP_HTTP_BODY_TOO_LARGE');
      let body;
      try { body = await readJson(req, bodyLimit); }
      catch (error) {
        return deny(res, error?.status === 413 ? 413 : 400, error?.status === 413 ? 'GROUP_HTTP_BODY_TOO_LARGE' : 'GROUP_HTTP_INPUT');
      }
      if (!streams.has(stream)) return true;
      if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'targetAccountId')
        || Object.keys(body).length !== 1 || !accountId(body.targetAccountId)) return deny(res, 400, 'GROUP_HTTP_INPUT');
      stream.target = body.targetAccountId;
      let current;
      // A local revocation during the first authority check must win before
      // any stream frame is visible. Bound retries during rapid changes.
      for (let attempt = 0; attempt < 3; attempt++) {
        const epoch = stream.authorityEpoch;
        const observed = attempt === 0 ? await service.authorizeLive(stream.subject, stream.target, { podId, id }) : await authority(stream);
        if (!streams.has(stream)) return true;
        if (epoch === stream.authorityEpoch) { current = observed; break; }
      }
      if (!current) return deny(res, 503, 'GROUP_HTTP_UNAVAILABLE');
      stream.planId = current.planId;
      stream.version = current.version;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      stream.ready = true;
      frame(stream, 'ready');
      if (!heartbeat && streams.size) {
        heartbeat = setInterval(() => schedule(() => true, { ping: true }), recheckMs);
        heartbeat.unref();
      }
      return true;
    } catch (error) {
      if (!streams.has(stream)) return true;
      if (error?.status === 401) return deny(res, 401, 'GROUP_AUTH_REQUIRED');
      return deny(res, unavailable(error) ? 404 : 503, unavailable(error) ? 'GROUP_CONTENT_UNAVAILABLE' : 'GROUP_HTTP_UNAVAILABLE');
    } finally {
      work--;
      if (!stream.ready) drop(stream);
      wake();
    }
  }
  return {
    route,
    close() {
      shuttingDown = true;
      for (const stream of streams) {
        if (stream.ready && !stream.blocked) finish(stream, false);
        else { drop(stream); stream.res.destroy(); }
      }
    },
    challengeChanged(podId, id, authorityChanged = false) {
      schedule(stream => stream.podId === podId && stream.id === id, { authorityChanged });
    },
    podChanged(podId) { schedule(stream => stream.podId === podId, { authorityChanged: true }); },
    meetupChanged(podId, planId) {
      schedule(stream => stream.podId === podId && (!stream.ready || stream.planId === planId), { authorityChanged: true });
    },
  };
}
