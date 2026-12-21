// 감춘 내역 암호화 (Web Crypto)
//
// - 키는 사용자가 입력한 암호에서 PBKDF2-SHA256(기본 60만 회)으로 매번 유도한다.
// - 코드·저장소에는 salt 와 검증용 암호문(check)만 저장된다. 암호/키는 어디에도 저장하지 않는다.
// - 각 감춘 내역은 AES-GCM(256bit, 매번 새 IV)으로 암호화되어 "enc" 필드에 들어간다.
//   기본값: 날짜·금액·결제수단은 평문으로 남겨 잔액/카드대금 계산이 맞도록 하고,
//   분류·가게·내역·메모·태그·추가 필드만 암호화. (sealAmounts: true 면 금액·결제수단까지 암호화)
import type { Tx, Vault } from './types.ts';

const te = new TextEncoder();
const td = new TextDecoder();
const CHECK = 'account-book/vault/v1';
export const DEFAULT_ITER = 600000;

function b64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveKey(password: string, saltB64: string, iterations = DEFAULT_ITER) {
  const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptJSON(key: CryptoKey, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(value))));
  const all = new Uint8Array(iv.length + ct.length);
  all.set(iv);
  all.set(ct, iv.length);
  return b64(all);
}

export async function decryptJSON(key: CryptoKey, str: string): Promise<unknown> {
  const all = unb64(str);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, key, all.subarray(12));
  return JSON.parse(td.decode(pt));
}

/** 새 금고 생성 → { vault(설정에 저장할 공개 정보), key } */
export async function createVault(password: string, { iterations = DEFAULT_ITER, sealAmounts = false } = {}) {
  if (!password || password.length < 4) throw new Error('암호는 4자 이상이어야 합니다');
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(password, salt, iterations);
  const check = await encryptJSON(key, CHECK);
  const vault: Vault = { v: 1, kdf: 'PBKDF2-SHA256', iter: iterations, salt, check };
  if (sealAmounts) vault.sealAmounts = true;
  return { vault, key };
}

/** 암호 확인 후 키 반환 (틀리면 예외) */
export async function openVault(vault: Vault, password: string) {
  const key = await deriveKey(password, vault.salt, vault.iter || DEFAULT_ITER);
  let ok = false;
  try { ok = (await decryptJSON(key, vault.check)) === CHECK; } catch { ok = false; }
  if (!ok) throw new Error('암호가 올바르지 않습니다');
  return key;
}

// 감춘 내역에서 평문으로 남기는 키 (잔액 계산용)
const PLAIN_FINANCE = ['id', 'date', 'type', 'hidden', 'amount', 'pay', 'installments', 'earn',
  'account', 'from', 'to', 'toAmount', 'card', 'balance', 'units'];
const PLAIN_MIN = ['id', 'date', 'hidden'];

/** 평문 거래 → 암호화된 문서 */
export async function seal(key: CryptoKey, tx: Tx, vault: Partial<Vault> = {}): Promise<Tx> {
  const keep = vault.sealAmounts ? PLAIN_MIN : PLAIN_FINANCE;
  const pub: Record<string, unknown> = {}, secret: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(tx)) {
    if (k === 'enc') continue;
    (keep.includes(k) ? pub : secret)[k] = v;
  }
  pub.hidden = true;
  pub.enc = await encryptJSON(key, secret);
  return pub as Tx;
}

/** 암호화된 문서 → 평문 거래 */
export async function unseal(key: CryptoKey, doc: Tx): Promise<Tx> {
  if (!doc.enc) return doc;
  const secret = (await decryptJSON(key, doc.enc)) as Record<string, unknown>;
  const { enc: _enc, ...pub } = doc;
  return { ...pub, ...secret, id: pub.id, hidden: true } as Tx;
}
