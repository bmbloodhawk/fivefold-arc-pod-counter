const validTarget = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const accountError = (message, status, code) => Object.assign(new Error(message), { status, code });
const invalid = () => accountError('Reopen this feature before continuing.', 400, 'ACCOUNT_INPUT');
const required = () => accountError('Reopen this feature before continuing.', 409, 'ACCOUNT_TARGET_REQUIRED');
const changed = () => accountError('Your profile changed. Reopen this feature.', 409, 'ACCOUNT_TARGET_CHANGED');
const unavailable = () => accountError('Account access is unavailable. Try again later.', 503, 'ACCOUNT_UNAVAILABLE');
const read = async operation => { try { return await operation(); } catch { throw unavailable(); } };

// The caller verifies provider identity. Source permissions and storage commit
// fences remain separate; these observations neither create nor lock an account.
export class ExistingAccountAuthority {
  constructor({ accountHistory } = {}) {
    if (typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function') throw unavailable();
    this.history = accountHistory;
  }

  async #observe(providerSubject, target) {
    const accountId = await read(() => this.history.existingAccount(providerSubject));
    if (!validTarget(accountId) || target !== undefined && accountId !== target) throw changed();
    if (await read(() => this.history.isAccountAvailable(accountId)) !== true) throw changed();
    // Availability can await a whole progression record, so reread its provider
    // mapping afterwards, including the final observation after action failure.
    if (await read(() => this.history.existingAccount(providerSubject)) !== accountId) throw changed();
    return accountId;
  }

  // Repeat one observation of a previously captured target after a slow read.
  async confirm(providerSubject, target) {
    if (typeof providerSubject !== 'string' || !providerSubject || !validTarget(target)) throw invalid();
    return this.#observe(providerSubject, target);
  }

  async run(providerSubject, target, options = {}, operation) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw invalid();
    const { capture = false } = options;
    if (typeof providerSubject !== 'string' || !providerSubject || typeof capture !== 'boolean'
      || target !== undefined && !validTarget(target) || typeof operation !== 'function') throw invalid();
    if (target === undefined && !capture) throw required();
    const accountId = await this.#observe(providerSubject, target);
    let data, failure, failed = false;
    try { data = await operation(accountId); } catch (error) { failure = error; failed = true; }
    await this.#observe(providerSubject, accountId);
    if (failed) throw failure;
    return { accountId, data };
  }
}
