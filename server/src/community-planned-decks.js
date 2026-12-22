import { isDeepStrictEqual } from 'node:util';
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

function summary(value, stored = false) {
  // Empty arrays disappear from RTDB. Never fill in missing wire fields.
  const deck = stored && value && !Object.hasOwn(value, 'disruption') ? { ...value, disruption: [] } : value;
  if (!validMatching({ bracket: 0, pace: 0, consistency: 'unknown', roster: [deck] }, true, true)) {
    throw stored ? failure() : invalid();
  }
  const { commander, bracket, pace, consistency, earliest, combo, disruption } = deck;
  return { commander, bracket, pace, consistency, earliest, combo, disruption: [...disruption] };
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
      if (!exact(entry, ['podId', 'postId', 'token', 'revision', 'deck']) || !target(entry)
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
    watch([account, plan ? location + '/' + key(plan) : location]);
    const row = decode(await this.store.read(location), account);
    if (row?.state === 'closed') throw conflict();
    return plan ? row?.plans[key(plan)] : active(row);
  }
  async set(account, input, confirm) {
    const { podId, postId, token, revision, deck } = input;
    const id = key(input), location = path(account);
    const next = deck === null ? { revision: revision + 1, withdrawn: digest([token, revision]) }
      : { podId, postId, token, revision: revision + 1, deck };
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
  async #proof(scope, plan, includeSeats) {
    const { account, track, watchAccess } = scope;
    const accounts = includeSeats ? this.discovery.manifest.accounts : undefined;
    const proof = await this.pods?.meetupDeckEligibility?.(account, plan.podId, plan.postId, { track, watchAccess, accounts });
    if (!proof || !hex(proof.token)) throw conflict();
    return proof;
  }
  async ['planned-decks'](subject, accountTarget, input, watchAccess) {
    if (exact(input, ['mine']) && input.mine === true) {
      return this.#run(subject, accountTarget, async ({ account, watch }) =>
        ({ declarations: await this.repository.read(account, null, watch) }), watchAccess);
    }
    if (!exact(input, ['podId', 'postId']) || !target(input)) throw invalid();
    const plan = { ...input };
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
      const others = [];
      await Promise.all([...eligible].map(async ([peer, seatToken]) => {
        const row = await this.repository.read(peer, plan, watch);
        if (row?.token === seatToken) others.push(row.deck);
      }));
      // The host is a potential player outside occupied. Excluding the viewer
      // leaves exactly occupied others, including held, external and hidden seats.
      others.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      return { token, revision: own?.revision ?? 0, own: own?.token === token ? own.deck : null,
        others, unknown: occupied - others.length };
    }, watchAccess);
  }
  async ['planned-deck'](subject, accountTarget, input) {
    if (!exact(input, ['podId', 'postId', 'token', 'revision', 'deck']) || !target(input)
      || !hex(input.token) || !version(input.revision) || !version(input.revision + 1)) throw invalid();
    const plan = { ...input, deck: input.deck === null ? null : summary(input.deck) };
    return this.#run(subject, accountTarget, async scope => {
      const confirm = async () => {
        await scope.confirm();
        if (plan.deck && (await this.#proof(scope, plan, false)).token !== plan.token) throw conflict();
      };
      // A withdrawal may use the stored proof after losing the seat. It
      // can only clear the exact declaration in the signed-in owner's record.
      if (plan.deck && (await this.#proof(scope, plan, false)).token !== plan.token) throw conflict();
      await this.repository.set(scope.account, plan, confirm);
      return { saved: true };
    });
  }
}
