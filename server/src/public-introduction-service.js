import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { isDeepStrictEqual } from 'node:util';
import { AccountHistory } from './account-history.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { PublicIntroductions, introductionId, introductionAccount, introductionShape as shape, introductionFailure as fail } from './public-introductions.js';

function manifestOf(value) {
  if (!shape(value, ['accounts']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50) return null;
  const subjects = new Map(), accounts = new Set();
  for (const pair of value.accounts) {
    if (!shape(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !introductionAccount(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  return { subjects, accounts };
}
class PublicIntroductionService {
  constructor(history, manifest) { this.history = history; this.blocks = new MeetupInvitationBlocks(history.store); this.manifest = manifest; this.authority = new ExistingAccountAuthority({ accountHistory: history }); this.points = new PublicIntroductions({ store: history.store }); }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsPair(subject, account) { return this.manifest.subjects.get(subject) === account; }
  async #run(subject, target, action) {
    if (!this.allowsSubject(subject)) throw fail('INTRODUCTION_FORBIDDEN', 403);
    const checks = [], result = await this.authority.run(subject, target, {}, account => {
      if (account !== this.manifest.subjects.get(subject)) throw fail('ACCOUNT_TARGET_CHANGED', 409);
      return action(account, checks);
    });
    for (const check of checks) await check(); return result;
  }
  get(subject, target) { return this.#run(subject, target, async (account, checks) => {
    const profile = await this.points.own(account);
    checks.push(async () => { if (await this.history.isAccountAvailable(account) !== true || !isDeepStrictEqual(await this.points.own(account), profile)) throw fail('INTRODUCTION_UNAVAILABLE', 404); });
    return { profile };
  }); }
  save(subject, target, input) { const fixed = structuredClone(input); return this.#run(subject, target, async (account, checks) => {
    const profile = await this.points.save(account, fixed);
    checks.push(async () => { if (!isDeepStrictEqual(await this.points.own(account), profile)) throw fail('INTRODUCTION_CONFLICT', 409); });
    return { profile };
  }); }
  open(subject, target, input) {
    if (!shape(input, ['introductionId']) || !introductionId(input.introductionId)) throw fail('INTRODUCTION_INPUT', 400);
    const id = input.introductionId;
    return this.#run(subject, target, async (viewer, checks) => {
      const point = await this.points.read(id);
      const confirm = async () => {
        if (!point || point.state !== 'active' || !point.published || !this.manifest.accounts.has(point.ownerId)
          || await this.history.isAccountAvailable(viewer) !== true || await this.history.isAccountAvailable(point.ownerId) !== true
          || await this.blocks.between(viewer, point.ownerId) || !isDeepStrictEqual(await this.points.read(id), point)) throw fail('INTRODUCTION_UNAVAILABLE', 404);
      };
      await confirm(); checks.push(confirm);
      const { displayName, introduction, locationLabel } = point;
      return { introduction: { introductionId: id, publicationRevision: point.revision, displayName, introduction, locationLabel } };
    });
  }
}
export function createPublicIntroductionService({ appEnv, cohortOnly = false, manifest, accountHistory } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest) return null;
  const captured = manifestOf(manifest); if (!captured) return null;
  if (!(accountHistory instanceof AccountHistory) || typeof accountHistory.store?.read !== 'function' || typeof accountHistory.store?.update !== 'function') return null;
  return new PublicIntroductionService(accountHistory, captured);
}
