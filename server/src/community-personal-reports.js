import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { personalPostAuthor, moderatePersonalPost } from './community-personal-posts.js';
import { moderatePersonalReply } from './community-personal-discussion.js';
import { createBoundedPublicReportRepository, reportDecisionKey } from './public-introduction-reports.js';
import { beginReadInvalidation, watchPendingRead } from './pending-read.js';

const failure = (suffix, status = 503) => Object.assign(new Error('Personal report unavailable.'),
  { code: 'COMMUNITY_SOCIAL_' + suffix, status });
const invalid = () => failure('INPUT', 400);
const forbidden = () => failure('FORBIDDEN', 403);
const conflict = () => failure('CONFLICT', 409);
const changed = () => failure('SOURCE_CHANGED', 409);
const validId = value => typeof value === 'string' && /^personal_report_[a-f0-9]{64}$/.test(value);
const validPost = value => typeof value === 'string' && /^personal_post_[a-f0-9]{64}$/.test(value);
const validRequest = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const idFor = (reporter, postId, revision, binding) =>
  'personal_report_' + digest([reporter, postId, revision, binding.replyId ?? null]);
const apply = point => point.sourceBinding.replyId ? moderatePersonalReply : moderatePersonalPost;
const isOpen = point => point?.state === 'open' || point?.state === 'hiding';
const ref = (viewer, owner) => viewer === owner ? personalPostAuthor(owner) : friendId(viewer, owner);
const grantKey = account => 'account-history/personal-report-grants-v1/' + account + '.json';

const Repository = createBoundedPublicReportRepository({
  base: 'account-history/personal-report', scope: 'personal-content', sourceField: 'postId',
  idFor, validId, validSource: validPost, fail: failure,
  sourceBinding: {
    tag: binding => digest([binding.ownerRef, binding.replyId ?? null]),
    capture(binding, author) {
      const reply = Object.hasOwn(binding ?? {}, 'replyId'), parent = Object.hasOwn(binding ?? {}, 'parentRef');
      if (!exact(binding, ['ownerRef', ...(reply ? ['replyId'] : []), ...(parent ? ['parentRef'] : [])])
        || !hex(binding.ownerRef) || !reply && binding.ownerRef !== personalPostAuthor(author)
        || reply && !hex(binding.replyId) || parent && (!reply || !hex(binding.parentRef))) throw failure('STORAGE');
      return binding;
    },
  },
});

export class CommunityPersonalReports extends Repository {
  constructor(store) {
    super(store, async (point, id) => {
      if (point.pendingHide) await apply(point)(store, point, id, 'fence');
    }, async () => false);
  }
  async erase(account) {
    const finish = beginReadInvalidation(this.store, grantKey(account));
    try { await super.erase(account); }
    finally { finish(); }
  }
}

function submission(body) {
  const reply = Object.hasOwn(body ?? {}, 'replyId');
  if (!exact(body, ['authorRef', 'postId', 'reason', 'requestId', ...(reply ? ['replyId'] : [])])
    || !validPost(body.postId) || !hex(body.authorRef) || reply && !hex(body.replyId)
    || !['spam', 'harassment', 'other'].includes(body.reason) || !validRequest(body.requestId)) throw invalid();
  return structuredClone(body);
}
async function guarded(store, watchAccess, operation) {
  const guards = [], track = finish => guards.push(finish);
  const watch = keys => {
    track(watchPendingRead(store, keys));
    watchAccess?.(store, keys);
  };
  try { return await operation({ track, watch, watchAccess }); }
  finally { if (guards.map(finish => finish()).some(Boolean)) throw changed(); }
}

// This scope belongs exclusively to the synthetic social pilot. A Pod role
// or a grant for a different public surface conveys no reviewer privileges.
export class PersonalReportService {
  constructor(discovery, discussion, now = Date.now) {
    this.discovery = discovery;
    this.store = discovery.history.store;
    this.discussion = discussion;
    this.reports = new CommunityPersonalReports(this.store);
    this.now = now;
  }
  async #run(subject, target, review, operation, watchAccess) {
    const { authority } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw forbidden();
    return guarded(this.store, watchAccess, async scope => {
      let grant;
      const result = await authority.run(subject, target, {}, async account => {
        if (!this.discovery.allowsPair(subject, account)) throw forbidden();
        scope.watch([account, ...(review ? [grantKey(account)] : [])]);
        if (review && (grant = await this.reports.grant(account)) === null) throw forbidden();
        const confirm = async () => {
          await authority.confirm(subject, account);
          if (review && await this.reports.grant(account) !== grant) throw forbidden();
        };
        return operation({ ...scope, account, confirm });
      });
      if (review && await this.reports.grant(result.accountId) !== grant) throw forbidden();
      return result;
    });
  }
  async reviewer(subject, target, body) {
    if (!exact(body, [])) throw invalid();
    return this.#run(subject, target, false, async ({ account }) => ({ reviewer: await this.reports.grant(account) !== null }));
  }

  #find(test) { return [...this.discovery.manifest.accounts].find(test); }

  async #source(point, viewer, scope) {
    const { postId, authorId, sourceBinding: { ownerRef, replyId, parentRef } } = point;
    const owner = this.#find(id => personalPostAuthor(id) === ownerRef);
    const parent = parentRef && this.#find(id => personalPostAuthor(id) === parentRef);
    if (!owner || parentRef && !parent) return null;
    const actors = parent && parent !== authorId ? [authorId, parent] : [authorId];
    const result = await this.discussion.publicItem(viewer, owner, postId, replyId, scope.track, scope.watchAccess, actors);
    return result?.actor === authorId && result.parent === parent ? result.item : null;
  }

  async report(subject, target, body) {
    const { authorRef, postId, replyId, reason, requestId } = submission(body);
    return this.#run(subject, target, false, async scope => {
      const { account, track, confirm } = scope;
      const owner = this.#find(id => ref(account, id) === authorRef);
      if (!owner) throw conflict();
      const source = await this.discussion.publicItem(account, owner, postId, replyId, track);
      if (!source || source.actor === account) throw conflict();
      const binding = { ownerRef: personalPostAuthor(owner), ...(replyId ? { replyId } : {}),
        ...(source.parent ? { parentRef: personalPostAuthor(source.parent) } : {}) };
      // Post and reply ids are immutable, so their publication version is 1.
      const id = idFor(account, postId, 1, binding);
      const point = this.reports.submission(id, { postId, publicationRevision: 1, reason, requestId },
        account, source.actor, this.now(), binding);
      const verify = async () => {
        if (!isDeepStrictEqual(source.item, await this.#source(point, account, scope))) throw changed();
        await confirm();
      };
      const saved = await this.reports.create(id, point, verify, verify);
      if (!isOpen(saved) || !await this.reports.retained(id, saved)) throw conflict();
      return { saved: true };
    });
  }

  async #participants(id, point, scope) {
    const { account, watch } = scope;
    const { history, manifest, blocks } = this.discovery;
    if (!point || ['closed', 'erasing'].includes(point.state)) throw conflict();
    const parties = [point.authorId, point.reporterId];
    if (parties.includes(account) || parties.some(id => !manifest.accounts.has(id))) throw forbidden();
    watch([...parties, ...parties.flatMap(id => [digest(account + ':' + id), digest(id + ':' + account)])]);
    if ((await blocks.blockedAmong(account, parties)).length) throw forbidden();
    if (!(await Promise.all([...parties.map(id => history.isAccountAvailable(id)), this.reports.retained(id, point)]))
      .every(value => value === true)) throw conflict();
    if (!isDeepStrictEqual(point, await this.reports.read(id))) throw conflict();
  }
  async #context(id, point, scope) {
    if (!isOpen(point)) throw conflict();
    await this.#participants(id, point, scope);
    const pendingHide = point.state === 'hiding';
    const status = await apply(point)(this.store, point, id, 'inspect');
    // No exception to the original audience. An inaccessible source can
    // still be declined, or a committed receipt finished, without its text.
    let item = null;
    if (status === 'available') {
      const original = await this.#source(point, point.reporterId, scope);
      if (original && isDeepStrictEqual(original, await this.#source(point, scope.account, scope))) item = original;
    }
    await this.#participants(id, point, scope);
    const canHide = Boolean(item) || pendingHide && status === 'committed';
    return { reportId: id, reason: point.reason, submittedAt: point.submittedAt,
      kind: point.sourceBinding.replyId ? 'reply' : 'post', item, pendingHide, canHide, canDecline: !pendingHide || !canHide };
  }

  async queue(subject, target, body) {
    if (!exact(body, ['offset']) || !Number.isSafeInteger(body.offset) || body.offset < 0
      || body.offset >= 1200 || body.offset % 6 !== 0) throw invalid();
    const { offset } = body;
    return this.#run(subject, target, true, async scope => {
      const authors = [...this.discovery.manifest.accounts];
      const eligible = async (id, point) => {
        try { await this.#participants(id, point, scope); }
        catch (error) { if ([403, 409].includes(error?.status)) throw failure('UNAVAILABLE', 404); throw error; }
      };
      return this.reports.reviewPage(authors, offset, async id => {
        const point = await this.reports.read(id);
        await eligible(id, point);
        return { data: { report: { state: point.state === 'hiding' ? 'open' : point.state, hidePending: point.state === 'hiding' } } };
      }, eligible);
    });
  }
  async review(subject, target, body, watchAccess) {
    if (!exact(body, ['reportId']) || !validId(body.reportId)) throw invalid();
    const { reportId } = body;
    return this.#run(subject, target, true, async scope => {
      scope.watch([reportId]);
      return this.#context(reportId, await this.reports.read(reportId), scope);
    }, watchAccess);
  }

  async decide(subject, target, body) {
    if (!exact(body, ['reportId', 'action', 'requestId']) || !validId(body.reportId)
      || !['hide', 'decline'].includes(body.action) || !validRequest(body.requestId)) throw invalid();
    const { reportId: id, action, requestId } = body;
    return this.#run(subject, target, true, async scope => {
      const key = reportDecisionKey(scope.account, action, requestId);
      let point = await this.reports.read(id);
      await this.#participants(id, point, scope);
      const desired = action === 'hide' ? 'hidden' : 'declined';
      if (!isOpen(point)) {
        if (point.state !== desired || point.decisionKey !== key) throw conflict();
        return { state: desired };
      }
      const confirm = async () => {
        await this.#participants(id, point, scope);
        await scope.confirm();
      };
      const check = () => guarded(this.store, undefined, async local => {
        const context = await this.#context(id, point, { ...scope, ...local });
        if (!(action === 'hide' ? context.canHide : context.canDecline)) throw conflict();
        await scope.confirm();
        return context;
      });
      const context = await check();
      const finish = beginReadInvalidation(this.store, id);
      try {
        if (action === 'hide') {
          if (point.state === 'open') point = await this.reports.transition(id, point, 'hiding', key, check);
          if (context.item) await apply(point)(this.store, point, id, 'hide', check);
          if (await apply(point)(this.store, point, id, 'inspect') !== 'committed') throw conflict();
        } else if (point.state === 'hiding') {
          if (await apply(point)(this.store, point, id, 'fence', check) === 'committed') throw conflict();
        }
        const saved = await this.reports.transition(id, point, desired, key, confirm);
        if (saved.state !== desired || saved.decisionKey !== key) throw failure('STORAGE');
        return { state: desired };
      } finally { finish(); }
    });
  }
}
