# Community trial on fictional data

The local build defaults to social access off. No deployment or change to hosted settings is authorized by this document.

## Before proposing a trial

1. Compare the candidate and current staging revision, configuration names, storage namespaces and rollback support. Confirm the service is isolated from public traffic and existing testers. Never copy provider IDs, credentials, access keys or private posts into evidence.
2. Confirm that approved test identities, their staging accounts, Pods and meetups already exist and contain disposable data only. Check ownership and membership independently. The parser validates shape and agreement, but cannot certify that accounts or content are fictional. An approved roster does not make a shared database disposable.
3. Estimate the impact on existing Nearby access. Replacing the Nearby roster changes who can discover whom. Check older clients and in-flight work. Do not mix workers using different settings, keys or older message formats.
4. Present the exact revision, service, setting names, test scope, cost limit and rollback revision to the owner before pushing or changing anything. A staging push may trigger deployment. Keep a code deployment with access disabled separate from any later trial activation.

## Activation conditions

- APP_ENV must be staging. COMPETITIONS_ENABLED must be true. POD_CONVERSATION_MODE, POD_FEED_MODE and POD_NEARBY_STAGING_MODE must each be on.
- POD_NEARBY_STAGING_COHORT contains 2–8 distinct provider and account pairs, 1–8 Pods, 1–8 plans belonging to listed Pods, and only the built-in fictional areas fixture-salem and fixture-salem-south, singly or together. Use the exact schema in [the parser](../server/src/community-nearby-staging.js).
- POD_COMMUNITY_SOCIAL_MODE must be synthetic. POD_COMMUNITY_SOCIAL_SCOPE must independently match the approved parsed Nearby roster, including array order. Keep POD_COMMUNITY_PUBLIC_MODE and POD_COMMUNITY_WEB_PUSH_MODE off. A Public personal post can still be seen within the trial.
- POD_COMMUNITY_AUDIENCE_KEY and POD_COMMUNITY_CURSOR_KEY are separate 32-byte keys in canonical unpadded base64url. Each purpose needs the same stable value across workers. Manage them only in the approved service secret store.
- Verify staging account history and both storage adapters, the registry, export and erasure support. Keep unrelated switches unchanged. No fixture sign-in stubs belong on a hosted service.

## Verify an approved roster in place

Render’s connector lists setting names without returning their values. To avoid duplicating private identifiers, the staging service accepts a SHA-256 fingerprint in the existing POD_COMMUNITY_SOCIAL_SCOPE setting as an alternative to the full approved JSON. The fingerprint binds every participant, Pod, plan and area in order. It cannot authenticate a player.

1. With Social off, set POD_COMMUNITY_SOCIAL_MODE to preflight on the approved staging service. This mode keeps Social off. Check the private service log for Community staging preflight on the expected deployment. It reports verified counts and, on success, the fingerprint. Do not paste the fingerprint or raw roster in shared evidence.
2. Verify the counts and intended group independently. A valid roster requires a known owner for each Pod, current eligible members and a future scheduled meetup with its original host. An expired plan, an unrelated member or a storage error requires review. Do not add people to the trial to clear a failed check.
3. For an approved activation, set POD_COMMUNITY_SOCIAL_SCOPE to the exact fingerprint and POD_COMMUNITY_SOCIAL_MODE to synthetic with the two stable keys specified above. Never regenerate the approved value as part of startup. A changed roster closes access. The pinned mode repeats the eligibility check at startup with a 15-second deadline. If eligibility lapses, including when a meetup passes, Social stays paused on restart. This check does not replace runtime permissions.
4. Verify the revision, capability, outside account and participant behavior. To pause, set POD_COMMUNITY_SOCIAL_MODE to off and retain both keys and all privacy services.

## Evidence for a later approved trial

Start with a Friends post from a phone. Verify absence before acceptance, presence after acceptance and loss of access on removal from another session. Verify a nonparticipant still gets only their authorized Pod experience. Check old private discussions after a visibility change. Test availability and withdrawal of a shared deck on a second device. Verify blocked contact and report history. Record request counts, latency, worker consistency and installed-client behavior. Keep private content out of logs. Stop at any unexpected audience, missing withdrawal, broken account operation or unbounded cost.

## Pause and recovery

Remove the social activation switch across all workers under the approved rollback plan. Preserve the current privacy-capable code, account services, storage and both Pod keys. Confirm a Pod reconnect and the next page of Pod history work on a second worker with a receipt and cursor issued before the pause. Removing or rotating either key can interrupt existing sessions. A valid key pair alone cannot enable Social. Confirm that capability closes, existing unavailable decisions still restrict discovery when Nearby is enabled, and personal data remains exportable and erasable. A pause does not remove prior posts, change the Nearby roster, erase devices or retract copies. Returning to an older binary can strand retained data or make pending messages unreadable. Verify compatibility before any binary rollback. Do not delete accounts or records as part of rollback.

## Reproduce locally

From the repository root run `node --test server/test/community-social-rehearsal.test.js`. The executable test runs two child processes with isolated fixture settings and loopback storage. One publishes a private note and the next verifies access is closed, exports the note and removes only the disposable author. The other checks cover configuration, missing dependencies, schedules and deck lists. These checks cannot establish provider behavior, real-world cost or phone acceptance.
