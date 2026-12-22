import { digest } from './competition-values.js';
import { isDeepStrictEqual } from 'node:util';
import { watchPendingRead } from './pending-read.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { podVisibility } from './competitions.js';
import { NearbyProfiles } from './community-nearby-profiles.js';
import { PodPublicListings, podListingKind } from './community-nearby-pod-listings.js';
import { captureNearbyTarget, requestConflict } from './community-nearby-request-values.js';
import { introductionShape as exact } from './public-introductions.js';
import { reportDecisionKey } from './public-introduction-reports.js';
import { nearbyPlayerReportFailure, nearbyPlayerReportId, nearbyPlayerReportIdFor } from './community-nearby-player-reports.js';
import { nearbyPodReportFailure, nearbyPodReportId, nearbyPodReportIdFor, validPostRef } from './community-nearby-pod-reports.js';

const validRequest = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const active = point => point && !['closed', 'erasing'].includes(point.state);
const reportType = {
  player: { prefix: 'NEARBY_PLAYER_REPORT_', fail: nearbyPlayerReportFailure, validId: nearbyPlayerReportId, idFor: nearbyPlayerReportIdFor },
  pod: { postReports: true, prefix: 'NEARBY_POD_REPORT_', fail: nearbyPodReportFailure, validId: nearbyPodReportId, idFor: nearbyPodReportIdFor },
};

function captureSubmission(input, kind, fail) {
  const post = kind === 'pod' && Object.hasOwn(input ?? {}, 'postRef');
  if (!exact(input, ['areaId', 'listingId', 'publicationRevision', 'reason', 'requestId', ...(post ? ['postRef'] : [])])
    || post && !validPostRef(input.postRef)
    || !['spam', 'harassment', 'other'].includes(input.reason) || !validRequest(input.requestId)) throw fail('INPUT', 400);
  try {
    const { areaId, listingId, publicationRevision, reason, requestId } = input;
    return { target: captureNearbyTarget({ kind, areaId, listingId, publicationRevision }),
      listingId, publicationRevision, reason, ...(post ? { postRef: input.postRef } : {}),
      requestId: areaId + ':' + (post ? input.postRef + ':' : '') + requestId };
  } catch {
    throw fail('INPUT', 400);
  }
}

function captureReview(input, deciding, { validId, fail, postReports }) {
  const actions = postReports ? ['decline', 'hide', 'hide-listing', 'hide-post'] : ['decline', 'hide'];
  const finishing = deciding && input?.action === 'finish-hide';
  if (!exact(input, ['reportId', ...(finishing ? ['action'] : deciding ? ['action', 'requestId'] : [])]) || !validId(input.reportId)
    || deciding && !finishing && (!actions.includes(input.action) || !validRequest(input.requestId))) throw fail('INPUT', 400);
  return structuredClone(input);
}

class NearbyListingReportService {
  constructor({ history, discovery, reports, subjects, now, kind, podSource }) {
    this.history = history; this.discovery = discovery; this.reports = reports; this.subjects = subjects; this.now = now;
    this.kind = kind; this.podSource = podSource; this.type = reportType[kind];
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.listings = podSource ? new PodPublicListings({ store: podSource.registry.store }) : new NearbyProfiles({ store: history.store });
  }

  #missing() { return this.type.fail('UNAVAILABLE', 404); }
  #forbidden() { return this.type.fail('FORBIDDEN', 403); }
  #conflict() { return this.type.fail('CONFLICT', 409); }
  #key(point) { return this.podSource ? point.sourceBinding.podId : point.authorId; }

  #applies(point, source) {
    return Boolean(source.browseAreaId) && source.revision === point.publicationRevision
      && (!this.podSource || isDeepStrictEqual(source.ownerBinding, point.sourceBinding.ownerBinding));
  }

  async #assertPodRetained(point) {
    if (!this.podSource) return;
    const { podId, ownerBinding } = point.sourceBinding;
    try {
      await this.podSource.registry.confirmPublicPodListing({ kind: podListingKind, podId, ownerId: point.authorId, ownerBinding });
    } catch (cause) {
      if ([403, 404, 409].includes(cause?.status)) throw this.#missing();
      throw cause;
    }
    await this.#observeOpenPod(point);
  }

  async #observeOpenPod(point) {
    try { await this.podSource.competitions.observeScope('pod', point.sourceBinding.podId); }
    catch (cause) {
      if ([403, 404, 409].includes(cause?.status)) throw this.#missing();
      throw cause;
    }
  }

  async #confirmPodTenure(witness) {
    try {
      const { binding } = await this.discovery.ownerWitness(witness.accountId, witness.id);
      if (!isDeepStrictEqual(binding, witness.point.ownerBinding)) throw requestConflict();
    } catch (cause) {
      if ([403, 404, 409].includes(cause?.status)) throw requestConflict();
      throw cause;
    }
  }

  async #confirmPublicSource(account, witness) {
    await this.discovery.confirmForRequest(account, witness);
    // The ordinary discovery reader checks ownership before its final block,
    // registry and listing reads. Pull the Pod authority current again here.
    if (this.podSource) await this.#confirmPodTenure(witness);
  }

  allowsSubject(subject) { return this.subjects.has(subject); }

  async #run(subject, target, action) {
    if (!this.allowsSubject(subject)) throw this.#forbidden();
    const result = await this.authority.run(subject, target, {}, account => {
      if (account !== this.subjects.get(subject)) throw this.type.fail('TARGET_CHANGED', 409);
      return action(account);
    });
    const { data, release } = result.data;
    await release();
    return { accountId: result.accountId, data };
  }

  async #grant(account, captured) {
    if (await this.history.isAccountAvailable(account) !== true) throw this.#forbidden();
    const grant = await this.reports.grant(account);
    if (grant === null || captured !== undefined && grant !== captured) throw this.#forbidden();
    return grant;
  }

  async #point(id) {
    const point = await this.reports.read(id);
    if (!active(point)) throw this.#missing();
    return point;
  }

  async confirmReview(id, point) {
    await this.#participants(id, point);
    await this.#source(point);
  }
  async #participants(id, point, retained = true, checkingPost = false) {
    if (!(await Promise.all([this.history.isAccountAvailable(point.reporterId), this.history.isAccountAvailable(point.authorId),
      this.reports.retained(id, point)])).every(value => value === true)) throw this.#missing();
    // A canonical post check in this same phase verifies the registry and
    // current Pod directly. Keep full retention checks for metadata alone.
    if (!checkingPost) await this.#assertPodRetained(point);
    if (retained && !isDeepStrictEqual(await this.#point(id), point)) throw this.#conflict();
  }

  async #source(point) {
    const profile = await this.listings.read(this.#key(point));
    if (profile?.state !== 'active' || profile.listingId !== point.listingId) throw this.#missing();
    return profile;
  }

  async #review(id, point, account, grant, source) {
    await this.#participants(id, point);
    const current = await this.#source(point);
    if (source && !isDeepStrictEqual(current, source)) throw this.#conflict();
    if (this.podSource) await this.#observeOpenPod(point);
    await this.#grant(account, grant);
  }

  #witness(point, source) {
    return { accountId: point.authorId, point: source, ...(this.podSource ? { id: point.sourceBinding.podId } : {}) };
  }

  // Keep the exact canonical post under observation until the last visibility
  // and reviewer checks. The listing CAS guards its own revision during Hide.
  async #withPost(viewer, point, source, { grant, reportId, listingWrite = false, watchAccess, onAudience } = {}) {
    const postRef = point.sourceBinding?.postRef;
    if (!postRef) {
      await this.#visible(viewer, point, source);
      if (grant !== undefined) await this.#grant(viewer, grant);
      return;
    }
    if (!this.podSource.resolvePost || !this.#applies(point, source)) throw this.#missing();
    const guards = [];
    let post, changed = false;
    try {
      guards.push(watchPendingRead(this.history.store, [viewer, point.reporterId]));
      watchAccess?.(this.history.store, [viewer, point.reporterId]);
      post = await this.podSource.resolvePost(this.discovery, point.sourceBinding.podId, source, postRef,
        finish => guards.push(finish), watchAccess, { listingWrite, viewer, postId: point.sourceBinding.postId, onAudience });
      if (post?.postRef !== postRef) throw this.#missing();
      if (reportId) await this.#participants(reportId, point, true, true);
      if (grant !== undefined) await this.#grant(viewer, grant);
    } finally {
      for (const finish of guards) if (finish()) changed = true;
    }
    if (changed) throw this.#missing();
    return { postRef, text: post.text, createdAt: post.createdAt };
  }

  async #visible(account, point, source) {
    try {
      await this.#confirmPublicSource(account, this.#witness(point, source));
    } catch (error) {
      if (error?.code === 'NEARBY_REQUEST_CONFLICT') throw this.#missing();
      throw error;
    }
  }

  submit(subject, target, value) {
    const input = captureSubmission(value, this.kind, this.type.fail);
    return this.#run(subject, target, async reporter => {
      if (input.postRef && !this.podSource.resolvePost) throw this.#missing();
      const id = this.type.idFor(reporter, input.listingId, input.publicationRevision, input.postRef);
      let point = await this.reports.read(id);
      if (point) {
        if (!active(point)) {
          if (point.state === 'closed') await this.reports.retireSubmission(id, reporter, undefined, input);
          throw this.#missing();
        }
        if (!this.reports.matchesSubmission(point, input)) throw this.#conflict();
        return { data: { report: { reportId: id } }, release: async () => {
          await this.#participants(id, point, true, !!input.postRef);
          if (input.postRef) {
            const source = await this.#source(point);
            await this.#withPost(reporter, point, source);
          }
        } };
      }
      let captured;
      try {
        captured = input.postRef ? await this.discovery.resolveForPostReport(reporter, input.target, input.postRef)
          : await this.discovery.resolveForRequest(reporter, input.target);
      } catch (error) {
        if (error?.code !== 'NEARBY_REQUEST_CONFLICT') throw error;
        await this.reports.retireSubmission(id, reporter, undefined, input);
        throw this.#conflict();
      }
      if (![...this.subjects.values()].includes(captured.accountId)) throw this.#missing();
      const binding = this.podSource ? { podId: captured.id, ownerBinding: captured.point.ownerBinding,
        ...(input.postRef ? { postRef: input.postRef, postId: captured.postId } : {}) } : undefined;
      point = this.reports.submission(id, input, reporter, captured.accountId, this.now(), binding);
      const confirmSource = async retained => {
        try {
          if (input.postRef) await this.#withPost(reporter, point, captured.point);
          else await this.#confirmPublicSource(reporter, captured);
        } catch (error) {
          if (error?.code === 'NEARBY_REQUEST_CONFLICT' || error?.code === this.#missing().code) throw retained ? this.#conflict() : this.type.fail('SOURCE_CHANGED', 409);
          throw error;
        }
      };
      const confirm = async retained => {
        await this.#participants(id, point, retained, !!input.postRef);
        await confirmSource(retained);
      };
      try {
        point = await this.reports.create(id, point, () => confirm(false), this.podSource ? () => confirmSource(false) : undefined);
      } catch (error) {
        if (error?.code === this.type.fail('SOURCE_CHANGED').code) throw this.#conflict();
        throw error;
      }
      return { data: { report: { reportId: id } }, release: () => confirm(true) };
    });
  }

  detail(subject, target, value) {
    const { reportId } = captureReview(value, false, this.type);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), point = await this.#point(reportId);
      const source = await this.#source(point), single = point.sourceBinding?.hideTarget === 'post';
      const marked = single ? point.state === 'hiding' && await this.#postMarked(point, reportId)
        : source.moderationReceipt === reportId;
      const unapplied = point.state === 'hiding' && !marked && this.#applies(point, source);
      const canSettle = marked && (point.state === 'hiding' || point.state === 'hidden');
      const state = point.state === 'hiding' ? marked ? 'hidden' : 'open' : point.state;
      const canHide = point.state === 'open' && this.#applies(point, source) && !source.moderationReceipt;
      const report = { reportId, listingId: point.listingId, publicationRevision: point.publicationRevision,
        reason: point.reason, submittedAt: point.submittedAt, state,
        ...(point.sourceBinding?.postRef ? { postRef: point.sourceBinding.postRef } : {}),
        ...(single ? { hideTarget: 'post' } : {}),
        ...(canHide ? { canHide: true } : {}) };
      return { data: { report }, release: async () => {
        let canFinishHide = canSettle;
        if ((unapplied && !source.moderationReceipt) || (canHide && report.postRef)) {
          try {
            if (report.postRef) {
              await this.#withPost(account, point, source, { reportId, grant });
              if (unapplied) report.canFinishHide = true;
              else if (point.sourceBinding.postId) report.canHidePost = true;
              return;
            }
            await this.#visible(account, point, source);
            if (unapplied) canFinishHide = true;
          } catch (cause) {
            if (cause?.code !== this.#missing().code) throw cause;
            delete report.canHide;
          }
        }
        if (canFinishHide) report.canFinishHide = true;
        else if (unapplied && (!single || !await this.#postRetired(point, reportId, source))) report.hidePending = true;
        await this.#review(reportId, point, account, grant, unapplied || canSettle || canHide ? source : undefined);
      } };
    });
  }

  context(subject, target, value, { watchAccess, captureGrant } = {}) {
    const { reportId } = captureReview(value, false, this.type);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), point = await this.#point(reportId);
      const source = await this.#source(point);
      if (point.state !== 'open' || !this.#applies(point, source)) throw this.#missing();
      const card = { displayName: source.displayName, introduction: source.introduction };
      const data = { card, publicationRevision: point.publicationRevision };
      return { data, release: async () => {
        const post = !!point.sourceBinding?.postRef;
        await this.#participants(reportId, point, true, post);
        if (post) data.post = await this.#withPost(account, point, source, { grant, watchAccess });
        else {
          await this.#grant(account, grant);
          await this.#visible(account, point, source);
        }
        captureGrant?.(digest(['nearby-report-grant-v1', account, grant, reportId]));
      } };
    });
  }

  #postMarked(point, reportId) {
    const { podId, postId, postRef } = point.sourceBinding;
    return this.podSource.registry.publicPodTextHidden(podId, point.authorId, { postId, postRef, reportId });
  }

  // A block or a temporarily unreadable source cannot cancel an in-flight
  // decision. Only a permanently retired audience or post may be declined.
  async #postRetired(point, reportId, source) {
    if (!this.#applies(point, source)) return true;
    const { podId, postId, postRef } = point.sourceBinding;
    const scope = await this.podSource.competitions.observeScope('pod', podId);
    if (podVisibility(scope) !== 'public') return true;
    return this.podSource.registry.publicPodTextRetired(podId, point.authorId, { postId, postRef, reportId },
      { publicFromVersion: scope.publicFromVersion, listingLifetime: source.publicationLifetime ?? source.revision });
  }

  async #declineRetiredPost(point, reportId, account, grant, key) {
    if (point.state !== 'hiding') throw this.#conflict();
    const { podId, postId, postRef } = point.sourceBinding;
    const source = await this.#source(point);
    if (!await this.#postRetired(point, reportId, source)) throw this.#conflict();
    const confirm = async () => {
      if (await this.#postMarked(point, reportId)) throw this.#conflict();
      await this.#review(reportId, point, account, grant, source);
    };
    await confirm();
    // Force a delayed conditional hide to retry against the retired source.
    try { await this.podSource.registry.fencePublicPodText(podId, point.authorId, { postId, postRef, reportId }); }
    catch (cause) {
      if (cause?.code === 'GROUP_CONTENT_CONFLICT') throw this.#conflict();
      throw cause;
    }
    return this.reports.transition(reportId, point, 'declined', key, confirm);
  }

  async #hidePost(point, reportId, account, grant, key) {
    const { podId, postId, postRef } = point.sourceBinding;
    if (!postId || !this.podSource.resolvePost || point.state !== 'open' && point.decisionKey !== key) throw this.#conflict();
    if (point.state === 'hidden') return point;
    if (point.state === 'open' || !await this.#postMarked(point, reportId)) {
      const source = await this.#source(point);
      if (!this.#applies(point, source) || source.moderationReceipt) throw this.#conflict();
      let audience;
      const confirm = () => this.#withPost(account, point, source, { grant, reportId, onAudience: value => { audience = value; } });
      // Persist the target before the post write. Finish can never reinterpret
      // this reservation as a listing hide, even after a lost acknowledgement.
      if (point.state === 'open') point = await this.reports.transition(reportId, point, 'hiding', key, confirm, 'post');
      if (!audience) await confirm();
      try {
        await this.podSource.registry.hidePublicPodText(podId, point.authorId, audience, { postId, postRef, reportId }, confirm);
      } catch (cause) {
        if (cause?.code?.startsWith(this.type.prefix)) throw cause;
        if (['GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_UNAVAILABLE'].includes(cause?.code)) throw this.#conflict();
        throw this.type.fail('SAVE_UNKNOWN');
      }
    }
    const finish = async () => {
      await this.#participants(reportId, point);
      if (!await this.#postMarked(point, reportId)) throw this.#conflict();
      await this.#grant(account, grant);
    };
    return this.reports.transition(reportId, point, 'hidden', point.decisionKey, finish);
  }

  decide(subject, target, value) {
    const { reportId, action, requestId } = captureReview(value, true, this.type);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), finishing = action === 'finish-hide';
      let point = await this.#point(reportId);
      // A post report never turns an ordinary Hide into a listing-wide action.
      if ((action === 'hide' && point.sourceBinding?.postRef) || (action === 'hide-listing' && !point.sourceBinding?.postRef)) throw this.#conflict();
      if (finishing && !['hiding', 'hidden'].includes(point.state)) throw this.#conflict();
      const key = finishing ? point.decisionKey : reportDecisionKey(account, action, requestId);
      const single = point.sourceBinding?.hideTarget === 'post';
      if (single || action === 'hide-post') {
        if (single && action === 'decline') point = await this.#declineRetiredPost(point, reportId, account, grant, key);
        else {
          if ((!single && point.state !== 'open') || (!finishing && action !== 'hide-post')) throw this.#conflict();
          point = await this.#hidePost(point, reportId, account, grant, key);
        }
        return { data: { report: { reportId, state: point.state } }, release: () => this.#review(reportId, point, account, grant) };
      }
      const source = await this.#source(point);
      const exactPublication = this.#applies(point, source), marked = source.moderationReceipt === reportId;
      const confirm = () => this.#review(reportId, point, account, grant, source);
      await confirm();
      if (['hidden', 'declined'].includes(point.state)) {
        if (point.decisionKey !== key) throw this.#conflict();
      } else if (action === 'decline') {
        if (marked || point.state === 'hiding' && exactPublication) throw this.#conflict();
        point = await this.reports.transition(reportId, point, 'declined', key, confirm);
      } else {
        if (!marked) {
          if (!exactPublication || source.moderationReceipt || point.state === 'hiding' && point.decisionKey !== key) throw this.#conflict();
          const confirmVisible = async (listingWrite = false) => {
            await confirm();
            await this.#withPost(account, point, source, { grant, listingWrite });
          };
          await confirmVisible();
          if (point.state === 'open') point = await this.reports.transition(reportId, point, 'hiding', key, confirmVisible);
          try {
            await this.listings.hide(this.#key(point), source, reportId, () => confirmVisible(true));
          } catch (error) {
            if (error?.code === 'NEARBY_CONFLICT') throw this.#conflict();
            if (error?.code?.startsWith(this.type.prefix)) throw error;
            throw this.type.fail('SAVE_UNKNOWN');
          }
        } else if (point.state !== 'hiding') throw this.#conflict();
        // A current reviewer can finish a committed Hide even after a republish.
        const finish = async () => {
          await this.#participants(reportId, point);
          if ((await this.#source(point)).moderationReceipt !== reportId) throw this.#conflict();
          if (this.podSource) await this.#observeOpenPod(point);
          await this.#grant(account, grant);
        };
        await finish();
        point = await this.reports.transition(reportId, point, 'hidden', point.decisionKey, finish);
      }
      if (point.state === 'hidden') {
        if (this.podSource) await this.listings.settleModeration(this.#key(point), point.sourceBinding.ownerBinding, point.listingId, reportId);
        else await this.listings.settleModeration(point.authorId, point.listingId, reportId);
      }
      return { data: { report: { reportId, state: point.state } }, release: () => this.#review(reportId, point, account, grant) };
    });
  }
}

function createNearbyReportService({ appEnv, cohortOnly = false, manifest, accountHistory, discovery, reports, now = Date.now }, kind, podSource) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !reports || typeof discovery?.allowsPair !== 'function' || typeof now !== 'function'
    || !exact(manifest, ['accounts']) || !Array.isArray(manifest.accounts) || manifest.accounts.length < 1 || manifest.accounts.length > 50) return null;
  const subjects = new Map(), accounts = new Set();
  for (const pair of manifest.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)
      || !discovery.allowsPair(pair.providerSubject, pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  return new NearbyListingReportService({ history: accountHistory, discovery, reports, subjects, now, kind, podSource });
}
export const createNearbyPlayerReportService = (options = {}) => createNearbyReportService(options, 'player');
export const createNearbyPodReportService = ({ registry, competitions, resolvePost, ...options } = {}) =>
  createNearbyReportService(options, 'pod', { registry, competitions, resolvePost });
