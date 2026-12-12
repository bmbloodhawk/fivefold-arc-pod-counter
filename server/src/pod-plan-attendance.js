import { attendanceFields as exact, attendanceMember as member, attendanceVersion as version, attendanceSlots as slotLimit,
  attendanceCapacity, attendancePositive as positive, attendanceLogistics as logistics, attendanceStates,
  attendanceExternal as external, attendanceParticipant } from '../../client/pod-attendance-values.mjs';
import { externalAttendanceProofId } from './pod-plan-participation.js';

// Private sibling of invitation participation. The canonical meetup CAS owns both.
export function createPlanAttendance({ hash, participants, corrupt, conflict, erased, full, capacityFull, denied }) {
  const reserved = slot => ['confirmed', 'held'].includes(slot.state);
  const count = slots => Object.values(slots).filter(reserved).length;
  const key = participants.key;
  const request = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
  const receipt = value => exact(value, ['requestId', 'fingerprint', 'version', 'termsRevision']) && request(value.requestId)
    && typeof value.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.fingerprint) && positive(value.version) && positive(value.termsRevision);
  const empty = () => ({ settings: null, authorityVersion: 0, slots: {} });
  const current = (authority, memberId, epoch) => authority.members.get(memberId) === epoch;
  const currentSlot = (authority, seat) => !!seat.externalId || current(authority, seat.memberId, seat.epoch);
  const seatId = seat => seat.externalId ?? seat.memberId;
  function ownSeat(slots, authority) {
    const exactSeat = slots[key(authority.viewerId)];
    if (exactSeat?.state === 'erased' || exactSeat && currentSlot(authority, exactSeat)) return exactSeat;
    return Object.values(slots).find(seat => authority.viewerActorKey && seat.binding?.actorKey === authority.viewerActorKey
      && currentSlot(authority, seat)) ?? exactSeat;
  }
  function captureHost(input) {
    if (!exact(input, ['id', 'epoch']) || !member(input.id) || !version(input.epoch)) throw corrupt();
    return { id: input.id, epoch: input.epoch };
  }
  const originalHost = (plan, authority) => !plan.attendanceHost
    || plan.attendanceHost.id === authority.hostId && current(authority, plan.attendanceHost.id, plan.attendanceHost.epoch);
  function checkHost(plan, authority) {
    if (!originalHost(plan, authority)) throw denied();
  }
  function slot(raw, id, settings) {
    if (exact(raw, ['state', 'version']) && raw.state === 'erased' && version(raw.version)) return raw;
    const accountBound = Object.hasOwn(raw ?? {}, 'externalId');
    if (!settings || !exact(raw, [...(accountBound ? ['externalId', 'inviteId'] : ['memberId', 'epoch']), 'binding', 'state', 'version', 'termsRevision', 'last'])
      || key(seatId(raw)) !== id
      || !(accountBound ? external(raw.externalId) && externalAttendanceProofId(raw.inviteId)
        : member(raw.memberId) && raw.memberId !== settings.hostId && version(raw.epoch))
      || !attendanceStates.includes(raw.state) || !positive(raw.version) || !positive(raw.termsRevision)
      || raw.termsRevision > settings.termsRevision || (raw.state === 'confirmed' && raw.termsRevision !== settings.termsRevision)
      || !receipt(raw.last) || raw.last.version > raw.version) throw corrupt();
    return { ...raw, binding: participants.binding(raw.binding) };
  }
  function read(raw) {
    if (!exact(raw, ['settings', 'authorityVersion', ...(Object.hasOwn(raw ?? {}, 'slots') ? ['slots'] : [])])
      || !version(raw.authorityVersion)) throw corrupt();
    const storedSlots = Object.hasOwn(raw, 'slots') ? raw.slots : {};
    if (!storedSlots || ![null, Object.prototype].includes(Object.getPrototypeOf(storedSlots)) || Object.keys(storedSlots).length > slotLimit) throw corrupt();
    const { settings } = raw;
    if (settings !== null && (!exact(settings, ['hostId', 'hostEpoch', 'capacity', 'logistics', 'termsRevision', 'version', 'closed', 'last'])
      || !member(settings.hostId) || !version(settings.hostEpoch) || !attendanceCapacity(settings.capacity) || !logistics(settings.logistics)
      || !positive(settings.termsRevision) || !positive(settings.version) || typeof settings.closed !== 'boolean'
      || !receipt(settings.last) || settings.last.version !== settings.version || settings.last.termsRevision > settings.termsRevision)) throw corrupt();
    const slots = Object.fromEntries(Object.keys(storedSlots).sort().map(id => {
      if (!/^p_[a-f0-9]{64}$/.test(id)) throw corrupt();
      return [id, slot(storedSlots[id], id, settings)];
    }));
    if (settings && count(slots) > settings.capacity) throw corrupt();
    return { settings, authorityVersion: raw.authorityVersion, slots };
  }
  function nextVersion(value) {
    if (value === Number.MAX_SAFE_INTEGER) throw full();
    return value + 1;
  }
  const bumpSlot = (slot, state) => ({ ...slot, state, version: nextVersion(slot.version) });
  function termsChanged(value) {
    const settings = { ...value.settings, termsRevision: nextVersion(value.settings.termsRevision) };
    const slots = Object.fromEntries(Object.entries(value.slots).map(([id, slot]) =>
      [id, slot.state === 'confirmed' ? bumpSlot(slot, 'held') : slot]));
    return { ...value, settings, slots };
  }
  function revise(value, before, after) {
    if (!value?.settings || value.settings.closed) return value;
    if (after.status !== 'scheduled') return { ...value, settings: { ...value.settings, closed: true } };
    return before.startsAt !== after.startsAt || before.timeZone !== after.timeZone
      || before.place.kind !== after.place.kind || before.place.label !== after.place.label ? termsChanged(value) : value;
  }
  function reconcile(value, authority) {
    if (authority.version < value.authorityVersion) throw conflict();
    if (!value.settings) return value;
    let { settings, slots } = value;
    if (!settings.closed && (settings.hostId !== authority.hostId || !current(authority, settings.hostId, settings.hostEpoch))) {
      settings = { ...settings, closed: true };
    }
    for (const [id, slot] of Object.entries(value.slots)) {
      if (!['erased', 'departed', 'withdrawn'].includes(slot.state) && !currentSlot(authority, slot)) {
        if (slots === value.slots) slots = { ...slots };
        slots[id] = bumpSlot(slot, 'departed');
      }
    }
    if (settings === value.settings && slots === value.slots) return value;
    return { settings, slots, authorityVersion: authority.version };
  }
  function apply(value, authority, input, binding) {
    const { operation, termsRevision, expectedVersion, requestId } = input;
    const configure = operation === 'configure';
    const own = configure || operation === 'confirm' ? null : ownSeat(value.slots, authority);
    const selected = operation === 'confirm' ? seatId(input) : own?.binding ? seatId(own) : authority.viewerId;
    const accountBound = external(selected);
    if (authority.hostId === null || configure && authority.viewerId !== authority.hostId
      || operation === 'confirm' && (authority.viewerId !== authority.hostId || selected === authority.hostId)
      || !configure && operation !== 'confirm' && authority.viewerId === authority.hostId
      || (accountBound ? operation === 'confirm' && !authority.externalEnabled : !authority.members.has(selected))
      || value.settings?.closed) throw denied();
    const settings = value.settings;
    const previous = configure ? settings : value.slots[key(selected)];
    if (previous?.state === 'erased') throw erased();
    if (!configure && !settings) throw conflict();
    const renewPublicSeat = operation === 'reconfirm' && previous?.inviteId?.startsWith('come_play_') && authority.inviteId?.startsWith('come_play_');
    const inviteId = operation === 'request' || renewPublicSeat ? authority.inviteId ?? previous?.inviteId : previous?.inviteId;
    if (accountBound && !externalAttendanceProofId(inviteId)) throw denied();
    const fingerprint = hash({ ...input, selected, epoch: authority.members.get(selected), ...(accountBound ? { inviteId } : {}) });
    if (previous?.last?.requestId === requestId) {
      if (previous.last.fingerprint !== fingerprint || previous.last.version !== previous.version
        || settings.termsRevision !== previous.last.termsRevision) throw conflict();
      return value;
    }
    if ((settings?.termsRevision ?? 0) !== termsRevision || (previous?.version ?? 0) !== expectedVersion) throw conflict();
    const next = nextVersion(expectedVersion), last = { requestId, fingerprint, version: next, termsRevision };
    if (configure) {
      if (input.capacity < count(value.slots)) throw capacityFull();
      if (settings && settings.logistics !== input.logistics) value = termsChanged(value);
      const effectiveTerms = value.settings?.termsRevision ?? 1;
      return { ...value, authorityVersion: authority.version, settings: { hostId: authority.hostId,
        hostEpoch: authority.members.get(authority.hostId), capacity: input.capacity, logistics: input.logistics,
        closed: false, termsRevision: effectiveTerms, version: next, last: { ...last, termsRevision: effectiveTerms } } };
    }
    if (!previous && Object.keys(value.slots).length >= slotLimit) throw full();
    const epoch = authority.members.get(selected), sameEpoch = accountBound || previous?.epoch === epoch;
    const state = previous && sameEpoch ? previous.state : 'none';
    const stale = state === 'requested' && previous.termsRevision !== termsRevision;
    if (operation === 'request' && !['none', 'withdrawn', 'departed'].includes(state) && !stale
      || operation === 'confirm' && (state !== 'requested' || stale)
      || operation === 'withdraw' && !['requested', 'confirmed', 'held'].includes(state)
      || operation === 'reconfirm' && state !== 'held') throw conflict();
    if (operation === 'confirm' && count(value.slots) >= settings.capacity) throw capacityFull();
    const token = binding ?? previous?.binding;
    if (!token || previous && !participants.sameBinding(previous.binding, token)) throw conflict();
    const states = { request: 'requested', confirm: 'confirmed', withdraw: 'withdrawn', reconfirm: 'confirmed' };
    return { ...value, authorityVersion: authority.version, slots: { ...value.slots, [key(selected)]: {
      ...(accountBound ? { externalId: selected, inviteId } : { memberId: selected, epoch }), binding: token,
      state: states[operation], version: next, termsRevision, last } } };
  }
  function erase(value, id, token) {
    const previous = value.slots[key(id)];
    if (previous?.state === 'erased' || previous && !participants.sameBinding(previous.binding, token)
      || !previous && Object.keys(value.slots).length >= slotLimit) return value;
    return { ...value, slots: { ...value.slots, [key(id)]: { state: 'erased', version: previous?.version ?? 0 } } };
  }
  function project(value, authority, plan) {
    value ??= empty();
    const { settings, slots } = reconcile(value, authority);
    const status = plan.content.status !== 'scheduled' || settings?.closed || authority.hostId === null || !originalHost(plan, authority)
      ? 'closed' : settings ? 'open' : 'unconfigured';
    const isHost = status !== 'closed' && authority.hostId === authority.viewerId;
    const own = ownSeat(slots, authority);
    const ownState = !own || own.state === 'erased' || !currentSlot(authority, own) ? 'none'
      : own.state === 'requested' && own.termsRevision !== settings.termsRevision ? 'stale' : own.state;
    return { podId: plan.podId, planId: plan.id, planRevision: plan.revision, status, isHost,
      configVersion: settings?.version ?? 0, termsRevision: settings?.termsRevision ?? 0, capacity: settings?.capacity ?? null,
      occupied: count(slots), mySeat: status === 'open' && !isHost ? { state: ownState, version: own?.version ?? 0 } : null,
      requests: status === 'open' && isHost ? Object.values(slots).filter(slot => slot.state === 'requested' && slot.termsRevision === settings.termsRevision
        && (!slot.externalId || authority.externalEnabled)).map(slot => ({ ...attendanceParticipant(slot), version: slot.version })) : [],
      logistics: status === 'open' && (isHost || ownState === 'confirmed') ? settings.logistics : null };
  }
  return { empty, read, slot, revise, reconcile, apply, erase, project, captureHost, checkHost, ownSeat };
}
