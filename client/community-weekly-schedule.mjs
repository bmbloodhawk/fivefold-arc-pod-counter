import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { availabilityIds } from './nearby-preferences.mjs?v=2';

const messages = {
  AUTH: 'Sign in to check your private schedule.', STALE: 'Reopen Nearby with your current account.',
  BUSY: 'Finish the current schedule change first.', INPUT: 'Check your weekly times.',
  CONFLICT: 'The account schedule changed. Refresh it before trying again.',
  UNKNOWN: 'The schedule may have changed. Retry the same change to check.',
  UNAVAILABLE: 'Could not verify the account schedule.',
};
const failure = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
function valid(value) {
  return exact(value, ['revision', 'slots']) && Number.isSafeInteger(value.revision) && value.revision >= 0
    && (value.slots === null || Array.isArray(value.slots) && value.slots.length <= availabilityIds.length
      && new Set(value.slots).size === value.slots.length && [...value.slots].every(slot => availabilityIds.includes(slot)));
}
function verify(value) {
  if (!valid(value) || !value.revision && value.slots !== null) throw failure('UNAVAILABLE');
}

export function createWeeklyScheduleRequest(options) {
  const transport = createPublicCardRequest(options, { route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL',
    messages, resolveRetryConflict: true });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    return { ...handle,
      week: () => call('weekly-schedule', {}, verify),
      setWeek(value) {
        if (!valid(value) || !Number.isSafeInteger(value.revision + 1)) throw failure('INPUT');
        const revision = value.revision;
        const slots = value.slots === null ? null : availabilityIds.filter(id => value.slots.includes(id));
        return call('set-weekly-schedule', { revision, slots }, data => {
          verify(data);
          if (data.revision !== revision + 1 || JSON.stringify(data.slots) !== JSON.stringify(slots)) throw failure('UNAVAILABLE');
        }, true);
      },
    };
  } };
}
