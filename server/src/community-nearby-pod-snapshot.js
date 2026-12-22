import { digest } from './competition-values.js';

// Only these two read paths can keep an idle Nearby Pod snapshot open.
// No original text, report details or request object survives in this closure.
function nearbyPodCheck({ authorization, verifySubject, subject, target, service, posts, references, input, expected }) {
  const request = Object.freeze({ headers: Object.freeze({ authorization }) });
  return async () => {
    if (await verifySubject(request) !== subject || !service.allowsSubject(subject)) return false;
    let proof;
    const capture = value => { proof = value; };
    const result = posts
      ? await posts.read(subject, target, structuredClone(input), undefined, references, capture)
      : await service.context(subject, target, structuredClone(input), { captureGrant: capture });
    return result.accountId === target && typeof proof === 'string' && digest([proof, result.data]) === expected;
  };
}

export function monitorNearbyPod(register, options, result, proof) {
  if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof) || result.accountId !== options.target) {
    throw new TypeError('Missing Pod access proof.');
  }
  register(nearbyPodCheck({ ...options, expected: digest([proof, result.data]) }));
}
