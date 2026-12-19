import { PlayingNow, playingNowIdFor, playingNowActive } from './playing-now.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const kinds = ['pod-friendly-challenge', 'pod-invitation', 'pod-mention', 'pod-reply'];
const terminal = Object.freeze({ state: 'closed' });
// Registration is an account preference. Its export and deletion stay
// independent of inbox paging, delivery records and Pod storage.
const path = owner => 'account-history/push-devices-v1/' + createHash('sha256').update(owner).digest('hex') + '.json';
const fail = (code, status) => Object.assign(new Error('Device alerts are unavailable.'), { code: 'INBOX_PUSH_' + code, status });
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const version = value => Number.isSafeInteger(value) && value >= 0;
const validKinds = values => Array.isArray(values) && values.length >= 1 && values.length <= kinds.length
  && new Set(values).size === values.length && values.every(kind => kinds.includes(kind));
// Only browser push services. The origin and path are both fixed, including
// when re-reading a stored registration. No endpoints in logs or exports.
export const validPushEndpoint = value => typeof value === 'string' && value.length <= 1536
  && /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[a-zA-Z0-9_:=.-]{16,1400}$/.test(value);

const clock = input => typeof input === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(input);
const formatter = timeZone => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function validHours(value) {
  if (!exact(value, ['start', 'end', 'timeZone']) || !clock(value.start) || !clock(value.end) || value.start === value.end
    || typeof value.timeZone !== 'string' || value.timeZone.length > 100
    || !/^(?:UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value.timeZone)) return false;
  try { formatter(value.timeZone); return true; } catch { return false; }
}
// Convert each instant independently so skipped and repeated hours follow the saved local clock.
function scheduledQuiet({ start, end, timeZone }, createdAt, now) {
  const local = formatter(timeZone);
  return [createdAt, now].some(instant => {
    const time = local.format(instant);
    return start < end ? start <= time && time < end : time >= start || time < end;
  });
}
const hoursOf = row => row?.quietHours ? { quietHours: row.quietHours } : {};

// Pauses belong to this device generation. A crashed tab cannot mute it forever.
const pauseMs = 2 * 60 * 60 * 1000;
// A newly enrolled browser may already have a game open in another tab.
// Keep inbox delivery immediate while those tabs register their pauses.
const enrollmentQuietMs = 60_000;
const validSubscription = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sameSubscription = (point, digest) => point?.endpoint && createHash('sha256').update(point.endpoint).digest('hex') === digest;
const pauseId = id => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
const quietFor = (point, createdAt, now) => point.quietHours && scheduledQuiet(point.quietHours, createdAt, now)
  || createdAt <= Math.max(point.changedAt, point.quietThrough ?? 0)
  || Object.values(point.pauses ?? {}).some(until => createdAt <= until);

function decode(row) {
  if (row === null || isDeepStrictEqual(row, terminal)) return row;
  const claims = row?.claims ?? {};
  if (!exact(row, ['state', 'generation', 'changedAt', ...(row?.endpoint !== undefined ? ['endpoint', 'categories'] : []),
    ...(row?.claims !== undefined ? ['claims'] : []), ...(row?.pauses !== undefined ? ['pauses'] : []),
    ...(row?.quietHours !== undefined ? ['quietHours'] : []), ...(row?.quietThrough !== undefined ? ['quietThrough'] : [])]) || row.state !== 'active' || !version(row.generation) || !version(row.changedAt)
    || row.endpoint !== undefined && (!validPushEndpoint(row.endpoint) || !validKinds(row.categories))
    || row.quietHours !== undefined && (!row.endpoint || !validHours(row.quietHours))
    || row.quietThrough !== undefined && (!row.endpoint || !version(row.quietThrough))
    || row.pauses !== undefined && (!row.endpoint || !row.pauses || typeof row.pauses !== 'object' || Array.isArray(row.pauses)
      || Object.keys(row.pauses).length > 8 || Object.entries(row.pauses).some(([id, until]) => !pauseId(id) || !version(until)))
    || !claims || Array.isArray(claims) || typeof claims !== 'object' || Object.keys(claims).length > 24
    || Object.entries(claims).some(([id, record]) => !/^notice_[a-f0-9]{64}$/.test(id)
      || !exact(record, ['time', 'token']) || !version(record.time) || typeof record.token !== 'string')) throw fail('UNAVAILABLE', 503);
  return row;
}
const summary = point => ({ enabled: Boolean(point?.endpoint), categories: point?.categories ?? [], generation: point?.generation ?? 0, ...hoursOf(point) });

// One device per account. Replacing or disabling it clears the previous endpoint.
export class CommunityWebPushDevices {
  constructor(store, now = Date.now) { this.store = store; this.now = now; }
  async read(owner) { return decode(await this.store.read(path(owner))); }
  #update(owner, change, options) {
    return updateWithInvalidation(this.store, path(owner), () => [path(owner)], change, options);
  }
  async pending(owner) { return (await this.read(owner))?.state === 'active'; }
  async export(owner) {
    const row = await this.read(owner);
    return row?.state === 'active' ? { enabled: !!row.endpoint, changedAt: row.changedAt, categories: row.categories ?? [], ...hoursOf(row) } : undefined;
  }
  async erase(owner) {
    const result = await this.#update(owner, () => terminal);
    if (!isDeepStrictEqual(result, terminal)) throw fail('UNAVAILABLE', 503);
  }
  async change(owner, generation, registration, confirm) {
    const now = this.now();
    const saved = decode(await this.#update(owner, raw => {
      const point = decode(raw);
      if (point?.state === 'closed') throw fail('CLOSED', 409);
      const current = point?.generation ?? 0;
      if (current === generation + 1 && point.endpoint === registration?.endpoint
        && isDeepStrictEqual(point.categories, registration?.categories)) return raw;
      if (generation !== current || !version(current + 1)) throw fail('CONFLICT', 409);
      const next = { state: 'active', generation: current + 1, changedAt: Math.max(now, point?.changedAt ?? 0) };
      if (!registration) return next;
      next.endpoint = registration.endpoint;
      next.categories = registration.categories;
      if (point?.endpoint === next.endpoint) {
        if (point.pauses) next.pauses = point.pauses;
        if (point.quietThrough !== undefined) next.quietThrough = point.quietThrough;
      } else if (registration.syncGames) next.quietThrough = this.now() + enrollmentQuietMs;
      return { ...next, ...hoursOf(point) };
    }, { beforeWrite: confirm }));
    if (saved?.generation !== generation + 1 || saved.endpoint !== registration?.endpoint
      || !isDeepStrictEqual(saved.categories, registration?.categories)) throw fail('CONFLICT', 409);
    return saved;
  }
  async categories(owner, generation, input, confirm) {
    if (!exact(input, ['subscription', 'categories']) || !validSubscription(input.subscription) || !validKinds(input.categories)) throw fail('INPUT', 400);
    const subscription = input.subscription, categories = [...input.categories];
    const applied = point => point?.generation === generation + 1 && sameSubscription(point, subscription)
      && isDeepStrictEqual(point.categories, categories);
    const saved = decode(await this.#update(owner, raw => {
      const point = decode(raw);
      if (applied(point)) return raw;
      if (!point?.endpoint || point.generation !== generation || !version(generation + 1)) throw fail('CONFLICT', 409);
      if (!sameSubscription(point, subscription)) throw fail('DIFFERENT_DEVICE', 409);
      return { ...point, categories, generation: generation + 1, changedAt: Math.max(this.now(), point.changedAt) };
    }, { beforeWrite: confirm }));
    if (!applied(saved)) throw fail('CONFLICT', 409);
    return saved;
  }
  async hours(owner, generation, input, confirm) {
    if (input !== null && !validHours(input)) throw fail('INPUT', 400);
    const hours = input && { ...input };
    const saved = decode(await this.#update(owner, raw => {
      const point = decode(raw);
      if (!point?.endpoint) throw fail('CONFLICT', 409);
      if (point.generation === generation + 1 && isDeepStrictEqual(point.quietHours ?? null, hours)) return raw;
      if (point.generation !== generation || !version(generation + 1)) throw fail('CONFLICT', 409);
      const next = { ...point, generation: generation + 1, changedAt: Math.max(this.now(), point.changedAt) };
      if (hours) next.quietHours = hours;
      else delete next.quietHours;
      return next;
    }, { beforeWrite: confirm }));
    if (!saved?.endpoint || saved.generation !== generation + 1 || !isDeepStrictEqual(saved.quietHours ?? null, hours)) throw fail('CONFLICT', 409);
    return saved;
  }
  async quiet(owner, generation, input, confirm) {
    if (!exact(input, ['id', 'subscription', 'paused']) || !pauseId(input.id) || typeof input.paused !== 'boolean'
      || !validSubscription(input.subscription)) throw fail('INPUT', 400);
    const { id, paused, subscription } = input;
    const matches = row => row?.generation === generation && sameSubscription(row, subscription);
    const now = this.now();
    const saved = decode(await this.#update(owner, raw => {
      const point = decode(raw);
      if (!matches(point)) throw fail('CONFLICT', 409);
      if (!paused && !point.pauses?.[id]) return raw;
      const pauses = Object.fromEntries(Object.entries(point.pauses ?? {}).filter(([, until]) => until > now));
      if (paused) pauses[id] = now + pauseMs;
      else delete pauses[id];
      if (Object.keys(pauses).length > 8) throw fail('CONFLICT', 409);
      const next = { ...point, quietThrough: Math.max(now, point.quietThrough ?? 0) };
      if (Object.keys(pauses).length) next.pauses = pauses;
      else delete next.pauses;
      return next;
    }, { beforeWrite: confirm }));
    if (!matches(saved) || Boolean(saved.pauses?.[id]) !== paused) throw fail('CONFLICT', 409);
    return saved;
  }
  async claim(owner, point, notice) {
    const now = this.now(), token = randomUUID();
    const saved = decode(await this.store.update(path(owner), raw => {
      const current = decode(raw);
      if (current?.generation !== point.generation || current.endpoint !== point.endpoint || quietFor(current, notice.createdAt, now) || current.claims?.[notice.id]) return raw;
      const claims = Object.fromEntries(Object.entries(current.claims ?? {}).filter(([, entry]) => entry.time > now - 60000));
      if (Object.keys(claims).length >= 24) return raw;
      claims[notice.id] = { time: now, token };
      return { ...current, claims };
    }));
    return saved?.claims?.[notice.id]?.token === token ? token : null;
  }
}

export function createCommunityWebPush({ accounts, devices, inbox, accountHistory, transport }) {
  if (!accounts?.length || !devices || !inbox || !transport || typeof transport.send !== 'function'
    || !/^B[\w-]{86}$/.test(transport.publicKey)) return null;
  const playing = new PlayingNow(accountHistory.store);
  const blocks = new MeetupInvitationBlocks(accountHistory.store);
  const subjects = new Map(accounts.map(p => [p.providerSubject, p.accountId]));
  const owners = new Map(accounts.map(p => [p.accountId, p.providerSubject]));
  const authority = new ExistingAccountAuthority({ accountHistory });
  const available = async owner => owners.has(owner) && await accountHistory.isAccountAvailable(owner) === true
    && await accountHistory.existingAccount(owners.get(owner)) === owner;
  return {
    web: true,
    allowsSubject: subject => subjects.has(subject),
    async device(subject, target, operation, generation, registration) {
      const result = await authority.run(subject, target, { capture: false }, async owner => {
        if (subjects.get(subject) !== owner) throw fail('CONFLICT', 409);
        if (operation === 'enable' && (!exact(registration, ['endpoint', 'categories', ...(registration?.syncGames === true ? ['syncGames'] : [])])
          || !validPushEndpoint(registration.endpoint) || !validKinds(registration.categories))) throw fail('INPUT', 400);
        const confirm = async () => { if (!await available(owner)) throw fail('CONFLICT', 409); };
        const point = operation === 'state' ? await devices.read(owner)
          : operation === 'hours' ? await devices.hours(owner, generation, registration, confirm)
          : operation === 'quiet' ? await devices.quiet(owner, generation, registration, confirm)
          : operation === 'categories' ? await devices.categories(owner, generation, registration, confirm)
          : await devices.change(owner, generation, operation === 'enable' ? registration : null, confirm);
        if (point?.state === 'closed') throw fail('CLOSED', 409);
        return { ...summary(point), publicKey: transport.publicKey };
      });
      return { targetAccountId: result.accountId, data: result.data };
    },
    // Only triggered by a fresh transition into the inbox. No history scan,
    // delayed catch-up, or private content in the push payload.
    async notify(owner, id, eligible, observe) {
      if (!owners.has(owner)) return;
      const point = await devices.read(owner);
      if (!point?.endpoint) return;
      const notice = await inbox.get(owner, id);
      const fresh = () => notice && notice.createdAt > point.changedAt && notice.createdAt <= devices.now()
        && devices.now() - notice.createdAt < 60000;
      if (!fresh() || quietFor(point, notice.createdAt, devices.now()) || notice.read || !point.categories.includes(notice.kind)) return;
      const playingId = playingNowIdFor(owner);
      // Producers know the sender and recipient membership while authorizing
      // the source. Hold that pair only in memory until the last device read.
      const sourceChecks = [];
      const watchSource = (sender, memberId, membershipStore) => {
        sourceChecks.push(watchPendingRead(accountHistory.store, [sender]));
        if (sender !== owner) sourceChecks.push(blocks.watchBetween(owner, sender));
        sourceChecks.push(watchPendingRead(membershipStore, [owner, sender, notice.podId + '/' + memberId]));
        sourceChecks.push(watchPendingRead(inbox.store, [notice.podId, notice.postId, notice.replyId, notice.planId].filter(Boolean)));
      };
      const valid = async () => await available(owner) && await observe(watchSource) && eligible(await inbox.preferences(owner))
        && !playingNowActive(await playing.read(playingId), devices.now())
        && isDeepStrictEqual(notice, await inbox.get(owner, id));
      const deviceChanged = watchPendingRead(devices.store, [path(owner)]);
      const accountChanged = watchPendingRead(accountHistory.store, [owner, playingId, playingId + '/alerts']);
      const inboxChanged = inbox.watchAlert(owner, notice);
      let current, cancelled;
      try {
        if (!await valid()) return;
        const claim = await devices.claim(owner, point, notice);
        if (!claim || !await valid()) return;
        current = await devices.read(owner);
        if (!fresh() || current?.generation !== point.generation || quietFor(current, notice.createdAt, devices.now()) || current.claims?.[id]?.token !== claim) return;
      } finally {
        cancelled = [deviceChanged(), accountChanged(), inboxChanged(), ...sourceChecks.map(finish => finish())].some(Boolean);
      }
      if (cancelled) return;
      try { await transport.send(current.endpoint); }
      catch (error) {
        if ([404, 410].includes(error?.statusCode)) await devices.change(owner, point.generation, null);
      }
    },
  };
}
