import { createPublicCardRequest } from './public-card-request.mjs?v=4';
import { attendanceFields as exact, attendanceVersion, attendanceStates, attendanceLogistics, captureAttendanceChange } from './pod-attendance-values.mjs?v=2';

const prefix = 'EXTERNAL_ATTENDANCE';
const inviteId = value => typeof value === 'string' && /^(?:meetup_invite|nearby_request|come_play)_[a-f0-9]{64}$/.test(value);
const messages = { AUTH: 'Sign in to open this meetup invitation.', STALE: 'Your account changed. Reopen the invitation.',
  BUSY: 'Finish or retry the current action first.', INPUT: 'Check the seat request and try again.',
  CONFLICT: 'The meetup or seat changed. Check seats before trying again.', UNKNOWN: 'The action may have worked. Retry the same action to check.',
  UNAVAILABLE: 'This meetup invitation is unavailable.' };
const fail = name => Object.assign(new Error(messages[name]), { code: prefix + '_' + name });

export function parseExternalAttendanceFragment(hash) {
  const match = typeof hash === 'string' && /^#meetup-invite=(meetup_invite_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ inviteId: match[1] }) : null;
}

function validate(value) {
  const { meetup, seat, status, termsRevision, logistics } = value ?? {};
  if (status === 'withdraw-only') {
    if (!exact(value, ['meetup', 'seat', 'status', 'termsRevision', 'logistics']) || meetup !== null || logistics !== null
      || !attendanceVersion(termsRevision) || termsRevision < 1 || !exact(seat, ['state', 'version'])
      || !['requested', 'stale', 'confirmed', 'held', 'withdrawn'].includes(seat.state) || !attendanceVersion(seat.version) || seat.version < 1) throw fail('UNAVAILABLE');
    return;
  }
  if (!exact(value, ['meetup', 'seat', 'status', 'termsRevision', 'logistics'])
    || !exact(meetup, ['title', 'startsAt', 'timeZone', 'revision']) || typeof meetup.title !== 'string' || !meetup.title.trim() || meetup.title.length > 240
    || !attendanceVersion(meetup.startsAt) || meetup.startsAt > 8_640_000_000_000_000 || !Number.isInteger(meetup.revision) || meetup.revision < 1 || meetup.revision > 128
    || typeof meetup.timeZone !== 'string' || !meetup.timeZone || meetup.timeZone.length > 100
    || !attendanceVersion(termsRevision) || !['open', 'unconfigured'].includes(status)
    || (status === 'open' ? termsRevision < 1 || !exact(seat, ['state', 'version']) || !['none', 'stale', ...attendanceStates].includes(seat.state)
      || !attendanceVersion(seat.version) : termsRevision !== 0 || seat !== null)
    || logistics !== null && (seat?.state !== 'confirmed' || !attendanceLogistics(logistics))) throw fail('UNAVAILABLE');
  try { new Intl.DateTimeFormat(undefined, { timeZone: meetup.timeZone }); } catch { throw fail('UNAVAILABLE'); }
}

export function createExternalAttendanceRequest(options) {
  const request = createPublicCardRequest(options, { route: '/api/community/external-attendance', prefix, messages, resolveRetryConflict: true,
    projectResponse(data, response) {
      const reference = response.headers?.get?.('x-guest-seat-reference');
      if (data.status === 'open' && data.seat?.state === 'requested' && /^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/.test(reference)) {
        data.seatReference = reference;
      }
      return data;
    },
    otherDefinitive: ['GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_ATTENDANCE_FULL', 'GROUP_CONTENT_LIMIT', 'GROUP_CONTENT_ERASED', 'GROUP_REGISTRY_CLOSED',
      'GROUP_CONTENT_ATTENDANCE_ACCESS', 'GROUP_CONTENT_UNAVAILABLE', 'COMPETITION_ACCESS', 'COMPETITION_NOT_FOUND', 'IDENTITY_CLOSED', 'POD_DELETED'] });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    return { ...handle,
      read(id) {
        if (!inviteId(id)) throw fail('INPUT');
        return call('open', { inviteId: id }, validate);
      },
      change(id, input) {
        if (!inviteId(id) || !['request', 'withdraw', 'reconfirm'].includes(input?.operation)) throw fail('INPUT');
        return call('change', { inviteId: id, ...captureAttendanceChange(input) }, validate, true);
      },
    };
  } };
}
