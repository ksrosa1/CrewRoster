// Vault encryption: PBKDF2-SHA256 key derivation + AES-256-GCM.
// The password never leaves the browser; the server only stores the encrypted blob.

const ITERATIONS = 310000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function deriveKey(password, salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function newSalt() { return crypto.getRandomValues(new Uint8Array(16)); }

/** Creates key material for a new password. */
export async function createKey(password) {
  const salt = newSalt();
  const key = await deriveKey(password, salt, ITERATIONS);
  return { key, salt, iterations: ITERATIONS };
}

export async function seal(data, { key, salt, iterations }) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  return {
    format: 'crewroster-vault',
    version: 1,
    encrypted: true,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) },
    cipher: { name: 'AES-GCM', iv: b64(iv) },
    ciphertext: b64(ct),
    savedAt: new Date().toISOString(),
  };
}

export function plain(data) {
  return { format: 'crewroster-vault', version: 1, encrypted: false, data, savedAt: new Date().toISOString() };
}

/** Opens an encrypted vault. Throws 'WRONG_PASSWORD' when decryption fails. */
export async function open(vault, password) {
  const salt = unb64(vault.kdf.salt);
  const iterations = vault.kdf.iterations;
  const key = await deriveKey(password, salt, iterations);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.cipher.iv) }, key, unb64(vault.ciphertext));
    return { data: JSON.parse(dec.decode(pt)), keyInfo: { key, salt, iterations } };
  } catch {
    throw new Error('WRONG_PASSWORD');
  }
}
