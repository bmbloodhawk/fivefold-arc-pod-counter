import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { TrackerSetupStore, trackerSetupPath } from './tracker-setup-store.js';

const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const invalid = () => error('INVALID_TRACKER_ERASURE_INTENT', 'A valid captured setup erasure intent is required.', 400);

// The caller supplies a server-verified provider subject, never a raw browser identity claim.
// This service never creates accounts and exposes no terminal lifecycle operation.
export class TrackerOwnedService {
  #authority; #setups;
  constructor({ accountHistory, setups }) {
    if (!(setups instanceof TrackerSetupStore)) throw new TypeError('Owned setups require the internal setup store.');
    this.#authority = new ExistingAccountAuthority({ accountHistory });
    this.#setups = setups;
  }

  async #owned(subject, target, operation) {
    // Explicit target only: no capture-on-mutation or fallback to ensureAccount.
    const result = await this.#authority.run(subject, target, {}, operation);
    // Authority observation awaits storage too. Do not publish an earlier body erased during that I/O.
    const latest = await this.#setups.read(result.accountId);
    if (!isDeepStrictEqual(latest, result.data)) {
      throw error('TRACKER_SETUP_CHANGED', 'Saved setup data changed. Reopen this feature.');
    }
    const { schemaVersion, revision, closed, erased, freeDeckId, profiles } = latest;
    // No await after the final source observation. This is not a cross-root identity/storage transaction.
    return { accountId: result.accountId, data: { schemaVersion, revision, closed, erased, freeDeckId, profiles } };
  }

  async read(subject, target) {
    return this.#owned(subject, target, accountId => this.#setups.read(accountId));
  }
  async export(subject, target) {
    return this.#owned(subject, target, accountId => this.#setups.read(accountId));
  }
  async remove(subject, target, sourceDeckId, revision) {
    // A later authority failure does not undo or prove absence of the original removal.
    return this.#owned(subject, target, accountId => this.#setups.remove(accountId, sourceDeckId, revision));
  }
}

function capturedIntent(value, terminal = false) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value;
  if (!['account', 'deck'].includes(kind)) throw invalid();
  const keys = ['intentId', 'kind', 'accountId', ...(kind === 'deck' ? ['deckId'] : []), ...(terminal ? ['terminal'] : [])];
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)
    || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))) throw invalid();
  if (typeof value.intentId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value.intentId)
    || terminal && value.terminal !== true) throw invalid();
  trackerSetupPath(value.accountId);
  if (kind === 'deck' && (typeof value.deckId !== 'string' || !/^deck_[A-Za-z0-9-]{1,80}$/.test(value.deckId))) throw invalid();
  return { intentId: value.intentId, kind, accountId: value.accountId, ...(kind === 'deck' ? { deckId: value.deckId } : {}) };
}

// Internal lifecycle boundary, NEVER a browser-owned API. The trusted resolver must read an
// authorized, immutable intent-to-target binding. This module does not create that durable intent,
// verify provider identity, schedule recovery, or fix canonical subject-only account deletion.
export class TrackerSetupLifecycle {
  #setups; #resolveIntent;
  constructor({ setups, resolveIntent }) {
    if (!(setups instanceof TrackerSetupStore) || typeof resolveIntent !== 'function') throw invalid();
    this.#setups = setups; this.#resolveIntent = resolveIntent;
  }

  async erase(request) {
    const captured = capturedIntent(request); // Detach before awaited intent I/O.
    const resolved = await this.#resolveIntent(captured.intentId);
    if (resolved == null) throw error('TRACKER_ERASURE_INTENT_REQUIRED', 'The captured erasure intent is unavailable.');
    const confirmed = capturedIntent(resolved, true);
    if (JSON.stringify(confirmed) !== JSON.stringify(captured)) {
      throw error('TRACKER_ERASURE_INTENT_CHANGED', 'The captured erasure scope changed; no cleanup was started.');
    }
    // Do not resolve a provider's current mapping: cleanup continues on the SAME old target.
    const state = captured.kind === 'account'
      ? await this.#setups.eraseAccount(captured.accountId)
      : await this.#setups.eraseDeck(captured.accountId, captured.deckId);
    // Unknown acknowledgements propagate; only an acknowledged terminal result gets a receipt.
    return { ...captured, revision: state.revision, erased: true };
  }
}