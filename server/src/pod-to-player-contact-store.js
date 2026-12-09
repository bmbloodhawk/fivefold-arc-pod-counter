import { isDeepStrictEqual } from 'node:util';
import { competitionError, digest } from './competition-values.js';
import { capturePodToPlayerHandoff, capturePodToPlayerHandoffAttempt, podToPlayerHandoffId, captureOwnedPodToPlayerHandoff,
  handoffHash, handoffSecret, capturePodToPlayerConsentIdentity, capturePodToPlayerConsentAttempt, podToPlayerContactId,
  capturePodToPlayerConsentReference, podToPlayerConsentReferences, captureOwnedPodToPlayerConsent, podToPlayerContactKind } from './pod-to-player-contact-values.js';

const failure = (name, status, message) => competitionError(message, status, `GROUP_CONTENT_${name}`);
const invalid = () => failure('INPUT', 400, 'Invalid group request.');
const corrupt = () => failure('STORAGE', 503, 'Group content is unavailable. Try again later.');
const conflict = () => failure('CONFLICT', 409, 'Group access or content changed. Reopen the group before continuing.');
const missing = () => failure('UNAVAILABLE', 404, 'That Pod or group content is unavailable.');
const closed = () => Object.assign(new Error('Group content enrollment is closed or unavailable.'), { status: 409, code: 'GROUP_REGISTRY_CLOSED' });
const terminal = () => ({ schemaVersion: 1, state: 'closed' });
const pathFor = key => `pod-to-player-handoffs-v1/${key}.json`;
function consentPath(sourcePodId, key) {
  if (typeof sourcePodId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(sourcePodId) || !handoffHash(key)) throw invalid();
  return `pod-to-player-contacts-v1/${sourcePodId}/${key}.json`;
}
const consentRefPath = ref => consentPath(ref.role === 'sender' ? ref.podId : ref.sourcePodId, ref.contactId);
const exact = (value, fields) => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const io = async action => { try { return await action(); } catch (error) { throw error?.code ? error : corrupt(); } };
function point(raw, key) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  if (!exact(raw, ['schemaVersion', 'state', 'source', 'authority', 'secret', 'version']) || raw.schemaVersion !== 1 || raw.state !== 'active'
    || !handoffHash(raw.authority) || !handoffSecret(raw.secret) || !Number.isSafeInteger(raw.version) || raw.version < 1) throw corrupt();
  let source;
  try { source = capturePodToPlayerHandoff(raw.source); } catch { throw corrupt(); }
  if (podToPlayerHandoffId(source) !== key) throw corrupt();
  return { schemaVersion: 1, state: 'active', source, authority: raw.authority, secret: raw.secret, version: raw.version };
}
function consentPoint(raw, sourcePodId, key) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  if (!exact(raw, ['schemaVersion', 'state', 'identity', 'privateLabel', 'enabled', 'authority', 'generation', 'version'])
    || raw.schemaVersion !== 1 || raw.state !== 'active' || !Number.isSafeInteger(raw.version) || raw.version < 1) throw corrupt();
  let identity, captured;
  try {
    identity = capturePodToPlayerConsentIdentity(raw.identity);
    captured = capturePodToPlayerConsentAttempt({ privateLabel: raw.privateLabel, enabled: raw.enabled, authority: raw.authority,
      generation: raw.generation, expectedVersion: 0, expectedGeneration: null });
  } catch { throw corrupt(); }
  if (identity.source.podId !== sourcePodId || podToPlayerContactId(identity) !== key) throw corrupt();
  const { privateLabel, enabled, authority, generation } = captured;
  return { schemaVersion: 1, state: 'active', identity, privateLabel, enabled, authority, generation, version: raw.version };
}

// Internal point storage only. The registry owns enrolled lifetime witnesses;
// the later service must provide actual account and canonical source authority.
export class PodToPlayerContactStore {
  constructor({ store }) { this.store = store; }
  async #change(key, change) {
    let expected;
    const saved = await io(() => this.store.update(pathFor(key), raw => {
      const next = change(raw); expected = point(next, key); return next;
    }));
    const captured = point(saved, key);
    if (expected === undefined || !isDeepStrictEqual(expected, captured)) throw corrupt();
    return captured;
  }
  async mintHandoff(input, attempt, confirm) {
    const source = capturePodToPlayerHandoff(input), key = podToPlayerHandoffId(source);
    const { authority, secret, expectedVersion } = capturePodToPlayerHandoffAttempt(attempt);
    if (typeof confirm !== 'function') throw invalid();
    const before = point(await io(() => this.store.read(pathFor(key))), key);
    if (before?.state === 'closed') throw closed();
    await confirm();
    const saved = await this.#change(key, raw => {
      const current = point(raw, key);
      if (current?.state === 'closed') throw closed();
      if (!isDeepStrictEqual(current, before)) throw conflict();
      if (current?.version === expectedVersion + 1 && current.authority === authority && current.secret === secret) return raw;
      if ((current?.version ?? 0) !== expectedVersion) throw conflict();
      if (current?.authority === authority) return raw;
      if (current?.secret === secret || current?.version === Number.MAX_SAFE_INTEGER) throw conflict();
      return { schemaVersion: 1, state: 'active', source, authority, secret, version: (current?.version ?? 0) + 1 };
    });
    return `tc1.${key}.${saved.secret}`;
  }
  async readHandoff(key, secret) {
    if (!handoffHash(key) || !handoffSecret(secret)) throw invalid();
    const saved = point(await io(() => this.store.read(pathFor(key))), key);
    if (!saved || saved.state === 'closed' || saved.secret !== secret) throw missing();
    return saved;
  }
  // Trusted exact-point preparation only. The service supplies actor/source
  // authority and the registry separately verifies all retained lifetime refs.
  async prepareHandoff(input) {
    const source = capturePodToPlayerHandoff(input), key = podToPlayerHandoffId(source);
    const current = point(await io(() => this.store.read(pathFor(key))), key);
    if (current?.state === 'closed') throw closed();
    if (current && !isDeepStrictEqual(current.source, source)) throw corrupt();
    return { source, expectedVersion: current?.version ?? 0, current };
  }
  async prepareConsent(input) {
    const identity = capturePodToPlayerConsentIdentity(input), key = podToPlayerContactId(identity);
    const current = consentPoint(await io(() => this.store.read(consentPath(identity.source.podId, key))), identity.source.podId, key);
    if (current?.state === 'closed') throw closed();
    if (current && !isDeepStrictEqual(current.identity, identity)) throw corrupt();
    return { identity, expectedVersion: current?.version ?? 0, expectedGeneration: current?.generation ?? null, current };
  }
  async readOwnConsent(input, accountId) {
    if (!exact(input, ['sourcePodId', 'contactId']) || typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) throw invalid();
    const ref = capturePodToPlayerConsentReference({ kind: podToPlayerContactKind, role: 'recipient', direction: 'pod-to-player',
      sourcePodId: input.sourcePodId, contactId: input.contactId, accountId, subjectKey: digest(accountId) });
    const saved = consentPoint(await io(() => this.store.read(consentPath(ref.sourcePodId, ref.contactId))), ref.sourcePodId, ref.contactId);
    if (!saved || saved.state === 'closed' || saved.identity.recipient.accountId !== accountId || saved.identity.recipient.subjectKey !== ref.subjectKey) throw missing();
    return saved;
  }
  async prepareOwnedHandoff(input, id) {
    const source = capturePodToPlayerHandoff(input), key = podToPlayerHandoffId(source);
    const saved = point(await io(() => this.store.read(pathFor(key))), key);
    if (!saved || saved.state === 'closed') return null;
    if (!isDeepStrictEqual(saved.source, source)) throw corrupt();
    return { entry: captureOwnedPodToPlayerHandoff({ kind: source.kind, id, podId: source.podId, planId: source.planId, planRevision: source.planRevision }),
      version: saved.version, authority: saved.authority };
  }
  async isHandoffRetained(source, expected) {
    const path = pathFor(podToPlayerHandoffId(source)).slice(0, -5);
    const [state, version, authority] = await Promise.all(['state', 'version', 'authority'].map(field => io(() => this.store.read(`${path}/${field}.json`))));
    if (state === null || state === 'closed') return false;
    if (state !== 'active' || !Number.isSafeInteger(version) || version < 1 || !handoffHash(authority)) throw corrupt();
    return version === expected.version && authority === expected.authority;
  }
  async eraseHandoff(source) {
    await this.#change(podToPlayerHandoffId(source), terminal);
    return { erased: true };
  }
  async #changeConsent(sourcePodId, key, change) {
    let expected;
    const saved = await io(() => this.store.update(consentPath(sourcePodId, key), raw => {
      const next = change(raw); expected = consentPoint(next, sourcePodId, key); return next;
    }));
    const captured = consentPoint(saved, sourcePodId, key);
    if (expected === undefined || !isDeepStrictEqual(expected, captured)) throw corrupt();
    return captured;
  }
  async saveConsent(input, attempt, confirm) {
    const identity = capturePodToPlayerConsentIdentity(input), key = podToPlayerContactId(identity), sourcePodId = identity.source.podId;
    const { privateLabel, enabled, authority, generation, expectedVersion, expectedGeneration } = capturePodToPlayerConsentAttempt(attempt);
    if (typeof confirm !== 'function') throw invalid();
    const before = consentPoint(await io(() => this.store.read(consentPath(sourcePodId, key))), sourcePodId, key);
    if (before?.state === 'closed') throw closed();
    if (await confirm() !== true) throw invalid();
    return this.#changeConsent(sourcePodId, key, raw => {
      const current = consentPoint(raw, sourcePodId, key);
      if (current?.state === 'closed') throw closed();
      if (!isDeepStrictEqual(current, before)) throw conflict();
      if (current?.version === expectedVersion + 1 && isDeepStrictEqual(current.identity, identity)
        && current.privateLabel === privateLabel && current.enabled === enabled && current.authority === authority && current.generation === generation) return raw;
      if ((current?.version ?? 0) !== expectedVersion || (current?.generation ?? null) !== expectedGeneration
        || current?.generation === generation || current?.version === Number.MAX_SAFE_INTEGER) throw conflict();
      return { schemaVersion: 1, state: 'active', identity, privateLabel, enabled, authority, generation, version: expectedVersion + 1 };
    });
  }
  async readConsent(sourcePodId, key, generation) {
    const path = consentPath(sourcePodId, key);
    if (!handoffHash(generation)) throw invalid();
    const saved = consentPoint(await io(() => this.store.read(path)), sourcePodId, key);
    if (!saved || saved.state === 'closed' || !saved.enabled || saved.generation !== generation) throw missing();
    return saved;
  }
  async prepareOwnedConsent(input, id) {
    const ref = capturePodToPlayerConsentReference(input);
    if (ref.role !== 'recipient') throw invalid();
    const saved = consentPoint(await io(() => this.store.read(consentRefPath(ref))), ref.sourcePodId, ref.contactId);
    if (!saved || saved.state === 'closed') return null;
    const refs = podToPlayerConsentReferences(saved.identity);
    if (!isDeepStrictEqual(refs.recipient, ref)) throw corrupt();
    const { planId, planRevision } = saved.identity.source;
    return { entry: captureOwnedPodToPlayerConsent({ kind: ref.kind, id, sourcePodId: ref.sourcePodId, planId, planRevision,
      enabled: saved.enabled, privateLabel: saved.privateLabel }), ...refs,
      version: saved.version, generation: saved.generation, authority: saved.authority };
  }
  async isConsentRetained(input, expected) {
    const ref = capturePodToPlayerConsentReference(input);
    if (ref.role !== 'recipient') throw invalid();
    const base = consentRefPath(ref).slice(0, -5), read = field => io(() => this.store.read(`${base}/${field}.json`));
    const state = await read('state');
    if (state === null || state === 'closed') return false;
    if (state !== 'active') throw corrupt();
    let version, generation, authority, failure, failed = false;
    try {
      version = await read('version');
      if (!Number.isSafeInteger(version) || version < 1) throw corrupt();
      generation = await read('generation');
      if (!handoffHash(generation)) throw corrupt();
      authority = await read('authority');
      if (!handoffHash(authority)) throw corrupt();
    } catch (error) { failure = error; failed = true; }
    let after;
    try { after = await read('state'); }
    catch (error) { throw failed ? failure : error; }
    if (after === null || after === 'closed') return false;
    if (failed) throw failure;
    if (after !== 'active') throw corrupt();
    return version === expected.version && generation === expected.generation && authority === expected.authority;
  }
  async eraseConsent(input) {
    const ref = capturePodToPlayerConsentReference(input), sourcePodId = ref.role === 'sender' ? ref.podId : ref.sourcePodId;
    await this.#changeConsent(sourcePodId, ref.contactId, terminal);
    return { erased: true };
  }
}
