// Entry point for the bundled Firebase SDK (built into public/vendor/firebase.js by scripts/build.js).
export { initializeApp, deleteApp } from 'firebase/app';
export {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider, connectAuthEmulator,
} from 'firebase/auth';
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  doc, collection, query, where, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot,
  serverTimestamp, waitForPendingWrites, connectFirestoreEmulator, terminate, clearIndexedDbPersistence,
} from 'firebase/firestore';
