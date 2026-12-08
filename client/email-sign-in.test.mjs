import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { afterEach } from 'node:test';
import { createContext, runInContext, Script } from 'node:vm';
import { createAccountSessionReader } from './account-auth.js';

const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const handlerStart = app.indexOf("emailSignInFields.addEventListener('keydown'");
const source = sourceFunction('signInWithEmailPassword') + '\n' +
  (handlerStart < 0 ? '' : app.slice(handlerStart, app.indexOf("emailSignInButton.addEventListener('click'")));
const submitSource = app.match(/^myGamesDialog\.querySelector\('form'\).*$/m)?.[0];
assert.ok(submitSource, 'The actual autofill form submit handler must remain mounted.');
function sourceFunction(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(app);
  assert.ok(match, `Actual ${name} must remain mounted.`);
  for (let end = app.indexOf('}', match.index); end >= 0; end = app.indexOf('}', end + 1)) {
    const text = app.slice(match.index, end + 1);
    try { new Script(`(${text})`); return text; } catch { /* Include complete nested blocks. */ }
  }
  assert.fail(`Complete source for ${name} is required.`);
}
const ownedReaders = new Set();
afterEach(() => { for (const reader of ownedReaders) reader.dispose(); ownedReaders.clear(); });

function fixture(authenticate = async () => 'fixture-token') {
  let keydown, formSubmit, notification, context;
  const result = { attempts: 0, completions: 0, closes: 0, session: null };
  const auth = { currentUser: null };
  const reader = createAccountSessionReader({ load: async () => ({ auth, subscribe(next) { notification = next; next(auth.currentUser); return () => {}; } }) });
  ownedReaders.add(reader);
  const emit = user => { auth.currentUser = user; notification?.(user); };
  reader.subscribeInvalidation(() => {
    context.accountHostEpoch++; context.accountViewGeneration++; context.awardProfileEpoch++;
    context.personalSession = null;
  });
  const pairedAuthentication = async (...args) => {
    result.attempts++;
    let token;
    const credentialUser = { uid: 'account_A', getIdToken: async () => token };
    token = await authenticate(...args);
    if (!auth.currentUser) emit(credentialUser);
    return reader.currentSession(credentialUser);
  };
  context = createContext({
    accountEmail: { value: 'player@example.invalid' }, accountPassword: { value: 'fixture-password' },
    emailSignInFields: { hidden: false, addEventListener(type, handler) { if (type === 'keydown') keydown = handler; } },
    emailSignInButton: { disabled: false, textContent: 'Sign in with email' },
    myGamesDialog: { open: true, querySelector: selector => ({ addEventListener(type, handler) { if (selector === 'form' && type === 'submit') formSubmit = handler; } }), close() { result.closes++; } },
    myGamesStatus: { textContent: '' },
    accountHostEpoch: 0, accountViewGeneration: 0, awardProfileEpoch: 0, profileLoadAttempt: 0, accountSignInIntent: null, personalSession: null, profileSignInUI: null,
    renderAccountRecovery() {},
    currentAccountSession: () => reader.currentSession(), isAccountSessionCurrent: session => reader.isCurrent(session),
    accountRecoveryError: code => Object.assign(new Error('This account screen changed.'), { code }),
    emailAccountSession: pairedAuthentication, googleAccountSession: pairedAuthentication,
    async emailAccountToken(...args) { return (await pairedAuthentication(...args)).token; },
    async finishAccountSignIn(value) { assert.equal(reader.isCurrent(value), true); result.session = value; result.completions++; },
  });
  runInContext(['ownsProfileSignInUI', 'runProfileSignIn', 'acquireAccountSignIn', 'captureRegistrationSession'].map(sourceFunction).join('\n') + '\n' + source + '\n' + submitSource, context);
  return {
    context, result, reader,
    async replaceAccount() {
      const user = { uid: 'account_B', getIdToken: async () => 'B current token' };
      emit(user); context.personalSession = await reader.currentSession();
    },
    async submit(submitter) {
      await reader.currentSession();
      let prevented = false;
      formSubmit({ submitter, preventDefault() { prevented = true; } }); await new Promise(setImmediate);
      return prevented;
    },
    async key({ target = context.accountPassword, key = 'Enter', isComposing = false } = {}) {
      // The mounted account host has observed the starting session before a
      // replacement account can publish its profile.
      await reader.currentSession();
      assert.equal(typeof keydown, 'function', 'email entry needs an Enter handler');
      let prevented = false;
      keydown({ key, target, isComposing, preventDefault() { prevented = true; } });
      await new Promise(setImmediate);
      return prevented;
    },
  };
}

test('Enter from either credential field submits email sign-in and prevents implicit Close', async () => {
  for (const field of ['accountEmail', 'accountPassword']) {
    const page = fixture();
    assert.equal(await page.key({ target: page.context[field] }), true);
    assert.equal(page.result.attempts, 1);
    assert.equal(page.result.completions, 1);
    assert.equal(page.result.session.uid, 'account_A'); assert.equal(page.result.session.token, 'fixture-token');
    assert.equal(page.context.accountHostEpoch, 1, 'One expected provider transition must remain accepted.');
  }
});

test('other keys, IME composition, hidden fields, and unrelated controls keep their keyboard behavior', async () => {
  const page = fixture();
  assert.equal(await page.key({ key: 'Tab' }), false);
  assert.equal(await page.key({ isComposing: true }), false);
  assert.equal(await page.key({ target: {} }), false);
  page.context.emailSignInFields.hidden = true;
  assert.equal(await page.key(), false);
  assert.equal(page.result.attempts, 0);
});

test('Enter with missing credentials keeps the form available and explains what is missing', async () => {
  const page = fixture();
  page.context.accountPassword.value = '';
  assert.equal(await page.key(), true);
  assert.equal(page.result.attempts, 0);
  assert.equal(page.result.completions, 0);
  assert.equal(page.context.myGamesStatus.textContent, 'Enter both your email and password to sign in.');
});

test('repeated Enter while sign-in is pending sends one authentication attempt', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const page = fixture(() => pending);
  assert.equal(await page.key(), true);
  assert.equal(page.context.myGamesStatus.textContent, 'Signing in…');
  assert.equal(await page.key(), true);
  assert.equal(page.result.attempts, 1);
  assert.equal(page.result.completions, 0);
  finish('fixture-token');
  await new Promise(setImmediate);
  assert.equal(page.result.completions, 1);
});

test('Enter can retry a failed sign-in without losing the credentials', async () => {
  const page = fixture(async () => {
    if (page.result.attempts === 1) throw new Error('Sign-in unavailable. Try again.');
    return 'fixture-token';
  });
  await page.key();
  assert.equal(page.context.myGamesStatus.textContent, 'Sign-in unavailable. Try again.');
  assert.equal(page.result.completions, 0);
  assert.equal(page.context.accountEmail.value, 'player@example.invalid');
  assert.equal(page.context.accountPassword.value, 'fixture-password');
  await page.key();
  assert.equal(page.result.attempts, 2);
  assert.equal(page.result.completions, 1);
});

test('an old provider rejection cannot overwrite a replacement account status, draft, or controls', async () => {
  const provider = Promise.withResolvers(), page = fixture(() => provider.promise);
  await page.key();
  await page.replaceAccount();
  page.context.myGamesStatus.textContent = 'B profile is current';
  page.context.accountEmail.value = 'b@example.invalid'; page.context.accountPassword.value = 'B current draft';
  page.context.emailSignInButton.disabled = true;
  provider.reject(new Error('Old A provider failed.')); await new Promise(setImmediate);
  assert.equal(page.context.myGamesStatus.textContent, 'B profile is current');
  assert.equal(page.context.accountEmail.value, 'b@example.invalid'); assert.equal(page.context.accountPassword.value, 'B current draft');
  assert.equal(page.context.emailSignInButton.disabled, true); assert.equal(page.result.completions, 0);
});

test('an old provider success cannot complete sign-in over a replacement account', async () => {
  const provider = Promise.withResolvers(), page = fixture(() => provider.promise);
  await page.key();
  await page.replaceAccount();
  page.context.myGamesStatus.textContent = 'B profile is current';
  page.context.accountEmail.value = 'b@example.invalid'; page.context.accountPassword.value = 'B current draft';
  provider.resolve('A delayed token'); await new Promise(setImmediate);
  assert.equal(page.result.completions, 0);
  assert.equal(page.context.myGamesStatus.textContent, 'B profile is current');
  assert.equal(page.context.accountEmail.value, 'b@example.invalid'); assert.equal(page.context.accountPassword.value, 'B current draft');
});

test('autofilled credentials use the actual implicit submit handler without closing the dialog', async () => {
  const page = fixture();
  page.context.accountEmail.value = 'autofilled@example.invalid'; page.context.accountPassword.value = 'autofilled-password';
  assert.equal(await page.submit(), true);
  assert.equal(page.result.attempts, 1); assert.equal(page.result.completions, 1); assert.equal(page.result.closes, 0);
});

test('an explicit dialog submitter does not trigger the autofill sign-in path', async () => {
  const page = fixture();
  assert.equal(await page.submit({ value: 'close' }), true);
  assert.equal(page.result.attempts, 0); assert.equal(page.result.completions, 0);
});

for (const outcome of ['success', 'failure']) test(`provider ${outcome} after navigation cannot reopen sign-in or overwrite the current message`, async () => {
  const provider = Promise.withResolvers(), page = fixture(() => provider.promise);
  await page.key();
  page.context.accountViewGeneration++; page.context.myGamesStatus.textContent = 'The player left this screen';
  page.context.accountPassword.value = 'Current draft';
  if (outcome === 'success') provider.resolve('A delayed token'); else provider.reject(new Error('Old provider error'));
  await new Promise(setImmediate);
  assert.equal(page.result.completions, 0); assert.equal(page.context.myGamesStatus.textContent, 'The player left this screen');
  assert.equal(page.context.accountPassword.value, 'Current draft');
});
