// ============================================================================
//  Заедничко за серверските функции: врска со Postgres и проверка на лозинката за статистиката.
//  (api/clicks.js има своја копија од порано и не е менувана.)
// ============================================================================
import pg from 'pg';
import { timingSafeEqual } from 'node:crypto';

const { Pool } = pg;
let pool = null;

export function getPool() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL;
  if (!url) return null;
  if (!pool) {
    const isLocal = /localhost|127\.0\.0\.1/.test(url);
    pool = new Pool({
      connectionString: url,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10000,
    });
  }
  return pool;
}

// Лозинката стигнува base64-кодирана (`Bearer b64:…`) — HTTP заглавијата не трпат кирилица.
export function isAuthorized(req, env = process.env) {
  const expected = env.ADMIN_PASSWORD || '';
  const header = req.headers['authorization'] || '';
  let given = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (given.startsWith('b64:')) {
    try { given = Buffer.from(given.slice(4), 'base64').toString('utf8'); } catch { given = ''; }
  }
  if (!expected || !given) return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}
