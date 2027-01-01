// ============================================================================
//  /api/apply — Vercel serverless функција (Node.js, ESM)
// ----------------------------------------------------------------------------
//  POST /api/apply  → корисникот испраќа барање до давател (име и презиме, телефон, согласност).
//                     Функцијата праќа е-порака на службената адреса на давателот (`leadEmail`
//                     во src/institutions.js) и враќа број на барање.
//  GET  /api/apply  → статистика на барањата, без лични податоци (само со лозинка).
//
//  ШТО СЕ ЧУВА: табела `lead_requests` — број на барање, време, давател, износ, рата, рок, СВТ,
//  тип уред, верзија на согласноста и статус. НЕ се чуваат име, телефон ни IP-адреса.
//  ШТО НЕ СЕ ЗАПИШУВА ВО ЛОГ: телото на барањето. При грешка се печати само бројот на барањето
//  и кодот на грешката.
//
//  Адресата на примачот секогаш се зема од податоците на серверот (по `institutionId`) —
//  никогаш од барањето. Така формуларот не може да се искористи за праќање пораки на туѓа адреса.
//  Во живо давателот се составува при СЕКОЕ барање: основните податоци од src/institutions.js +
//  она што важи во базата во тој момент (пристап за даватели, server/partner-store.js): услови и
//  е-пошта што ги внел самиот давател и ги одобрил сопственикот, и дали давателот ги запрел
//  барањата. Затоа повлечена адреса или запрени барања важат веднаш, без нов build.
//
//  Env-варијабли (Vercel → Project → Settings → Environment Variables):
//    DATABASE_URL                       – Postgres (веќе постои, ја користи и /api/clicks)
//    ADMIN_PASSWORD                     – лозинка за статистиката (веќе постои)
//    SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS – сервис за е-пошта (види .env.example)
//    MAIL_FROM                          – адреса од која одат барањата, на пр. baranja@mg.kikocredit.com
//    REQUESTS_TEST_TO                   – (само за преглед на PR) адреса на која оди пробната порака
// ============================================================================

import nodemailer from 'nodemailer';
import { randomBytes } from 'node:crypto';
import { getPool, isAuthorized, readBody } from '../server/db.js';
import { partnerStore } from '../server/partner-store.js';
import { financialInstitutions, baseInstitutions, SVT_LEGAL_MAX } from '../src/institutions.js';
import { applyLenderOverrides } from '../src/overrides.js';
import { validateProfile } from '../src/partner.js';
import { calculateLoan, formatNumber } from '../src/loan.js';
import { CONTACT, PARTNER_PATH } from '../src/contact.js';
import {
  CONSENT_VERSION, LIMITS, acceptsRequests, cleanName, cleanPhone, consentText, requestsMode,
} from '../src/requests.js';

// Табелата се создава сама при првото барање (по еднаш за секоја врска со базата).
const tablesReady = new WeakMap();
async function ensureTable(db) {
  if (!tablesReady.has(db)) {
    tablesReady.set(db, db.query(`
      CREATE TABLE IF NOT EXISTS lead_requests (
        id               SERIAL PRIMARY KEY,
        request_no       TEXT NOT NULL UNIQUE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        institution_id   INTEGER NOT NULL,
        institution_name TEXT NOT NULL,
        type             TEXT,
        amount           NUMERIC(12,2) NOT NULL,
        monthly_payment  NUMERIC(12,2) NOT NULL,
        months           INTEGER,
        svt              NUMERIC(6,2),
        device           TEXT,
        consent_version  TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'pending'
      );
      CREATE INDEX IF NOT EXISTS lead_requests_created_at_idx ON lead_requests (created_at DESC);
      CREATE INDEX IF NOT EXISTS lead_requests_institution_idx ON lead_requests (institution_id);
    `).catch((err) => { tablesReady.delete(db); throw err; }));
  }
  return tablesReady.get(db);
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// Давателот како што важи СЕГА (само во живо; табелите на продукција немаат префикс).
// Враќа листа со еден давател, или празна листа ако до него не смее да се испрати ништо.
const liveStore = partnerStore('');
export async function liveInstitution(db, base, institutionId) {
  const inst = base.find((i) => i.id === institutionId);
  if (!inst || !inst.active) return [];
  const { override, paused } = await liveStore.lenderState(db, institutionId);
  // Одобрените услови уште еднаш се проверуваат; ако не се исправни, до давателот не оди ништо
  // (не се враќаме на основната адреса — давателот можеби токму неа ја заменил).
  if (override && validateProfile(override, { svtMax: SVT_LEGAL_MAX }).error) return [];
  return applyLenderOverrides([inst], override ? { [institutionId]: override } : {}, paused ? [institutionId] : []);
}

const deviceClass = (ua = '') => (/Mobi|Android|iPhone|iPad/i.test(ua) ? 'mobile' : 'desktop');

// Број на барање: „KK-“ + 6 знаци без слични букви и цифри (0/O, 1/I). Не носи никаков податок за лицето.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function newRequestNo() {
  const bytes = randomBytes(6);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `KK-${s}`;
}

// Проверка на барањето. Давателот, неговите граници и бројот на рати се земаат од податоците на
// серверот; од корисникот доаѓаат само износ, рата, име, телефон и согласноста.
export function validateApplication(b, institutions = financialInstitutions) {
  if (String(b.website ?? '').trim()) return { error: 'spam' };                       // honeypot
  const inst = institutions.find((i) => i.id === num(b.institutionId));
  if (!inst || !acceptsRequests(inst)) return { error: 'Овој давател не прима барања преку KikoCredit.', status: 409 };
  if (b.consent !== true || b.consentVersion !== CONSENT_VERSION) return { error: 'Потребна е согласност за испраќање на податоците.', status: 400 };
  const fullName = cleanName(b.fullName);
  if (!fullName) return { error: 'Внеси име и презиме.', status: 400 };
  const phone = cleanPhone(b.phone);
  if (!phone) return { error: 'Внеси важечки телефонски број.', status: 400 };
  const amount = num(b.amount);
  const monthlyPayment = num(b.monthlyPayment);
  if (!amount || amount < 500 || amount > inst.maxAmount || (inst.minAmount != null && amount < inst.minAmount)) {
    return { error: 'Износот е надвор од условите на давателот.', status: 400 };
  }
  if (!monthlyPayment || monthlyPayment < 50 || monthlyPayment > 2_000_000) return { error: 'Невалидна рата.', status: 400 };
  const loan = calculateLoan(amount, monthlyPayment, inst.svt);
  if (!loan || loan.months > inst.maxMonths) return { error: 'Ратата е премала за овој износ кај давателот.', status: 400 };
  return { value: { inst, fullName, phone, amount, monthlyPayment, months: loan.months } };
}

const pad = (n) => String(n).padStart(2, '0');
// Време во Скопје (Europe/Skopje), „дд.мм.гггг, чч:мм“ — без зависност од локалните податоци на серверот.
export function skopjeTime(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Skopje', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year}, ${pad(Number(p.hour) % 24)}:${p.minute}`;
}

// Пораката до давателот. Насловот НЕ содржи лични податоци (сервисите за е-пошта го чуваат во записите).
export function buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo, when = new Date(), test = false }) {
  const subject = `${test ? '[ПРОБА] ' : ''}Барање за кредит преку KikoCredit: ${formatNumber(amount)} ден., ${months} месеци (${requestNo})`;
  const text = [
    'Почитувани,',
    '',
    `преку kikocredit.com пристигна барање за кредит наменето за ${inst.name}:`,
    '',
    `Име и презиме: ${fullName}`,
    `Телефон: ${phone}`,
    `Износ: ${formatNumber(amount)} ден.`,
    `Месечна рата што ја избрал клиентот: ${formatNumber(monthlyPayment)} ден.`,
    `Рок според пресметката на KikoCredit: ${months} месеци`,
    `Датум и време: ${skopjeTime(when)}`,
    `Број на барање: ${requestNo}`,
    '',
    `Клиентот сам го избра ${inst.name} и на ${skopjeTime(when)} ја потврди оваа согласност:`,
    `„${consentText(inst.name)}“`,
    'Ве молиме податоците да ги користите само за да го контактирате клиентот за ова барање.',
    '',
    // Кај давател што сам ги внел условите (пристап за даватели) пресметката е со неговите бројки.
    `Пресметката е информативна и е направена со ${inst.lenderEntered ? 'условите што ги внесовте во пристапот за даватели на KikoCredit' : `условите што kikocredit.com ги прикажува за ${inst.name}`}; за кредитот одлучувате вие.`,
    '',
    'KikoCredit (kikocredit.com) е независна и бесплатна споредба на кредити. Името и телефонот од ова барање не ги чуваме.',
    inst.lenderEntered
      ? `Барањата можете сами да ги запрете, а адресата да ја смените, во пристапот за даватели (https://kikocredit.com${PARTNER_PATH}). За сè друго одговорете на оваа порака или пишете на ${CONTACT.email}.`
      : `Ако не сакате да добивате вакви барања или сакате да стигнуваат на друга адреса, одговорете на оваа порака или пишете на ${CONTACT.email}.`,
    '',
    `${CONTACT.name}, KikoCredit`,
  ].join('\n');
  return { subject, text };
}

let transport = null;
function defaultSendMail(message) {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      // Без запис на содржината: nodemailer не печати ништо ако `logger` не е вклучен.
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    });
  }
  return transport.sendMail(message);
}

const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (!origin) return true;                       // барање без Origin (на пр. стар прелистувач)
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
};

// `deps` постои за да може функцијата да се проба без вистинска база и без вистинска е-пошта.
export function createHandler(deps = {}) {
  const getDb = deps.getDb || getPool;
  const sendMail = deps.sendMail || defaultSendMail;
  const env = deps.env || process.env;
  const institutions = deps.institutions || financialInstitutions;   // проба: податоците од build-от
  const base = deps.baseInstitutions || baseInstitutions;           // во живо: основните + базата

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();

    if (req.method === 'GET') {
      if (!isAuthorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const db = getDb();
      if (!db) return res.status(503).json({ ok: false, error: 'DATABASE_URL не е поставен' });
      try {
        await ensureTable(db);
        const [totals, byInstitution, recent] = await Promise.all([
          db.query(`SELECT COUNT(*) FILTER (WHERE status = 'sent')::int AS sent,
                           COUNT(*) FILTER (WHERE status = 'sent' AND created_at >= now() - interval '30 days')::int AS sent30,
                           COUNT(*) FILTER (WHERE status = 'sent' AND created_at >= now() - interval '7 days')::int AS sent7,
                           COUNT(*) FILTER (WHERE status = 'sent' AND created_at >= date_trunc('day', now()))::int AS today,
                           COUNT(*) FILTER (WHERE status <> 'sent')::int AS failed
                      FROM lead_requests`),
          db.query(`SELECT institution_id, institution_name, MAX(type) AS type,
                           COUNT(*) FILTER (WHERE status = 'sent')::int AS sent,
                           COUNT(*) FILTER (WHERE status = 'sent' AND created_at >= now() - interval '30 days')::int AS sent30,
                           ROUND(AVG(amount) FILTER (WHERE status = 'sent'))::int AS avg_amount,
                           ROUND(AVG(months) FILTER (WHERE status = 'sent'))::int AS avg_months,
                           MAX(created_at) FILTER (WHERE status = 'sent') AS last_request
                      FROM lead_requests GROUP BY institution_id, institution_name
                     ORDER BY sent DESC, last_request DESC NULLS LAST`),
          db.query(`SELECT request_no, created_at, institution_name, amount, monthly_payment, months, device, status
                      FROM lead_requests ORDER BY created_at DESC LIMIT 100`),
        ]);
        const n = (row) => ({ ...row, amount: Number(row.amount), monthly_payment: Number(row.monthly_payment) });
        return res.status(200).json({
          ok: true, mode: requestsMode(env),
          totals: totals.rows[0], byInstitution: byInstitution.rows, recent: recent.rows.map(n),
        });
      } catch (err) {
        console.error('apply API (GET) error:', err?.code || err?.message || 'unknown');
        return res.status(500).json({ ok: false, error: 'Грешка на серверот' });
      }
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    const mode = requestsMode(env);
    if (mode === 'off') return res.status(503).json({ ok: false, error: 'Барањата преку KikoCredit не се вклучени.' });
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'Недозволено барање.' });

    const body = readBody(req);
    if (String(body.website ?? '').trim()) return res.status(201).json({ ok: true, requestNo: 'KK-000000' });   // honeypot

    let list = institutions;
    let db = null;
    if (mode === 'live') {
      db = getDb();
      // Без база нема запис за согласноста, па барањето не се испраќа.
      if (!db) return res.status(503).json({ ok: false, error: 'Барањето не може да се испрати во моментов.' });
      try {
        list = await liveInstitution(db, base, num(body.institutionId));
      } catch (err) {
        console.error('apply: состојбата на давателот не е прочитана:', err?.code || err?.message || 'unknown');
        return res.status(500).json({ ok: false, error: 'Барањето не може да се испрати во моментов.' });
      }
    }

    const { value, error, status } = validateApplication(body, list);
    if (error === 'spam') return res.status(201).json({ ok: true, requestNo: 'KK-000000' });
    if (error) return res.status(status || 400).json({ ok: false, error });
    const { inst, fullName, phone, amount, monthlyPayment, months } = value;
    const requestNo = newRequestNo();

    // ── Проба (сè освен продукција): до давателот не оди ништо и ништо не се запишува. ──
    if (mode === 'test') {
      const testTo = env.REQUESTS_TEST_TO;
      const smtp = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.MAIL_FROM);
      if (testTo && smtp) {
        try {
          const { subject, text } = buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo, test: true });
          await sendMail({ from: `KikoCredit <${env.MAIL_FROM}>`, to: testTo, replyTo: CONTACT.email, subject, text, headers: { 'X-Mailgun-Track': 'no' } });
        } catch (err) {
          console.error(`apply (проба) ${requestNo}: е-поштата не е испратена:`, err?.code || err?.responseCode || 'unknown');
          return res.status(502).json({ ok: false, test: true, error: 'Пробната порака не е испратена. Провери ги поставките за е-пошта.' });
        }
      }
      return res.status(201).json({ ok: true, test: true, requestNo, sentTo: testTo && smtp ? 'test-address' : 'nobody' });
    }

    // ── Во живо ──
    let rowId = null;
    try {
      await ensureTable(db);
      const counts = await db.query(
        `SELECT COUNT(*) FILTER (WHERE institution_id = $1)::int AS lender, COUNT(*)::int AS total
           FROM lead_requests WHERE created_at >= now() - interval '24 hours' AND status IN ('pending', 'sent')`, [inst.id]);
      const { lender, total } = counts.rows[0];
      if (lender >= LIMITS.perLenderPerDay || total >= LIMITS.totalPerDay) {
        return res.status(429).json({ ok: false, error: 'Денес има премногу барања. Аплицирај директно на страницата на давателот.' });
      }
      const ins = await db.query(
        `INSERT INTO lead_requests (request_no, institution_id, institution_name, type, amount, monthly_payment, months, svt, device, consent_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [requestNo, inst.id, inst.name, inst.type, amount, monthlyPayment, months, inst.svt, deviceClass(req.headers['user-agent']), CONSENT_VERSION]);
      rowId = ins.rows[0].id;
    } catch (err) {
      console.error(`apply ${requestNo}: грешка во базата:`, err?.code || err?.message || 'unknown');
      return res.status(500).json({ ok: false, error: 'Барањето не може да се испрати во моментов.' });
    }

    try {
      const { subject, text } = buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo });
      await sendMail({ from: `KikoCredit <${env.MAIL_FROM}>`, to: inst.leadEmail, replyTo: CONTACT.email, subject, text, headers: { 'X-Mailgun-Track': 'no' } });
    } catch (err) {
      // Само код на грешката — објектот на грешката може да ја содржи пораката.
      console.error(`apply ${requestNo}: е-поштата не е испратена:`, err?.code || err?.responseCode || 'unknown');
      try { await db.query(`UPDATE lead_requests SET status = 'failed' WHERE id = $1`, [rowId]); } catch { /* записот останува pending */ }
      return res.status(502).json({ ok: false, error: 'Барањето не е испратено. Обиди се повторно или аплицирај на страницата на давателот.' });
    }

    try { await db.query(`UPDATE lead_requests SET status = 'sent' WHERE id = $1`, [rowId]); } catch (err) {
      console.error(`apply ${requestNo}: статусот не е запишан:`, err?.code || 'unknown');
    }
    return res.status(201).json({ ok: true, requestNo });
  };
}

export default createHandler();
