import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const error = (code, status, message) => Object.assign(new Error(message), { code, status });
const unavailable = () => error('ACCOUNT_DELETION_UNAVAILABLE', 503, 'Account deletion could not be confirmed. Try again.');
const invalid = () => error('ACCOUNT_DELETION_INPUT', 400, 'Reopen account deletion before continuing.');
const conflict = () => error('ACCOUNT_DELETION_CONFLICT', 409, 'This deletion request belongs to a different profile.');
const changed = () => error('ACCOUNT_DELETION_TARGET_CHANGED', 409, 'Your profile changed. Reopen account deletion.');
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const target = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const keys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
function input(value) {
  if (!plain(value) || !keys(value, ['deletionId', 'targetAccountId']) || !uuid(value.deletionId) || !target(value.targetAccountId)) throw invalid();
  return { deletionId: value.deletionId, targetAccountId: value.targetAccountId };
}
function journalPath(subject) {
  if (typeof subject !== 'string' || !subject) throw invalid();
  return `account-history/deletions/${createHash('sha256').update(subject).digest('hex')}.json`;
}
const cleanupNames = ['authorContent', 'trackerAccount', 'communityInbox'];
const cleanupReceipt = (name, { deletionId, targetAccountId }) => ({ participant: name, deletionId, targetAccountId, erased: true });

// The only persisted participant data is the exact positive receipt for this operation.
function confirmCleanup(value, expected) {
  if (!plain(value) || Reflect.ownKeys(value).length !== Object.keys(expected).length) throw unavailable();
  for (const [key, wanted] of Object.entries(expected)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || descriptor.value !== wanted) throw unavailable();
  }
}

function validateParticipants(row, version) {
  const field = Object.getOwnPropertyDescriptor(row, 'participants');
  if (!field) return;
  if (!field.enumerable || !plain(field.value)) throw unavailable();
  const entries = field.value;
  for (const name of Reflect.ownKeys(entries)) {
    if (!(version === 2 ? cleanupNames.slice(0, 2) : cleanupNames).includes(name) || row.step < 1) throw unavailable();
    const descriptor = Object.getOwnPropertyDescriptor(entries, name);
    if (!descriptor.enumerable) throw unavailable();
    confirmCleanup(descriptor.value, cleanupReceipt(name, row));
  }
  if (Object.hasOwn(entries, 'trackerAccount') && !Object.hasOwn(entries, 'authorContent')) throw unavailable();
  if (Object.hasOwn(entries, 'communityInbox') && (!Object.hasOwn(entries, 'authorContent') || !Object.hasOwn(entries, 'trackerAccount'))) throw unavailable();
}

function journal(value, allowParticipants) {
  if (value === null) return { schemaVersion: 1, operations: {} };
  if (!plain(value) || !keys(value, ['schemaVersion', 'operations']) || !plain(value.operations)
    || !(value.schemaVersion === 1 || allowParticipants && [2, 3].includes(value.schemaVersion))) throw unavailable();
  const fields = ['deletionId', 'targetAccountId', 'step', 'createdAt', 'completedAt'];
  if (value.schemaVersion >= 2) fields.push('participants');
  for (const [id, row] of Object.entries(value.operations)) {
    if (!uuid(id) || !plain(row) || !keys(row, fields)
      || row.deletionId !== id || !target(row.targetAccountId) || !Number.isInteger(row.step) || row.step < 0 || row.step > 5
      || !timestamp(row.createdAt) || (row.step === 5 ? !timestamp(row.completedAt) || row.completedAt < row.createdAt : Object.hasOwn(row, 'completedAt'))) throw unavailable();
    if (value.schemaVersion >= 2) validateParticipants(row, value.schemaVersion);
  }
  return value;
}

// Every previously observed binding, attained phase and acknowledged participant must survive a retry.
function requireProgress(previous, current) {
  if (current.schemaVersion < previous.schemaVersion) throw unavailable();
  for (const [id, old] of Object.entries(previous.operations)) {
    const next = current.operations[id];
    if (!next || next.targetAccountId !== old.targetAccountId || !Object.is(next.createdAt, old.createdAt)
      || next.step < old.step || (old.step === 5 && !Object.is(next.completedAt, old.completedAt))) throw unavailable();
    for (const name of Object.keys(old.participants ?? {})) {
      if (!Object.hasOwn(next.participants ?? {}, name)) throw unavailable();
    }
  }
}
function bound(container, intent) {
  const row = container.operations[intent.deletionId];
  if (row && row.targetAccountId !== intent.targetAccountId) throw conflict();
  return row;
}
const missingCleanup = row => cleanupNames.find(name => !Object.hasOwn(row.participants ?? {}, name));
function receipt(row, requireCleanup) {
  const step = row.step === 5 && requireCleanup && missingCleanup(row) ? 4 : row.step;
  return { deletionId: row.deletionId, targetAccountId: row.targetAccountId, step, status: step === 5 ? 'complete' : 'pending' };
}
const confirmed = (value, expected) => { if (!isDeepStrictEqual(value, expected)) throw unavailable(); };
const storage = async operation => { try { return await operation(); } catch { throw unavailable(); } };

// Internal only: the future HTTP caller must supply a VERIFIED provider subject.
// Fixed-target admission is not a cross-record lock or a fence for legacy writers.
export class AccountDeletion {
  #requireCleanup;
  #participants;
  #retainedFollowCleanup;
  #retainedFollowPending;
  #retainedReports;
  #pushDevices;

  constructor({ accountHistory, competitionEraser, now = Date.now, requireCleanupParticipants = false, cleanupParticipants,
    retainedFollowCleanup, retainedFollowPending, retainedReports = [], pushDevices } = {}) {
    if (!accountHistory?.store?.read || !accountHistory.store.update || typeof now !== 'function'
      || ['existingAccount', 'isAccountAvailable', 'closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget'].some(name => typeof accountHistory?.[name] !== 'function')) throw new TypeError('Deletion requires fixed-target history and conditional storage.');
    this.#requireCleanup = requireCleanupParticipants === true;
    this.#participants = cleanupParticipants;
    if (retainedFollowCleanup !== undefined && typeof retainedFollowCleanup !== 'function') throw new TypeError('Retained Follow cleanup must be a fixed-target callback.');
    this.#retainedFollowCleanup = retainedFollowCleanup;
    if (retainedFollowPending !== undefined && typeof retainedFollowPending !== 'function') throw new TypeError('Retained Follow observation must be a fixed-target callback.');
    this.#retainedFollowPending = retainedFollowPending;
    this.#retainedReports = retainedReports;
    this.#pushDevices = pushDevices;
    this.history = accountHistory; this.store = accountHistory.store; this.eraser = competitionEraser; this.now = now;
  }

  async context(providerSubject) {
    const path = journalPath(providerSubject);
    const [accountId, value] = await storage(() => Promise.all([this.history.existingAccount(providerSubject), this.store.read(path)]));
    const records = journal(value, this.#requireCleanup);
    if (accountId !== null && !target(accountId)) throw unavailable();
    const pendingByTarget = new Map();
    const observed = [];
    for (const row of Object.values(records.operations)) observed.push(await this.#observedReceipt(row, pendingByTarget));
    return { targetAccountId: accountId, available: accountId !== null && await storage(() => this.history.isAccountAvailable(accountId)),
      pendingDeletions: observed.filter(item => item.status === 'pending') };
  }

  async inspect(providerSubject, value) {
    const intent = input(value), records = await this.#read(journalPath(providerSubject));
    const row = bound(records, intent);
    return row ? this.#observedReceipt(row) : null;
  }

  async #observedReceipt(row, pendingByTarget = new Map()) {
    const current = receipt(row, this.#requireCleanup);
    if (current.status !== 'complete'
      || !this.#retainedFollowPending && !this.history.hasRetainedIntroductionReports && !this.history.hasRetainedNearbyPlayerReports && !this.#retainedReports.length && !this.#pushDevices) return current;
    if (!pendingByTarget.has(row.targetAccountId)) {
      const fixed = Object.freeze({ deletionId: row.deletionId, targetAccountId: row.targetAccountId });
      pendingByTarget.set(row.targetAccountId, storage(async () => {
        const retained = await Promise.all([this.#retainedFollowPending ? this.#retainedFollowPending(fixed) : false,
          this.history.hasRetainedIntroductionReports ? this.history.hasRetainedIntroductionReports(fixed.targetAccountId) : false,
          this.history.hasRetainedNearbyPlayerReports ? this.history.hasRetainedNearbyPlayerReports(fixed.targetAccountId) : false,
          ...this.#retainedReports.map(reports => reports.pending(fixed.targetAccountId)),
          this.#pushDevices ? this.#pushDevices.pending(fixed.targetAccountId) : false]);
        if (!retained.every(value => typeof value === 'boolean')) throw unavailable();
        return retained.some(Boolean);
      }));
    }
    return await pendingByTarget.get(row.targetAccountId) ? { ...current, step: 4, status: 'pending' } : current;
  }

  async #read(path) {
    return journal(await storage(() => this.store.read(path)), this.#requireCleanup);
  }

  async #update(path, intent, observed, change) {
    // Storage may rerun this pure computation after a native ETag conflict.
    // Remember the last computed receipt to verify the actual acknowledgement.
    let expected;
    let result;
    try {
      result = await this.store.update(path, current => {
        expected = undefined;
        const records = journal(current, this.#requireCleanup), row = bound(records, intent);
        if (this.#requireCleanup) {
          requireProgress(observed, records);
          observed = records;
        }
        const next = change(row), schemaVersion = this.#requireCleanup ? 3 : 1;
        const value = next === row && records.schemaVersion === schemaVersion ? current
          : { schemaVersion, operations: { ...records.operations, [intent.deletionId]: next } };
        expected = structuredClone(value);
        return value;
      });
    } catch (error) {
      if (error?.code === 'ACCOUNT_DELETION_CONFLICT') throw error;
      throw unavailable();
    }
    if (expected === undefined) throw unavailable();
    const acknowledged = journal(result, this.#requireCleanup);
    confirmed(result, expected);
    return acknowledged;
  }

  // Capture configuration outside the retryable callback. A competing writer may already have
  // completed this exact intent, so evaluate readiness against the row the CAS actually observes.
  async #bindOrPromote(path, intent, records, initial) {
    const hasCleanup = !this.#requireCleanup || cleanupNames.every(name => typeof this.#participants?.[name] === 'function');
    const hasCompetition = !this.#requireCleanup || typeof this.eraser?.eraseAccount === 'function';
    return this.#update(path, intent, records, existing => {
      const next = existing ?? initial;
      if ((!hasCleanup || (next.step < 2 && !hasCompetition)) && receipt(next, true).status === 'pending') throw unavailable();
      return next;
    });
  }

  async delete(providerSubject, value) {
    const intent = input(value), path = journalPath(providerSubject);
    let records = await this.#read(path), row = bound(records, intent);
    if (!row) {
      const accountId = await storage(() => this.history.existingAccount(providerSubject));
      if (accountId !== intent.targetAccountId || !await storage(() => this.history.isAccountAvailable(accountId))) {
        // An identical call may have bound/finished A during these observations.
        // Failed authority permits only replay of that exact durable binding.
        const latest = await this.#read(path);
        if (this.#requireCleanup) requireProgress(records, latest);
        records = latest;
        row = bound(records, intent);
        if (!row) throw changed();
      } else {
        // This owned-target observation may precede a mapping change. The durable
        // intent still binds A only; it never recaptures a later replacement B.
        const createdAt = this.now(); if (!timestamp(createdAt)) throw unavailable();
        records = await this.#bindOrPromote(path, intent, records, { ...intent, step: 0, createdAt });
        row = bound(records, intent);
      }
    }
    // Promote before callbacks, including completed legacy rows. Older writers
    // reject a conflicting retry against v3; already-running old effects/ACKs
    // still require a separate backend-drain gate before inbox activation.
    if (this.#requireCleanup && records.schemaVersion < 3) {
      records = await this.#bindOrPromote(path, intent, records);
      row = bound(records, intent);
    }
    // An older compatible journal can already acknowledge author cleanup or be
    // complete. Drain only this retained type for its frozen A, never a new B.
    if (row.step >= 1 && this.#retainedFollowCleanup) {
      const fixed = Object.freeze({ deletionId: row.deletionId, targetAccountId: row.targetAccountId });
      confirmCleanup(await storage(() => this.#retainedFollowCleanup(fixed)), cleanupReceipt('privateFollows', fixed));
    }
    if (row.step >= 1 && this.history.hasRetainedIntroductionReports
      && await storage(() => this.history.hasRetainedIntroductionReports(row.targetAccountId))) {
      await storage(() => this.history.eraseRetainedIntroductionReports(row.targetAccountId));
    }
    if (row.step >= 1 && this.history.hasRetainedNearbyPlayerReports
      && await storage(() => this.history.hasRetainedNearbyPlayerReports(row.targetAccountId))) {
      await storage(() => this.history.eraseRetainedNearbyPlayerReports(row.targetAccountId));
    }
    if (row.step >= 1) for (const reports of this.#retainedReports) {
      if (await storage(() => reports.pending(row.targetAccountId))) await storage(() => reports.erase(row.targetAccountId));
    }
    if (row.step >= 1 && this.#pushDevices) await storage(() => this.#pushDevices.erase(row.targetAccountId));
    const currentReceipt = receipt(row, this.#requireCleanup);
    if (currentReceipt.status === 'complete') return currentReceipt;
    if (this.#requireCleanup && cleanupNames.some(name => typeof this.#participants?.[name] !== 'function')) throw unavailable();
    if ((!this.#requireCleanup || row.step < 2) && typeof this.eraser?.eraseAccount !== 'function') throw unavailable();
    try {
      while (true) {
        const name = this.#requireCleanup && row.step >= 1 && missingCleanup(row);
        if (name) {
          const fixed = Object.freeze({ deletionId: row.deletionId, targetAccountId: row.targetAccountId });
          const expected = cleanupReceipt(name, fixed);
          confirmCleanup(await this.#participants[name](fixed), expected);
          records = await this.#update(path, intent, records, existing => Object.hasOwn(existing.participants ?? {}, name) ? existing
            : { ...existing, participants: { ...existing.participants, [name]: expected } });
          row = bound(records, intent);
          continue;
        }
        if (row.step === 5) break;
        const step = row.step + 1;
        if (step === 1) confirmed(await this.history.closeDeletionTarget(intent.targetAccountId), { targetAccountId: intent.targetAccountId, closed: true });
        if (step === 2) confirmed(await this.eraser.eraseAccount(intent.targetAccountId), { erased: true });
        if (step === 3) confirmed(await this.history.purgeDeletionTarget(intent.targetAccountId), { targetAccountId: intent.targetAccountId, purged: true });
        if (step === 4) confirmed(await this.history.detachDeletionTarget(providerSubject, intent.targetAccountId), { targetAccountId: intent.targetAccountId, detached: true });
        const completedAt = step === 5 ? Math.max(row.createdAt, this.now()) : undefined;
        if (step === 5 && !timestamp(completedAt)) throw unavailable();
        records = await this.#update(path, intent, records, existing => {
          if (!existing || existing.createdAt !== row.createdAt || existing.step < row.step) throw unavailable();
          if (existing.step >= step) return existing;
          return { ...existing, step, ...(step === 5 ? { completedAt } : {}) };
        });
        row = bound(records, intent);
      }
    } catch { throw unavailable(); }
    return receipt(row, this.#requireCleanup);
  }
}
