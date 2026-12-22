import { attachSelectedAudience } from './pod-group-request.mjs?v=36';
import { exactPublicObject as exact } from './public-card-request.mjs?v=3';

export const storeReferenceRoute = '/api/community/store-references';
export const storeReferenceUnavailable = 'That venue event link is unavailable.';
const meetupEntryRepresentation = 'meetup-entry-v1';
const fixtureId = value => typeof value === 'string' && /^fixture-[A-Za-z0-9_-]{1,80}$/.test(value);
const podId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const planId = value => typeof value === 'string' && /^plan_[A-Za-z0-9_-]{1,100}$/.test(value);
const eventId = value => typeof value === 'string' && /^event_[A-Za-z0-9_-]{1,100}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;

export function parseStoreReference(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  let link;
  try { link = JSON.parse(text); } catch { return null; }
  const keys = ['organizationId', 'venueId', 'grantId', 'venueLinkId'];
  if (!exact(link, [...keys, 'source']) || !keys.every(key => fixtureId(link[key]))) return null;
  const { source } = link;
  if (exact(source, ['kind', 'podId', 'planId']) && source.kind === 'meetup' && podId(source.podId) && planId(source.planId)) return link;
  if (exact(source, ['kind', 'eventId']) && source.kind === 'tournament' && eventId(source.eventId)) return link;
  return null;
}

export async function resolveStoreReference(link, { accountToken, targetAccountId, expectedRevision, lease, fetchImpl = fetch }) {
  const unavailable = () => new Error(storeReferenceUnavailable);
  const { source } = link, exactMeetup = expectedRevision !== undefined;
  if (exactMeetup && (source.kind !== 'meetup' || !revision(expectedRevision) || expectedRevision > 128)) throw unavailable();
  const response = await fetchImpl(storeReferenceRoute, {
    method: 'POST', cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error',
    headers: { authorization: 'Bearer ' + accountToken, 'x-account-target': targetAccountId, 'content-type': 'application/json',
      ...(exactMeetup ? { 'x-store-reference-representation': meetupEntryRepresentation,
        ...(lease ? { 'x-pod-audience': '1' } : {}) } : {}) },
    body: JSON.stringify(exactMeetup ? { ...link, expectedRevision } : link)
  });
  if (response.status !== 200) throw unavailable();
  const text = await response.text();
  if (text.length > 4096) throw unavailable();
  const value = JSON.parse(text);
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== targetAccountId
    || !exact(value.data, ['reference', ...(exactMeetup ? ['entry'] : [])])) throw unavailable();
  const { reference, entry } = value.data;
  if (source.kind === 'meetup' && exact(reference, ['podId', 'planId', 'revision'])
    && reference.podId === source.podId && reference.planId === source.planId && revision(reference.revision)) {
    if (!exactMeetup) return reference;
    if (reference.revision === expectedRevision && entry?.id === reference.planId && entry.kind === 'meetup'
      && entry.revision === expectedRevision && entry.content?.status === 'scheduled') {
      const audience = response.headers?.get?.('x-pod-audience');
      if (audience != null) {
        if (lease?.targetAccountId !== targetAccountId) throw unavailable();
        try { attachSelectedAudience(value, lease, audience); }
        catch { throw unavailable(); }
      }
      return value;
    }
  }
  if (source.kind === 'tournament' && exact(reference, ['eventId', 'version'])
    && reference.eventId === source.eventId && revision(reference.version)) return reference;
  throw unavailable();
}
