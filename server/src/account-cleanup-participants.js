import { AccountDeletion } from './account-deletion.js';
import { PodGroupRegistry } from './pod-group-registry.js';
import { TrackerSetupStore } from './tracker-setup-store.js';
import { TrackerSetupLifecycle } from './tracker-owned-service.js';
import { CommunityInboxStore } from './community-inbox-store.js';

const unconfirmed = () => new Error('Account cleanup was not confirmed.');

function confirmReceipt(value, expected) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Reflect.ownKeys(value).length !== Object.keys(expected).length) throw unconfirmed();
  for (const [key, wanted] of Object.entries(expected)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.is(field.value, wanted)) throw unconfirmed();
  }
}

// Only the coordinator gets the callbacks. It supplies the frozen journal binding after
// acknowledging lease closure, including when resuming an older operation past that phase.
export function createAccountDeletionWithCleanup({ accountHistory, competitionEraser, registry, setups, inbox, now, retainedReports = [], pushDevices } = {}) {
  if (!(registry instanceof PodGroupRegistry) || typeof registry.eraseAuthor !== 'function'
    || !(setups instanceof TrackerSetupStore) || typeof setups.eraseAccount !== 'function'
    || !(inbox instanceof CommunityInboxStore) || typeof inbox.eraseAccount !== 'function' || inbox.store !== registry.store) {
    throw new TypeError('Account cleanup requires the author registry, tracker store and same-scope inbox.');
  }
  return new AccountDeletion({
    accountHistory, competitionEraser, now, requireCleanupParticipants: true, retainedReports, pushDevices,
    async retainedFollowCleanup(fixed) {
      confirmReceipt(await registry.erasePrivateFollows(fixed.targetAccountId), { erased: true });
      return { participant: 'privateFollows', ...fixed, erased: true };
    },
    retainedFollowPending: fixed => registry.hasPendingPrivateFollows(fixed.targetAccountId),
    cleanupParticipants: {
      async authorContent(fixed) {
        for (const reports of retainedReports) await reports.erase(fixed.targetAccountId);
        // One bounded batch. An incomplete result leaves the journal pending for explicit resume.
        confirmReceipt(await registry.eraseAuthor(fixed.targetAccountId), { erased: true });
        return { participant: 'authorContent', ...fixed, erased: true };
      },
      async trackerAccount(fixed) {
        const request = Object.freeze({ intentId: fixed.deletionId, kind: 'account', accountId: fixed.targetAccountId });
        const lifecycle = new TrackerSetupLifecycle({
          setups,
          resolveIntent: id => id === fixed.deletionId ? { ...request, terminal: true } : null,
        });
        const result = await lifecycle.erase(request);
        const revision = Object.getOwnPropertyDescriptor(result ?? {}, 'revision')?.value;
        if (!Number.isSafeInteger(revision) || revision < 0) throw unconfirmed();
        confirmReceipt(result, { ...request, revision, erased: true });
        return { participant: 'trackerAccount', ...fixed, erased: true };
      },
      async communityInbox(fixed) {
        if (pushDevices) await pushDevices.erase(fixed.targetAccountId);
        confirmReceipt(await inbox.eraseAccount(fixed.targetAccountId), { erased: true });
        return { participant: 'communityInbox', ...fixed, erased: true };
      },
    },
  });
}
