import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { externalAttendanceId, externalAttendanceInviteId, externalAttendanceProofId } from './pod-plan-participation.js';
import { attendanceFields as exact, attendanceVersion, captureAttendanceChange, guestSeatReference } from '../../client/pod-attendance-values.mjs';

const base = '/api/community/external-attendance';
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const liveMember = value => value?.kind === 'member' && value.status === 'active';
const retainedSeat = seat => ['confirmed', 'held'].includes(seat?.state);
const pendingSeat = seat => ['requested', 'stale'].includes(seat?.state);
const fail = (suffix, status) => Object.assign(new Error('This meetup invitation is unavailable.'), { code: 'EXTERNAL_ATTENDANCE_' + suffix, status });
const invalid = () => fail('INPUT', 400), missing = () => fail('UNAVAILABLE', 404), conflict = () => fail('CONFLICT', 409);
const supported = new Map(Object.entries({
  EXTERNAL_ATTENDANCE_INPUT: 400, EXTERNAL_ATTENDANCE_UNAVAILABLE: 404, EXTERNAL_ATTENDANCE_CONFLICT: 409,
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_UNAVAILABLE: 503,
  INVALID_JSON: 400, BODY_TOO_LARGE: 413, COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_CONTENT_ATTENDANCE_ACCESS: 403, GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_CONFLICT: 409,
  GROUP_CONTENT_ATTENDANCE_FULL: 409, GROUP_CONTENT_LIMIT: 409, GROUP_CONTENT_ERASED: 409, GROUP_REGISTRY_CLOSED: 409,
}));

export async function readExternalAttendanceInvite(store, id) {
  if (!externalAttendanceInviteId(id)) return null;
  const row = await store.read('external-attendance-invites-v1/' + id + '.json');
  return exact(row, ['accountId', 'hostAccountId', 'podId', 'planId', 'active']) && account(row.accountId)
    && account(row.hostAccountId) && row.hostAccountId !== row.accountId && typeof row.active === 'boolean'
    && typeof row.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(row.podId)
    && typeof row.planId === 'string' && /^plan_[a-f0-9]{64}$/.test(row.planId) ? row : null;
}

class ExternalAttendance {
  constructor({ accountHistory, subjects, competitions, registry, readNearbyInvite, allowFixtureInvites, guests }) {
    this.history = accountHistory; this.guests = guests; this.subjects = subjects; this.accounts = new Set(subjects.values());
    this.competitions = competitions; this.registry = registry;
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.readNearbyInvite = readNearbyInvite; this.allowFixtureInvites = allowFixtureInvites;
  }
  allowsSubject(subject) { return this.subjects.has(subject); }
  allowsAccount(accountId) { return this.accounts.has(accountId); }
  async #invite(id, owner) {
    const row = externalAttendanceInviteId(id) ? await readExternalAttendanceInvite(this.history.store, id)
      : await this.readNearbyInvite?.(id, owner);
    if (row?.accountId !== owner) throw missing();
    return row;
  }
  async #observe(found, invite, owner) {
    const hostIdentity = await this.competitions.identity(invite.hostAccountId);
    const scope = await this.competitions.observeScope('pod', invite.podId), bound = found.attendanceHost;
    const host = scope.members[bound.id];
    if (!liveMember(host) || host.identityId !== hostIdentity || (host.membershipRevision ?? 0) !== bound.epoch
      || !attendanceVersion(scope.version) || await this.history.isAccountAvailable(invite.hostAccountId) !== true
      || await this.history.isAccountAvailable(owner) !== true || await this.competitions.identity(invite.hostAccountId) !== hostIdentity) throw missing();
    const members = new Map(Object.values(scope.members).filter(liveMember).map(member => [member.id, member.membershipRevision ?? 0]));
    if (![...members.values()].every(attendanceVersion)) throw missing();
    return { version: scope.version, hostId: host.id, hostIdentity, viewerId: externalAttendanceId(owner, invite.planId), members, externalEnabled: true };
  }
  async handle(subject, target, input, mutation) {
    const { inviteId: id, ...intent } = input ?? {};
    if (!externalAttendanceProofId(id) || !Object.hasOwn(input, 'inviteId')) throw invalid();
    const fixture = externalAttendanceInviteId(id);
    if (fixture && !this.allowFixtureInvites) throw invalid();
    if (!fixture && !this.readNearbyInvite) throw missing();
    let change;
    try {
      if (mutation) change = captureAttendanceChange(intent);
      if (mutation ? !['request', 'withdraw', 'reconfirm'].includes(change.operation) : !exact(input, ['inviteId'])) throw invalid();
    } catch { throw invalid(); }
    const result = await this.authority.run(subject, target, {}, async owner => {
      if (this.subjects.get(subject) !== owner
        && !(id.startsWith('come_play_') && this.guests?.accepts(subject, owner))) throw missing();
      const invite = await this.#invite(id, owner);
      const found = await this.registry.resolvePublished(invite.podId, invite.planId, undefined, true);
      if (!found?.attendanceHost || found.scope.kind !== 'meetup' || found.scope.ownerId !== invite.hostAccountId
        || found.entry.content.status !== 'scheduled') throw missing();
      let authority = await this.#observe(found, invite, owner), state = await this.registry.readPlanAttendance(found, authority, owner);
      const currentInvite = grant => grant.active && (grant.planRevision === undefined || grant.planRevision === found.entry.revision);
      const before = state.projection.mySeat, storedInvite = state.inviteId;
      const publicSeat = storedInvite?.startsWith('come_play_');
      const recoverable = seat => pendingSeat(seat) || publicSeat && retainedSeat(seat);
      const withdrawing = change?.operation === 'withdraw' && (recoverable(before) || before?.state === 'withdrawn');
      const canRecover = grant => !fixture && storedInvite && (storedInvite === id || currentInvite(grant));
      // A newly published version of this same plan can present updated terms
      // for a held seat. The previous link can only withdraw it.
      const updatedCard = publicSeat && id.startsWith('come_play_') && currentInvite(invite) && retainedSeat(before);
      const recover = !updatedCard && (recoverable(before) || withdrawing) && canRecover(invite)
        && (!currentInvite(invite) || storedInvite !== id);
      if (recover && change) {
        if (change.operation !== 'withdraw') throw missing();
        const observedVersion = before.state === 'withdrawn' ? before.version - 1 : before.version;
        if (change.expectedVersion !== observedVersion) throw conflict();
      }
      const permits = (grant, seat) => recover ? canRecover(grant)
        : currentInvite(grant) || !publicSeat && !id.startsWith('come_play_')
          && change?.operation !== 'request' && (retainedSeat(seat) || fixture && withdrawing);
      if (!permits(invite, before)) throw missing();
      let withdrawOnly = recover;
      const matches = async ({ version, hostId, hostIdentity }, seat) => {
        const grant = await this.#invite(id, owner);
        if (!isDeepStrictEqual({ ...grant, active: invite.active }, invite)) throw missing();
        if (!permits(grant, seat)) throw missing();
        // A declined invitation keeps a confirmed seat, but cannot start a
        // new request. The decline can arrive during the final recheck.
        if (change?.operation === 'withdraw' && !currentInvite(grant)) withdrawOnly = true;
        const current = await this.#observe(found, invite, owner);
        return version === current.version && hostId === current.hostId && hostIdentity === current.hostIdentity;
      };
      if (change) {
        await this.registry.changePlanAttendance(found, { ...authority, inviteId: id }, change, owner, async () => {
          if (!await matches(authority, before)) throw conflict();
        });
        authority = await this.#observe(found, invite, owner);
        state = await this.registry.readPlanAttendance(found, authority, owner);
      }
      const { projection, revision } = state;
      if (revision !== found.entry.revision || projection.status === 'closed' || projection.isHost) throw conflict();
      if (recover && (state.inviteId !== storedInvite || !(change ? projection.mySeat?.state === 'withdrawn' : recoverable(projection.mySeat)))) throw conflict();
      return { release: async () => {
        const seat = change?.operation === 'withdraw' ? before : projection.mySeat;
        if (!await this.registry.confirmPlanAttendance(found, state, () => matches(authority, seat))) throw conflict();
        const { title, startsAt, timeZone } = found.entry.content;
        const data = { meetup: withdrawOnly ? null : { title, startsAt, timeZone, revision }, status: withdrawOnly ? 'withdraw-only' : projection.status,
          termsRevision: projection.termsRevision, seat: projection.mySeat, logistics: withdrawOnly ? null : projection.logistics };
        return !withdrawOnly && data.seat?.state === 'requested' ? { data, seatReference: guestSeatReference(authority.viewerId) } : { data };
      } };
    });
    return { targetAccountId: result.accountId, ...await result.data.release() };
  }
}

export function createExternalAttendance({ appEnv, manifest, accountHistory, competitions, registry, enabled, readNearbyInvite, guests, cohortOnly = false }) {
  const allowFixtureInvites = appEnv === 'test';
  if (!allowFixtureInvites && (appEnv !== 'staging' || cohortOnly !== true || typeof readNearbyInvite !== 'function')
    || !enabled || !exact(manifest, ['accounts']) || !Array.isArray(manifest.accounts)
    || !manifest.accounts.length || manifest.accounts.length > 50 || typeof accountHistory?.store?.read !== 'function') return null;
  const subjects = new Map(), accounts = new Set();
  for (const row of manifest.accounts) {
    if (!exact(row, ['providerSubject', 'accountId']) || typeof row.providerSubject !== 'string' || !row.providerSubject.trim()
      || row.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(row.providerSubject) || !account(row.accountId)
      || subjects.has(row.providerSubject) || accounts.has(row.accountId)) return null;
    subjects.set(row.providerSubject, row.accountId); accounts.add(row.accountId);
  }
  return new ExternalAttendance({ accountHistory, subjects, competitions, registry, readNearbyInvite, allowFixtureInvites, guests });
}

export async function externalAttendanceRoute({ req, url, service, verifySubject, readBody, admit }) {
  const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
  const error = (status, code) => reply(status, { error: { code, message: 'This meetup invitation is unavailable.' } });
  if (!service) return error(404, 'EXTERNAL_ATTENDANCE_DISABLED');
  const capability = req.method === 'GET' && url.pathname === base + '/capability';
  const open = req.method === 'POST' && url.pathname === base + '/open';
  const change = req.method === 'POST' && url.pathname === base + '/change';
  if (req.url !== url.pathname || !capability && !open && !change) return error(404, 'EXTERNAL_ATTENDANCE_DISABLED');
  if (req.headers['x-event-token'] !== undefined || req.headers['x-event-viewer-token'] !== undefined) return error(403, 'EXTERNAL_ATTENDANCE_FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'EXTERNAL_ATTENDANCE_INPUT');
  if (!capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers['content-type'] ?? '')) return error(415, 'EXTERNAL_ATTENDANCE_INPUT');
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const guest = !service.allowsSubject(subject);
    if (guest && !service.guests) return error(403, 'EXTERNAL_ATTENDANCE_FORBIDDEN');
    if (!admit({ subject, operation: change ? 'changeAttendance' : 'open' })) return error(429, 'EXTERNAL_ATTENDANCE_RATE_LIMIT');
    if (guest && capability && !await service.guests.verify(subject, req.headers['x-account-target'])) return error(403, 'EXTERNAL_ATTENDANCE_FORBIDDEN');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const { seatReference, ...payload } = await service.handle(subject, req.headers['x-account-target'], await readBody(1024), change);
    const response = reply(200, payload);
    // Older installed clients require an exact JSON shape.
    if (seatReference) response.headers['x-guest-seat-reference'] = seatReference;
    return response;
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const status = supported.get(cause?.code);
    return status ? error(status, cause.code) : error(503, 'EXTERNAL_ATTENDANCE_STORAGE');
  }
}
