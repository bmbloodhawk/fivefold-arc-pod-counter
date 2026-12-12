import { isDeepStrictEqual } from 'node:util';
import { AccountHistory } from './account-history.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks, blockVersionFields } from './meetup-invitation-blocks.js';
import {
  PlayingNow, capturePlayingNowChange, ownedPlayingNow, playingNowAccount, playingNowActive,
  playingNowError, playingNowId, playingNowIdFor, playingNowRevision, playingNowShape as shape,
} from './playing-now.js';

const unavailable = () => playingNowError('PLAYING_NOW_UNAVAILABLE', 404);
const changed = () => playingNowError('ACCOUNT_TARGET_CHANGED', 409);
function captureManifest(value) {
  if (!shape(value, ['accounts']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50) return null;
  const subjects = new Map(), accounts = new Set();
  for (const pair of value.accounts) {
    if (!shape(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !playingNowAccount(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId);
    accounts.add(pair.accountId);
  }
  return { subjects, accounts };
}

class PlayingNowService {
  constructor(history, manifest, now) {
    this.history = history;
    this.manifest = manifest;
    this.now = now;
    this.points = new PlayingNow(history.store);
    this.blocks = new MeetupInvitationBlocks(history.store);
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  #run(subject, target, action) {
    if (!this.allowsSubject(subject)) throw playingNowError('PLAYING_NOW_FORBIDDEN', 403);
    return this.authority.run(subject, target, {}, account => {
      if (account !== this.manifest.subjects.get(subject)) throw changed();
      return action(account);
    });
  }
  async #owned({ accountId, data: point }) {
    const id = playingNowIdFor(accountId);
    if (await this.history.isAccountAvailable(accountId) !== true) throw changed();
    if (!isDeepStrictEqual(await this.points.read(id), point)) throw playingNowError('PLAYING_NOW_CONFLICT', 409);
    const observedAt = this.now(), declaration = ownedPlayingNow(id, point, observedAt);
    return { accountId, data: { declaration }, observedAt };
  }
  async state(subject, target) {
    return this.#owned(await this.#run(subject, target, owner => this.points.read(playingNowIdFor(owner))));
  }
  async change(subject, target, operation, input) {
    const fixed = capturePlayingNowChange(input);
    return this.#owned(await this.#run(subject, target, owner => this.points.change(owner, operation, fixed, this.now())));
  }
  async #eligible(viewer, owner) {
    if (!this.manifest.accounts.has(owner) || await this.history.isAccountAvailable(viewer) !== true) throw unavailable();
    if (viewer === owner) return;
    if (await this.history.isAccountAvailable(owner) !== true
      || await this.blocks.blocks(viewer, owner) || await this.blocks.blocks(owner, viewer)) throw unavailable();
  }
  block(subject, target, input) {
    if (!shape(input, ['id', 'revision', ...blockVersionFields(input)]) || !playingNowId(input.id) || !playingNowRevision(input.revision) || input.revision < 1) {
      throw playingNowError('PLAYING_NOW_INPUT', 400);
    }
    const { id, revision } = input;
    const blockVersion = input.blockVersion ?? 0;
    return this.#run(subject, target, async viewer => {
      const point = await this.points.read(id);
      if (point?.state !== 'active' || point.ownerId === viewer || !this.manifest.accounts.has(point.ownerId)) throw unavailable();
      if (!await this.blocks.blocks(viewer, point.ownerId)) {
        if (point.revision !== revision || !playingNowActive(point, this.now())) throw unavailable();
        await this.#eligible(viewer, point.ownerId);
        if (!isDeepStrictEqual(await this.points.read(id), point) || !playingNowActive(point, this.now())) throw unavailable();
        await this.blocks.block(viewer, point.ownerId, 'Playing Now ' + id.slice(-8), blockVersion);
      }
      return { id, blocked: true };
    });
  }
  async open(subject, target, input) {
    if (!shape(input, ['id', 'revision']) || !playingNowId(input.id) || !playingNowRevision(input.revision) || input.revision < 1) {
      throw playingNowError('PLAYING_NOW_INPUT', 400);
    }
    const { id, revision } = input;
    const { accountId, data: { point, version } } = await this.#run(subject, target, async viewer => ({
      version: await this.blocks.publicVersion(viewer), point: await this.points.read(id),
    }));
    if (point?.revision !== revision || !playingNowActive(point, this.now())) throw unavailable();
    await this.#eligible(accountId, point.ownerId);
    if (!isDeepStrictEqual(await this.points.read(id), point)) throw unavailable();
    await this.#eligible(accountId, point.ownerId);
    if (!isDeepStrictEqual(await this.points.read(id), point) || !playingNowActive(point, this.now())) throw unavailable();
    // The point read can outlast account closure or a block. Recheck
    // eligibility, then visibility on the point and expiry after that wait.
    await this.#eligible(accountId, point.ownerId);
    if (!isDeepStrictEqual(await this.points.read(id), point)) throw unavailable();
    const observedAt = this.now();
    if (!playingNowActive(point, observedAt)) throw unavailable();
    return { accountId, data: { ...version, declaration: { id, revision, expiresAt: point.expiresAt }, ...(accountId === point.ownerId ? { canBlock: false } : {}) }, observedAt };
  }
}

export function createPlayingNowService({ appEnv, cohortOnly = false, manifest, accountHistory, now = Date.now } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest) return null;
  const captured = captureManifest(manifest);
  if (!captured || !(accountHistory instanceof AccountHistory) || typeof now !== 'function'
    || typeof accountHistory.store?.read !== 'function' || typeof accountHistory.store?.update !== 'function') return null;
  return new PlayingNowService(accountHistory, captured, now);
}
