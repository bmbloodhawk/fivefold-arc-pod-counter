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
function journal(value) {
  if (value === null) return { schemaVersion: 1, operations: {} };
  if (!plain(value) || !keys(value, ['schemaVersion', 'operations']) || value.schemaVersion !== 1 || !plain(value.operations)) throw unavailable();
  for (const [id, row] of Object.entries(value.operations)) {
    if (!uuid(id) || !plain(row) || !keys(row, ['deletionId', 'targetAccountId', 'step', 'createdAt', 'completedAt'])
      || row.deletionId !== id || !target(row.targetAccountId) || !Number.isInteger(row.step) || row.step < 0 || row.step > 5
      || !timestamp(row.createdAt) || (row.step === 5 ? !timestamp(row.completedAt) || row.completedAt < row.createdAt : Object.hasOwn(row, 'completedAt'))) throw unavailable();
  }
  return value;
}
function bound(container, intent) {
  const row = container.operations[intent.deletionId];
  if (row && row.targetAccountId !== intent.targetAccountId) throw conflict();
  return row;
}
const receipt = row => ({ deletionId: row.deletionId, targetAccountId: row.targetAccountId,
  step: row.step, status: row.step === 5 ? 'complete' : 'pending' });
const confirmed = (value, expected) => { if (!isDeepStrictEqual(value, expected)) throw unavailable(); };
const storage = async operation => { try { return await operation(); } catch { throw unavailable(); } };

// Internal only: the future HTTP caller must supply a VERIFIED provider subject.
// Fixed-target admission is not a cross-record lock or a fence for legacy writers.
export class AccountDeletion {
  constructor({ accountHistory, competitionEraser, now = Date.now } = {}) {
    if (!accountHistory?.store?.read || !accountHistory.store.update || typeof now !== 'function'
      || ['existingAccount', 'isAccountAvailable', 'closeDeletionTarget', 'purgeDeletionTarget', 'detachDeletionTarget'].some(name => typeof accountHistory?.[name] !== 'function')) throw new TypeError('Deletion requires fixed-target history and conditional storage.');
    this.history = accountHistory; this.store = accountHistory.store; this.eraser = competitionEraser; this.now = now;
  }

  async context(providerSubject) {
    const path = journalPath(providerSubject);
    const [accountId, value] = await storage(() => Promise.all([this.history.existingAccount(providerSubject), this.store.read(path)]));
    const records = journal(value);
    if (accountId !== null && !target(accountId)) throw unavailable();
    return { targetAccountId: accountId, available: accountId !== null && await storage(() => this.history.isAccountAvailable(accountId)),
      pendingDeletions: Object.values(records.operations).filter(row => row.step < 5).map(receipt) };
  }

  async inspect(providerSubject, value) {
    const intent = input(value), records = journal(await storage(() => this.store.read(journalPath(providerSubject))));
    const row = bound(records, intent);
    return row ? receipt(row) : null;
  }

  async #update(path, intent, change) {
    // Storage may rerun this pure computation after a native ETag conflict.
    // Remember the last computed receipt to verify the actual acknowledgement.
    let expected;
    let result;
    try {
      result = await this.store.update(path, current => {
        const records = journal(current), row = bound(records, intent), next = change(row);
        const value = next === row ? current : { schemaVersion: 1, operations: { ...records.operations, [intent.deletionId]: next } };
        expected = structuredClone(value);
        return value;
      });
    } catch (error) {
      if (error?.code === 'ACCOUNT_DELETION_CONFLICT') throw error;
      throw unavailable();
    }
    if (expected === undefined) throw unavailable();
    confirmed(journal(result), journal(expected));
    return bound(journal(result), intent);
  }

  async delete(providerSubject, value) {
    const intent = input(value), path = journalPath(providerSubject);
    let row = bound(journal(await storage(() => this.store.read(path))), intent);
    if (!row) {
      const accountId = await storage(() => this.history.existingAccount(providerSubject));
      if (accountId !== intent.targetAccountId || !await storage(() => this.history.isAccountAvailable(accountId))) {
        // An identical call may have bound/finished A during these observations.
        // Failed authority permits only replay of that exact durable binding.
        row = bound(journal(await storage(() => this.store.read(path))), intent);
        if (!row) throw changed();
      } else {
        // This owned-target observation may precede a mapping change. The durable
        // intent still binds A only; it never recaptures a later replacement B.
        const createdAt = this.now(); if (!timestamp(createdAt)) throw unavailable();
        row = await this.#update(path, intent, existing => existing || { ...intent, step: 0, createdAt });
      }
    }
    if (row.step === 5) return receipt(row);
    if (typeof this.eraser?.eraseAccount !== 'function') throw unavailable();
    try {
      while (row.step < 5) {
        const step = row.step + 1;
        if (step === 1) confirmed(await this.history.closeDeletionTarget(intent.targetAccountId), { targetAccountId: intent.targetAccountId, closed: true });
        if (step === 2) confirmed(await this.eraser.eraseAccount(intent.targetAccountId), { erased: true });
        if (step === 3) confirmed(await this.history.purgeDeletionTarget(intent.targetAccountId), { targetAccountId: intent.targetAccountId, purged: true });
        if (step === 4) confirmed(await this.history.detachDeletionTarget(providerSubject, intent.targetAccountId), { targetAccountId: intent.targetAccountId, detached: true });
        const completedAt = step === 5 ? Math.max(row.createdAt, this.now()) : undefined;
        if (step === 5 && !timestamp(completedAt)) throw unavailable();
        row = await this.#update(path, intent, existing => {
          if (!existing || existing.createdAt !== row.createdAt || existing.step < row.step) throw unavailable();
          if (existing.step >= step) return existing;
          return { ...existing, step, ...(step === 5 ? { completedAt } : {}) };
        });
      }
    } catch { throw unavailable(); }
    return receipt(row);
  }
}
