# Community local release notes

The candidate keeps the staging switches off by default. Production, Store access and subscriptions are unchanged. Run automated checks with Node 24 and the locked root and server dependencies. Use isolated local accounts for rehearsals. A passing local run supplies no evidence of live sign-in, delivery or installed app behavior.

## Nearby

Both listing editors and both browse tabs share a Monday–Sunday grid of morning, afternoon and evening. A match uses deck expectations and overlapping local slots. Cards show up to three shared times and the remaining count. Fast schedule changes share a single ranking request. Each card retains both Challenge paths.

The current pilot requires the existing server-verified cohort of up to eight accounts, Pods, plans and areas. Keep POD_NEARBY_STAGING_MODE off until the scope has been approved. All existing prerequisites in community-nearby-staging.js remain in force. A fictional cohort lets both people and Pods pick from the configured fictional areas without a location request.

A real-town cohort uses only reviewed town IDs, such as us-or-salem. Mixed fictional and real areas are refused. The main document can allow same-origin geolocation only during the real-town pilot or the explicit loopback test. A person must turn on discoverability, permit a one-time reading and preview the town before publishing. The browser compares configured postal centers within 25 km. This cutoff limits distant assignments and does not represent a player distance filter. Postal names can differ from municipal boundaries. No nearby town or a denied reading leaves the person private. The Pod owner chooses the Pod's playing area independently. A city or ZIP lookup for browsing stays on the device. Only the town ID enters Nearby data. A shared area is followed by compatibility ranking, never exact distance between people.

The compressed town index adapts the [GeoNames U.S. postal download](https://download.geonames.org/export/zip/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The build groups U.S. postal places by state and name and rounds postal centers to two decimals. To refresh locally, extract US.txt and run `node scripts/refresh-nearby-towns.mjs path/to/US.txt`. Review changed IDs before replacing a catalog. No geocoder service is contacted at runtime.

## Public Community

POD_COMMUNITY_PUBLIC_MODE must separately equal on. POD_COMMUNITY_PUBLIC_GAMES is a JSON array of objects with podId, planId and areaId, each matching the approved Nearby scope. Mapping a plan does not publish it. The original current host previews and publishes the exact card. Accounts still need current sign-in and a saved profile. Only the pilot population can use these routes. A public report requires separate persisted reviewer grants for moderator actions. Never award those grants from cohort membership. Private Pod reports stay with Pod admins.

A public game uses the normal attendance records. A guest requests an individual seat. The host controls admission, and private directions require confirmation. An edited time holds the seat until reconfirmation on the updated published card. A saved link to a blocked or unpublished card permits withdrawal of a bound seat without revealing the meetup. A tournament continues to use tournament registration. Blocking hides discovery and direct interactions, leaving shared Pod discussions intact. Following an introduction never grants Pod access. Withdrawal and republication require a fresh follow.

Playing Now is voluntary. A new status lasts two hours. Renewal replaces the old link, and an exact retry retains its original deadline. Old five-minute records keep their existing expiry. Neither a table connection nor a scheduled event creates a declaration.

## Optional alerts

The inbox remains available without notification permission. Each account can explicitly enroll one device at a time for new eligible Pod challenges, private invitations, mentions and replies to its own posts. A separate device signal follows a fresh eligible inbox transition. There is no catch-up from history. Existing Pod opt-ins, mute, marking read, source availability and account identity are checked before sending. Playing Now suppresses delivery. The worker skips its own banner while the app is visible. Browser and OS behavior still needs device verification.

For an approved pilot only, the server requires the Nearby cohort, POD_COMMUNITY_UPDATES_MODE on, POD_COMMUNITY_WEB_PUSH_MODE on, and a matching VAPID pair in POD_WEB_PUSH_PUBLIC_KEY and POD_WEB_PUSH_PRIVATE_KEY with a mailto address in POD_WEB_PUSH_CONTACT. New key creation, contact setup and provider delivery are separate live decisions. Never commit key material, subscription endpoints, account lists or provider subjects. The server uses web-push for standards-based VAPID signing and transport, avoiding custom cryptography. It sends an empty signal to supported browser push services. The worker supplies fixed text. Turning alerts off clears the endpoint. Account erasure fences late writes. Export contains settings only.

## Recovery

For an approved pilot, stop alerts first and put Updates in read mode before pausing new public activity. Keep the same database namespace and privacy owners. Coordinate any existing seats or active listings before removing access. Stop the public mode and then Nearby. Verify disabled capabilities, preserved private history and retained export and erasure. A deployment rollback must keep readers for the weekly choices, town IDs, public seat references, two-hour declarations, preference timestamps and device cleanup. After any new-format writes, use this compatible build with features off or a forward fix. An older server that cannot read those records is unsafe. Do not reset the database.

Before wider release, check the actual staging accounts, real provider sign-in, phone timing and installed-app upgrade, location permission and denial, moderator actions, and push delivery and revocation with separate authorization. A production deployment requires its own approval.
