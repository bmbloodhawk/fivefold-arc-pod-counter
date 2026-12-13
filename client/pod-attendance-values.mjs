const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
export const attendanceFields = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const attendanceMember = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
export const attendanceExternal = value => typeof value === 'string' && /^external_[a-f0-9]{64}$/.test(value);
// Display only. Seat changes always require the full meetup-scoped participant ID.
export const guestSeatReference = value => attendanceExternal(value) ? value.slice(-12).toUpperCase().match(/.{4}/g).join('-') : null;
export const attendanceParticipant = value => value?.externalId ? { externalId: value.externalId } : { memberId: value?.memberId };
export const attendanceVersion = value => Number.isSafeInteger(value) && value >= 0;
export const attendancePositive = value => attendanceVersion(value) && value > 0;
// Private meetups use the existing bounded participation collection.
export const attendanceSlots = 32;
export const attendanceCapacity = value => attendancePositive(value) && value <= attendanceSlots;
export const attendanceLogistics = value => typeof value === 'string' && new TextEncoder().encode(value).length <= 320
  && !/[\u0000-\u001f\u007f]/.test(value);
export const attendanceStates = ['requested', 'confirmed', 'held', 'withdrawn', 'departed'];

export function captureAttendanceChange(value) {
  const operation = value?.operation;
  const external = Object.hasOwn(value ?? {}, 'externalId');
  const extra = operation === 'configure' ? ['capacity', 'logistics'] : operation === 'confirm' ? [external ? 'externalId' : 'memberId'] : [];
  if (!attendanceFields(value, ['operation', 'termsRevision', 'expectedVersion', 'requestId', ...extra])
    || !['configure', 'request', 'confirm', 'withdraw', 'reconfirm'].includes(operation)
    || !attendanceVersion(value.termsRevision) || !attendanceVersion(value.expectedVersion)
    || typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value.requestId)
    || operation === 'configure' && (!attendanceCapacity(value.capacity) || !attendanceLogistics(value.logistics))
    || operation === 'confirm' && !(external ? attendanceExternal(value.externalId) : attendanceMember(value.memberId))) throw new TypeError('Invalid attendance change.');
  const { termsRevision, expectedVersion, requestId, capacity, logistics } = value;
  return { operation, termsRevision, expectedVersion, requestId, ...(operation === 'confirm' ? attendanceParticipant(value) : {}),
    ...(operation === 'configure' ? { capacity, logistics: logistics.trim() } : {}) };
}

export function validateAttendanceResult(data, podId, planId) {
  if (!attendanceFields(data, ['podId', 'planId', 'planRevision', 'status', 'isHost', 'configVersion', 'termsRevision',
    'capacity', 'occupied', 'mySeat', 'requests', 'logistics']) || data.podId !== podId || data.planId !== planId
    || !Number.isInteger(data.planRevision) || data.planRevision < 1 || data.planRevision > 128
    || !['unconfigured', 'open', 'closed'].includes(data.status) || typeof data.isHost !== 'boolean'
    || !attendanceVersion(data.configVersion) || !attendanceVersion(data.termsRevision) || !attendanceVersion(data.occupied)
    || (data.capacity === null ? data.occupied !== 0 : !attendanceCapacity(data.capacity) || data.occupied > data.capacity)
    || data.status === 'open' && (data.capacity === null || data.termsRevision < 1 || data.configVersion < 1)
    || data.status === 'unconfigured' && (data.capacity !== null || data.termsRevision !== 0 || data.configVersion !== 0)
    || data.mySeat !== null && (!attendanceFields(data.mySeat, ['state', 'version'])
      || !['none', 'stale', ...attendanceStates].includes(data.mySeat.state) || !attendanceVersion(data.mySeat.version))
    || !Array.isArray(data.requests) || data.requests.length > attendanceSlots || data.requests.some(row => {
      const external = Object.hasOwn(row ?? {}, 'externalId');
      return !attendanceFields(row, [external ? 'externalId' : 'memberId', 'version'])
        || !(external ? attendanceExternal(row.externalId) : attendanceMember(row.memberId)) || !attendancePositive(row.version);
    })
    || new Set(data.requests.map(row => row.externalId ?? row.memberId)).size !== data.requests.length
    || data.isHost && data.mySeat !== null || !data.isHost && data.requests.length
    || data.status !== 'open' && (data.requests.length || data.mySeat !== null || data.logistics !== null)
    || data.logistics !== null && (!attendanceLogistics(data.logistics) || !data.isHost && data.mySeat?.state !== 'confirmed')) {
    throw new TypeError('Invalid attendance result.');
  }
  return data;
}
