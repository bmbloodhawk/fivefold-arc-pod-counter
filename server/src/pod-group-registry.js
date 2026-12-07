import { createHash } from 'node:crypto';
import { cleanText, competitionId } from './competition-values.js';
import { PodGroupStore, readMemberHistoryPage, readMemberFeedPage, readMemberDiscussionPage, captureGroupDiscussions, captureGroupScope, captureGroupStage, captureGroupChange, captureGroupPublication, captureGroupHistory, captureGroupId, captureGroupRemoval, captureGroupFeed, captureGroupComments, groupIdForScope } from './pod-group-store.js';
import { createPlanParticipation } from './pod-plan-participation.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const ownerId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const podId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const bucketId = value => typeof value === 'string' && /^b_[a-f0-9]{2}$/.test(value);
const referenceId = value => typeof value === 'string' && /^ref_[a-f0-9]{64}$/.test(value);
class RegistryError extends Error {
  constructor(code, status, message) { super(message); this.code = `GROUP_REGISTRY_${code}`; this.status = status; }
}
const invalid = () => new RegistryError('INPUT', 400, 'Invalid group registry input.');
const closed = () => new RegistryError('CLOSED', 409, 'Group content enrollment is closed or unavailable.');
const corrupt = () => new RegistryError('STORAGE', 503, 'Group content cleanup or enrollment could not be confirmed.');
const full = () => new RegistryError('LIMIT', 409, 'Group registry storage capacity was reached.');
const unavailableContent = () => Object.assign(new Error('That group content is unavailable.'), { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' });
const removedParent = () => Object.assign(new Error('That parent post was removed.'), { status: 409, code: 'GROUP_CONTENT_ERASED' });
const io = async operation => { try { return await operation(); } catch (error) { throw error instanceof RegistryError ? error : corrupt(); } };
const terminal = () => ({ schemaVersion: 1, state: 'closed' });
const removed = (namespace, id, peer) => ({ state: 'erased', peer, binding: hash({ namespace, id, peer }) });
const sorted = map => Object.fromEntries(Object.keys(map).sort().map(key => [key, map[key]]));
// Reuse the point's exact private input/binding schema; registry admission and
// lifecycle authority remain separate from the point's state transitions.
const participation = createPlanParticipation({ hash, invalid, conflict: closed, erased: closed, corrupt, full });

function scope(input) {
  try { return input?.kind === 'plan-participation' ? participation.owned(input) : captureGroupScope(input); } catch { throw invalid(); }
}
export function captureMemberLive(input, entry = false) {
  if (typeof entry !== 'boolean' || !plain(input) || !['conversation', 'feed', 'discussions'].includes(input.surface)
    || !exact(input, ['podId', 'surface', ...(entry ? ['kind', 'id'] : []), ...(Object.hasOwn(input, 'parentId') ? ['parentId'] : [])])) throw invalid();
  pod(input.podId);
  const hasParent = Object.hasOwn(input, 'parentId');
  if (hasParent) {
    if (!['feed', 'discussions'].includes(input.surface) || typeof input.parentId !== 'string') throw invalid();
    captureGroupComments(input.podId, input.parentId, { limit: 1 });
  }
  if (entry) {
    const value = captureGroupId({ podId: input.podId, id: input.id, ...(hasParent ? { parentId: input.parentId } : {}) });
    if (value.kind !== input.kind || !(input.surface === 'discussions' ? ['post', 'message', 'meetup', 'comment']
      : input.surface === 'feed' ? ['post', 'comment'] : ['message', 'meetup']).includes(value.kind)) throw invalid();
  }
  return { podId: input.podId, surface: input.surface, ...(entry ? { kind: input.kind, id: input.id } : {}), ...(hasParent ? { parentId: input.parentId } : {}) };
}
function author(owner) { if (!ownerId(owner)) throw invalid(); return `author_${hash(owner)}`; }
function pod(pod) { if (!podId(pod)) throw invalid(); return pod; }
const refKey = value => `ref_${hash(value)}`;
const bucketKey = key => `b_${key.slice(4, 6)}`;
const headPath = key => `pod-group-registry-v1/${key}/head.json`;
const bucketPath = (key, bucket) => `pod-group-registry-v1/${key}/buckets/${bucket}.json`;
function head(raw) {
  if (raw === null) return null;
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') return terminal();
  if (!exact(raw, ['schemaVersion', 'state', 'buckets']) || raw.schemaVersion !== 1 || !['active', 'closing'].includes(raw.state)
    || !plain(raw.buckets) || Object.keys(raw.buckets).length < 1 || Object.keys(raw.buckets).length > 256
    || Object.entries(raw.buckets).some(([key, value]) => !bucketId(key) || value !== true)) throw corrupt();
  return { schemaVersion: 1, state: raw.state, buckets: sorted(raw.buckets) };
}
function reference(raw, namespaceKey, bucket, key) {
  if (!referenceId(key) || bucketKey(key) !== bucket) throw corrupt();
  if (raw?.state === 'erased') {
    if (!exact(raw, ['state', 'peer', 'binding'])
      || !(namespaceKey.startsWith('author_') ? podId(raw.peer) : typeof raw.peer === 'string' && /^author_[a-f0-9]{64}$/.test(raw.peer))
      || raw.binding !== removed(namespaceKey, key, raw.peer).binding) throw corrupt();
    return removed(namespaceKey, key, raw.peer);
  }
  let value;
  try { value = scope(raw); } catch { throw corrupt(); }
  if (refKey(value) !== key || (namespaceKey.startsWith('author_') ? author(value.ownerId) !== namespaceKey : value.podId !== namespaceKey)) throw corrupt();
  return value;
}
function bucket(raw, namespaceKey, key) {
  if (raw === null) return null;
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') return terminal();
  if (!exact(raw, ['schemaVersion', 'state', 'refs']) || raw.schemaVersion !== 1 || !['active', 'closing'].includes(raw.state)
    || !plain(raw.refs) || Object.keys(raw.refs).length < 1 || Object.keys(raw.refs).length > 128) throw corrupt();
  return { schemaVersion: 1, state: raw.state,
    refs: Object.fromEntries(Object.keys(raw.refs).sort().map(id => [id, reference(raw.refs[id], namespaceKey, key, id)])) };
}
function options(input, allowed) {
  if (!plain(input) || Object.keys(input).some(key => !allowed.includes(key))) throw invalid();
  const { limit = 5 } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
  return limit;
}
const cursorFor = (key, bucket, after) => 'gr1.' + Buffer.from(JSON.stringify({ key, bucket, after })).toString('base64url');
function cursor(value, key) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 512 || !/^gr1\.[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  let parsed;
  try { parsed = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(parsed, ['key', 'bucket', 'after']) || parsed.key !== key || !bucketId(parsed.bucket)
    || parsed.after !== null && (!referenceId(parsed.after) || bucketKey(parsed.after) !== parsed.bucket)
    || cursorFor(key, parsed.bucket, parsed.after) !== value) throw invalid();
  return parsed;
}

// Public continuation exposes only the requester's own target and physical position.
// It is editable position data, never identity or access authority.
const ownedCursorFor = (owner, position) => 'oe1.' + Buffer.from(JSON.stringify({
  version: 1, targetAccountId: owner, bucket: position.bucket, after: position.after,
})).toString('base64url');
function ownedOptions(owner, input) {
  if (!plain(input) || Object.keys(input).some(key => !['limit', 'cursor'].includes(key))) throw invalid();
  const { limit = 20, cursor: token = null } = input, key = author(owner);
  options({ limit }, ['limit']);
  if (token === null) return { limit, cursor: null };
  if (typeof token !== 'string' || token.length > 1024 || !/^oe1\.[A-Za-z0-9_-]+$/.test(token)) throw invalid();
  let position;
  try { position = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(position, ['version', 'targetAccountId', 'bucket', 'after']) || position.version !== 1
    || position.targetAccountId !== owner || ownedCursorFor(owner, position) !== token) throw invalid();
  // Reuse the existing namespace/position validator inside the registry only.
  const internal = cursorFor(key, position.bucket, position.after);
  cursor(internal, key);
  return { limit, cursor: internal };
}
function invitations(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw corrupt();
  const result = value.map(item => {
    if (!exact(item, ['memberId', 'planRevision']) || !/^member_[A-Za-z0-9_-]{1,93}$/.test(item.memberId)
      || !Number.isInteger(item.planRevision) || item.planRevision < 1 || item.planRevision > 128) throw corrupt();
    return { memberId: item.memberId, planRevision: item.planRevision };
  });
  if (new Set(result.map(item => item.memberId)).size !== result.length) throw corrupt();
  return result;
}
function participantEntry(value, entry) {
  if (!exact(entry, ['state', 'version', 'planRevision']) || !['available', 'interested', 'declined', 'withdrawn'].includes(entry.state)
    || !Number.isSafeInteger(entry.version) || entry.version < 1 || !Number.isInteger(entry.planRevision) || entry.planRevision < 1 || entry.planRevision > 128) throw corrupt();
  return { kind: value.kind, podId: value.podId, planId: value.planId, memberId: value.memberId,
    state: entry.state, version: entry.version, planRevision: entry.planRevision };
}
function ownedEntry(value, entry, includeInvitations = false) {
  if (entry.ownerId !== value.ownerId || entry.kind !== value.kind
    || entry.id !== groupIdForScope(value) || entry.parentId !== value.parentId
    || !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || entry.createdAt > 8_640_000_000_000_000
    || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < entry.createdAt || entry.updatedAt > 8_640_000_000_000_000
    || !Number.isInteger(entry.revision) || entry.revision < 1 || entry.revision > 128) throw corrupt();
  let content;
  try { content = captureGroupStage(value, entry.content).content; } catch { throw corrupt(); }
  return { id: entry.id, podId: value.podId, kind: value.kind, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), createdAt: entry.createdAt,
    updatedAt: entry.updatedAt, revision: entry.revision, content,
    ...(includeInvitations && value.kind === 'meetup' && Object.hasOwn(entry, 'invitations') ? { invitations: invitations(entry.invitations) } : {}) };
}
const genericAuthorLabels = new Set(['Former Pod member', 'Pod member unavailable']);
function authorWitness(value) {
  if (!exact(value, ['identityId', 'participantId', 'label'])) throw corrupt();
  try {
    if (value.label !== null && cleanText(value.label, 'Author label') !== value.label) throw corrupt();
    if (value.identityId === null && value.participantId === null) {
      if (value.label !== null) throw corrupt();
    } else {
      competitionId(value.identityId); competitionId(value.participantId);
      if (!value.identityId.startsWith('identity_') || !value.participantId.startsWith('member_')) throw corrupt();
    }
  } catch { throw corrupt(); }
  return { identityId: value.identityId, participantId: value.participantId, label: value.label };
}
function authorWitnesses(owners, acquired) {
  if (!(acquired instanceof Map) || acquired.size !== owners.length || owners.some(owner => !acquired.has(owner))) throw corrupt();
  return new Map(owners.map(owner => [owner, authorWitness(acquired.get(owner))]));
}
function confirmedAuthorLabels(authors, confirmed) {
  if (!(confirmed instanceof Map) || confirmed.size !== authors.size) throw corrupt();
  const labels = new Map();
  for (const [owner, witnessed] of authors) {
    if (!confirmed.has(owner)) throw corrupt();
    const label = confirmed.get(owner);
    // Final observations may suppress captured names, never acquire new ones.
    if (typeof label !== 'string' || (label !== witnessed.label && !genericAuthorLabels.has(label))) throw corrupt();
    labels.set(owner, label);
  }
  return labels;
}
// Cleanup enrollment only. Callers still supply verified identity, current source
// admission and permissions; neither registry membership nor a scope ID grants them.
export class PodGroupRegistry {
  #point;
  #ownedBatches = new WeakMap();
  #memberBatches = new WeakMap();
  #removalBatches = new WeakMap();
  #participationResults = new WeakMap();
  #participationBatches = new WeakMap();
  constructor({ store, now = Date.now } = {}) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function' || typeof store?.page !== 'function') {
      throw new TypeError('Group registry requires conditional storage and bounded pages.');
    }
    this.store = store; this.#point = new PodGroupStore({ store, now });
  }
  async #change(path, change, check) {
    let expected;
    const raw = await io(() => this.store.update(path, current => {
      const next = change(current); expected = JSON.stringify(check(next)); return next;
    }));
    const saved = check(raw);
    if (expected === undefined || JSON.stringify(saved) !== expected) throw corrupt();
    return saved;
  }
  async #head(key) { return head(await io(() => this.store.read(headPath(key)))); }
  async #bucket(key, id) { return bucket(await io(() => this.store.read(bucketPath(key, id))), key, id); }
  async #available(key) { const value = await this.#head(key); if (value && value.state !== 'active') throw closed(); }
  async #assertOne(key, value) {
    const id = refKey(value);
    await this.#assertReference(key, id, bucketKey(id));
  }
  async #assertReference(key, id, part) {
    const before = await this.#head(key);
    if (!before || before.state !== 'active' || !before.buckets[part]) throw closed();
    const row = await this.#bucket(key, part);
    if (!row || row.state !== 'active' || !row.refs[id] || row.refs[id].state === 'erased') throw closed();
    const after = await this.#head(key);
    if (!after || after.state !== 'active' || !after.buckets[part]) throw closed();
  }
  async #assertBoth(value) { await this.#assertOne(author(value.ownerId), value); await this.#assertOne(value.podId, value); }
  async #enroll(key, value) {
    const id = refKey(value), part = bucketKey(id);
    await this.#change(headPath(key), current => {
      const row = head(current);
      if (row && row.state !== 'active') throw closed();
      if (row?.buckets[part]) return current;
      return { schemaVersion: 1, state: 'active', buckets: { ...row?.buckets, [part]: true } };
    }, head);
    await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row && row.state !== 'active' || row?.refs[id]?.state === 'erased') throw closed();
      if (row?.refs[id]) return current;
      if (Object.keys(row?.refs || {}).length >= 128) throw full();
      return { schemaVersion: 1, state: 'active', refs: { ...row?.refs, [id]: value } };
    }, raw => bucket(raw, key, part));
    await this.#assertOne(key, value);
  }
  async register(input) {
    const value = scope(input);
    await this.#available(author(value.ownerId)); await this.#available(value.podId);
    await this.#enroll(author(value.ownerId), value); await this.#enroll(value.podId, value);
    await this.#assertBoth(value);
    return { registered: true, referenceId: refKey(value) };
  }
  async #withBoth(value, operation) {
    await this.#assertBoth(value);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#assertBoth(value);
    if (failed) throw failure;
    return result;
  }
  async stage(input, content) {
    const { scope: value, content: body } = captureGroupStage(input, content);
    if (value.kind === 'comment') {
      await this.#available(author(value.ownerId)); await this.#available(value.podId);
      const observed = await this.#point.assertCommentStage(value, async () => {
        if ((await this.#postState(value.podId, value.parentId)).removed) throw removedParent();
      });
      if (!exact(observed, ['admitted']) || typeof observed.admitted !== 'boolean') throw corrupt();
    }
    await this.register(value);
    return this.#withBoth(value, () => this.#point.stage(value, body));
  }
  async publish(input, revision) {
    const { scope: value } = captureGroupPublication(input, revision);
    return this.#withBoth(value, () => this.#point.publish(value, revision, value.kind === 'comment' ? async () => {
      if ((await this.#postState(value.podId, value.parentId)).removed) throw removedParent();
    } : undefined));
  }
  async revise(input, change, original) { const { scope: value, change: edit, placement } = captureGroupChange(input, change, original); return this.#withBoth(value, () => this.#point.revise(value, edit, placement)); }
  async readPublished(input) { const value = scope(input); return this.#withBoth(value, () => this.#point.readPublished(value)); }
  async readOwned(input) { const value = scope(input); return this.#withBoth(value, () => this.#point.readOwned(value)); }
  async #participantPlan(value, original) {
    if (!exact(original, ['id', 'key']) || original.id !== value.planId) throw invalid();
    const found = await this.resolvePublished(value.podId, value.planId);
    if (!found) throw unavailableContent();
    const pinned = captureGroupRemoval(found.scope, original);
    if (found.scope.kind !== 'meetup' || found.entry.kind !== 'meetup' || found.entry.revision !== value.planRevision
      || found.entry.content.status !== 'scheduled' || pinned.placement.key !== found.placement.key) throw closed();
    return { planScope: scope(found.scope), placement: pinned.placement };
  }
  async #participantScope(value, token) {
    token = participation.binding(token);
    const key = pod(value.podId), part = bucketKey(token.referenceId), before = await this.#head(key);
    if (!before || before.state !== 'active' || !before.buckets[part]) throw closed();
    const row = await this.#bucket(key, part), literal = row?.refs?.[token.referenceId];
    if (!literal || literal.state === 'erased' || literal.kind !== 'plan-participation' || literal.planId !== value.planId
      || literal.memberId !== value.memberId || literal.podId !== key || !participation.sameBinding(participation.ownerBinding(literal), token)) throw closed();
    await this.#assertBoth(literal); return literal;
  }
  async #withParticipant(proof, operation) {
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    if (failed) throw failure; return result;
  }
  #participantResult(value, proof, result) {
    if (!exact(result, ['state', 'version']) || !['none', 'available', 'invited', 'interested', 'declined', 'withdrawn'].includes(result.state)
      || !Number.isSafeInteger(result.version) || result.version < 0) throw corrupt();
    const saved = { state: result.state, version: result.version };
    this.#participationResults.set(saved, { ...proof, input: value, result: { ...saved } }); return saved;
  }
  async readPlanParticipant(input, original) {
    const value = participation.capture(input), proof = await this.#participantPlan(value, original);
    const observed = await this.#withParticipant(proof, () => this.#point.inspectPlanParticipant(value, proof.placement));
    if (!exact(observed, ['state', 'version', 'binding'])) throw corrupt();
    proof.binding = observed.binding === null ? null : participation.binding(observed.binding);
    proof.recipientScope = proof.binding ? await this.#participantScope(value, proof.binding) : null;
    return this.#withParticipant(proof, () => this.#participantResult(value, proof, { state: observed.state, version: observed.version }));
  }
  async changePlanParticipant(input, original, recipientOwnerId) {
    const captured = participation.capture(input, true), value = participation.capture(Object.fromEntries(Object.entries(captured).filter(([key]) => !['operation', 'expectedVersion', 'requestId'].includes(key))));
    const proof = await this.#participantPlan(value, original);
    if (captured.operation === 'allow') {
      if (!ownerId(recipientOwnerId)) throw invalid();
      proof.recipientScope = participation.owned({ kind: 'plan-participation', podId: value.podId, planId: value.planId, memberId: value.memberId, ownerId: recipientOwnerId });
      await this.register(proof.recipientScope); proof.binding = participation.ownerBinding(proof.recipientScope);
    } else {
      const observed = await this.#withParticipant(proof, () => this.#point.inspectPlanParticipant(value, proof.placement));
      if (!exact(observed, ['state', 'version', 'binding']) || observed.binding === null) throw closed();
      proof.binding = participation.binding(observed.binding); proof.recipientScope = await this.#participantScope(value, proof.binding);
      if (recipientOwnerId !== undefined && recipientOwnerId !== proof.recipientScope.ownerId) throw invalid();
    }
    const result = await this.#withParticipant(proof, () => this.#point.changePlanParticipant(captured, proof.placement, proof.binding));
    return this.#participantResult(captured, proof, result);
  }
  prepareMemberPlanParticipant(requester, purpose, input, original, result) {
    const proof = this.#participationResults.get(result); if (!proof) throw invalid();
    this.#participationResults.delete(result);
    if (!ownerId(requester) || !['read', 'change'].includes(purpose) || JSON.stringify(proof.input) !== JSON.stringify(participation.capture(input, purpose === 'change'))
      || !exact(original, ['id', 'key']) || original.id !== proof.placement.id || original.key !== proof.placement.key) throw invalid();
    const handle = Object.freeze(Object.create(null)); this.#participationBatches.set(handle, { ...proof, requester, purpose }); return handle;
  }
  async finalizeMemberPlanParticipant(requester, purpose, input, handle) {
    const proof = this.#participationBatches.get(handle); if (!proof) throw invalid();
    this.#participationBatches.delete(handle);
    if (proof.requester !== requester || proof.purpose !== purpose || JSON.stringify(proof.input) !== JSON.stringify(participation.capture(input, purpose === 'change'))) throw invalid();
    const value = participation.capture(Object.fromEntries(Object.entries(proof.input).filter(([key]) => !['operation', 'expectedVersion', 'requestId'].includes(key))));
    // Finish enrollment observations before the single final point confirmation,
    // so their waits cannot hide a newer plan or participant-slot change.
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    if (await this.#point.confirmPlanParticipant(value, proof.placement, proof.result, proof.binding) !== true) throw corrupt();
    return { ...proof.result };
  }
  async resolvePublished(id, recordId, parentId) {
    const value = captureGroupId({ podId: id, id: recordId, ...(parentId === undefined ? {} : { parentId }) }), key = pod(value.podId);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      result = await this.#point.resolvePublished(key, value.id, value.parentId);
      if (result) {
        if (result.scope.podId !== key || result.entry.id !== value.id || result.entry.kind !== value.kind) throw corrupt();
        await this.#assertBoth(result.scope);
        if (!await io(() => this.#point.isRetained(result.scope, result.placement))) result = null;
        else await this.#assertBoth(result.scope);
      }
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  // A known ID hashes the existing literal scope. Use only its exact Pod slot;
  // cleanup markers route namespace work but cannot establish an author's rights.
  async resolveRemoval(id, recordId, authorize, parentId) {
    const value = captureGroupId({ podId: id, id: recordId, ...(parentId === undefined ? {} : { parentId }) }), key = pod(value.podId);
    if (authorize !== undefined && typeof authorize !== 'function') throw invalid();
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const referenceId = `ref_${value.id.slice(value.id.indexOf('_') + 1)}`, part = bucketKey(referenceId);
      const before = await this.#head(key);
      if (before?.buckets?.[part]) {
        const slot = await this.#bucket(key, part), raw = slot?.refs?.[referenceId];
        if (raw && raw.state !== 'erased') {
          const found = scope(raw);
          if (found.podId !== key || found.kind !== value.kind || found.parentId !== value.parentId || refKey(found) !== referenceId) throw corrupt();
          await this.#assertBoth(found);
          // Let the source boundary retain the literal owner even if later point
          // I/O fails. This callback conveys no durable or copied permission hint.
          if (authorize) await authorize(structuredClone(found));
          const original = await this.#point.resolveRemoval(found, value.id);
          if (original) {
            let captured;
            try { captured = captureGroupRemoval(found, original); } catch { throw corrupt(); }
            await this.#assertBoth(found);
            result = captured;
          }
        }
      }
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result ?? null;
  }
  async removePublished(input, original) {
    const { scope: value, placement } = captureGroupRemoval(input, original);
    return this.#withBoth(value, () => this.#point.removePublished(value, placement));
  }
  prepareMemberRemoval(requester, input, original, receipt) {
    if (!ownerId(requester)) throw invalid();
    const { scope: value, placement } = captureGroupRemoval(input, original);
    const handle = Object.freeze(Object.create(null));
    this.#removalBatches.set(handle, { requester, podId: value.podId, purpose: 'remove', scope: value, placement, receipt });
    return handle;
  }
  async finalizeMemberRemoval(requester, id, purpose, handle) {
    const batch = this.#removalBatches.get(handle);
    if (!batch) throw invalid();
    this.#removalBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose) throw invalid();
    await this.#withBoth(batch.scope, async () => {
      const result = await this.#point.finalizeRemoval(batch.scope, batch.placement, batch.receipt);
      if (!exact(result, ['removed']) || result.removed !== true) throw corrupt();
    });
    return { podId: id, id: batch.placement.id, ...(batch.scope.kind === 'comment' ? { parentId: batch.scope.parentId } : {}), removed: true };
  }
  async #knownPost(id, recordId) {
    const value = captureGroupId({ podId: id, id: recordId });
    if (!['post', 'message', 'meetup'].includes(value.kind)) throw invalid();
    const ref = `ref_${recordId.slice(recordId.indexOf('_') + 1)}`, part = bucketKey(ref), before = await this.#head(id);
    if (!before || before.state !== 'active' || !before.buckets[part]) return null;
    const slot = await this.#bucket(id, part), raw = slot?.refs?.[ref];
    if (!raw || raw.state === 'erased') return null;
    const found = scope(raw);
    if (found.kind !== value.kind || found.podId !== id || groupIdForScope(found) !== recordId) throw corrupt();
    return found;
  }
  async #postState(id, recordId, originalScope, originalPlacement) {
    const observed = await this.#point.observePost(id, recordId, originalPlacement?.key);
    if (observed === null) throw unavailableContent();
    if (!exact(observed, ['removed']) || typeof observed.removed !== 'boolean') throw corrupt();
    if (observed.removed) return { removed: true };
    const value = originalScope ?? await this.#knownPost(id, recordId);
    if (!value) {
      const after = await this.#point.observePost(id, recordId, originalPlacement?.key);
      if (exact(after, ['removed']) && after.removed === true) return { removed: true };
      throw corrupt();
    }
    const closedAuthor = async () => { const head = await this.#head(author(value.ownerId)); return head !== null && head.state !== 'active'; };
    if (await closedAuthor()) return { removed: true };
    try { await this.#assertBoth(value); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED' && await closedAuthor()) return { removed: true }; throw error; }
    const after = await this.#point.observePost(id, recordId, originalPlacement?.key);
    if (!exact(after, ['removed']) || typeof after.removed !== 'boolean') throw corrupt();
    return after;
  }
  async #feedCandidate(candidate, parentId) {
    if (parentId === undefined) {
      const { scope, placement } = candidate.enrollment ?? candidate, { entry } = candidate;
      const marker = { id: entry.id, kind: 'post', removed: true };
      if ((await this.#postState(scope.podId, entry.id, scope, placement)).removed) return marker;
      try {
        const admitted = await this.#admitMemberRow({ scope, placement, entry });
        if (admitted) return admitted;
      } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      return (await this.#postState(scope.podId, entry.id, scope, placement)).removed ? marker : null;
    }
    if (!exact(candidate, ['scope', 'entry'])) throw corrupt();
    let value;
    try { value = scope(candidate.scope); } catch { throw corrupt(); }
    if (value.kind !== 'comment' || value.parentId !== parentId
      || candidate.entry?.id !== groupIdForScope(value) || candidate.entry.kind !== value.kind || candidate.entry.parentId !== parentId) throw corrupt();
    ownedEntry(value, candidate.entry);
    const entry = await this.#historyEntry(value);
    return entry ? { scope: value, entry } : null;
  }
  async #feedResponse(id, input, parentId) {
    const key = pod(id), options = parentId === undefined ? captureGroupFeed(key, input) : captureGroupComments(key, parentId, input);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const page = parentId === undefined ? await readMemberFeedPage(this.#point, key, options) : await this.#point.commentCandidates(key, parentId, options);
      if (!exact(page, parentId === undefined ? ['candidates', 'nextCursor'] : ['candidates', 'nextCursor', 'parentRemoved'])
        || !Array.isArray(page.candidates) || page.candidates.length > options.limit
        || page.nextCursor !== null && typeof page.nextCursor !== 'string'
        || parentId !== undefined && typeof page.parentRemoved !== 'boolean') throw corrupt();
      try {
        if (parentId === undefined) captureGroupFeed(key, { ...options, cursor: page.nextCursor });
        else captureGroupComments(key, parentId, { ...options, cursor: page.nextCursor });
      } catch { throw corrupt(); }
      const resolved = [];
      for (const candidate of page.candidates) {
        if (candidate?.removed === true) {
          if (parentId !== undefined || !exact(candidate, ['id', 'kind', 'removed']) || candidate.kind !== 'post') throw corrupt();
          if ((await this.#postState(key, candidate.id)).removed) resolved.push({ id: candidate.id, kind: 'post', removed: true });
        } else {
          if (candidate?.scope?.podId !== key) throw corrupt();
          const found = await this.#feedCandidate(candidate, parentId); if (found) resolved.push(found);
        }
      }
      const candidates = [];
      for (const candidate of resolved) {
        if (candidate.removed === true) { if ((await this.#postState(key, candidate.id)).removed) candidates.push(candidate); }
        else { const found = await this.#feedCandidate(candidate, parentId); if (found) candidates.push(found); }
      }
      if (parentId !== undefined) await this.#postState(key, parentId);
      result = { candidates, nextCursor: page.nextCursor };
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async #historyEntry(value) {
    try { return await this.readPublished(value); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') return null; throw error; }
  }
  async #historyResponse(id, input = {}) {
    const key = pod(id), options = captureGroupHistory(key, input);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const { candidates, nextCursor } = await this.#point.historyCandidates(key, options), eligible = [];
      for (const candidate of candidates) {
        if (await this.#historyEntry(candidate.scope)) eligible.push(candidate.scope);
      }
      // Re-read after candidate resolution: an earlier author or point may have
      // closed while a later candidate awaited its source. Never refill a page.
      const resolved = [];
      for (const value of eligible) {
        const entry = await this.#historyEntry(value);
        if (entry) resolved.push({ scope: value, entry });
      }
      const entries = [];
      for (const candidate of resolved) {
        try { await this.#assertBoth(candidate.scope); entries.push(candidate); }
        catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      result = { candidates: entries, nextCursor };
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }

  async history(id, input = {}) {
    const page = await this.#historyResponse(id, input);
    return { entries: page.candidates.map(candidate => candidate.entry), nextCursor: page.nextCursor };
  }
  #prepareMember(requester, podId, purpose, candidates, nextCursor = null, context = {}) {
    if (!ownerId(requester)) throw invalid();
    const handle = Object.freeze(Object.create(null));
    const saved = candidates.map(candidate => {
      if (candidate.removed === true) return { id: candidate.id, kind: candidate.kind, removed: true };
      const enrolled = ['history', 'feed', 'discussions'].includes(purpose);
      const value = enrolled ? candidate.enrollment.scope : scope(candidate.scope);
      const entry = ownedEntry(value, candidate.entry), row = { scope: value, entry: { ...entry, ownerId: value.ownerId } };
      if (enrolled) return { ...row, placement: candidate.enrollment.placement, enrollment: candidate.enrollment };
      return { ...row, placement: { id: entry.id, key: `i_${String(entry.createdAt).padStart(16, '0')}_${entry.id}` } };
    });
    this.#memberBatches.set(handle, { requester, podId, purpose, candidates: saved, nextCursor, ...context });
    return handle;
  }
  async #admitMemberRow({ scope, placement, entry }) {
    const authorKey = author(scope.ownerId), id = refKey(scope), part = bucketKey(id);
    await this.#assertReference(authorKey, id, part);
    await this.#assertReference(scope.podId, id, part);
    const enrollment = Object.freeze({ scope, placement, authorKey, id, part });
    let retained;
    try { retained = await this.#point.isMemberHistoryRetained(scope, placement); }
    finally { await this.#confirmMemberEnrollment(enrollment); }
    if (typeof retained !== 'boolean') throw corrupt();
    return retained ? { entry, enrollment } : null;
  }
  async #confirmMemberEnrollment({ scope, authorKey, id, part }) {
    // Once enrolled, an author's tuple can retire only through author or Pod
    // cleanup. A completed author drain leaves its marker in the Pod bucket.
    const head = await this.#head(authorKey);
    if (!head || head.state !== 'active' || !head.buckets[part]) throw closed();
    await this.#assertReference(scope.podId, id, part);
  }
  async prepareMemberHistory(requester, id, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupHistory(key, input);
    await this.#available(key);
    let nextCursor;
    const retained = [], ready = [];
    try {
      const page = await readMemberHistoryPage(this.#point.store, key, options);
      nextCursor = page.nextCursor;
      for (const candidate of page.candidates) {
        try {
          const admitted = await this.#admitMemberRow(candidate);
          if (admitted) retained.push(admitted);
        } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      // An earlier author can close while a sibling's point observation waits.
      for (const candidate of retained) {
        try { await this.#confirmMemberEnrollment(candidate.enrollment); ready.push(candidate); }
        catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
    } finally {
      await this.#available(key);
    }
    return this.#prepareMember(requester, key, 'history', ready, nextCursor);
  }
  async prepareMemberFeed(requester, id, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupFeed(key, input), page = await this.#feedResponse(key, options);
    return this.#prepareMember(requester, key, 'feed', page.candidates, page.nextCursor, { collection: 'feed' });
  }
  async #discussionState(id, recordId, originalScope, originalPlacement) {
    try { return await this.#postState(id, recordId, originalScope, originalPlacement); }
    catch (error) { if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') return null; throw error; }
  }
  async prepareMemberDiscussions(requester, id, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupDiscussions(key, input); await this.#available(key);
    let ready = [], nextCursor;
    try {
      const page = await readMemberDiscussionPage(this.#point, key, options); nextCursor = page.nextCursor;
      captureGroupDiscussions(key, { ...options, cursor: nextCursor });
      for (const candidate of page.candidates) {
        const recordId = candidate.entry?.id ?? candidate.id;
        if (!candidate.removed) {
          // The bounded page captured this published body and exact placement.
          // Enroll it now; the unchanged finalizer owns fresh state/erasure gates.
          let admitted;
          try { admitted = await this.#admitMemberRow(candidate); }
          catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
          if (admitted) { ready.push(admitted); continue; }
        }
        // Failed admission can still retain an anonymous published root. Keep
        // fallback failures observable, including a missing/corrupt author root.
        const state = await this.#discussionState(key, recordId, candidate.scope, candidate.placement);
        if (!state) continue;
        if (state.removed) ready.push({ id: recordId, kind: candidate.entry?.kind ?? candidate.kind, removed: true });
        else if (candidate.removed) throw corrupt();
      }
      const confirmed = [];
      for (const candidate of ready) {
        if (candidate.removed) { confirmed.push(candidate); continue; }
        try { await this.#confirmMemberEnrollment(candidate.enrollment); confirmed.push(candidate); }
        catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      ready = confirmed;
    } finally { await this.#available(key); }
    return this.#prepareMember(requester, key, 'discussions', ready, nextCursor, { collection: 'discussions' });
  }
  async prepareMemberComments(requester, id, parentId, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupComments(key, parentId, input), page = await this.#feedResponse(key, options, parentId);
    return this.#prepareMember(requester, key, 'comments', page.candidates, page.nextCursor, { collection: 'comments', parentId });
  }
  async prepareMemberLiveAuthorization(requester, input) {
    const value = captureMemberLive(input);
    await this.#available(value.podId);
    if (value.parentId !== undefined) await this.#postState(value.podId, value.parentId);
    await this.#available(value.podId);
    return this.#prepareMember(requester, value.podId, 'live-authorize', [], null, { parentId: value.parentId, liveBinding: JSON.stringify(value) });
  }
  async prepareMemberLiveEntry(requester, input) {
    const value = captureMemberLive(input, true);
    const rootDiscussion = value.surface === 'discussions' && value.kind !== 'comment';
    if (rootDiscussion && (await this.#discussionState(value.podId, value.id))?.removed) {
      return this.#prepareMember(requester, value.podId, 'live-entry', [{ id: value.id, kind: value.kind, removed: true }], null,
        { collection: 'discussions', liveBinding: JSON.stringify(value) });
    }
    let found;
    try { found = await this.resolvePublished(value.podId, value.id, value.parentId); }
    catch (error) {
      if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
      await this.#available(value.podId);
      throw unavailableContent();
    }
    if (!found) throw unavailableContent();
    let literal;
    try { literal = scope(found.scope); } catch { throw corrupt(); }
    if (literal.podId !== value.podId || literal.kind !== value.kind || literal.parentId !== value.parentId
      || found.entry?.id !== value.id || found.entry.kind !== value.kind || found.entry.parentId !== value.parentId) throw corrupt();
    return this.#prepareMember(requester, value.podId, 'live-entry', [{ scope: literal, entry: found.entry }], null,
      { parentId: value.parentId, ...(rootDiscussion ? { collection: 'discussions' } : {}), liveBinding: JSON.stringify(value) });
  }
  prepareMemberMutation(requester, purpose, input, entry) {
    if (!['create', 'revise'].includes(purpose) || !ownerId(requester)) throw invalid();
    const value = scope(input);
    if (value.ownerId !== requester || entry?.ownerId !== requester) throw corrupt();
    return this.#prepareMember(requester, value.podId, purpose, [{ scope: value, entry }]);
  }
  async projectMemberAuthors(requester, id, purpose, handle, acquire, parentId, liveBinding) {
    const batch = this.#memberBatches.get(handle);
    if (!batch) throw invalid();
    // Projection consumes its source before any validation, callback or await.
    this.#memberBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose
      || (['comments', 'live-authorize', 'live-entry'].includes(purpose) ? batch.parentId !== parentId : parentId !== undefined)
      || batch.liveBinding !== liveBinding
      || batch.authors !== undefined || typeof acquire !== 'function') throw invalid();
    const owners = [...new Set(batch.candidates.filter(candidate => !candidate.removed).map(candidate => candidate.scope.ownerId))];
    const authors = authorWitnesses(owners, await acquire([...owners]));
    const projected = Object.freeze(Object.create(null));
    this.#memberBatches.set(projected, { ...batch, authors });
    return projected;
  }
  async finalizeMemberResponse(requester, id, purpose, handle, confirmAuthors, parentId, liveBinding) {
    const batch = this.#memberBatches.get(handle);
    if (!batch) throw invalid();
    // Every recognized attempt consumes the handle, including invalid bindings,
    // failed I/O and reentry while its first finalizer is still awaiting storage.
    this.#memberBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose
      || (['comments', 'live-authorize', 'live-entry'].includes(purpose) ? batch.parentId !== parentId : parentId !== undefined)
      || batch.liveBinding !== liveBinding
      || batch.authors === undefined && confirmAuthors !== undefined) throw invalid();
    const key = pod(id);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      let labels;
      if (batch.authors !== undefined) {
        if (typeof confirmAuthors !== 'function') throw invalid();
        const witnesses = new Map([...batch.authors].map(([owner, value]) => [owner, { ...value }]));
        labels = confirmedAuthorLabels(batch.authors, await confirmAuthors(witnesses));
      }
      const entries = [];
      const rootCollection = batch.collection === 'feed' || batch.collection === 'discussions';
      const stateOf = (recordId, candidate) => batch.collection === 'discussions'
        ? this.#discussionState(key, recordId, candidate?.scope, candidate?.placement)
        : this.#postState(key, recordId, candidate?.scope, candidate?.placement);
      for (const candidate of batch.candidates) {
        if (candidate.removed === true) {
          if (!rootCollection || !(await stateOf(candidate.id))?.removed) throw corrupt();
          entries.push({ id: candidate.id, kind: candidate.kind, removed: true }); continue;
        }
        try {
          if (rootCollection) {
            const state = await stateOf(candidate.entry.id, candidate); if (!state) continue;
            if (state.removed) { entries.push({ id: candidate.entry.id, kind: candidate.entry.kind, removed: true }); continue; }
          }
          const confirmEnrollment = ['history', 'feed', 'discussions'].includes(purpose)
            ? () => this.#confirmMemberEnrollment(candidate.enrollment)
            : () => this.#assertBoth(candidate.scope);
          await confirmEnrollment();
          if (!await io(() => this.#point.isRetained(candidate.scope, candidate.placement))) {
            if (rootCollection && (await stateOf(candidate.entry.id, candidate))?.removed) {
              entries.push({ id: candidate.entry.id, kind: candidate.entry.kind, removed: true });
            }
            continue;
          }
          await confirmEnrollment();
          entries.push(labels === undefined ? candidate.entry
            : { ...candidate.entry, author: { label: labels.get(candidate.scope.ownerId) } });
        } catch (error) {
          if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
          if (rootCollection && (await stateOf(candidate.entry.id, candidate))?.removed) {
            entries.push({ id: candidate.entry.id, kind: candidate.entry.kind, removed: true });
          }
        }
      }
      if (purpose === 'live-authorize') {
        if (batch.candidates.length !== 0) throw corrupt();
        if (batch.parentId !== undefined) await this.#postState(key, batch.parentId);
        result = { podId: key };
      } else if (['history', 'feed', 'discussions', 'comments'].includes(purpose)) {
        result = { entries, nextCursor: batch.nextCursor };
        if (purpose === 'comments') result.parentRemoved = (await this.#postState(key, batch.parentId)).removed;
      }
      else {
        if (purpose === 'live-entry' && entries.length !== 1) throw unavailableContent();
        if (entries.length !== 1) throw Object.assign(new Error('The change may have been saved, but its content is no longer available. Check its status before retrying the original request.'),
          { status: 409, code: 'GROUP_RESPONSE_UNAVAILABLE' });
        result = entries[0];
      }
    } catch (error) { failure = error; failed = true; }
    // A closed Pod denies even an empty page or a failed row observation.
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async assertAuthorAvailable(owner) { await this.#available(author(owner)); }
  async #withAuthor(owner, operation) {
    const key = author(owner);
    await this.#available(key);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async #ownedInvitations(value, entry, witnesses) {
    if (!Object.hasOwn(entry, 'invitations')) {
      if (witnesses !== undefined) throw corrupt();
      return undefined;
    }
    const selected = invitations(entry.invitations);
    if (!Array.isArray(witnesses) || witnesses.length !== selected.length) throw corrupt();
    const retained = [];
    for (let index = 0; index < selected.length; index++) {
      const invitation = selected[index], witness = witnesses[index];
      if (!exact(witness, ['memberId', 'planRevision', 'binding']) || witness.memberId !== invitation.memberId || witness.planRevision !== invitation.planRevision) throw corrupt();
      const binding = participation.binding(witness.binding);
      try {
        const recipientScope = await this.#participantScope({ podId: value.podId, planId: entry.id, memberId: invitation.memberId }, binding);
        retained.push({ scope: recipientScope, binding, invitation });
      } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
    }
    return retained;
  }
  async prepareOwnedExport(owner, input = {}) {
    const captured = ownedOptions(owner, input);
    return this.#withAuthor(owner, async () => {
      const page = await this.listAuthor(owner, captured), candidates = [];
      // Validate continuation before retaining any request-local payload batch.
      cursor(page.nextCursor, author(owner));
      for (const candidate of page.items) {
        const value = scope(candidate);
        if (value.ownerId !== owner) throw corrupt();
        if (value.kind === 'plan-participation') {
          let observed;
          try { observed = await this.#withBoth(value, () => this.#point.readOwnedPlanParticipant(value)); }
          catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
          if (observed === null) continue;
          if (!exact(observed, ['entry', 'binding', 'planScope', 'placement'])) throw corrupt();
          const planScope = scope(observed.planScope), binding = participation.binding(observed.binding);
          if (planScope.kind !== 'meetup' || planScope.podId !== value.podId || groupIdForScope(planScope) !== value.planId
            || !participation.sameBinding(binding, participation.ownerBinding(value))) throw corrupt();
          const placement = captureGroupRemoval(planScope, observed.placement).placement;
          try { await this.#assertBoth(planScope); } catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
          candidates.push({ scope: value, planScope, binding, placement, entry: participantEntry(value, observed.entry) }); continue;
        }
        let observed;
        try { observed = await this.readOwned(value); }
        catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
        if (observed === null) continue;
        if (!plain(observed)) throw corrupt();
        const id = groupIdForScope(value);
        if (!exact(observed.placement, ['id', 'key']) || observed.placement.id !== id) throw corrupt();
        let saved;
        if (observed.state === 'body-unobserved') {
          if (!exact(observed, ['state', 'id', 'placement']) || observed.id !== id) throw corrupt();
          if (observed.placement.key !== null) {
            try { captureGroupRemoval(value, observed.placement); } catch { throw corrupt(); }
          }
          saved = { id, podId: value.podId, kind: value.kind, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), state: 'body-unobserved' };
        } else {
          if (!exact(observed, ['state', 'entry', 'placement', ...(Object.hasOwn(observed, 'invitationWitnesses') ? ['invitationWitnesses'] : [])]) || !['published', 'staged'].includes(observed.state)
            || observed.entry?.ownerId !== owner || observed.entry.id !== id) throw corrupt();
          saved = ownedEntry(value, observed.entry, true);
          if (observed.placement.key !== `i_${String(saved.createdAt).padStart(16, '0')}_${saved.id}`) throw corrupt();
          if (observed.state === 'staged') saved.state = 'staged';
        }
        const invitationWitnesses = value.kind === 'meetup' && observed.state !== 'body-unobserved'
          ? await this.#ownedInvitations(value, saved, observed.invitationWitnesses) : undefined;
        if (invitationWitnesses !== undefined) {
          if (invitationWitnesses.length) saved.invitations = invitationWitnesses.map(witness => witness.invitation);
          else delete saved.invitations;
        }
        candidates.push({ scope: value, entry: saved, invitationWitnesses,
          placement: { id, key: observed.placement.key } });
      }
      const handle = Object.freeze(Object.create(null));
      this.#ownedBatches.set(handle, { owner, candidates, nextCursor: page.nextCursor });
      return handle;
    });
  }
  async finalizeOwnedExport(owner, handle) {
    author(owner);
    const batch = this.#ownedBatches.get(handle);
    if (!batch || batch.owner !== owner) throw invalid();
    // Consume before awaiting: failures and concurrent calls cannot replay a batch.
    this.#ownedBatches.delete(handle);
    return this.#withAuthor(owner, async () => {
      const entries = [];
      for (const candidate of batch.candidates) {
        try {
          await this.#assertBoth(candidate.scope);
          if (candidate.planScope) await this.#assertBoth(candidate.planScope);
          const retained = await io(() => candidate.scope.kind === 'plan-participation'
            ? this.#point.isPlanParticipantRetained(candidate.scope, candidate.placement, candidate.binding)
            : this.#point.isOwnedRetained(candidate.scope, candidate.placement));
          if (retained === false) continue;
          if (retained !== true) throw corrupt();
          await this.#assertBoth(candidate.scope);
          if (candidate.planScope) await this.#assertBoth(candidate.planScope);
          let entry = candidate.entry;
          if (candidate.invitationWitnesses !== undefined) {
            const retainedInvitations = [];
            for (const witness of candidate.invitationWitnesses) {
              try {
                await this.#assertBoth(witness.scope);
                const retained = await io(() => this.#point.isPlanParticipantRetained(witness.scope, candidate.placement, witness.binding));
                if (retained === false) continue;
                if (retained !== true) throw corrupt();
                await this.#assertBoth(witness.scope); retainedInvitations.push(witness.invitation);
              } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
            }
            entry = { ...entry }; delete entry.invitations;
            if (retainedInvitations.length) entry.invitations = retainedInvitations;
            // Recipient metadata can await after the plan's first retention
            // observation. Never return its cached body if that plan was removed.
            await this.#assertBoth(candidate.scope);
            const planRetained = await io(() => this.#point.isOwnedRetained(candidate.scope, candidate.placement));
            if (planRetained === false) continue;
            if (planRetained !== true) throw corrupt();
            await this.#assertBoth(candidate.scope);
          }
          entries.push(entry);
        } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      const position = cursor(batch.nextCursor, author(owner));
      return { entries, nextCursor: position === null ? null : ownedCursorFor(owner, position) };
    });
  }
  async #close(key) {
    return this.#change(headPath(key), current => {
      const row = head(current);
      return !row || row.state === 'closed' ? terminal() : row.state === 'closing' ? current : { ...row, state: 'closing' };
    }, head);
  }
  async closeAuthor(owner) { const value = await this.#close(author(owner)); return { state: value.state }; }
  async closePod(id) { const value = await this.#close(pod(id)); return { state: value.state }; }
  async #peerTombstone(key, id, origin) {
    const part = bucketKey(id);
    const before = await this.#change(headPath(key), current => {
      const row = head(current);
      if (row && row.state !== 'active' || row?.buckets[part]) return current;
      return { schemaVersion: 1, state: 'active', buckets: { ...row?.buckets, [part]: true } };
    }, head);
    // No writer can reach a previously unregistered bucket behind a closed head.
    if (before.state === 'closed' || !before.buckets[part]) return;
    await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row?.state === 'closed') return current;
      if (row?.refs[id]?.state === 'erased') {
        if (row.refs[id].peer !== origin) throw corrupt();
        return current;
      }
      // Active slots never disappear/evict; a full bucket already excludes this
      // absent key. Once closing, registrations are forbidden regardless of size.
      if (!row?.refs[id] && Object.keys(row?.refs || {}).length >= 128) return current;
      return { schemaVersion: 1, state: row?.state || 'active', refs: { ...row?.refs, [id]: removed(key, id, origin) } };
    }, raw => bucket(raw, key, part));
  }
  async #erase(key, input) {
    const limit = options(input, ['limit']), closedHead = await this.#close(key);
    if (closedHead.state === 'closed') return { erased: true };
    const part = Object.keys(closedHead.buckets)[0];
    const snapshot = await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      return !row || row.state === 'closed' ? terminal() : row.state === 'closing' ? current : { ...row, state: 'closing' };
    }, raw => bucket(raw, key, part));
    const selected = Object.keys(snapshot.refs || {}).slice(0, limit);
    for (const id of selected) {
      const value = snapshot.refs[id];
      if (value.state !== 'erased') {
        const acknowledgement = await io(() => value.kind === 'plan-participation' ? this.#point.erasePlanParticipant(value) : this.#point.erase(value));
        if (!exact(acknowledgement, ['erased']) || acknowledgement.erased !== true) throw corrupt();
      }
      // Even an erased marker retains a route to the other witness: its worker
      // may have lost the marker ACK before retiring the counterpart tuple.
      const peer = value.state === 'erased' ? value.peer : key.startsWith('author_') ? value.podId : author(value.ownerId);
      await this.#peerTombstone(peer, id, key);
    }
    const progress = await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row?.state === 'closed') return current;
      if (row?.state !== 'closing') throw corrupt();
      const remaining = { ...row.refs }; for (const id of selected) delete remaining[id];
      return Object.keys(remaining).length ? { ...row, refs: remaining } : terminal();
    }, raw => bucket(raw, key, part));
    if (progress.state !== 'closed') return { erased: false };
    const final = await this.#change(headPath(key), current => {
      const row = head(current);
      if (row?.state === 'closed') return current;
      if (row?.state !== 'closing') throw corrupt();
      const remaining = { ...row.buckets }; delete remaining[part];
      return Object.keys(remaining).length ? { ...row, buckets: remaining } : terminal();
    }, head);
    return { erased: final.state === 'closed' };
  }
  async eraseAuthor(owner, input = {}) { return this.#erase(author(owner), input); }
  async erasePod(id, input = {}) { return this.#erase(pod(id), input); }

  async #list(key, input) {
    const limit = options(input, ['limit', 'cursor']), previous = cursor(input.cursor ?? null, key);
    const observed = await this.#head(key);
    const parts = Object.keys(observed?.buckets || {});
    const part = previous && parts.includes(previous.bucket) ? previous.bucket : parts.find(id => !previous || id > previous.bucket);
    if (!part) return { items: [], nextCursor: null };
    const state = await this.#bucket(key, part);
    const nextPart = parts.find(id => id > part);
    if (!state || state.state === 'closed') return { items: [], nextCursor: nextPart ? cursorFor(key, nextPart, null) : null };
    const after = previous?.bucket === part ? previous.after : null;
    const page = await io(() => this.store.page(`${bucketPath(key, part).slice(0, -5)}/refs.json`, { limit, cursor: after, direction: 'asc' }));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > limit
      || page.nextCursor !== null && (!referenceId(page.nextCursor) || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    const items = []; let last = after;
    for (const row of page.items) {
      if (!exact(row, ['key', 'value']) || last !== null && row.key <= last) throw corrupt();
      const value = reference(row.value, key, part, row.key); last = row.key;
      if (value.state !== 'erased') items.push(value);
    }
    return { items, nextCursor: page.nextCursor ? cursorFor(key, part, page.nextCursor) : nextPart ? cursorFor(key, nextPart, null) : null };
  }
  async listAuthor(owner, input = {}) { return this.#list(author(owner), input); }
  async listPod(id, input = {}) { return this.#list(pod(id), input); }
}
