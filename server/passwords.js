// ============================================================================
//  Лозинки и сесии за пристапот на давателите (api/partner.js).
//  Лозинката никогаш не се чува: во базата оди само scrypt-отпечаток со случајна сол.
//  Сесијата е случаен токен; во базата се чува само неговиот SHA-256 отпечаток.
// ============================================================================
import { scrypt as scryptCb, randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
// scrypt N=2^15, r=8, p=3 (една од поставките што ги препорачува OWASP за чување лозинки; ~32 MB
// меморија и околу четвртина секунда по проверка). Параметрите се запишани во самиот отпечаток,
// па подоцна можат да се зголемат без да се расипат старите лозинки.
const PARAMS = { N: 32768, r: 8, p: 3 };
const KEYLEN = 64;
const MAXMEM = 96 * 1024 * 1024;

const norm = (pw) => String(pw ?? '').normalize('NFKC');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(norm(password), salt, KEYLEN, { ...PARAMS, maxmem: MAXMEM });
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  try {
    const expected = Buffer.from(keyB64, 'base64');
    if (expected.length < 32) return false;
    const key = await scrypt(norm(password), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM });
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Неуспешна најава секогаш трае исто: одговорот се задржува до `floorMs` од почетокот на барањето,
// плус случаен додаток. Така по времето не се гледа дали корисничкото име постои, а за непостоечко
// име не се троши процесорско време (без пресметка на отпечаток).
export async function failDelay(startedAt, floorMs = 450, jitterMs = 150) {
  const wait = Math.max(0, floorMs - (Date.now() - startedAt)) + randomInt(jitterMs + 1);
  await new Promise((r) => setTimeout(r, wait));
}

// Лозинка што ја создаваме ние: 14 знаци без слични букви и цифри (0/O, 1/l/I).
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomPassword(length = 14) {
  let s = '';
  for (let n = 0; n < length; n++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

// Додаток на корисничкото име што го создаваме ние (на пр. „solidus-k7m2“): без него името би
// било јавно познато (како адресата на страницата на давателот) и секој би можел да ја заклучува
// сметката со погрешни лозинки.
const SUFFIX_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function randomSuffix(length = 4) {
  let s = '';
  for (let n = 0; n < length; n++) s += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)];
  return s;
}

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token) => createHash('sha256').update(String(token)).digest('hex');
