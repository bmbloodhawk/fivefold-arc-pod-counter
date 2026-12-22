import { introductionReportReasons } from './public-introduction-report-request.mjs?v=18';

const retired = error => ['INTRODUCTION_REPORT_AUTH', 'INTRODUCTION_REPORT_STALE', 'INTRODUCTION_AUTH', 'INTRODUCTION_STALE',
  'COME_PLAY_REPORT_AUTH', 'COME_PLAY_REPORT_STALE', 'NEARBY_PLAYER_REPORT_AUTH', 'NEARBY_PLAYER_REPORT_STALE',
  'NEARBY_POD_REPORT_AUTH', 'NEARBY_POD_REPORT_STALE'].includes(error?.code);

export function mountIntroductionReport({ root, handle, source, postText, reference, openIntroduction, comePlay = false, nearbyPlayer = false,
  nearbyPod = false, isCurrent = () => true, onBack, onUnavailable }) {
  const nearby = nearbyPlayer || nearbyPod;
  const postSource = nearbyPod && Object.hasOwn(source ?? {}, 'postRef');
  const [kind, sourceField, route, fragment, unknown] = nearby
    ? ['listing', 'listingId', nearbyPod ? 'nearby/pod-reports' : 'nearby/player-reports',
      nearbyPod ? '#nearby-pod-report=' : '#nearby-player-report=', nearbyPod ? 'NEARBY_POD_REPORT_UNKNOWN' : 'NEARBY_PLAYER_REPORT_UNKNOWN']
    : comePlay ? ['announcement', 'comePlayId', 'come-play-reports', '#come-play-report=', 'COME_PLAY_REPORT_UNKNOWN']
      : ['introduction', 'introductionId', 'introduction-reports', '#introduction-report=', 'INTRODUCTION_REPORT_UNKNOWN'];
  const unavailable = 'This ' + kind + ' report is unavailable.';
  const stateMessage = { hidden: kind[0].toUpperCase() + kind.slice(1) + ' hidden.', declined: 'Report declined.' };
  const postHidden = 'Post hidden from Nearby. The Pod listing and other posts are unchanged.';
  const doc = root.ownerDocument, win = doc.defaultView;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  // Old buttons can still have a queued click after a refresh or retirement.
  let generation = 0;
  const button = (label, action, style) => {
    const el = node('button', label), created = generation;
    el.type = 'button';
    if (style) el.className = style;
    el.addEventListener('click', () => { if (created === generation && current()) action(); });
    return el;
  };
  const focus = el => { if (!doc.hidden) el?.focus({ preventScroll: true }); };
  const panel = node('section'), status = node('p'), body = node('div');
  panel.className = 'nearby-view';
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  if (source) {
    const heading = node('h3', postSource ? 'Report public Pod post' : 'Report ' + kind);
    heading.tabIndex = -1;
    panel.append(heading);
  }
  panel.append(status, body);
  root.append(panel);
  if (source) focus(panel.querySelector('h3'));

  let closed = false, available = false, publicReview = false, loading = false, writing = false, confirming = false;
  let selectedReason, pending, report, publication, receipt, reader;
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  function back() {
    if (confirming && !writing && !pending) { confirming = false; render(); focus(body.querySelector('button')); }
    else if (canClose()) onBack?.();
    return true;
  }
  function canClose() {
    if (!writing && !pending) return true;
    status.textContent = writing ? 'Wait for the current action to finish.'
      : 'The action may have worked. Retry the same action or leave without checking.';
    focus(body.querySelector('button') ?? status);
    return false;
  }
  let contextController;
  function stopContext() {
    const controller = contextController;
    contextController = undefined;
    controller?.abort();
  }
  function watchContext() {
    const controller = contextController = new AbortController();
    return { signal: controller.signal, retire() {
      if (controller !== contextController) return;
      stopContext();
      publication = undefined;
      confirming = false;
      if (attached()) render();
    } };
  }
  function close() {
    if (closed) return;
    closed = true; stopContext(); reader?.close(); handle.close();
    panel.remove();
  }
  function submissionForm() {
    const form = node('form'), group = node('fieldset');
    form.method = 'post'; form.action = '/api/community/' + route + '/submit';
    group.append(node('legend', 'Reason (required)'));
    for (const [reason, title] of Object.entries(introductionReportReasons)) {
      const choice = node('input'), label = node('label');
      choice.type = 'radio'; choice.name = 'reason'; choice.value = reason; choice.required = true;
      choice.checked = reason === selectedReason;
      choice.addEventListener('change', () => { selectedReason = reason; });
      label.className = 'introduction-report-choice';
      label.append(choice, node('span', title));
      group.append(label);
    }
    const submit = node('button', 'Submit report');
    submit.type = 'submit';
    form.append(group, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!Object.hasOwn(introductionReportReasons, selectedReason)) return;
      void write('submit', Object.freeze({ [sourceField]: source[sourceField], publicationRevision: source.publicationRevision,
        ...(nearby ? { areaId: source.areaId } : {}), ...(postSource ? { postRef: source.postRef } : {}),
        reason: selectedReason, requestId: win.crypto.randomUUID() }));
    });
    return form;
  }
  function decision(action) {
    if (action === 'hide-post' && (!publication || confirming !== action || !report?.canHidePost)) return;
    if (action === 'hide-listing' && (!publication || confirming !== action || !report?.canHide)) return;
    void write('decide', Object.freeze({ reportId: reference.reportId, action,
      ...(action === 'finish-hide' ? {} : { requestId: win.crypto.randomUUID() }) }));
  }
  function confirmHide(action) {
    confirming = action;
    render(); focus(body.querySelector('button'));
  }
  function render() {
    generation++;
    body.replaceChildren();
    const actions = node('div'); actions.className = 'nearby-actions';
    let escalation;
    if (writing) return;
    if (pending) {
      actions.append(button('Retry same action', () => void write(pending.operation, pending.input, true)),
        button('Leave without checking', () => { pending = null; onBack?.(); }));
    } else if (receipt && source) {
      const label = node('label', 'Report review link'), link = node('input');
      label.className = 'select-field'; link.type = 'url'; link.readOnly = true;
      link.value = win.location.origin + win.location.pathname + fragment + receipt.reportId;
      label.append(link);
      if (publicReview) {
        const details = node('details');
        details.append(node('summary', 'Review link'), label);
        body.append(node('p', postSource ? 'Fivefold Arc reviewers can find your report in the app. You don’t need to send them a link.'
          : 'Designated moderators can find your report in the app. You don’t need to send the link.'), details);
      } else body.append(label);
    } else if (available && source) {
      if (postSource) {
        if (typeof postText === 'string' && postText.trim() && postText.length <= 500) {
          const quote = node('blockquote', postText);
          quote.className = 'pod-group-text';
          body.append(quote);
        }
        body.append(node('p', 'Designated reviewers at Fivefold Arc can see your reason and the public post while it’s available. Pod admins don’t automatically see your report or who submitted it. Private Pod discussions stay private.'));
      }
      body.append(submissionForm());
    } else if (report) {
      const post = nearbyPod && !!report.postRef;
      if (post) body.append(node('h4', 'Reported public Pod post'));
      body.append(node('p', 'Reason'), node('p', introductionReportReasons[report.reason]));
      if (report.canFinishHide && !loading) {
        const finish = report.hideTarget === 'post' ? 'Finish hiding post' : nearbyPod ? 'Finish hiding entire listing' : 'Finish hide';
        actions.append(button(finish, () => decision('finish-hide')));
      } else if (!report.hidePending && !stateMessage[report.state] && !loading) {
        if (publication) {
          const card = node('article'); card.className = post ? 'nearby-card nearby-report-post' : 'nearby-card';
          if (post) {
            const text = node('p', publication.text);
            text.className = 'pod-group-text';
            card.append(node('h4', publication.displayName), text);
          } else if (comePlay) {
            if (publication.kind === 'tournament') card.append(node('p', 'Tournament'));
            const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: publication.timeZone }).format(publication.startsAt);
            card.append(node('h4', publication.title), node('p', date + ' · ' + publication.timeZone));
            if (publication.venueCaption) card.append(node('p', publication.venueCaption));
          } else {
            const text = node('p', publication.introduction); text.className = 'pod-group-text';
            card.append(node('h4', publication.displayName), text);
            if (publication.locationLabel) {
              const location = node('p', publication.locationLabel); location.className = 'pod-group-text'; card.append(location);
            }
          }
          body.append(card);
        } else body.append(node('p', post ? 'The reported post is unavailable.' : 'The reported ' + kind + ' is unavailable.'));
        if (confirming) {
          const onlyPost = confirming === 'hide-post';
          body.append(node('p', onlyPost
            ? 'This permanently hides this post from Nearby. Pod members keep the original discussion. The listing and other posts stay visible.'
            : nearbyPod ? 'This hides the entire Pod listing and all its public posts from Nearby. Pod membership and private discussions stay unchanged.'
            : nearby ? 'Hiding removes this listing from Nearby.' : comePlay
            ? 'Hiding closes this public announcement.' : 'Hiding ends the reported publication and its current Follow links.'));
          const label = onlyPost ? 'Confirm hide post' : nearbyPod ? 'Confirm hide entire listing' : 'Confirm hide';
          actions.append(button('Cancel', back), button(label, () => decision(confirming)));
        } else if (nearbyPod) {
          if (post && publication && report.canHidePost) {
            actions.append(button('Hide post', () => confirmHide('hide-post'), 'primary-action'));
          }
          actions.append(button('Decline report', () => decision('decline'), 'secondary-action'));
          if (publication && report.canHide) {
            const more = node('details');
            more.append(node('summary', 'Serious or repeated violations'),
              node('p', 'Use this only when the entire Pod listing needs to come down.'),
              button('Hide entire listing', () => confirmHide(post ? 'hide-listing' : 'hide'), 'secondary-action'));
            escalation = more;
          }
        } else {
          if (publication && (!nearby || report.canHide)) actions.append(button('Hide ' + kind, () => confirmHide('hide')));
          actions.append(button('Decline report', () => decision('decline')));
        }
      }
    }
    if (!pending) {
      if (source) actions.append(button(postSource ? 'Back to public posts' : nearby ? 'Back to Nearby' : 'Back to ' + kind, back));
      else if (available && !loading && !confirming && !receipt) actions.append(button('Refresh report', () => void load(), nearbyPod ? 'text-action' : undefined));
    }
    if (actions.childElementCount) body.append(actions);
    if (escalation) body.append(escalation);
  }
  async function load() {
    if (!current() || !available || loading || writing || pending) return;
    stopContext(); report = publication = undefined;
    confirming = false; loading = true; status.textContent = 'Opening report…'; render();
    try {
      const data = await handle.detail(reference.reportId);
      if (!current()) return;
      report = data.report;
      const onlyPost = report.hideTarget === 'post';
      const stalePost = onlyPost && report.state === 'open' && !report.hidePending && !report.canFinishHide;
      status.textContent = stalePost ? 'The post changed before it could be hidden. You can decline this report.'
        : onlyPost ? report.hidePending || report.canFinishHide ? 'Hiding this post is pending.' : postHidden
        : report.hidePending ? 'A previous hide is pending. Refresh when the listing is available.'
        : report.canFinishHide ? 'A previous hide is pending.' : stateMessage[report.state] ?? 'Checking the reported ' + kind + '…';
      render();
      if (stalePost || report.state !== 'open' || report.canFinishHide || report.hidePending) return;
      if (nearby || comePlay) {
        const watch = nearbyPod && report.postRef ? watchContext() : undefined;
        const context = await handle.context(nearby ? report.reportId : report.comePlayId, watch);
        if (!watch?.signal.aborted && current() && context.publicationRevision === report.publicationRevision) {
          if (nearbyPod && report.postRef) {
            if (context.post?.postRef === report.postRef) publication = { displayName: context.card.displayName, text: context.post.text };
          } else if (!context.post) publication = context.card;
        }
      } else {
        reader = openIntroduction();
        if (!await reader.opened || !current()) return;
        const { introduction } = await reader.read(report.introductionId);
        if (current() && reader.isCurrent() && introduction.publicationRevision === report.publicationRevision) publication = introduction;
      }
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      if (!report) status.textContent = unavailable;
    } finally {
      if (!publication) stopContext();
      reader?.close(); reader = undefined; loading = false;
      if (current()) {
        if (report?.state === 'open' && !report.hideTarget && !report.canFinishHide && !report.hidePending) status.textContent = '';
        render();
      }
    }
  }
  async function write(operation, input, retry = false) {
    if (!current() || writing || loading || pending && !retry) return;
    const onlyPost = retry ? pending.onlyPost : input.action === 'hide-post' || input.action === 'finish-hide' && report?.hideTarget === 'post';
    stopContext(); publication = undefined;
    writing = true; confirming = false;
    status.textContent = operation === 'submit' ? 'Submitting report…' : 'Saving decision…';
    render();
    try {
      const data = await (retry ? handle.retry() : handle[operation](input));
      if (!current()) return;
      pending = null; receipt = data.report; report = publication = undefined;
      status.textContent = source ? 'Report submitted.' : onlyPost ? postHidden : stateMessage[receipt.state];
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      pending = error.code === unknown ? { operation, input, onlyPost } : null;
      report = publication = undefined;
      if (source && !pending) available = false;
      status.textContent = onlyPost && !pending
        ? 'Could not confirm the post was hidden. Refresh the report to check its current status.'
        : error.message || unavailable;
    } finally { writing = false; if (current()) { render(); focus(status); } }
  }
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      available = !!capability; publicReview = capability?.syntheticOnly === false;
      if (!current()) return;
      if (!available) { status.textContent = unavailable; render(); }
      else if (source) { status.textContent = ''; render(); }
      else await load();
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      status.textContent = unavailable; render();
    }
  })();
  status.textContent = 'Opening report…';
  return { ready, close, canClose, back };
}
