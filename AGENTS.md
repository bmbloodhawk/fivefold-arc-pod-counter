# Engineering approach

Use the simplest maintainable implementation that satisfies the agreed behavior and normal consumer-app security and privacy requirements. This applies to current work and all future features.

- Reuse the existing services and established primitives. Add a dependency, abstraction, workflow or service only to solve a demonstrated current need. Explain the simpler alternative and why it is insufficient in the change notes.
- Prefer a clear canonical data model, one consistent server-side authorization path and database-supported atomic operations. Avoid overlapping sources of truth and repeated coordination layers.
- Keep validated sign-in, server-side permission checks, input validation, protected secrets and transport, sensible abuse limits, and correct blocking, history, export and deletion behavior. Simplicity does not remove these requirements.
- Implement one complete user flow at a time. Add complexity when an agreed feature or measured constraint requires it; do not build speculative frameworks or future-scale machinery.
- Measure database calls and user-visible latency, and check the actual phone flow. Do not infer performance from code size or claim device behavior from synthetic tests.

Preserve unrelated work and settled requirements. Continue reversible preparation autonomously; consequential external actions retain their existing explicit approval gates.
