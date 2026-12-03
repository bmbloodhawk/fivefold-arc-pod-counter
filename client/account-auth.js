const firebaseConfig = {
  apiKey: "AIzaSyBiJM1zrA0riStcpG0r5035Etijn7TTrig",
  authDomain: "fivefold-arc-playtest.firebaseapp.com",
  projectId: "fivefold-arc-playtest",
  appId: "1:595885707998:web:0845f712f199d5a4fce84f",
};

let auth;
async function firebaseAuth() {
  if (auth) return auth;
  const [{ initializeApp }, { getAuth }] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js"),
  ]);
  auth = getAuth(initializeApp(firebaseConfig)); return auth;
}

export async function googleAccountToken() {
  const { GoogleAuthProvider, signInWithPopup } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  const credential = await signInWithPopup(await firebaseAuth(), new GoogleAuthProvider());
  return credential.user.getIdToken();
}

export async function currentAccountToken() {
  const user = (await firebaseAuth()).currentUser;
  return user ? user.getIdToken() : null;
}

// Firebase restores persisted credentials asynchronously. Wait for that first
// state notification before deciding that a freshly opened app is a guest.
export async function restoredAccountToken() {
  const { onAuthStateChanged } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  const instance = await firebaseAuth();
  const user = await new Promise((resolve, reject) => {
    let unsubscribe;
    unsubscribe = onAuthStateChanged(instance, account => {
      unsubscribe?.();
      resolve(account);
    }, reject);
  });
  return user ? user.getIdToken() : null;
}

export async function signOutAccount() {
  const { signOut } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  await signOut(await firebaseAuth());
}

export async function emailAccountToken(email, password, create = false) {
  const { createUserWithEmailAndPassword, signInWithEmailAndPassword } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  const credential = create ? await createUserWithEmailAndPassword(await firebaseAuth(), email, password) : await signInWithEmailAndPassword(await firebaseAuth(), email, password);
  return credential.user.getIdToken();
}

export async function sendAccountPasswordReset(email) {
  const { sendPasswordResetEmail } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  await sendPasswordResetEmail(await firebaseAuth(), email);
}

// Read the existing project policy only to explain a rejected new password.
export async function validateAccountPassword(password) {
  const { validatePassword } = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
  return validatePassword(await firebaseAuth(), password);
}

// The injected loader keeps credential pairing testable without loading Firebase.
// Session keys and their captured User objects exist only in this reader's memory.
export function createAccountSessionReader({ load }) {
  let initialization, instance, unsubscribe, notification;
  let observedUser, observedUid, generation = 0, sessionKey;
  let disposed = false, failure;
  const waiting = new Set(), sessions = new WeakMap();
  const sessionError = (code, message) => Object.assign(new Error(message), { code });
  const disposedError = () => sessionError('ACCOUNT_SESSION_DISPOSED', 'The account session reader is closed.');
  const changedError = () => sessionError('ACCOUNT_SESSION_CHANGED', 'The account session changed. Try again.');
  const unavailableError = () => sessionError('ACCOUNT_SESSION_UNAVAILABLE', 'The account session is unavailable.');
  function active() {
    if (disposed) throw disposedError();
    if (failure) throw failure;
  }
  function stopListening() {
    const cleanup = unsubscribe; unsubscribe = null;
    try { cleanup?.(); } catch { /* A closed reader must remain closed even if listener cleanup fails. */ }
  }
  function fail(error) {
    if (disposed || failure) return;
    failure = error instanceof Error ? error : unavailableError();
    generation++; stopListening();
    for (const waiter of waiting) waiter.reject(failure);
    waiting.clear();
  }
  function observe(user) {
    const uid = user?.uid;
    if (user !== observedUser || uid !== observedUid) {
      observedUser = user; observedUid = uid; generation++;
      sessionKey = Object.freeze({});
    }
    return uid;
  }
  function snapshot(user) {
    observe(user);
    return { user, uid: observedUid, generation, sessionKey };
  }
  function current(captured) {
    if (disposed || failure || !instance) return false;
    try {
      const first = instance.currentUser;
      observe(first);
      const user = instance.currentUser;
      observe(user);
      const uid = observe(user);
      return !disposed && !failure && first === user
        && captured.user === user && captured.uid === uid
        && captured.generation === generation && captured.sessionKey === sessionKey;
    } catch { return false; }
  }
  function requireCurrent(captured) {
    active();
    if (!current(captured)) throw changedError();
  }
  async function initialize() {
    active();
    if (!initialization) initialization = Promise.resolve().then(async () => {
      try {
        const loaded = await load(); active();
        if (!loaded?.auth || typeof loaded.subscribe !== 'function') throw unavailableError();
        instance = loaded.auth; observe(instance.currentUser);
        const cleanup = loaded.subscribe(user => {
          if (disposed || failure) return;
          try {
            notification = snapshot(user);
            for (const waiter of waiting) waiter.resolve(notification);
            waiting.clear();
          } catch (error) { fail(error); }
        }, fail);
        if (typeof cleanup !== 'function') throw unavailableError();
        unsubscribe = cleanup;
        if (disposed || failure) stopListening();
        active();
      } catch (error) { fail(error); throw error; }
    });
    await initialization; active();
  }
  async function credentials(captured) {
    requireCurrent(captured);
    if (captured.user == null) return null;
    if (typeof captured.uid !== 'string' || !captured.uid || typeof captured.user.getIdToken !== 'function') throw unavailableError();
    let token;
    try { token = await captured.user.getIdToken(); }
    catch (error) { requireCurrent(captured); throw error; }
    requireCurrent(captured);
    if (typeof token !== 'string' || !token) throw unavailableError();
    const session = Object.freeze({ uid: captured.uid, token, sessionKey: captured.sessionKey });
    sessions.set(session, captured);
    return session;
  }
  return {
    async currentSession() {
      await initialize();
      return credentials(snapshot(instance.currentUser));
    },
    async restoredSession() {
      await initialize();
      active();
      const captured = await (notification ? Promise.resolve(notification)
        : new Promise((resolve, reject) => waiting.add({ resolve, reject })));
      return credentials(captured);
    },
    isCurrent(session) {
      const captured = session && typeof session === 'object' ? sessions.get(session) : null;
      return Boolean(captured && current(captured));
    },
    dispose() {
      if (disposed) return;
      disposed = true; generation++; stopListening();
      for (const waiter of waiting) waiter.reject(disposedError());
      waiting.clear();
    },
  };
}

const accountSessionReader = createAccountSessionReader({ load: async () => {
  const [instance, { onAuthStateChanged }] = await Promise.all([
    firebaseAuth(), import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js"),
  ]);
  return { auth: instance, subscribe: (next, error) => onAuthStateChanged(instance, next, error) };
} });

export async function currentAccountSession() { return accountSessionReader.currentSession(); }
export async function restoredAccountSession() { return accountSessionReader.restoredSession(); }
export function isAccountSessionCurrent(session) { return accountSessionReader.isCurrent(session); }
