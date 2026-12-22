import { isDeepStrictEqual } from 'node:util';
import { CommunityPrivateDeckLists } from './community-private-deck-lists.js';
import { inspectDeckList } from '../../client/deck-match.mjs';
import { deckNoteId } from '../../client/deck-field-note-values.mjs';
import { validMatching } from '../../client/nearby-matching.mjs';
import { attendanceSlots } from '../../client/pod-attendance-values.mjs';
import { exact, hex } from './community-friendship-store.js';
import { digest } from './competition-values.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Planned decks unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const invalid = () => failure('INPUT', 400);
const conflict = () => failure('CONFLICT', 409);
const limit = () => failure('LIMIT', 409);
const closed = { state: 'closed' };
const version = n => Number.isSafeInteger(n) && n >= 0;
const target = value => typeof value?.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
  && typeof value.postId === 'string' && /^plan_[a-f0-9]{64}$/.test(value.postId);
const owner = account => digest(['planned-deck-owner-v1', account]);
const path = account => 'account-history/planned-decks-v1/' + owner(account) + '.json';
const key = ({ podId, postId }) => digest([podId, postId]);
const active = row => Object.values(row?.plans ?? {}).filter(entry => entry.deck);
const maxLive = 32, maxPlans = 128;
const sourceFields = value => Object.hasOwn(value ?? {}, 'listSource') ? ['listSource'] : [];
const source = value => exact(value, ['deckId', 'revision']) && deckNoteId(value.deckId)
  && version(value.revision) && value.revision > 0;
// A stale summary is no longer shown. Distinguish a fresh declaration
// from a delayed edit of a previously visible, linked summary.
const restart = (token, revision) => digest(['planned-deck-restart-v1', token, revision]);

function summary(value, stored = false) {
  // Empty arrays disappear from RTDB. Never fill in missing wire fields.
  const deck = stored && value && !Object.hasOwn(value, 'disruption') ? { ...value, disruption: [] } : value;
  if (!validMatching({ bracket: 0, pace: 0, consistency: 'unknown', roster: [deck] }, true, true, false, false, 'traits')) {
    throw stored ? failure() : invalid();
  }
  const { commander, bracket, pace, consistency, earliest, combo, disruption } = deck;
  return { commander, bracket, pace, consistency, earliest, combo, disruption: [...disruption],
    ...(Object.hasOwn(deck, 'playstyle') ? { playstyle: deck.playstyle } : {}),
    ...(Object.hasOwn(deck, 'disruptionLevel') ? { disruptionLevel: deck.disruptionLevel } : {}) };
}

function decode(raw, account) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['owner', 'plans']) || raw.owner !== owner(account) || !raw.plans
    || !exact(raw.plans, Object.keys(raw.plans)) || Object.keys(raw.plans).length > maxPlans) throw failure();
  const plans = {};
  for (const [id, entry] of Object.entries(raw.plans)) {
    if (!hex(id) || !version(entry?.revision) || !entry.revision) throw failure();
    if (exact(entry, ['revision', 'withdrawn']) && hex(entry.withdrawn)) plans[id] = entry;
    else {
      if (!exact(entry, ['podId', 'postId', 'token', 'revision', 'deck', ...sourceFields(entry),
        ...(entry.receipt ? ['receipt'] : [])]) || !target(entry)
        || sourceFields(entry).length && (!source(entry.listSource) || !entry.receipt)
        || entry.receipt && !hex(entry.receipt)
        || key(entry) !== id || !hex(entry.token)) throw failure();
      plans[id] = { ...entry, deck: summary(entry.deck, true) };
    }
  }
  if (active({ plans }).length > maxLive) throw failure();
  return { owner: raw.owner, plans };
}

// Owner-local records support withdrawal and deletion without consulting an
// old Pod or the current roster. No attendance record is ever written here.
export class PlannedDeckStore {
  constructor(store) { this.store = store; }
  async pending(account) {
    const raw = await this.store.read(path(account));
    return raw !== null && !isDeepStrictEqual(raw, closed);
  }
  async erase(account) {
    const location = path(account);
    const saved = await updateWithInvalidation(this.store, location, () => [location, account], () => closed);
    if (!isDeepStrictEqual(saved, closed)) throw failure();
    return { erased: true };
  }
  async export(account) {
    const location = path(account), finish = watchPendingRead(this.store, [account, location]);
    try {
      const row = decode(await this.store.read(location), account);
      return active(row).map(({ podId, postId, revision, deck }) => ({ podId, postId, revision, deck }));
    } finally { if (finish()) throw conflict(); }
  }
  async read(account, plan, watch) {
    const location = path(account);
    watch?.([account, plan ? location + '/' + key(plan) : location]);
    const row = decode(await this.store.read(location), account);
    if (row?.state === 'closed') throw conflict();
    return plan ? row?.plans[key(plan)] : active(row).map(({ podId, postId, token, revision, deck }) =>
      ({ podId, postId, token, revision, deck }));
  }
  async set(account, input, confirm) {
    const { podId, postId, token, revision, deck, listSource, receipt } = input;
    const id = key(input), location = path(account);
    const next = deck === null ? { revision: revision + 1, withdrawn: digest([token, revision]) }
      : { podId, postId, token, revision: revision + 1, deck,
        ...(listSource ? { listSource } : {}), ...(receipt ? { receipt } : {}) };
    let expected;
    const result = await updateWithInvalidation(this.store, location, () => [location, location + '/' + id], raw => {
      const row = decode(raw, account);
      if (row?.state === 'closed') throw conflict();
      const prior = row?.plans[id];
      if (isDeepStrictEqual(prior, next)) { expected = row; return raw; }
      if ((prior?.revision ?? 0) !== revision || deck === null && prior?.token !== token) throw conflict();
      if (!prior && Object.keys(row?.plans ?? {}).length >= maxPlans
        || deck && !prior?.deck && active(row).length >= maxLive) throw limit();
      expected = { owner: owner(account), plans: { ...row?.plans, [id]: next } };
      return expected;
    }, { beforeWrite: confirm });
    if (!expected || !isDeepStrictEqual(decode(result, account), expected)) throw failure();
  }
}

export class CommunityPlannedDecks {
  constructor(discovery, podConversation) {
    this.discovery = discovery;
    this.pods = podConversation;
    this.repository = new PlannedDeckStore(discovery.history.store);
    this.lists = new CommunityPrivateDeckLists(discovery.history.store, discovery);
  }
  async #run(subject, accountTarget, operation, watchAccess) {
    const { history, authority } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    const guards = [], track = finish => guards.push(finish);
    const watch = keys => {
      track(watchPendingRead(history.store, keys));
      watchAccess?.(history.store, keys);
    };
    try {
      return await authority.run(subject, accountTarget, {}, async account => {
        if (!this.discovery.allowsPair(subject, account)) throw conflict();
        watch([account]);
        return operation({ account, track, watch, watchAccess, confirm: () => authority.confirm(subject, account) });
      });
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }
  #allowed({ podId, postId }) {
    const { socialScope } = this.discovery;
    return socialScope === undefined || (socialScope?.allowsPod?.(podId) === true
      && socialScope.allowsPlan?.(podId, postId) === true);
  }
  async #proof(scope, plan, includeSeats) {
    if (!this.#allowed(plan)) throw conflict();
    const { account, track, watchAccess } = scope;
    const accounts = includeSeats ? this.discovery.manifest.accounts : undefined;
    const proof = await this.pods?.meetupDeckEligibility?.(account, plan.podId, plan.postId, { track, watchAccess, accounts });
    if (!proof || !hex(proof.token)) throw conflict();
    return proof;
  }
  #linkedText(scope, account, { deckId, revision }) {
    return this.lists.shareSource(account, deckId, revision, scope.track, scope.watchAccess);
  }
  async #available(scope, account, listSource) {
    return !listSource || Boolean(await this.#linkedText(scope, account, listSource));
  }
  // Local guards cannot observe a second server's writes while the first
  // batch awaits peer lists. Before disclosure, check current eligibility
  // and just the declarations being shown. Do not register live watches twice.
  async #confirmComparison(scope, plan, token, occupied, displayed) {
    const check = { ...scope, watchAccess: undefined };
    const latest = await this.#proof(check, plan, true);
    if (latest.token !== token || latest.occupied !== occupied || !Array.isArray(latest.seats)) throw conflict();
    const seats = new Map(latest.seats.map(seat => [seat.accountId, seat.token]));
    if (seats.size !== latest.seats.length || seats.get(scope.account) !== token) throw conflict();
    const checked = await Promise.allSettled(displayed.map(async ([owner, original]) => {
      if (seats.get(owner) !== original.token) throw conflict();
      const row = await this.repository.read(owner, plan);
      if (!isDeepStrictEqual(row, original) || !await this.#available(check, owner, row.listSource)) throw conflict();
    }));
    const rejected = checked.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  }
  async ['planned-decks'](subject, accountTarget, input, watchAccess, { rechecking = false } = {}) {
    if (exact(input, ['mine']) && input.mine === true) {
      return this.#run(subject, accountTarget, async ({ account, watch }) =>
        ({ declarations: (await this.repository.read(account, null, watch)).filter(row => this.#allowed(row)) }), watchAccess);
    }
    const estimate = exact(input, ['podId', 'postId', 'ownEstimate']) && input.ownEstimate === true;
    if ((!estimate && !exact(input, ['podId', 'postId'])) || !target(input)) throw invalid();
    const plan = { podId: input.podId, postId: input.postId };
    return this.#run(subject, accountTarget, async scope => {
      const { account, watch } = scope;
      const { manifest } = this.discovery;
      const { token, occupied, seats } = await this.#proof(scope, plan, true);
      if (!version(occupied) || occupied > attendanceSlots || !Array.isArray(seats) || seats.length > occupied + 1
        || seats.some(seat => !manifest.accounts.has(seat?.accountId) || !hex(seat.token))) throw conflict();
      const eligible = new Map(seats.map(seat => [seat.accountId, seat.token]));
      if (eligible.size !== seats.length || eligible.get(account) !== token) throw conflict();
      eligible.delete(account);
      // The Pod resolver has already checked both directions of each
      // block, account status and current attendance under live guards.
      const own = await this.repository.read(account, plan, watch);
      const current = own?.token === token;
      let stale = false, ownMinimum;
      if (current && own.listSource) {
        const text = await this.#linkedText(scope, account, own.listSource);
        stale = !text;
        // Reuse the viewer's exact revision witness. Never inspect a peer's
        // list for an estimate or modify the voluntary deck summary.
        if (estimate && text) ownMinimum = inspectDeckList(text, {}).signals?.minimum;
      }
      const displayed = [];
      // Settle every lookup before releasing the request's read guards.
      const batch = await Promise.allSettled([...eligible].map(async ([peer, seatToken]) => {
        const row = await this.repository.read(peer, plan, watch);
        if (row?.token === seatToken && await this.#available(scope, peer, row.listSource)) displayed.push([peer, row]);
      }));
      const rejected = batch.find(result => result.status === 'rejected');
      if (rejected) throw rejected.reason;
      const others = displayed.map(([, row]) => row.deck);
      if (!rechecking) {
        if (current && !stale) displayed.push([account, own]);
        await this.#confirmComparison(scope, plan, token, occupied, displayed);
      }
      // The host is a potential player outside occupied. Excluding the viewer
      // leaves exactly occupied others, including held, external and hidden seats.
      others.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      return { token: stale ? restart(token, own.revision) : token, revision: own?.revision ?? 0,
        own: current && !stale ? own.deck : null, ...(current && !stale && own.listSource ? { ownLinked: true } : {}),
        ...([3, 4, 5].includes(ownMinimum) ? { ownMinimum } : {}), others, unknown: occupied - others.length };
    }, watchAccess);
  }
  async #prepare(scope, plan) {
    const { token } = await this.#proof(scope, plan, false);
    const prior = await this.repository.read(scope.account, plan);
    const request = plan.replaceLinked
      ? digest(['planned-deck-replace-linked-v1', plan.token, plan.revision])
      : digest([plan.token, plan.revision, plan.listSource?.deckId ?? null, plan.listSource?.revision ?? null]);
    if (prior?.revision === plan.revision + 1) {
      // An acknowledgement retry must use the same explicit or inherited
      // source. A prior receipt cannot authorize a superseded list.
      if (prior.token !== token || !isDeepStrictEqual(prior.deck, plan.deck)
        || (prior.receipt ? prior.receipt !== request : plan.replaceLinked || plan.listSource || plan.token !== token)
        || !await this.#available(scope, scope.account, prior.listSource)) throw conflict();
      return { ...plan, token, listSource: prior.listSource, receipt: prior.receipt };
    }
    if ((prior?.revision ?? 0) !== plan.revision) throw conflict();
    const previous = prior?.token === token ? prior.listSource : undefined;
    const stale = previous && !await this.#available(scope, scope.account, previous);
    if (plan.token !== (stale ? restart(token, plan.revision) : token)) throw conflict();
    if (plan.replaceLinked) {
      if (!previous || stale) throw conflict();
      // Fence the previous list until the replacement write. Only the receipt
      // survives, so later list changes cannot undo or invalidate the retry.
      return { ...plan, token, receipt: request, replacing: previous };
    }
    const listSource = plan.listSource ?? (stale ? undefined : previous);
    if (plan.listSource && !await this.#available(scope, scope.account, plan.listSource)) throw conflict();
    return { ...plan, token, listSource, receipt: listSource || stale ? request : undefined };
  }
  async ['planned-deck'](subject, accountTarget, input) {
    const replace = Object.hasOwn(input ?? {}, 'replaceLinked');
    if (!exact(input, ['podId', 'postId', 'token', 'revision', 'deck', ...sourceFields(input),
      ...(replace ? ['replaceLinked'] : [])]) || !target(input)
      || replace && (input.replaceLinked !== true || input.deck === null || sourceFields(input).length)
      || sourceFields(input).length && (input.deck === null || !source(input.listSource))
      || !hex(input.token) || !version(input.revision) || !version(input.revision + 1)) throw invalid();
    const captured = { ...input, deck: input.deck === null ? null : summary(input.deck),
      ...(input.listSource ? { listSource: { ...input.listSource } } : {}) };
    return this.#run(subject, accountTarget, async scope => {
      // Inside the pilot scope, withdrawal survives seat loss and deck deletion.
      // A retired plan is no longer manageable here. Account export and erasure
      // remain independent of the current pilot scope.
      if (!this.#allowed(captured)) throw conflict();
      const plan = captured.deck ? await this.#prepare(scope, captured) : captured;
      const confirm = async () => {
        await scope.confirm();
        if (plan.deck && ((await this.#proof(scope, plan, false)).token !== plan.token
          || !await this.#available(scope, scope.account, plan.replacing ?? plan.listSource))) throw conflict();
      };
      await this.repository.set(scope.account, plan, confirm);
      return { saved: true };
    });
  }
}
