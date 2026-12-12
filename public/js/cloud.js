// Cloud backend (Firebase Authentication + Cloud Firestore): accounts, roles and roster sync.
// Firestore keeps a local copy in IndexedDB, so the app keeps working offline and syncs when back online.
import * as fb from '../vendor/firebase.js';
import { firebaseConfig } from './firebase-config.js';

/** Accounts sign in with a username; Firebase needs an e-mail, so the username is mapped to one. */
const EMAIL_DOMAIN = 'crewroster.local';
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;

const IS_LOCALHOST = ['localhost', '127.0.0.1'].includes(location.hostname);
const emulator = IS_LOCALHOST && (new URLSearchParams(location.search).has('emulator') || sessionStorage.getItem('crew-emulator') === '1');
if (emulator) sessionStorage.setItem('crew-emulator', '1');

const config = emulator
  ? { apiKey: 'demo-key', authDomain: 'demo-crewroster.firebaseapp.com', projectId: 'demo-crewroster', appId: 'demo-app' }
  : firebaseConfig;

export const usingEmulator = emulator;
export function isConfigured() { return !!(config.apiKey && config.projectId); }
export function projectId() { return config.projectId; }

let app = null;
let auth = null;
let db = null;

export function init() {
  if (app) return;
  app = fb.initializeApp(config);
  auth = fb.initializeAuth(app, { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence] });
  let localCache;
  try {
    localCache = fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() });
  } catch {
    localCache = fb.memoryLocalCache();
  }
  db = fb.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache });
  if (emulator) {
    fb.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    fb.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
}

export const emailFor = (username) => `${String(username).trim().toLowerCase()}@${EMAIL_DOMAIN}`;
export const usernameFromEmail = (email) => String(email || '').split('@')[0].toUpperCase();
export function currentUid() { return auth?.currentUser?.uid || null; }
export function serverTime() { return fb.serverTimestamp(); }

/** Human-readable message for Firebase errors. */
export function errorText(e) {
  const code = e?.code || '';
  const map = {
    'auth/invalid-credential': 'Incorrect username or password.',
    'auth/wrong-password': 'Incorrect username or password.',
    'auth/user-not-found': 'Incorrect username or password.',
    'auth/invalid-email': 'Incorrect username or password.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
    'auth/network-request-failed': 'No connection to the server. Check your internet connection.',
    'auth/email-already-in-use': 'This username is already taken.',
    'auth/weak-password': 'The password must have at least 6 characters.',
    'auth/requires-recent-login': 'Sign in again, then repeat this change.',
    'permission-denied': 'You do not have permission to do that.',
    unavailable: 'The server is not reachable right now. Your changes are kept and will sync later.',
  };
  return map[code] || e?.message || 'Something went wrong.';
}

// ---------------------------------------------------------------- authentication

export function onAuth(cb) { return fb.onAuthStateChanged(auth, cb); }

/**
 * The login e-mail of a username. Usually `<username>@crewroster.local`; after an administrator set a new password
 * the account uses a newer login, recorded in logins/{USERNAME} (readable without signing in).
 */
async function loginEmail(username) {
  try {
    const snap = await fb.getDoc(fb.doc(db, 'logins', String(username).trim().toUpperCase()));
    const email = snap.exists() ? snap.data().email : '';
    if (email) return email;
  } catch { /* offline or rules not published yet: fall back to the standard login */ }
  return emailFor(username);
}

export async function signIn(username, password) {
  await fb.signInWithEmailAndPassword(auth, await loginEmail(username), password);
}

/** Signs out and removes this device's local copy of the data (others may use this computer). */
export async function signOutAndClear() {
  try { await fb.signOut(auth); } catch { /* ignore */ }
  try {
    await fb.terminate(db);
    await fb.clearIndexedDbPersistence(db);
  } catch { /* another tab may still use the cache */ }
  location.reload();
}

export async function changePassword(current, next) {
  const user = auth.currentUser;
  await fb.reauthenticateWithCredential(user, fb.EmailAuthProvider.credential(user.email, current));
  await fb.updatePassword(user, next);
}

/**
 * { setupDone } from config/app; setupDone null when it could not be checked.
 * error 'rules' means Firestore refused the read – the security rules from firestore.rules are not published.
 */
export async function getSetupState() {
  try {
    const snap = await fb.getDoc(fb.doc(db, 'config', 'app'));
    return { setupDone: snap.exists() };
  } catch (e) {
    return { setupDone: null, error: e.code === 'permission-denied' ? 'rules' : 'offline' };
  }
}

/**
 * Creates a Firebase Auth account without touching the current session (uses a temporary app).
 * A login left over from a deleted or half-created account (no profile in Firestore) is reused when the
 * given password matches it – the app cannot delete logins, only the Firebase console can.
 */
async function createAuthUser(username, password, email = emailFor(username)) {
  const sec = fb.initializeApp(config, 'account-' + Date.now());
  const secAuth = fb.initializeAuth(sec, { persistence: fb.inMemoryPersistence });
  if (emulator) fb.connectAuthEmulator(secAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
  try {
    try {
      return (await fb.createUserWithEmailAndPassword(secAuth, email, password)).user.uid;
    } catch (e) {
      if (e.code !== 'auth/email-already-in-use' || email !== emailFor(username)) throw e;
    }
    let uid;
    try {
      uid = (await fb.signInWithEmailAndPassword(secAuth, emailFor(username), password)).user.uid;
    } catch {
      throw Object.assign(new Error(`A login named ${username.toUpperCase()} is left over in Firebase from a deleted or unfinished account. ` +
        'Enter the password it had, or delete it in the Firebase console (Authentication → Users) and try again.'), { code: 'crew/orphan-login' });
    }
    const existing = await fb.getDoc(fb.doc(db, 'users', uid)).catch(() => null);
    if (existing && existing.exists()) throw Object.assign(new Error('This username is already taken.'), { code: 'auth/email-already-in-use' });
    return uid;
  } finally {
    await fb.signOut(secAuth).catch(() => {});
    await fb.deleteApp(sec).catch(() => {});
  }
}

function userDoc({ username, displayName, role }) {
  return {
    username: username.toUpperCase(),
    displayName: displayName || username.toUpperCase(),
    role,
    active: true,
    prefs: {},
    createdAt: fb.serverTimestamp(),
    createdBy: currentUid(),
  };
}

function rosterDoc(uid, { username, displayName }) {
  return {
    ownerUid: uid,
    username: username.toUpperCase(),
    displayName: displayName || username.toUpperCase(),
    settings: { pilotName: displayName || '' },
    createdAt: fb.serverTimestamp(),
  };
}

/** First run: creates the ADMIN account (signed in afterwards) and the OCC account. */
export async function setupAccounts(adminPassword, occPassword) {
  let uid;
  try {
    uid = (await fb.createUserWithEmailAndPassword(auth, emailFor('ADMIN'), adminPassword)).user.uid;
  } catch (e) {
    // an earlier setup attempt may have created the login already
    if (e.code !== 'auth/email-already-in-use') throw e;
    uid = (await fb.signInWithEmailAndPassword(auth, emailFor('ADMIN'), adminPassword)).user.uid;
  }
  const b = fb.writeBatch(db);
  b.set(fb.doc(db, 'users', uid), { ...userDoc({ username: 'ADMIN', displayName: 'Administrator', role: 'admin' }), createdBy: uid });
  b.set(fb.doc(db, 'config', 'app'), { setupDone: true, adminUid: uid, createdAt: fb.serverTimestamp() });
  await b.commit();
  await createAccount({ username: 'OCC', displayName: 'Operations Control', role: 'occ', password: occPassword });
  return uid;
}

/** Admin: creates a login and its profile (and an empty roster for pilots). */
export async function createAccount({ username, displayName, role, password }) {
  const uid = await createAuthUser(username, password);
  const b = fb.writeBatch(db);
  b.set(fb.doc(db, 'users', uid), userDoc({ username, displayName, role }));
  if (role === 'pilot') b.set(fb.doc(db, 'rosters', uid), rosterDoc(uid, { username, displayName }));
  b.delete(fb.doc(db, 'logins', username.toUpperCase())); // the new account signs in with the standard login
  await b.commit();
  return uid;
}

/** The roster of an account: its own uid, or the roster it kept after an administrator set a new password. */
export const rosterIdOf = (u) => (u ? u.rosterId || u.uid : null);

/** Admin: makes sure a pilot has a roster document. */
export async function ensureRoster(u) {
  const ref = fb.doc(db, 'rosters', rosterIdOf(u));
  const snap = await fb.getDoc(ref).catch(() => null);
  if (snap && snap.exists()) return;
  await fb.setDoc(ref, rosterDoc(u.uid, u));
}

/**
 * Admin: gives another account a new password.
 * Without a server, Firebase does not let one user change another user's password, so the account moves to a new
 * login with that password: profile and roster are linked to it, logins/{USERNAME} points sign-in at it, and the
 * old login loses all access (no profile). Signed-in sessions of that user end.
 */
export async function setUserPassword(u, password) {
  if (u.uid === currentUid()) throw new Error('Change your own password in Settings → Account.');
  const username = u.username.toUpperCase();
  const [local, domain] = emailFor(username).split('@');
  const email = `${local}+${Date.now().toString(36)}@${domain}`;
  const newUid = await createAuthUser(username, password, email);
  const rid = rosterIdOf(u);
  const rosterSnap = await fb.getDoc(fb.doc(db, 'rosters', rid)).catch(() => null);
  const { uid: _old, ...profile } = u;
  const b = fb.writeBatch(db);
  b.set(fb.doc(db, 'users', newUid), { ...profile, rosterId: rid, passwordSetAt: fb.serverTimestamp(), passwordSetBy: currentUid() });
  b.delete(fb.doc(db, 'users', u.uid));
  b.set(fb.doc(db, 'logins', username), { email, uid: newUid, updatedAt: fb.serverTimestamp() });
  if (rosterSnap && rosterSnap.exists()) b.update(fb.doc(db, 'rosters', rid), { ownerUid: newUid });
  await b.commit();
  return newUid;
}

/** Admin: removes a user's profile and roster data. The login itself can only be deleted in the Firebase console. */
export async function deleteUserData(u) {
  const rid = rosterIdOf(u);
  const ops = [];
  for (const sub of ['flights', 'duties']) {
    const snap = await fb.getDocs(fb.collection(db, 'rosters', rid, sub));
    snap.forEach((d) => ops.push({ type: 'delete', path: ['rosters', rid, sub, d.id] }));
  }
  ops.push({ type: 'delete', path: ['rosters', rid] });
  ops.push({ type: 'delete', path: ['users', u.uid] });
  ops.push({ type: 'delete', path: ['logins', u.username.toUpperCase()] });
  await commit(ops);
}

// ---------------------------------------------------------------- reading

export function watchDoc(path, onData, onError) {
  return fb.onSnapshot(fb.doc(db, ...path), (snap) => onData(snap.exists() ? snap.data() : null, snap), onError);
}

export function watchCollection(path, onChanges, onError) {
  return fb.onSnapshot(fb.collection(db, ...path), (snap) => {
    onChanges(snap.docChanges().map((c) => ({ type: c.type, id: c.doc.id, data: c.doc.data() })), snap);
  }, onError);
}

/** Like watchCollection, limited to documents whose `field` equals `value`. */
export function watchWhere(path, field, value, onChanges, onError) {
  const q = fb.query(fb.collection(db, ...path), fb.where(field, '==', value));
  return fb.onSnapshot(q, (snap) => {
    onChanges(snap.docChanges().map((c) => ({ type: c.type, id: c.doc.id, data: c.doc.data() })), snap);
  }, onError);
}

export async function readDoc(path) {
  const snap = await fb.getDoc(fb.doc(db, ...path));
  return snap.exists() ? snap.data() : null;
}

export async function readCollection(path) {
  const snap = await fb.getDocs(fb.collection(db, ...path));
  return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
}

// ---------------------------------------------------------------- writing & sync status

let pending = 0;
let lastError = null;
const syncListeners = new Set();

export function syncStatus() {
  if (lastError) return { state: 'error', message: lastError };
  if (!navigator.onLine) return { state: 'offline', pending };
  return { state: pending ? 'saving' : 'synced', pending };
}
export function onSyncStatus(fn) { syncListeners.add(fn); return () => syncListeners.delete(fn); }
function emitSync() { const s = syncStatus(); for (const fn of syncListeners) fn(s); }
window.addEventListener('online', emitSync);
window.addEventListener('offline', emitSync);

/**
 * Applies write operations in batches. Offline, the writes are stored locally by Firestore
 * and the returned promise resolves once the server has them.
 * @param {{type:'set'|'update'|'delete', path:string[], data?:object}[]} ops
 */
export async function commit(ops) {
  if (!ops.length) return;
  const chunks = [];
  for (let i = 0; i < ops.length; i += 450) chunks.push(ops.slice(i, i + 450));
  pending++;
  lastError = null;
  emitSync();
  try {
    await Promise.all(chunks.map((chunk) => {
      const b = fb.writeBatch(db);
      for (const op of chunk) {
        const ref = fb.doc(db, ...op.path);
        if (op.type === 'delete') b.delete(ref);
        else if (op.type === 'update') b.update(ref, op.data);
        else b.set(ref, op.data);
      }
      return b.commit();
    }));
  } catch (e) {
    lastError = errorText(e);
    throw e;
  } finally {
    pending--;
    emitSync();
  }
}

/** Resolves when local changes reached the server, or after `ms` milliseconds. */
export function waitForSync(ms = 3000) {
  if (!db) return Promise.resolve();
  return Promise.race([fb.waitForPendingWrites(db).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
}

export function hasPendingWrites() { return pending > 0; }
