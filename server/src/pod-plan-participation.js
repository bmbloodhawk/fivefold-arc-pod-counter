import { createHash } from 'node:crypto';

export const externalAttendanceId = (account, planId) =>
  'external_' + createHash('sha256').update(JSON.stringify([account, planId])).digest('hex');
export const externalAttendanceInviteId = value => typeof value === 'string' && /^meetup_invite_[a-f0-9]{64}$/.test(value);
export const externalAttendanceProofId = value => typeof value === 'string' && /^(?:meetup_invite|nearby_request|come_play)_[a-f0-9]{64}$/.test(value);

// Private meetup metadata only. Public content and its digest never include it.
export const closedInvitationUpdate = Symbol('closed invitation Update');

export function createPlanParticipation({ hash, invalid, conflict, erased, corrupt, full }) {
  const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const member = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
  const number = value => Number.isSafeInteger(value) && value >= 0;
  const revision = value => Number.isInteger(value) && value >= 1 && value <= 128;
  const request = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
  const states = ['available', 'invited', 'interested', 'declined', 'withdrawn'];
  const openInvitationStates = ['invited', 'interested', 'declined'];
  const ownStates = ['available', 'interested', 'declined', 'withdrawn'];
  const key = memberId => 'p_' + hash(memberId);
  const binding = value => {
    if (!exact(value, ['actorKey', 'referenceId']) || !/^author_[a-f0-9]{64}$/.test(value.actorKey) || !/^ref_[a-f0-9]{64}$/.test(value.referenceId)) throw invalid();
    return { actorKey: value.actorKey, referenceId: value.referenceId };
  };
  const sameBinding = (left, right) => left?.actorKey === right?.actorKey && left?.referenceId === right?.referenceId;
  function capture(input, change = false) {
    const fields = ['podId', 'planId', 'memberId', 'planRevision', 'hostEpoch', 'memberEpoch', ...(change ? ['operation', 'expectedVersion', 'requestId'] : [])];
    if (!exact(input, fields) || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(input.podId) || !/^plan_[a-f0-9]{64}$/.test(input.planId)
      || !member(input.memberId) || !revision(input.planRevision) || !number(input.hostEpoch) || !number(input.memberEpoch)
      || change && (!['allow', 'withdraw', 'invite', 'interested', 'decline'].includes(input.operation) || !number(input.expectedVersion) || !request(input.requestId))) throw invalid();
    return Object.fromEntries(fields.map(field => [field, input[field]]));
  }
  function owned(input) {
    const external = Object.hasOwn(input ?? {}, 'externalId');
    if (!exact(input, ['kind', 'podId', 'planId', external ? 'externalId' : 'memberId', 'ownerId']) || input.kind !== 'plan-participation'
      || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(input.podId) || !/^plan_[a-f0-9]{64}$/.test(input.planId)
      || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(input.ownerId)
      || !(external ? input.externalId === externalAttendanceId(input.ownerId, input.planId) : member(input.memberId))) throw invalid();
    return { kind: input.kind, podId: input.podId, planId: input.planId,
      ...(external ? { externalId: input.externalId } : { memberId: input.memberId }), ownerId: input.ownerId };
  }
  const actorKey = ownerId => 'author_' + hash(ownerId);
  const ownerBinding = input => ({ actorKey: actorKey(input.ownerId), referenceId: 'ref_' + hash(owned(input)) });
  function update(value) {
    if (!exact(value, ['id', 'sentVersion', 'createdAt']) || typeof value.id !== 'string' || !/^inv_[a-f0-9]{64}$/.test(value.id)
      || !number(value.sentVersion) || value.sentVersion < 1 || !number(value.createdAt) || value.createdAt > 8_640_000_000_000_000) throw corrupt();
    return { id: value.id, sentVersion: value.sentVersion, createdAt: value.createdAt };
  }
  function slot(raw, expectedKey) {
    if (exact(raw, ['state', 'version']) && raw.state === 'erased' && number(raw.version)) return { state: 'erased', version: raw.version };
    if (!exact(raw, ['memberId', 'version', 'planRevision', 'hostEpoch', 'memberEpoch', 'state', 'binding', 'last', 'self', ...(Object.hasOwn(raw ?? {}, 'invitation') ? ['invitation'] : []), ...(Object.hasOwn(raw ?? {}, 'inviteUpdate') ? ['inviteUpdate'] : [])])
      || !member(raw.memberId) || key(raw.memberId) !== expectedKey || !number(raw.version) || raw.version < 1 || !revision(raw.planRevision)
      || !number(raw.hostEpoch) || !number(raw.memberEpoch) || !states.includes(raw.state)
      || !exact(raw.last, ['requestId', 'fingerprint', 'state', 'version']) || !request(raw.last.requestId) || !/^[a-f0-9]{64}$/.test(raw.last.fingerprint)
      || raw.last.state !== raw.state || raw.last.version !== raw.version || !exact(raw.self, ['state', 'version', 'planRevision'])
      || !ownStates.includes(raw.self.state) || !number(raw.self.version) || raw.self.version < 1 || raw.self.version > raw.version || !revision(raw.self.planRevision)
      || raw.invitation !== undefined && (!exact(raw.invitation, ['memberId', 'planRevision']) || raw.invitation.memberId !== raw.memberId || !revision(raw.invitation.planRevision))) throw corrupt();
    if (['invited', 'interested', 'declined'].includes(raw.state) && raw.invitation?.planRevision !== raw.planRevision
      || raw.invitation && raw.invitation.planRevision > raw.planRevision
      || raw.state === 'invited' && (raw.self.state !== 'available' || raw.self.version !== raw.version - 1 || raw.self.planRevision !== raw.planRevision)
      || raw.state !== 'invited' && (raw.self.state !== raw.state || raw.self.version !== raw.version || raw.self.planRevision !== raw.planRevision)) throw corrupt();
    const inviteUpdate = raw.inviteUpdate === undefined ? undefined : update(raw.inviteUpdate);
    if (inviteUpdate && (!openInvitationStates.includes(raw.state) || !raw.invitation || inviteUpdate.sentVersion > raw.version
      || raw.state === 'invited' && inviteUpdate.sentVersion !== raw.version)) throw corrupt();
    let token; try { token = binding(raw.binding); } catch { throw corrupt(); }
    return { memberId: raw.memberId, version: raw.version, planRevision: raw.planRevision, hostEpoch: raw.hostEpoch, memberEpoch: raw.memberEpoch,
      state: raw.state, binding: token, last: { ...raw.last }, self: { ...raw.self }, ...(raw.invitation ? { invitation: { ...raw.invitation } } : {}), ...(inviteUpdate ? { inviteUpdate } : {}) };
  }
  function map(raw) {
    if (!plain(raw) || Object.keys(raw).length > 32 || Object.keys(raw).some(id => !/^p_[a-f0-9]{64}$/.test(id))) throw corrupt();
    return Object.fromEntries(Object.keys(raw).sort().map(id => [id, slot(raw[id], id)]));
  }
  const generation = (value, input) => value?.planRevision === input.planRevision && value.hostEpoch === input.hostEpoch && value.memberEpoch === input.memberEpoch;
  function observe(value, input) {
    return { state: !value || value.state === 'erased' || !generation(value, input) ? 'none' : value.state, version: value?.version ?? 0 };
  }
  function change(slots, input, token, inviteUpdate) {
    const id = key(input.memberId), current = slots[id];
    if (current?.state === 'erased') throw erased();
    if (!current && Object.keys(slots).length >= 32) throw full();
    const fixed = token === undefined ? current?.binding : binding(token);
    if (!fixed) throw invalid();
    if (current && !sameBinding(current.binding, fixed) && (input.operation !== 'allow' || generation(current, input))) throw conflict();
    const fingerprint = hash({ ...input, binding: fixed });
    if (current?.last.requestId === input.requestId) {
      if (current.last.fingerprint !== fingerprint) throw conflict();
      return { ...slots };
    }
    if ((current?.version ?? 0) !== input.expectedVersion) throw conflict();
    if (input.expectedVersion >= Number.MAX_SAFE_INTEGER) throw full();
    const state = observe(current, input).state;
    if (!['allow', 'withdraw'].includes(input.operation) && (!generation(current, input)
      || !(input.operation === 'invite' ? ['available'] : ['invited', 'interested', 'declined']).includes(state))) throw conflict();
    // An acknowledged prior send already returned above. A retired delivery
    // attempt cannot start a fresh send at the same still-available slot.
    if (inviteUpdate === closedInvitationUpdate) throw conflict();
    const nextState = ({ allow: 'available', withdraw: 'withdrawn', invite: 'invited', interested: 'interested', decline: 'declined' })[input.operation];
    const version = input.expectedVersion + 1;
    const marker = input.operation === 'invite' ? inviteUpdate && update(inviteUpdate)
      : openInvitationStates.includes(nextState) ? current?.inviteUpdate : undefined;
    if (marker && input.operation === 'invite' && marker.sentVersion !== version) throw corrupt();
    const next = { ...(marker ? { inviteUpdate: marker } : {}), memberId: input.memberId, version, planRevision: input.planRevision, hostEpoch: input.hostEpoch, memberEpoch: input.memberEpoch,
      state: nextState, binding: fixed, last: { requestId: input.requestId, fingerprint, state: nextState, version },
      self: input.operation === 'invite' ? current.self : { state: nextState, version, planRevision: input.planRevision },
      ...(current?.invitation ? { invitation: current.invitation } : {}),
      ...(input.operation === 'invite' ? { invitation: { memberId: input.memberId, planRevision: input.planRevision } } : {}) };
    return { ...slots, [id]: next };
  }
  return { key, binding, sameBinding, capture, owned, actorKey, ownerBinding, slot, map, observe, change };
}
