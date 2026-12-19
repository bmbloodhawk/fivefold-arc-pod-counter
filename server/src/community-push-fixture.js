import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { allowsPodReply } from './community-inbox-store.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const exact = (value, keys) => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable === true
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const accountId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const deviceId = value => typeof value === 'string' && /^push_device_[a-f0-9]{64}$/.test(value);
const noticeId = value => typeof value === 'string' && /^notice_[a-f0-9]{64}$/.test(value);
const generation = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const timestamp = value => generation(value) && value <= 8_640_000_000_000_000;
const failure = (suffix, status) => Object.assign(new Error('Device alerts are unavailable.'), { code: 'INBOX_PUSH_' + suffix, status });
const conflict = () => failure('CONFLICT', 409), unavailable = () => failure('UNAVAILABLE', 503);
const closed = Object.freeze({ state: 'closed' });
const disabled = Object.freeze({ enabled: false, generation: 0 });
const payload = Object.freeze({ title: 'Fivefold Arc', body: 'You have an update.' });

function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  const hasClaim = Object.hasOwn(raw ?? {}, 'claim');
  if (!exact(raw, ['state', 'binding', 'generation', 'enabled', 'changedAt', ...(hasClaim ? ['claim'] : [])])
    || raw.state !== 'active' || !digest(raw.binding) || !generation(raw.generation) || raw.generation < 1
    || typeof raw.enabled !== 'boolean' || !timestamp(raw.changedAt)) throw unavailable();
  if (hasClaim && (!exact(raw.claim, ['noticeId', 'createdAt', 'token']) || !noticeId(raw.claim.noticeId)
    || !timestamp(raw.claim.createdAt) || !digest(raw.claim.token))) throw unavailable();
  return raw;
}
const view = point => point ? { enabled: point.enabled, generation: point.generation } : disabled;
const path = owner => 'community-inbox-v1/recipient_' + hash(owner) + '/push-fixture.json';

export class CommunityPushFixtureDevices {
  constructor(store, now = Date.now) { this.store = store; this.now = now; }

  async read(owner, binding) {
    const point = decode(await this.store.read(path(owner)));
    if (point?.state === 'closed') throw failure('CLOSED', 409);
    if (point && point.binding !== binding) throw conflict();
    return point;
  }

  async change(owner, binding, expected, enabled, confirm) {
    const changedAt = this.now();
    if (!timestamp(changedAt)) throw unavailable();
    const saved = decode(await this.store.update(path(owner), raw => {
      const current = decode(raw);
      if (current?.state === 'closed') throw failure('CLOSED', 409);
      if (current && current.binding !== binding) throw conflict();
      const version = current?.generation ?? 0, previous = current?.enabled ?? false;
      if (previous === enabled && (version === expected || version === expected + 1)) return raw;
      if (version !== expected || version === Number.MAX_SAFE_INTEGER) throw conflict();
      return { ...current, state: 'active', binding, generation: version + 1, enabled,
        changedAt: Math.max(changedAt, current?.changedAt ?? 0) };
    }, { beforeWrite: confirm }));
    if (saved?.state === 'closed' || (saved?.enabled ?? false) !== enabled
      || saved && (saved.binding !== binding || ![expected, expected + 1].includes(saved.generation))) throw unavailable();
    return view(saved);
  }

  async claim(owner, device, notice) {
    const token = randomBytes(32).toString('hex');
    const saved = decode(await this.store.update(path(owner), raw => {
      const current = decode(raw);
      if (!current?.enabled || current.binding !== device.binding || current.generation !== device.generation
        || notice.createdAt <= current.changedAt) return raw;
      const prior = current.claim;
      if (prior && (prior.createdAt > notice.createdAt
        || prior.createdAt === notice.createdAt && prior.noticeId >= notice.id)) return raw;
      return { ...current, claim: { noticeId: notice.id, createdAt: notice.createdAt, token } };
    }));
    return saved?.claim?.token === token ? token : null;
  }

  async export(owner) {
    const point = decode(await this.store.read(path(owner)));
    return point?.state === 'active' ? { enabled: point.enabled, changedAt: point.changedAt } : undefined;
  }

  async pending(owner) {
    return decode(await this.store.read(path(owner)))?.state === 'active';
  }

  async erase(owner) {
    const saved = await this.store.update(path(owner), raw => decode(raw)?.state === 'closed' ? raw : closed);
    if (!isDeepStrictEqual(saved, closed)) throw unavailable();
  }
}

export function createCommunityPushFixture({ appEnv, enabled, manifest, fixture, devices, accountHistory, inbox, groups }) {
  if (appEnv !== 'test' || !enabled || !devices || !groups || !exact(manifest, ['accounts'])
    || !Array.isArray(manifest.accounts) || !manifest.accounts.length || manifest.accounts.length > 50
    || !exact(fixture, ['attention', 'sink']) || typeof fixture.attention !== 'function' || typeof fixture.sink !== 'function') return null;
  const subjects = new Map(), accounts = new Map(), deviceIds = new Set();
  for (const pair of manifest.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId', 'deviceId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || !accountId(pair.accountId) || !deviceId(pair.deviceId) || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)
      || deviceIds.has(pair.deviceId)) return null;
    const binding = hash(pair.deviceId);
    subjects.set(pair.providerSubject, { ...pair, binding });
    accounts.set(pair.accountId, subjects.get(pair.providerSubject));
    deviceIds.add(pair.deviceId);
  }
  const authority = new ExistingAccountAuthority({ accountHistory });
  const { attention, sink } = fixture;
  return {
    allowsSubject: subject => subjects.has(subject),
    async device(subject, target, operation, expected) {
      const pair = subjects.get(subject);
      if (!pair) throw failure('FORBIDDEN', 403);
      const result = await authority.run(subject, target, { capture: false }, async owner => {
        if (owner !== pair.accountId) throw conflict();
        if (operation === 'state') return view(await devices.read(owner, pair.binding));
        const confirm = async () => {
          if (await accountHistory.existingAccount(subject) !== owner || await accountHistory.isAccountAvailable(owner) !== true
            || await accountHistory.existingAccount(subject) !== owner) throw conflict();
        };
        return devices.change(owner, pair.binding, expected, operation === 'enable', confirm);
      });
      return { targetAccountId: result.accountId, data: result.data };
    },
    async deliver(input) {
      if (!exact(input, ['accountId', 'noticeId']) || !noticeId(input.noticeId)) return false;
      const owner = input.accountId, pair = accounts.get(owner);
      if (!pair) return false;
      try {
        const device = await devices.read(owner, pair.binding), notice = await inbox.get(owner, input.noticeId);
        if (!device?.enabled || !normalReply(notice) || notice.createdAt <= device.changedAt) return false;
        const claim = await devices.claim(owner, device, notice);
        if (!claim) return false;
        const route = { podId: notice.podId, parentId: notice.postId, replyId: notice.replyId };
        const eligible = async () => {
          const settings = await inbox.preferences(owner);
          const pod = settings.pods[notice.podId];
          return settings.mode === 'quiet' && settings.ownPostReplies === true && !pod?.muted && allowsPodReply(pod, notice.createdAt)
            && Math.max(settings.modeChangedAt ?? -1, settings.replyChangedAt ?? -1, pod?.muteChangedAt ?? -1) < notice.createdAt;
        };
        if (!await eligible()) return false;
        const sourceCurrent = async () => {
          const selected = await groups.selectedReply(pair.providerSubject, owner, route);
          const reply = await groups.registry.resolvePublished(route.podId, route.replyId, route.parentId);
          return reply && !await groups.invitationBlocks.between(owner, reply.scope.ownerId)
            && selected.targetAccountId === owner && !selected.data.parentRemoved && selected.data.root.isMine === true
            && selected.data.entries[0]?.id === notice.replyId && selected.data.entries[0].isMine === false;
        };
        const recipientCurrent = async () => await eligible() && isDeepStrictEqual(await inbox.get(owner, notice.id), notice);
        if (!await sourceCurrent() || !await recipientCurrent() || !await sourceCurrent()) return false;
        // Mute or read state can change during the final source lookup.
        if (!await recipientCurrent()) return false;
        const current = await devices.read(owner, pair.binding);
        const interruption = attention(pair.deviceId);
        if (!current?.enabled || current.generation !== device.generation || current.claim?.token !== claim
          || !exact(interruption, ['quiet', 'playing']) || interruption.quiet !== false || interruption.playing !== false) return false;
        // A lost sink acknowledgement consumes this one fixture attempt.
        await sink(pair.deviceId, payload);
        return true;
      } catch { return false; }
    },
  };
}

const normalReply = notice => notice?.kind === 'pod-reply' && notice.attention === 'normal' && notice.read === false;
const prefix = '/api/community/updates/push';
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const reject = (status, code) => reply(status, { error: { code, message: 'Device alerts are unavailable.' } });

export async function communityPushFixtureRoute({ req, url, service, verifySubject, admit, readBody }) {
  const operation = url.pathname.slice(prefix.length + 1);
  if (!service || req.method !== 'POST' || req.url !== prefix + '/' + operation || !['state', 'enable', 'disable'].includes(operation) && !(service.web && ['quiet', 'hours', 'categories'].includes(operation))) {
    return reject(404, 'INBOX_PUSH_DISABLED');
  }
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(String(req.headers['content-type'] ?? ''))) {
    return reject(415, 'INBOX_PUSH_INPUT');
  }
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return reject(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return reject(403, 'INBOX_PUSH_FORBIDDEN');
    if (await admit({ req, subject, operation: operation === 'state' ? 'history' : 'markRead' }) !== true) return reject(429, 'INBOX_PUSH_RATE_LIMIT');
    const enrollment = service.web && operation === 'enable';
    const field = enrollment ? 'registration' : operation === 'quiet' ? 'pause' : operation === 'hours' ? 'quietHours'
      : operation === 'categories' ? 'change' : null;
    const input = await readBody(enrollment ? 3072 : 1024);
    if (!exact(input, ['targetAccountId', ...(operation === 'state' ? [] : ['expectedGeneration']), ...(field ? [field] : [])]) || !accountId(input.targetAccountId)
      || operation !== 'state' && !generation(input.expectedGeneration)) return reject(400, 'INBOX_PUSH_INPUT');
    return reply(200, await service.device(subject, input.targetAccountId, operation, input.expectedGeneration, field ? input[field] : undefined));
  } catch (cause) {
    if (cause?.status === 401) return reject(401, 'ACCOUNT_AUTH_REQUIRED');
    if ([400, 403, 409, 413].includes(cause?.status)) return reject(cause.status, cause.code);
    return reject(503, 'INBOX_PUSH_UNAVAILABLE');
  }
}
