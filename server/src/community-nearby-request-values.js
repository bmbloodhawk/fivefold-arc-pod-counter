import { isDeepStrictEqual } from 'node:util';
import { cleanText, digest } from './competition-values.js';
import { captureGroupText } from './pod-group-store.js';
import { nearbyAccountId, nearbyAreaId } from './database-nearby-query.js';
import { capturePodPublisherBinding, exactPodListingShape as exact, podListingId } from './community-nearby-pod-listings.js';

export const nearbyRequestKind = 'nearby-request';
export const nearbyRequestFailure = (code = 'NEARBY_REQUEST_STORAGE', status = 503) => Object.assign(new Error('Nearby requests are unavailable.'), { code, status });
export const requestInput = () => nearbyRequestFailure('NEARBY_REQUEST_INPUT', 400);
export const requestConflict = () => nearbyRequestFailure('NEARBY_REQUEST_CONFLICT', 409);
export const requestMissing = () => nearbyRequestFailure('NEARBY_REQUEST_UNAVAILABLE', 404);
const bad = () => nearbyRequestFailure();
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const keys = (value, allowed, required = allowed) => plain(value) && Reflect.ownKeys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key));
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const time = value => revision(value) && value <= 8_640_000_000_000_000;
export const nearbyRequestId = value => typeof value === 'string' && /^nearby_request_[a-f0-9]{64}$/.test(value);
export const nearbyRequestAuthorRoot = owner => { if (!nearbyAccountId(owner)) throw bad(); return 'author_nr_' + digest(owner); };
export const nearbyRequestPodRoot = id => { if (!podListingId(id)) throw bad(); return 'nearby_request_pod_' + digest(id); };
export const nearbyAuthorRoot = value => typeof value === 'string' && /^author_nr_[a-f0-9]{64}$/.test(value);
export const nearbyPodRoot = value => typeof value === 'string' && /^nearby_request_pod_[a-f0-9]{64}$/.test(value);
export function nearbyRequestPath(id) { if (!nearbyRequestId(id)) throw bad(); return 'nearby-requests-v1/' + id + '.json'; }
export function nearbyRequestIdFor(accountId, requestId) { if (!nearbyAccountId(accountId) || !token(requestId)) throw requestInput(); return 'nearby_request_' + digest([accountId, requestId]); }
const label = (value, max) => { if (cleanText(value, 'Private label', max) !== value) throw requestInput(); return value; };
const publicLabel = value => {
  if (typeof value !== 'string' || !value || value.length > 64 || value.normalize('NFC') !== value || value.trim() !== value || /[\p{Cc}\p{Cf}]/u.test(value)) throw bad();
  return value;
};
export function captureNearbyTarget(value) {
  if (!exact(value, ['kind', 'areaId', 'listingId', 'publicationRevision']) || !['player', 'pod'].includes(value.kind)
    || !nearbyAreaId(value.areaId) || typeof value.listingId !== 'string' || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(value.listingId)
    || !revision(value.publicationRevision) || value.publicationRevision < 1) throw requestInput();
  return { kind: value.kind, areaId: value.areaId, listingId: value.listingId, publicationRevision: value.publicationRevision };
}
export function captureNearbyRequestActor(value) {
  if (value?.kind === 'self' && exact(value, ['kind', 'accountId']) && nearbyAccountId(value.accountId)) return { kind: 'self', accountId: value.accountId };
  if (!exact(value, ['kind', 'accountId', 'podId', 'ownerBinding']) || value.kind !== 'pod' || !nearbyAccountId(value.accountId) || !podListingId(value.podId)) throw bad();
  const ownerBinding = capturePodPublisherBinding(value.ownerBinding);
  if (ownerBinding.accountId !== value.accountId) throw bad();
  return { kind: 'pod', accountId: value.accountId, podId: value.podId, ownerBinding };
}
export function captureNearbyHost(value) {
  if (!keys(value, ['accountId', 'memberId', 'identityId', 'membershipEpoch', 'restrictionGeneration'], ['accountId', 'memberId', 'identityId', 'membershipEpoch'])
    || !nearbyAccountId(value.accountId) || typeof value.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(value.memberId)
    || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId) || !revision(value.membershipEpoch)
    || value.restrictionGeneration != null && (typeof value.restrictionGeneration !== 'string' || !/^[a-f0-9]{32}$/.test(value.restrictionGeneration))) throw bad();
  return { accountId: value.accountId, memberId: value.memberId, identityId: value.identityId, membershipEpoch: value.membershipEpoch,
    restrictionGeneration: value.restrictionGeneration ?? null };
}
export function captureNearbyPlanSummary(value) {
  const validText = (text, bytes) => typeof text === 'string' && text.trim().length > 0 && Buffer.byteLength(text, 'utf8') <= bytes && !/[\u0000-\u001f\u007f]/.test(text);
  if (!exact(value, ['title', 'startsAt', 'timeZone', 'status']) || !validText(value.title, 160)
    || !time(value.startsAt) || !validText(value.timeZone, 100) || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone)
    || value.status !== 'scheduled') throw bad();
  try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }); } catch { throw bad(); }
  return { title: value.title, startsAt: value.startsAt, timeZone: value.timeZone, status: value.status };
}
export function captureNearbyPlan(value) {
  if (!exact(value, ['podId', 'planId', 'planRevision', 'hostBinding', 'summary']) || !podListingId(value.podId)
    || typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId) || !revision(value.planRevision) || value.planRevision < 1) throw bad();
  return { podId: value.podId, planId: value.planId, planRevision: value.planRevision,
    hostBinding: captureNearbyHost(value.hostBinding), summary: captureNearbyPlanSummary(value.summary) };
}
export function captureNearbySend(value) {
  const represented = value?.sender?.kind === 'pod', planned = value?.mode === 'planned';
  if (!exact(value, ['requestId', 'sender', 'target', 'mode', 'privateLabel', 'text', ...(represented ? ['representationLabel'] : []), ...(planned ? ['plan'] : [])])
    || !token(value.requestId) || !['arrange', 'planned'].includes(value.mode)
    || !exact(value.sender, represented ? ['kind', 'podId'] : ['kind']) || !['self', 'pod'].includes(value.sender.kind)
    || represented && !podListingId(value.sender.podId)) throw requestInput();
  const output = { requestId: value.requestId, sender: represented ? { kind: 'pod', podId: value.sender.podId } : { kind: 'self' },
    target: captureNearbyTarget(value.target), mode: value.mode, privateLabel: label(value.privateLabel, 24), text: captureGroupText(value.text) };
  if (represented) output.representationLabel = label(value.representationLabel, 64);
  if (planned) {
    if (!exact(value.plan, ['podId', 'planId', 'planRevision']) || !podListingId(value.plan.podId) || typeof value.plan.planId !== 'string'
      || !/^plan_[a-f0-9]{64}$/.test(value.plan.planId) || !revision(value.plan.planRevision) || value.plan.planRevision < 1) throw requestInput();
    output.plan = { podId: value.plan.podId, planId: value.plan.planId, planRevision: value.plan.planRevision };
  }
  return output;
}
export function createNearbyRequestPoint({ input, sender, recipient, recipientLabel, plan = null, now }) {
  input = captureNearbySend(input); sender = captureNearbyRequestActor(sender); recipient = captureNearbyRequestActor(recipient);
  if (!time(now) || sender.accountId === recipient.accountId || sender.kind !== input.sender.kind
    || sender.kind === 'pod' && sender.podId !== input.sender.podId || (input.target.kind === 'pod') !== (recipient.kind === 'pod')) throw requestInput();
  plan = plan === null ? null : captureNearbyPlan(plan);
  if ((input.mode === 'planned') !== Boolean(plan) || plan && (plan.hostBinding.accountId !== sender.accountId || !isDeepStrictEqual(input.plan,
    { podId: plan.podId, planId: plan.planId, planRevision: plan.planRevision })) || sender.kind === 'pod' && plan && sender.podId !== plan.podId) throw requestInput();
  const id = nearbyRequestIdFor(sender.accountId, input.requestId), sendDigest = digest(input);
  const fingerprints = { sender: digest(sender), recipient: digest(recipient) }, planFingerprint = plan ? digest(plan) : null;
  return { schemaVersion: 1, state: 'active', revision: 1, id, requestId: input.requestId, sendDigest,
    intentDigest: digest({ id, sendDigest, fingerprints, planFingerprint }), fingerprints, planFingerprint,
    actors: { sender, recipient }, labels: { sender: { privateLabel: input.privateLabel, ...(input.representationLabel ? { representationLabel: input.representationLabel } : {}) }, recipient: { publicLabel: publicLabel(recipientLabel) } },
    target: input.target, mode: input.mode, plan, planRetired: false, createdAt: now, status: 'pending', initial: { text: input.text }, replies: [], decisions: {} };
}
function captureReceipt(value, role, fingerprints) {
  if (!exact(value, ['operationId', 'bodyDigest', 'fingerprint', 'appliedRevision']) || !token(value.operationId) || !hash(value.bodyDigest)
    || value.fingerprint !== fingerprints[role] || !revision(value.appliedRevision) || value.appliedRevision < 2) throw bad();
  return { ...value };
}
export function decodeNearbyRequest(raw) {
  if (raw === null || isDeepStrictEqual(raw, { state: 'closed' })) return raw;
  try {
    const nullable = ['planFingerprint', 'target', 'plan', 'initial', 'replies', 'decisions'];
    const fields = ['schemaVersion', 'state', 'revision', 'id', 'requestId', 'sendDigest', 'intentDigest', 'fingerprints', 'planFingerprint', 'actors', 'labels', 'target', 'mode', 'plan', 'planRetired', 'createdAt', 'status', 'initial', 'replies', 'decisions'];
    if (!keys(raw, fields, fields.filter(key => !nullable.includes(key))) || raw.schemaVersion !== 1 || !['active', 'survivor'].includes(raw.state)
      || !revision(raw.revision) || raw.revision < 1 || !nearbyRequestId(raw.id) || !token(raw.requestId) || !hash(raw.sendDigest) || !hash(raw.intentDigest)
      || !exact(raw.fingerprints, ['sender', 'recipient']) || !Object.values(raw.fingerprints).every(hash)
      || !keys(raw.actors, ['sender', 'recipient'], []) || !keys(raw.labels, ['sender', 'recipient'], []) || !['arrange', 'planned'].includes(raw.mode)
      || typeof raw.planRetired !== 'boolean' || !time(raw.createdAt)) throw bad();
    // Rebuild the writer's key order before hashing. JSON storage may
    // reorder the pair, and either original actor may since have been erased.
    const fingerprints = { sender: raw.fingerprints.sender, recipient: raw.fingerprints.recipient };
    const actors = { sender: raw.actors.sender == null ? null : captureNearbyRequestActor(raw.actors.sender), recipient: raw.actors.recipient == null ? null : captureNearbyRequestActor(raw.actors.recipient) };
    if (Object.entries(actors).some(([role, actor]) => actor && digest(actor) !== fingerprints[role])
      || actors.sender && nearbyRequestIdFor(actors.sender.accountId, raw.requestId) !== raw.id
      || actors.sender && actors.recipient && actors.sender.accountId === actors.recipient.accountId
      || (raw.state === 'active' ? !actors.sender || !actors.recipient || !['pending', 'accepted', 'declined'].includes(raw.status)
        : Boolean(actors.sender) === Boolean(actors.recipient) || raw.status !== 'unavailable')) throw bad();
    const labels = { sender: null, recipient: null };
    if (actors.sender) { const names = ['privateLabel', ...(actors.sender.kind === 'pod' ? ['representationLabel'] : [])];
      if (!exact(raw.labels.sender, names)) throw bad(); labels.sender = { privateLabel: label(raw.labels.sender.privateLabel, 24), ...(actors.sender.kind === 'pod' ? { representationLabel: label(raw.labels.sender.representationLabel, 64) } : {}) }; }
    else if (raw.labels.sender != null) throw bad();
    if (actors.recipient) { if (!exact(raw.labels.recipient, ['publicLabel'])) throw bad(); labels.recipient = { publicLabel: publicLabel(raw.labels.recipient.publicLabel) }; }
    else if (raw.labels.recipient != null) throw bad();
    const plan = raw.plan == null ? null : captureNearbyPlan(raw.plan), planFingerprint = raw.planFingerprint ?? null;
    if (raw.mode === 'arrange' && (plan || planFingerprint !== null || raw.planRetired) || raw.mode === 'planned' && (!hash(planFingerprint)
      || !raw.planRetired && !plan || plan && digest(plan) !== planFingerprint) || plan && raw.planRetired) throw bad();
    if (raw.intentDigest !== digest({ id: raw.id, sendDigest: raw.sendDigest, fingerprints, planFingerprint })) throw bad();
    const target = raw.target == null ? null : captureNearbyTarget(raw.target);
    const initial = raw.initial == null ? null : exact(raw.initial, ['text']) ? { text: captureGroupText(raw.initial.text) } : null;
    if (Boolean(actors.sender) !== Boolean(initial) || raw.initial != null && !initial || raw.state === 'active' && !target) throw bad();
    const decisions = {}, ids = new Set(), applied = new Set();
    if (!keys(raw.decisions ?? {}, ['accept', 'decline'], [])) throw bad();
    for (const operation of ['accept', 'decline']) if (raw.decisions?.[operation]) {
      if (!actors.recipient) throw bad(); decisions[operation] = captureReceipt(raw.decisions[operation], 'recipient', fingerprints);
      const receipt = decisions[operation];
      if (receipt.appliedRevision > raw.revision || ids.has(receipt.operationId) || applied.has(receipt.appliedRevision)
        || receipt.bodyDigest !== digest({ operation, expectedRevision: receipt.appliedRevision - 1, operationId: receipt.operationId })) throw bad();
      ids.add(receipt.operationId); applied.add(receipt.appliedRevision);
    }
    if (!Array.isArray(raw.replies ?? []) || (raw.replies ?? []).length > 40) throw bad();
    const replies = (raw.replies ?? []).map(value => {
      if (!exact(value, ['role', 'operationId', 'bodyDigest', 'fingerprint', 'appliedRevision', 'createdAt', 'text']) || !['sender', 'recipient'].includes(value.role)
        || !actors[value.role] || !time(value.createdAt)) throw bad();
      const receipt = captureReceipt(Object.fromEntries(['operationId', 'bodyDigest', 'fingerprint', 'appliedRevision'].map(key => [key, value[key]])), value.role, fingerprints);
      const text = captureGroupText(value.text);
      if (receipt.appliedRevision > raw.revision || ids.has(receipt.operationId) || applied.has(receipt.appliedRevision)
        || receipt.bodyDigest !== digest({ operation: 'reply', expectedRevision: receipt.appliedRevision - 1, operationId: receipt.operationId, text })) throw bad();
      ids.add(receipt.operationId); applied.add(receipt.appliedRevision);
      return { role: value.role, ...receipt, createdAt: value.createdAt, text };
    });
    if (decisions.accept && decisions.decline && decisions.accept.appliedRevision >= decisions.decline.appliedRevision
      || replies.some((reply, index) => index && reply.appliedRevision <= replies[index - 1].appliedRevision
        || decisions.accept && reply.appliedRevision <= decisions.accept.appliedRevision
        || decisions.decline && reply.appliedRevision >= decisions.decline.appliedRevision)) throw bad();
    if (raw.state === 'active' && (raw.status === 'pending' && (replies.length || decisions.accept || decisions.decline)
      || raw.status === 'accepted' && (!decisions.accept || decisions.decline)
      || raw.status === 'declined' && !decisions.decline || replies.length && !decisions.accept)) throw bad();
    return { ...Object.fromEntries(fields.filter(key => !nullable.includes(key) && !['actors', 'labels', 'fingerprints'].includes(key)).map(key => [key, structuredClone(raw[key])])),
      actors, labels, fingerprints, planFingerprint, target, plan, initial, replies, decisions };
  } catch { throw bad(); }
}
export function captureNearbyRequestReference(value) {
  const plan = value?.purpose === 'plan-source';
  if (!exact(value, ['kind', 'purpose', 'id', 'ownerId', 'intentDigest', 'fingerprint', ...(plan ? ['source'] : ['role', 'actor'])])
    || value.kind !== nearbyRequestKind || !['actor', 'plan-source'].includes(value.purpose) || !nearbyRequestId(value.id)
    || !nearbyAccountId(value.ownerId) || !hash(value.intentDigest) || !hash(value.fingerprint)) throw bad();
  const base = { kind: nearbyRequestKind, purpose: value.purpose, id: value.id, ownerId: value.ownerId, intentDigest: value.intentDigest, fingerprint: value.fingerprint };
  if (plan) { const source = captureNearbyPlan(value.source); if (source.hostBinding.accountId !== value.ownerId || digest(source) !== value.fingerprint) throw bad(); return { ...base, source }; }
  const actor = captureNearbyRequestActor(value.actor);
  if (!['sender', 'recipient'].includes(value.role) || actor.accountId !== value.ownerId || digest(actor) !== value.fingerprint) throw bad();
  return { ...base, role: value.role, actor };
}
export const nearbyRequestReferencePod = value => value.purpose === 'plan-source' ? value.source.podId : value.actor.kind === 'pod' ? value.actor.podId : null;
export function nearbyRequestReferences(point) {
  const output = ['sender', 'recipient'].filter(role => point.actors[role]).map(role => captureNearbyRequestReference({ kind: nearbyRequestKind, purpose: 'actor', id: point.id,
    ownerId: point.actors[role].accountId, intentDigest: point.intentDigest, fingerprint: point.fingerprints[role], role, actor: point.actors[role] }));
  if (point.plan) output.push(captureNearbyRequestReference({ kind: nearbyRequestKind, purpose: 'plan-source', id: point.id, ownerId: point.plan.hostBinding.accountId,
    intentDigest: point.intentDigest, fingerprint: point.planFingerprint, source: point.plan }));
  return output;
}
export function classifyNearbyRequestReference(point, input) {
  const ref = captureNearbyRequestReference(input);
  if (!point || point.state === 'closed') return point ? 'closed' : 'absent';
  if (point.id !== ref.id) throw bad();
  if (point.intentDigest !== ref.intentDigest) return 'losing';
  if ((ref.purpose === 'plan-source' ? point.planFingerprint : point.fingerprints[ref.role]) !== ref.fingerprint) throw bad();
  return 'matching';
}
export function nearbyRequestOperation(point, role, input) {
  const reply = input?.operation === 'reply';
  if (!exact(input, ['operation', 'expectedRevision', 'operationId', ...(reply ? ['text'] : [])]) || !['accept', 'decline', 'reply'].includes(input.operation)
    || !['sender', 'recipient'].includes(role) || !token(input.operationId) || !revision(input.expectedRevision) || input.expectedRevision < 1) throw requestInput();
  const captured = { operation: input.operation, expectedRevision: input.expectedRevision, operationId: input.operationId, ...(reply ? { text: captureGroupText(input.text) } : {}) };
  const bodyDigest = digest(captured), fingerprint = point.fingerprints[role];
  const prior = [...Object.entries(point.decisions).map(([operation, receipt]) => ({ ...receipt, operation, role: 'recipient' })), ...point.replies.map(receipt => ({ ...receipt, operation: 'reply' }))].find(receipt => receipt.operationId === input.operationId);
  if (prior && (prior.bodyDigest !== bodyDigest || prior.fingerprint !== fingerprint || prior.role !== role || prior.operation !== input.operation)) throw requestConflict();
  return { input: captured, bodyDigest, fingerprint, prior: Boolean(prior) };
}
export function changeNearbyRequestPoint(point, role, input, now) {
  const operation = nearbyRequestOperation(point, role, input);
  if (operation.prior) return point;
  if (point.planRetired && input.operation !== 'decline') throw requestConflict();
  if (point.state !== 'active' || !time(now) || point.revision !== input.expectedRevision || point.revision === Number.MAX_SAFE_INTEGER) throw requestConflict();
  const next = structuredClone(point), appliedRevision = point.revision + 1;
  const receipt = { operationId: input.operationId, bodyDigest: operation.bodyDigest, fingerprint: operation.fingerprint, appliedRevision };
  if (input.operation === 'reply') {
    if (point.status !== 'accepted' || point.replies.length >= 40) throw nearbyRequestFailure(point.replies.length >= 40 ? 'NEARBY_REQUEST_LIMIT' : 'NEARBY_REQUEST_CONFLICT', 409);
    next.replies.push({ role, ...receipt, createdAt: now, text: operation.input.text });
  } else {
    if (role !== 'recipient' || input.operation === 'accept' && point.status !== 'pending' || input.operation === 'decline' && !['pending', 'accepted'].includes(point.status)) throw requestConflict();
    next.status = input.operation === 'accept' ? 'accepted' : 'declined'; next.decisions[input.operation] = receipt;
  }
  next.revision = appliedRevision; return decodeNearbyRequest(next);
}
export function eraseNearbyRequestPoint(point, ref) {
  const match = classifyNearbyRequestReference(point, ref);
  if (match === 'absent') return { state: 'closed' };
  if (['closed', 'losing'].includes(match)) return point;
  if (ref.purpose === 'plan-source') {
    if (point.planRetired) return point;
    if (point.revision === Number.MAX_SAFE_INTEGER) throw bad();
    return decodeNearbyRequest({ ...point, revision: point.revision + 1, plan: null, planRetired: true });
  }
  if (!point.actors[ref.role]) return point;
  const next = structuredClone(point), other = ref.role === 'sender' ? 'recipient' : 'sender';
  if (!next.actors[other]) return { state: 'closed' };
  if (point.revision === Number.MAX_SAFE_INTEGER) throw bad();
  next.state = 'survivor'; next.status = 'unavailable'; next.revision++;
  next.actors[ref.role] = null; next.labels[ref.role] = null; next.replies = next.replies.filter(reply => reply.role !== ref.role);
  if (ref.role === 'sender') next.initial = null; else next.decisions = {};
  next.target = null; next.plan = null; if (next.mode === 'planned') next.planRetired = true;
  return decodeNearbyRequest(next);
}
export function nearbyRequestSummary(point, role, ownOnly) {
  if (!point || point.state === 'closed' || !point.actors[role]) throw requestMissing();
  const own = ownOnly || point.state === 'survivor';
  return { id: point.id, revision: point.revision, role, status: own ? 'unavailable' : point.status, mode: point.mode,
    senderLabel: !own || role === 'sender' ? point.labels.sender?.representationLabel ?? point.labels.sender?.privateLabel ?? null : null,
    recipientLabel: !own || role === 'recipient' ? point.labels.recipient?.publicLabel ?? null : null };
}
export function nearbyRequestView(point, role, { ownOnly = false, planVisible = true } = {}) {
  const summary = nearbyRequestSummary(point, role, ownOnly), own = ownOnly || point.state === 'survivor';
  const message = reply => ({ id: 'reply_' + digest([point.id, reply.role, reply.operationId]), text: reply.text, createdAt: reply.createdAt, isMine: reply.role === role });
  return { ...summary,
    initial: point.initial && (!own || role === 'sender') ? { id: 'initial_' + digest(point.id), text: point.initial.text, createdAt: point.createdAt, isMine: role === 'sender' } : null,
    replies: point.replies.filter(reply => !own || reply.role === role).map(message),
    plan: !own && planVisible && point.plan ? { planId: point.plan.planId, planRevision: point.plan.planRevision, ...point.plan.summary } : null };
}
export function captureOwnedNearbyRequest(value) {
  if (!exact(value, ['kind', 'id', 'role', 'revision', 'status', 'mode', 'createdAt', 'label', 'representationLabel', 'initial', 'replies', 'decisions', 'plan'])
    || value.kind !== nearbyRequestKind || !nearbyRequestId(value.id) || !['sender', 'recipient'].includes(value.role) || !revision(value.revision) || value.revision < 1
    || !['pending', 'accepted', 'declined', 'unavailable'].includes(value.status) || !['arrange', 'planned'].includes(value.mode) || !time(value.createdAt)) throw bad();
  const output = { kind: nearbyRequestKind, id: value.id, role: value.role, revision: value.revision, status: value.status, mode: value.mode, createdAt: value.createdAt,
    label: value.role === 'sender' ? label(value.label, 24) : publicLabel(value.label), representationLabel: value.representationLabel === null ? null : label(value.representationLabel, 64),
    initial: value.initial === null ? null : exact(value.initial, ['text']) ? { text: captureGroupText(value.initial.text) } : undefined, replies: [], decisions: [], plan: null };
  if (output.initial === undefined || value.role !== 'sender' && output.initial !== null || value.role !== 'sender' && output.representationLabel !== null
    || !Array.isArray(value.replies) || value.replies.length > 40 || !Array.isArray(value.decisions) || value.decisions.length > 2) throw bad();
  const ids = new Set();
  for (const reply of value.replies) {
    if (!exact(reply, ['operationId', 'bodyDigest', 'appliedRevision', 'createdAt', 'text']) || !token(reply.operationId) || !hash(reply.bodyDigest)
      || !revision(reply.appliedRevision) || reply.appliedRevision < 2 || reply.appliedRevision > value.revision || !time(reply.createdAt) || ids.has(reply.operationId)) throw bad();
    const text = captureGroupText(reply.text);
    if (reply.bodyDigest !== digest({ operation: 'reply', expectedRevision: reply.appliedRevision - 1, operationId: reply.operationId, text })) throw bad();
    ids.add(reply.operationId); output.replies.push({ ...reply, text });
  }
  for (const receipt of value.decisions) {
    if (value.role !== 'recipient' || !exact(receipt, ['operation', 'operationId', 'bodyDigest', 'appliedRevision']) || !['accept', 'decline'].includes(receipt.operation)
      || !token(receipt.operationId) || !revision(receipt.appliedRevision) || receipt.appliedRevision < 2 || receipt.appliedRevision > value.revision || ids.has(receipt.operationId)
      || receipt.bodyDigest !== digest({ operation: receipt.operation, expectedRevision: receipt.appliedRevision - 1, operationId: receipt.operationId })) throw bad();
    ids.add(receipt.operationId); output.decisions.push({ ...receipt });
  }
  if (value.plan !== null) {
    if (!exact(value.plan, ['planId', 'planRevision', 'title', 'startsAt', 'timeZone', 'status']) || typeof value.plan.planId !== 'string'
      || !/^plan_[a-f0-9]{64}$/.test(value.plan.planId) || !revision(value.plan.planRevision) || value.plan.planRevision < 1) throw bad();
    const { planId, planRevision, ...summary } = value.plan; output.plan = { planId, planRevision, ...captureNearbyPlanSummary(summary) };
  }
  return output;
}
export function ownedNearbyRequest(point, ref, planVisible = false) {
  if (ref.purpose !== 'actor' || classifyNearbyRequestReference(point, ref) !== 'matching' || !point.actors[ref.role]) return null;
  const sender = ref.role === 'sender', own = point.labels[ref.role];
  return captureOwnedNearbyRequest({ kind: nearbyRequestKind, id: point.id, role: ref.role, revision: point.revision, status: point.status, mode: point.mode, createdAt: point.createdAt,
    label: sender ? own.privateLabel : own.publicLabel, representationLabel: sender ? own.representationLabel ?? null : null,
    initial: sender ? point.initial : null,
    replies: point.replies.filter(reply => reply.role === ref.role).map(({ role, fingerprint, ...receipt }) => receipt),
    decisions: sender ? [] : Object.entries(point.decisions).map(([operation, { fingerprint, ...receipt }]) => ({ operation, ...receipt })),
    plan: planVisible && point.plan ? { planId: point.plan.planId, planRevision: point.plan.planRevision, ...point.plan.summary } : null });
}
