import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { beginReadInvalidation, updateWithInvalidation, watchPendingRead } from './pending-read.js';

export const messageError = (suffix = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Private messages unavailable.'), { code: 'COMMUNITY_SOCIAL_' + suffix, status });
export const messageConflict = () => messageError('CONFLICT', 409);
export const validReceive = value => ['matches', 'friends', 'off'].includes(value);
export const validMessage = text => typeof text === 'string' && text.length > 0 && text.length <= 500
  && text.trim() === text && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replaceAll('\n', ''));
const limit = () => messageError('LIMIT', 409);
const closed = { state: 'closed' };
// Both two-party request models accept only the immediately preceding
// offer. Each earlier start accounts for one to three transitions (start,
// optional decision and possible disconnect). Skip inconsistent histories.
export function acceptedRequestRevision(row) {
  if (row?.action !== 'accept') return null;
  const starts = row.starts.length;
  if (new Set(row.starts).size !== starts || row.revision < starts + 1 || row.revision > 3 * starts - 1) return null;
  return row.revision - 1;
}

export const actorKey = account => digest(['message-participant-v1', account]);
const indexPath = id => 'account-history/message-contacts-v1/' + id + '.json';
const pairPath = (a, b) => 'account-history/personal-messages-v1/' + digest([a, b].sort()) + '.json';
const notify = (a, b) => [pairPath(a, b), indexPath(a), indexPath(b)];
export const preferenceKey = account => indexPath(actorKey(account)) + '/receive';
const revision = value => Number.isSafeInteger(value) && value >= 0;
const contacts = row => Object.entries(row?.peers ?? {});

function index(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'generation', 'receive', 'revision', ...(raw?.peers ? ['peers'] : [])])
    || !['active', 'closing'].includes(raw.state) || !revision(raw.generation) || !raw.generation
    || !validReceive(raw.receive) || !revision(raw.revision) || contacts(raw).length > 49
    || raw.peers && !exact(raw.peers, Object.keys(raw.peers)) || contacts(raw).some(([id, ref]) => !hex(id) || !hex(ref))) throw messageError();
  return raw;
}
function record(row, peers) {
  return index({ state: 'active', generation: (row?.generation ?? 0) + 1,
    receive: row?.receive ?? 'matches', revision: row?.revision ?? 0, ...(Object.keys(peers).length ? { peers } : {}) });
}
function active(raw) {
  const row = index(raw);
  if (row && row.state !== 'active') throw messageConflict();
  return row;
}
function pair(raw, a, b) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  const pending = raw?.pending, messages = raw?.messages;
  if (a === b || !exact(raw, ['state', 'pair', ...(messages ? ['messages'] : []), ...(pending ? ['pending'] : [])])
    || raw.state !== 'active' || raw.pair !== digest([a, b].sort()) || !messages && !pending
    || messages && (!Array.isArray(messages) || !messages.length || messages.length > 128)
    || pending && (!Array.isArray(pending) || !pending.length || pending.length > 8
      || !pending.every(hex) || new Set(pending).size !== pending.length)) throw messageError();
  let previous = 0;
  const ids = new Set();
  for (const message of messages ?? []) {
    if (!exact(message, ['messageId', 'from', 'text', 'createdAt']) || !hex(message.messageId) || ids.has(message.messageId)
      || ![a, b].includes(message.from) || !validMessage(message.text) || !revision(message.createdAt)
      || message.createdAt > 8640000000000000 || message.createdAt < previous) throw messageError();
    previous = message.createdAt;
    ids.add(message.messageId);
  }
  return raw;
}

// The pair is authoritative. Reciprocal keys let either participant erase
// the whole conversation without consulting today's pilot roster.
export class PersonalMessageStore {
  constructor(store) { this.store = store; this.reports = new MessageReportStore(store); }
  async pending(account) {
    const row = index(await this.store.read(indexPath(actorKey(account))));
    return Boolean(row && row.state !== 'closed') || this.reports.pending(account);
  }
  async read(account, watch) {
    const location = indexPath(actorKey(account));
    watch?.([location]);
    return active(await this.store.read(location));
  }
  async history(viewer, peer, watch) {
    const a = actorKey(viewer), b = actorKey(peer), location = pairPath(a, b);
    watch?.([location]);
    const row = pair(await this.store.read(location), a, b);
    if (row?.state === 'closed') throw messageConflict();
    return (row?.messages ?? []).map(({ messageId, from, text, createdAt }) =>
      ({ messageId, mine: from === a, text, createdAt }));
  }
  async retained(account, peer) {
    const [left, right] = await Promise.all([this.read(account), this.read(peer)]);
    return left?.peers?.[actorKey(peer)] === friendId(account, peer) && right?.peers?.[actorKey(account)] === friendId(peer, account);
  }
  async receive(account, value, expected, confirm) {
    const location = indexPath(actorKey(account));
    const result = await updateWithInvalidation(this.store, location, () => [location, preferenceKey(account)], raw => {
      const row = active(raw), prior = row?.revision ?? 0;
      if (prior === expected + 1 && row?.receive === value) return raw;
      if (prior !== expected || !revision(prior + 1)) throw messageConflict();
      return { ...record(row, row?.peers ?? {}), revision: prior + 1, receive: value };
    }, { beforeWrite: confirm });
    if (active(result)?.revision !== expected + 1 || result.receive !== value) throw messageError();
  }
  async #link(a, b, ref, confirm) {
    const result = await this.store.update(indexPath(a), raw => {
      const row = index(raw);
      if (row && row.state !== 'active') {
        if (ref) throw messageConflict();
        return raw;
      }
      const peers = { ...row?.peers };
      if (ref) {
        if (peers[b] === ref) return raw;
        if (Object.keys(peers).length >= 49) throw limit();
        peers[b] = ref;
      } else delete peers[b];
      // Advancing an absent reference also fences an in-flight first link.
      return record(row, peers);
    }, { beforeWrite: confirm });
    const saved = index(result);
    if (!saved || saved.state === 'active' && saved.peers?.[b] !== ref) throw messageError();
  }
  async register(viewer, peer, confirm) {
    const a = actorKey(viewer), b = actorKey(peer);
    await this.#link(a, b, friendId(viewer, peer), confirm);
    try {
      await this.#link(b, a, friendId(peer, viewer), async () => {
        if (!(await this.read(viewer))?.peers?.[b]) throw messageConflict();
        await confirm();
      });
    } catch (cause) {
      const other = index(await this.store.read(indexPath(b)));
      if (other && other.state !== 'active') await this.#link(a, b);
      throw cause;
    }
  }
  async append(viewer, peer, { text, requestId }, now, confirm) {
    const a = actorKey(viewer), b = actorKey(peer), location = pairPath(a, b);
    const messageId = digest(['personal-message-v1', a, b, requestId]);
    // A local invalidation cannot shield other workers. Reserve a random
    // marker only. Never put draft text, sender or time into shared history.
    const marker = randomBytes(32).toString('hex');
    const releases = [];
    const build = (messages, pending) => messages.length || pending.length
      ? pair({ state: 'active', pair: digest([a, b].sort()),
        ...(messages.length ? { messages } : {}), ...(pending.length ? { pending } : {}) }, a, b)
      : null;
    const permitted = async () => {
      if (!await this.retained(viewer, peer)) throw messageConflict();
      await confirm();
    };
    const prior = messages => {
      const sent = messages.find(item => item.messageId === messageId);
      if (sent && (sent.from !== a || sent.text !== text)) throw messageConflict();
      return sent;
    };
    let expected;
    try {
      const reserved = await this.store.update(location, raw => {
        const row = pair(raw, a, b);
        if (row?.state === 'closed') throw messageConflict();
        const messages = row?.messages ?? [];
        if (prior(messages)) return expected = raw;
        if (messages.length >= 128) throw limit();
        // Bound abandoned attempts even if a worker exits. Evicted attempts
        // cannot publish. An acknowledged message never occupies a slot.
        return expected = build(messages, [...(row?.pending ?? []).slice(-7), marker]);
      }, { beforeWrite: permitted });
      if (!expected || !isDeepStrictEqual(reserved, expected)) throw messageError();
      if (!reserved.pending?.includes(marker)) return;
      const saved = await this.store.update(location, raw => {
        const row = pair(raw, a, b);
        if (!row?.pending?.includes(marker)) throw messageConflict();
        const messages = row.messages ?? [];
        const pending = row.pending.filter(id => id !== marker);
        if (prior(messages)) return expected = build(messages, pending);
        if (messages.length >= 128) throw limit();
        const createdAt = Math.max(now, messages.at(-1)?.createdAt ?? 0);
        return expected = build([...messages, { messageId, from: a, text, createdAt }], pending);
      }, { beforeWrite: async () => {
        // Revalidate after reservation and on every conditional publish retry.
        await permitted();
        if (!releases.length) for (const key of notify(a, b)) releases.push(beginReadInvalidation(this.store, key));
      } });
      if (!isDeepStrictEqual(saved, expected)) throw messageError();
    } catch (error) {
      // Never withdraw a committed send after an ambiguous response.
      if (expected) await this.store.update(location, raw => {
        const row = pair(raw, a, b);
        return row?.pending?.includes(marker)
          ? build(row.messages ?? [], row.pending.filter(id => id !== marker)) : raw;
      });
      throw error;
    } finally { for (const finish of releases) finish(); }
  }
  async request(a, b, watch) {
    const path = requestPath(a, b);
    watch?.([path]);
    return requestRecord(await this.store.read(path), a, b);
  }
  async changeRequest(viewer, peer, previous, next, confirm) {
    const a = actorKey(viewer), b = actorKey(peer);
    const saved = await updateWithInvalidation(this.store, requestPath(a, b), () => requestKeys(a, b), raw => {
      if (isDeepStrictEqual(raw, next)) return raw;
      if (!isDeepStrictEqual(raw, previous) || raw?.state === 'closed') throw messageConflict();
      return requestRecord(next, a, b);
    }, { beforeWrite: async () => {
      if (!await this.retained(viewer, peer)) throw messageConflict();
      await confirm();
    } });
    if (!isDeepStrictEqual(saved, next)) throw messageError();
  }
  async export(account) {
    const owner = actorKey(account), guards = [], personalMessages = [], personalMessageRequests = [];
    const watch = keys => guards.push(watchPendingRead(this.store, keys));
    try {
      watch([account]);
      const row = await this.read(account, watch);
      for (const [peer, ref] of contacts(row)) {
        const request = await this.request(owner, peer, watch);
        if (request && request.state !== 'closed' && request.actor === owner) {
          personalMessageRequests.push({ friendId: ref, action: request.action, revision: request.revision });
        } else if (request?.from === owner && request.to === peer && request.actor === peer) {
          const revision = acceptedRequestRevision(request);
          if (revision !== null) personalMessageRequests.push({ friendId: ref, action: 'request', revision });
        }
        const location = pairPath(owner, peer);
        watch([location]);
        const current = pair(await this.store.read(location), owner, peer);
        const messages = (current?.messages ?? []).filter(item => item.from === owner)
          .map(({ messageId, text, createdAt }) => ({ messageId, text, createdAt }));
        if (messages.length) personalMessages.push({ friendId: ref, messages });
      }
      return { ...await this.reports.export(account, watch), ...(row?.revision ? { personalMessageReceive: row.receive } : {}),
        ...(personalMessageRequests.length ? { personalMessageRequests } : {}),
        ...(personalMessages.length ? { personalMessages } : {}) };
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw messageConflict(); }
  }
  async erase(account) {
    const owner = actorKey(account), location = indexPath(owner);
    const row = index(await updateWithInvalidation(this.store, location, () => [account, location, preferenceKey(account)], raw => {
      const current = index(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? closed;
    }));
    if (!row || row.state === 'active') throw messageError();
    await this.reports.erase(account);
    for (const [peer] of contacts(row)) {
      const saved = await updateWithInvalidation(this.store, pairPath(owner, peer), () => notify(owner, peer), () => closed);
      if (!isDeepStrictEqual(saved, closed)) throw messageError();
      const request = await updateWithInvalidation(this.store, requestPath(owner, peer),
        () => requestKeys(owner, peer), () => closed);
      if (!isDeepStrictEqual(request, closed)) throw messageError();
      await this.reports.forget(peer, owner);
      await this.#link(peer, owner);
    }
    if (!isDeepStrictEqual(await this.store.update(location, () => closed), closed)) throw messageError();
    return { erased: true };
  }
}

// References live outside pair history. Reporting or acknowledging a report
// must never notify the sender, including through their open transcript.
export const messageGrantKey = account => 'account-history/message-report-grants-v1/' + account + '.json';
const reportPath = owner => 'account-history/message-reports-v1/' + owner + '.json';
const reportRef = (owner, messageId) => 'message_report_' + digest([owner, messageId]);
export const messageReason = value => ['spam', 'harassment', 'other'].includes(value);
const entries = row => Object.entries(row?.reports ?? {});

function reports(raw, owner) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'generation', ...(raw?.reports ? ['reports'] : [])]) || raw.state !== 'active'
    || !revision(raw.generation) || !raw.generation || entries(raw).length > 128
    || raw.reports && !exact(raw.reports, Object.keys(raw.reports))) throw messageError();
  for (const [id, item] of entries(raw)) {
    if (!exact(item, ['peer', 'messageId', 'reason', 'request', 'submittedAt', ...(item?.decision ? ['decision'] : [])])
      || !hex(item.peer) || item.peer === owner || !hex(item.messageId) || id !== reportRef(owner, item.messageId)
      || !messageReason(item.reason) || !hex(item.request) || !revision(item.submittedAt)
      || item.decision && !hex(item.decision)) throw messageError();
  }
  return raw;
}

class MessageReportStore {
  constructor(store) { this.store = store; }
  async grant(account) {
    const row = await this.store.read(messageGrantKey(account));
    return exact(row, ['scope', 'active', 'revision']) && row.scope === 'private-message'
      && row.active === true && revision(row.revision) && row.revision > 0 ? row.revision : null;
  }
  async read(account, watch) {
    const owner = actorKey(account), path = reportPath(owner);
    watch?.([path]);
    return entries(reports(await this.store.read(path), owner));
  }
  async pending(account) {
    return Boolean((await this.read(account)).length || await this.store.read(messageGrantKey(account)));
  }
  async export(account, watch) {
    const personalMessageReports = (await this.read(account, watch)).map(([reportId, item]) => ({
      reportId, messageId: item.messageId, reason: item.reason, submittedAt: item.submittedAt,
      state: item.decision ? 'reviewed' : 'open',
    }));
    return personalMessageReports.length ? { personalMessageReports } : {};
  }
  async #update(owner, change, confirm) {
    const path = reportPath(owner);
    let expected;
    const saved = await updateWithInvalidation(this.store, path, (before, after) => [path,
      ...entries(before).filter(([id, value]) => value !== after.reports?.[id]).map(([id]) => id)], raw => {
      const row = reports(raw, owner);
      if (row?.state === 'closed') {
        if (confirm) throw messageConflict();
        return expected = raw;
      }
      const items = change(row?.reports);
      if (items === row?.reports) return expected = raw;
      return expected = reports({ state: 'active', generation: (row?.generation ?? 0) + 1,
        ...(Object.keys(items).length ? { reports: items } : {}) }, owner);
    }, { beforeWrite: confirm });
    if (!isDeepStrictEqual(saved, expected)) throw messageError();
  }
  async submit(account, author, { messageId, reason, requestId }, submittedAt, confirm) {
    const owner = actorKey(account), id = reportRef(owner, messageId), peer = actorKey(author), request = digest(requestId);
    await this.#update(owner, items => {
      const prior = items?.[id];
      if (prior) {
        if (prior.peer !== peer || prior.reason !== reason) throw messageConflict();
        return items;
      }
      if (Object.values(items ?? {}).some(item => item.request === request)) throw messageConflict();
      if (Object.keys(items ?? {}).length >= 128) throw limit();
      return { ...items, [id]: { peer, messageId, reason, request, submittedAt } };
    }, confirm);
  }
  async acknowledge(account, id, item, decision, confirm) {
    await this.#update(actorKey(account), items => {
      if (!isDeepStrictEqual(items?.[id], item)) throw messageConflict();
      if (item.decision === decision) return items;
      if (item.decision) throw messageConflict();
      return { ...items, [id]: { ...item, decision } };
    }, confirm);
  }
  async forget(owner, peer) {
    // Advance the generation even when empty to fence a first report racing deletion.
    await this.#update(owner, items => Object.fromEntries(Object.entries(items ?? {}).filter(([, item]) => item.peer !== peer)));
  }
  async erase(account) {
    const path = reportPath(actorKey(account)), key = messageGrantKey(account);
    const saved = await updateWithInvalidation(this.store, path, raw => [path, ...entries(raw).map(([id]) => id)], () => closed);
    if (!isDeepStrictEqual(saved, closed)) throw messageError();
    if (await updateWithInvalidation(this.store, key, () => [key], () => null) !== null) throw messageError();
  }
}

// One reciprocal record per pair. Request permissions are independent of
// friendships and Nearby choices. No aliases or free text are stored.
const requestPath = (a, b) => 'account-history/pod-message-requests-v1/' + digest([a, b].sort()) + '.json';
export const requestListKey = actor => 'message-requests/' + actor;
const requestKeys = (a, b) => [requestPath(a, b), requestListKey(a), requestListKey(b)];
const states = new Map([['request', 'pending'], ['accept', 'accepted'], ['decline', 'declined'],
  ['cancel', 'cancelled'], ['disconnect', 'disconnected']]);
function requestRecord(raw, a, b) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (a === b || !exact(raw, ['state', 'revision', 'from', 'to', 'podId', 'senderSeat', 'recipientSeat', 'token',
    'actor', 'action', 'receipt', 'starts']) || !revision(raw.revision) || !raw.revision
    || !states.has(raw.action) || states.get(raw.action) !== raw.state
    || ![a, b].includes(raw.from) || ![a, b].includes(raw.to) || raw.from === raw.to || ![a, b].includes(raw.actor)
    || ['request', 'cancel'].includes(raw.action) && raw.actor !== raw.from
    || ['accept', 'decline'].includes(raw.action) && raw.actor !== raw.to
    || typeof raw.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,96}$/.test(raw.podId)
    || ![raw.senderSeat, raw.recipientSeat].every(id => typeof id === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(id))
    || raw.senderSeat === raw.recipientSeat || !hex(raw.token) || !hex(raw.receipt)
    || !Array.isArray(raw.starts) || !raw.starts.length || raw.starts.length > 128 || !raw.starts.every(hex)) throw messageError();
  return raw;
}
