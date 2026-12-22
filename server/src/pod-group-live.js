import { podAudienceToken } from './pod-live-audience.js';
import { watchPendingRead } from './pending-read.js';
import { memberRow } from './pod-group-http.js';
import { wantsStoryRepresentation, storyEntryRepresentation } from './pod-game-story.js';

const MAX_CONNECTIONS = 64, MAX_WORK = 64, MAX_QUEUE = 20;
const routePath = /^\/api\/competitions\/pods\/(pod_[A-Za-z0-9_-]{1,100})\/(conversation|feed|discussions)\/events$/;
const claimedPath = /^\/api\/competitions\/pods\/[^/]+\/(conversation|feed|discussions)\/events(?:\/|$)/;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const post = value => typeof value === 'string' && /^(?:post|message|plan)_[a-f0-9]{64}$/.test(value);
const statusByCode = { ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_SERVICE_INPUT: 400, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_UNAVAILABLE: 404,
  GROUP_CONTENT_ERASED: 409, GROUP_CONTENT_STORAGE: 503, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503 };
const lostCodes = new Set(['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'GROUP_REGISTRY_CLOSED']);
function codeOf(error) { try { return error?.code; } catch { return undefined; } }
function statusOf(error) { try { return error?.status; } catch { return undefined; } }
function json(res, status, code) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: { code, message: status === 401 ? 'Sign in to open Pod live updates.' : 'Pod live updates are unavailable.' } }));
  return true;
}
function sourceFailure(res, error) {
  const code = codeOf(error);
  return json(res, Object.hasOwn(statusByCode, code) ? statusByCode[code] : 503,
    Object.hasOwn(statusByCode, code) ? code : 'GROUP_HTTP_UNAVAILABLE');
}
function eventValue(value) {
  if (!plain(value) || !['message', 'meetup', 'post', 'comment'].includes(value.kind)
    || !exact(value, ['podId', 'kind', 'id', ...(value.kind === 'comment' ? ['parentId'] : [])])
    || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
    || typeof value.id !== 'string' || !new RegExp('^' + (value.kind === 'meetup' ? 'plan' : value.kind) + '_[a-f0-9]{64}$').test(value.id)
    || value.kind === 'comment' && !post(value.parentId)) return null;
  return { podId: value.podId, kind: value.kind, id: value.id, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}) };
}
const matches = (subscriber, event) => subscriber.podId === event.podId && (subscriber.surface === 'conversation'
  ? ['message', 'meetup'].includes(event.kind) : (subscriber.surface === 'discussions' ? event.kind !== 'comment' : event.kind === 'post')
    || event.kind === 'comment' && subscriber.parentId === event.parentId);
function authorized(value, subscriber) {
  return exact(value, ['targetAccountId', 'data']) && value.targetAccountId === subscriber.target
    && exact(value.data, ['podId']) && value.data.podId === subscriber.podId;
}
function recipientEntry(value, subscriber, event) {
  const result = structuredClone(value), parentId = event.kind === 'comment' ? event.parentId : undefined;
  const marker = subscriber.surface === 'discussions' && !parentId && exact(result.data?.entry, ['id', 'kind', 'removed']) && result.data.entry.removed === true;
  if (!exact(result, ['targetAccountId', 'data']) || result.targetAccountId !== subscriber.target
    || !exact(result.data, ['podId', 'entry', ...(parentId ? ['parentId'] : [])]) || result.data.podId !== subscriber.podId
    || result.data.parentId !== parentId || result.data.entry?.id !== event.id || result.data.entry.kind !== event.kind
    || !marker && !memberRow(subscriber.podId, result.data.entry, ['post', 'comment'].includes(event.kind), parentId)) throw new TypeError('Invalid live receipt.');
  return storyEntryRepresentation(result.data.entry, subscriber.includeStory);
}

// Process-local, foreground best effort. Only bounded opaque metadata waits in
// queues; each delivered row is freshly authorized for its exact recipient.
export function createPodGroupLive({ service, verifySubject, readJson, admit, enabled, recheck, liveAudience } = {}) {
  const subscribers = new Set(), pending = new Set();
  let work = 0;
  function drop(subscriber) {
    if (subscriber.closed) return;
    subscriber.closed = true; subscriber.queue.length = 0;
    subscribers.delete(subscriber);
    for (const finish of subscriber.guards) finish();
    subscriber.guards.length = 0;
    subscriber.res.off?.('drain', subscriber.drain);
    subscriber.res.off?.('close', subscriber.drop); subscriber.res.off?.('error', subscriber.drop);
    subscriber.req.off?.('aborted', subscriber.drop); subscriber.req.off?.('error', subscriber.drop);
  }
  function write(subscriber, frame) {
    if (subscriber.closed || subscriber.res.destroyed || subscriber.res.writableEnded) return false;
    try {
      if (!subscriber.res.write('data: ' + JSON.stringify(frame) + '\n\n') && !subscriber.blocked) {
        subscriber.blocked = true; subscriber.res.once('drain', subscriber.drain);
      }
      return true;
    } catch { drop(subscriber); try { subscriber.res.end(); } catch { /* The socket is gone. */ } return false; }
  }
  function close(subscriber) {
    write(subscriber, { type: 'closed' }); drop(subscriber);
    try { subscriber.res.end(); } catch { /* No further frame can reach a lost socket. */ }
  }
  // A prior snapshot may already be drawn. Retire both viewers without
  // naming the other party, exposing the reason or publishing a deletion.
  function retirePair(owner, peer) {
    liveAudience?.retirePair(owner, peer);
    for (const subscriber of subscribers) {
      if (subscriber.target === owner || subscriber.target === peer) close(subscriber);
    }
    // Wait for verified ownership before acting on an untrusted target ID.
    for (const subscriber of pending) {
      if (subscriber.invalidated?.size >= MAX_CONNECTIONS) subscriber.invalidated = null;
      subscriber.invalidated?.add(owner).add(peer);
    }
  }
  // An invitation needs only a close signal. Check the original member row
  // again, including on another worker, without emitting a replacement body.
  async function currentPlan(subscriber) {
    const { podId, surface, subject, target, seat, watchPlan } = subscriber;
    const event = { podId, surface, kind: 'meetup', id: watchPlan.id };
    const result = await service.liveEntry(subject, target, event, { readOnly: true, expectedSeat: seat });
    if (subscriber.closed) return false;
    const row = recipientEntry(result, subscriber, event);
    return row.revision === watchPlan.revision && row.content.status === 'scheduled' && await subscriber.audience.current();
  }
  // An idle socket can outlive the membership that opened it. Pin that
  // original seat even when the same account has already rejoined the Pod.
  async function checkAccess(subscriber) {
    if (subscriber.closed) return false;
    const subject = await verifySubject(subscriber.authRequest);
    if (subscriber.closed || subject !== subscriber.subject) return false;
    if (subscriber.watchPlan) return currentPlan(subscriber);
    const result = await service.authorizeLive(subscriber.subject, subscriber.target, subscriber.context,
      { readOnly: true, expectedSeat: subscriber.seat });
    if (subscriber.closed || !authorized(structuredClone(result), subscriber)) return false;
    return !subscriber.audience || await subscriber.audience.current();
  }
  function wake() { for (const subscriber of subscribers) if (work < MAX_WORK) void pump(subscriber); }
  async function pump(subscriber) {
    if (subscriber.closed || subscriber.blocked || subscriber.pumping || !subscriber.queue.length && !subscriber.gap) return;
    if (work >= MAX_WORK) { subscriber.queue.length = 0; subscriber.gap = true; return; }
    work++; subscriber.pumping = true;
    try {
      for (let count = 0; count < MAX_QUEUE && !subscriber.closed && !subscriber.blocked && (subscriber.queue.length || subscriber.gap); count++) {
        const gap = subscriber.gap; subscriber.gap = false;
        const event = gap ? null : subscriber.queue.shift();
        try {
          if (subscriber.watchPlan) {
            if (!await checkAccess(subscriber)) close(subscriber);
            continue;
          }
          let subject;
          try { subject = await verifySubject(subscriber.authRequest); }
          catch (error) { if (statusOf(error) === 401) { close(subscriber); return; } throw error; }
          if (subscriber.closed) return;
          if (typeof subject !== 'string' || subject !== subscriber.subject) { close(subscriber); return; }
          if (gap) {
            const result = await service.authorizeLive(subject, subscriber.target, subscriber.context,
              subscriber.seat ? { readOnly: true, expectedSeat: subscriber.seat } : undefined);
            if (subscriber.closed) return;
            if (!authorized(structuredClone(result), subscriber)) throw new TypeError('Invalid live authority receipt.');
            write(subscriber, { type: 'missed' });
          } else {
            const result = await service.liveEntry(subject, subscriber.target, { podId: event.podId, surface: subscriber.surface,
              kind: event.kind, id: event.id, ...(event.parentId ? { parentId: event.parentId } : {}) },
              subscriber.seat ? { readOnly: true, expectedSeat: subscriber.seat } : undefined);
            if (subscriber.closed) return;
            const audience = subscriber.useReceipts && podAudienceToken(result);
            if (subscriber.useReceipts && !audience) { close(subscriber); return; }
            write(subscriber, { type: 'entry', entry: recipientEntry(result, subscriber, event), ...(audience ? { audience } : {}) });
          }
        } catch (error) {
          if (subscriber.closed) return;
          if (subscriber.watchPlan) { close(subscriber); return; }
          if (!gap && codeOf(error) === 'GROUP_CONTENT_UNAVAILABLE' && error.hiddenForViewer === true) continue;
          if (lostCodes.has(codeOf(error))) { close(subscriber); return; }
          write(subscriber, { type: 'missed' });
        }
      }
    } finally { work--; subscriber.pumping = false; wake(); }
  }
  function attach(req, res, options) {
    const subscriber = { req, res, ...options, queue: [], guards: [], closed: false, blocked: false, pumping: false, gap: false };
    subscriber.watchAccess = (store, keys) => {
      if (subscriber.closed || subscriber.revoked) return;
      subscriber.guards.push(watchPendingRead(store, keys, () => {
        subscriber.revoked = true;
        if (subscribers.has(subscriber)) close(subscriber);
      }));
    };
    subscriber.drop = () => drop(subscriber);
    subscriber.drain = () => { subscriber.blocked = false; void pump(subscriber); };
    res.on('close', subscriber.drop); res.on('error', subscriber.drop); req.on('aborted', subscriber.drop); req.on('error', subscriber.drop);
    return subscriber;
  }
  // Personal feed and moderator report reads send one authorized receipt.
  // A lost grant sends only a generic close, never a new source or role.
  // Register revocation before reading the first private frame. Never trust
  // client-supplied Pod or account IDs to decide which membership to watch.
  async function openFeed(req, res, read, monitor) {
    if (subscribers.size + pending.size >= MAX_CONNECTIONS) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    const subscriber = attach(req, res, { invalidated: new Set() });
    pending.add(subscriber);
    try {
      const result = await read(subscriber.watchAccess);
      if (subscriber.closed) return true;
      if (result.status !== 200) return result;
      if (!subscriber.guards.length || subscriber.revoked || !subscriber.invalidated
        || subscriber.invalidated.has(result.data.targetAccountId)) return json(res, 403, 'COMPETITION_ACCESS');
      pending.delete(subscriber);
      delete subscriber.invalidated;
      watchFeed(req, res, result.data, subscriber);
      if (monitor && subscribers.has(subscriber)) {
        try {
          const stop = monitor(() => close(subscriber));
          if (stop) subscriber.guards.push(stop);
        } catch { close(subscriber); }
      }
      return true;
    } finally {
      pending.delete(subscriber);
      if (!subscribers.has(subscriber)) drop(subscriber);
    }
  }
  function watchFeed(req, res, receipt, opening) {
    if (res.destroyed || res.writableEnded) return;
    if (!account(receipt.targetAccountId) || subscribers.size + pending.size >= MAX_CONNECTIONS)
      return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    const subscriber = opening ?? attach(req, res, {});
    subscriber.target = receipt.targetAccountId;
    subscribers.add(subscriber);
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      if (!write(subscriber, receipt)) drop(subscriber);
    } catch (error) { drop(subscriber); throw error; }
  }
  async function route(req, res, url) {
    if (!claimedPath.test(url.pathname)) return false;
    const path = routePath.exec(url.pathname), surface = path?.[2];
    try { if (path && (typeof enabled !== 'function' || enabled(surface) !== true)) return json(res, 404, 'GROUP_ROUTE_UNAVAILABLE'); }
    catch { return json(res, 503, 'GROUP_HTTP_UNAVAILABLE'); }
    if (!path || url.search || url.pathname.includes('%') || req.url !== url.pathname) return json(res, 400, 'GROUP_HTTP_INPUT');
    if (req.method !== 'POST') return json(res, 405, 'GROUP_HTTP_METHOD');
    let includeStory; try { includeStory = wantsStoryRepresentation(req.headers); } catch { return json(res, 400, 'GROUP_HTTP_INPUT'); }
    if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) return json(res, 415, 'GROUP_HTTP_MEDIA_TYPE');
    const authorization = req.headers?.authorization;
    if (typeof authorization !== 'string' || !/^Bearer [^\s]+$/i.test(authorization)) return json(res, 401, 'GROUP_AUTH_REQUIRED');
    if ([verifySubject, readJson, admit, service?.authorizeLive, service?.liveEntry].some(fn => typeof fn !== 'function')) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    if (subscribers.size + pending.size >= MAX_CONNECTIONS || work >= MAX_WORK) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
    const subscriber = attach(req, res, { podId: path[1], surface, includeStory,
      authRequest: Object.freeze({ headers: Object.freeze({ authorization }) }) });
    subscriber.invalidated = new Set();
    pending.add(subscriber); work++;
    try {
      let subject;
      try { subject = await verifySubject(subscriber.authRequest); }
      catch (error) { return json(res, statusOf(error) === 401 ? 401 : 503, statusOf(error) === 401 ? 'GROUP_AUTH_REQUIRED' : 'GROUP_HTTP_UNAVAILABLE'); }
      if (subscriber.closed) return true;
      if (typeof subject !== 'string' || !subject.trim()) return json(res, 401, 'GROUP_AUTH_REQUIRED');
      const allowed = await admit({ req, subject, podId: subscriber.podId, operation: 'subscribe' });
      if (subscriber.closed) return true;
      if (allowed !== true) return json(res, allowed === false ? 429 : 503, allowed === false ? 'GROUP_HTTP_RATE_LIMIT' : 'GROUP_HTTP_UNAVAILABLE');
      if (Number(req.headers['content-length']) > 32768) return json(res, 413, 'GROUP_HTTP_BODY_TOO_LARGE');
      let body;
      try { body = await readJson(req, 32768); }
      catch (error) { const status = statusOf(error); return json(res, status === 413 ? 413 : status === 400 ? 400 : 503,
        status === 413 ? 'GROUP_HTTP_BODY_TOO_LARGE' : status === 400 ? 'GROUP_HTTP_INPUT' : 'GROUP_HTTP_UNAVAILABLE'); }
      if (subscriber.closed) return true;
      const handoff = Object.hasOwn(body ?? {}, 'audience');
      subscriber.useReceipts = !!(recheck && liveAudience?.enabled && req.headers['x-pod-audience'] === '1');
      if (handoff && (!subscriber.useReceipts || !Array.isArray(body.audience) || !body.audience.length
        || body.audience.length > 256 || !body.audience.every(token => typeof token === 'string' && token.length <= 6144)
        || Buffer.byteLength(JSON.stringify(body.audience)) > 30 * 1024)) return json(res, 400, 'GROUP_HTTP_INPUT');
      const watch = Object.hasOwn(body ?? {}, 'watchPlan');
      if (watch && (!handoff || surface !== 'conversation' || !exact(body.watchPlan, ['id', 'revision'])
        || !post(body.watchPlan.id) || !body.watchPlan.id.startsWith('plan_')
        || !Number.isInteger(body.watchPlan.revision) || body.watchPlan.revision < 1 || body.watchPlan.revision > 128)) {
        return json(res, 400, 'GROUP_HTTP_INPUT');
      }
      if (!exact(body, ['targetAccountId', ...(watch ? ['watchPlan'] : []), ...(handoff ? ['audience'] : []), ...(['feed', 'discussions'].includes(surface) && Object.hasOwn(body ?? {}, 'parentId') ? ['parentId'] : [])])
        || !account(body.targetAccountId) || Object.hasOwn(body, 'parentId') && !post(body.parentId)) return json(res, 400, 'GROUP_HTTP_INPUT');
      if (surface === 'feed' && body.parentId && !body.parentId.startsWith('post_') && enabled('conversation') !== true) return json(res, 404, 'GROUP_ROUTE_UNAVAILABLE');
      if (watch) subscriber.watchPlan = Object.freeze({ ...body.watchPlan });
      subscriber.subject = subject; subscriber.target = body.targetAccountId; subscriber.parentId = body.parentId;
      subscriber.context = Object.freeze({ podId: subscriber.podId, surface, ...(body.parentId ? { parentId: body.parentId } : {}) });
      let result, seat;
      try {
        result = await service.authorizeLive(subject, subscriber.target, subscriber.context, {
          watchAccess: subscriber.watchAccess, ...(recheck ? { captureSeat: value => { seat = value; } } : {}),
        });
      } catch (error) { return sourceFailure(res, error); }
      if (subscriber.closed) return true;
      if (!authorized(structuredClone(result), subscriber)) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
      if (recheck) {
        if (typeof seat !== 'string' || !/^[a-f0-9]{64}$/.test(seat)) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE');
        subscriber.seat = seat;
        if (liveAudience) {
          if (handoff) {
            try { liveAudience.restore(subscriber.target, subscriber.podId, seat, body.audience); }
            catch { return json(res, 403, 'COMPETITION_ACCESS'); }
          }
          subscriber.audience = liveAudience.open(subscriber.target, subscriber.podId);
          subscriber.guards.push(subscriber.audience.close);
          if (handoff) {
            let allowed;
            try { allowed = watch ? await currentPlan(subscriber) : await subscriber.audience.current(); }
            catch { allowed = false; }
            if (subscriber.closed) return true;
            if (!allowed) return json(res, 403, 'COMPETITION_ACCESS');
          }
        }
      }
      if (subscriber.revoked || !subscriber.invalidated || subscriber.invalidated.has(subscriber.target)) return json(res, 403, 'COMPETITION_ACCESS');
      delete subscriber.invalidated;
      pending.delete(subscriber); subscribers.add(subscriber);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      if (write(subscriber, { type: 'ready' }) && recheck) {
        try { subscriber.guards.push(recheck(() => checkAccess(subscriber), () => close(subscriber))); }
        catch { close(subscriber); }
      }
      return true;
    } catch { if (!subscriber.closed) return json(res, 503, 'GROUP_HTTP_UNAVAILABLE'); return true; }
    finally { work--; pending.delete(subscriber); if (!subscribers.has(subscriber)) drop(subscriber); wake(); }
  }
  function publish(value) {
    const event = eventValue(value);
    if (!event) return false;
    for (const subscriber of pending) if (!subscriber.closed && subscriber.podId === event.podId
      && (!subscriber.watchPlan || subscriber.watchPlan.id === event.id)
      && (subscriber.surface === 'discussions' || (subscriber.surface === 'feed' ? ['post', 'comment'].includes(event.kind) : ['message', 'meetup'].includes(event.kind)))) subscriber.gap = true;
    for (const subscriber of subscribers) {
      if (!matches(subscriber, event) || subscriber.watchPlan && subscriber.watchPlan.id !== event.id) continue;
      if (!subscriber.queue.some(queued => queued.id === event.id)) {
        if (subscriber.queue.length >= MAX_QUEUE) { subscriber.queue.length = 0; subscriber.gap = true; }
        subscriber.queue.push(event);
      }
      void pump(subscriber);
    }
    return true;
  }
  return { route, publish, retirePair, watchFeed, openFeed };
}
