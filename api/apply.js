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

import { randomBytes } from 'node:crypto';
import { getPool, isAuthorized, readBody } from '../server/db.js';
import { defaultSendMail, smtpConfigured } from '../server/mail.js';
import { partnerStore } from '../server/partner-store.js';
import { financialInstitutions, baseInstitutions, SVT_LEGAL_MAX } from '../src/institutions.js';
import { applyLenderOverrides } from '../src/overrides.js';
import { validateProfile } from '../src/partner.js';
import { calculateLoan, formatNumber } from '../src/loan.js';
import { CONTACT, PARTNER_PATH } from '../src/contact.js';
import { BRAND } from '../src/brand.js';
import { MAIL_LOGO } from '../server/mail-logo.js';
import {
  CONSENT_VERSION, LIMITS, acceptsRequests, cleanName, cleanPhone, requestsMode,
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

// ── Пораката до давателот ────────────────────────────────────────────────────────────────────
// Брендирана порака (барање на сопственикот, 01.01.2027): логото на KikoCredit, податоците за
// клиентот на врвот, без текстот на согласноста и без објасненија. На дното останува само кој ја
// праќа, како давателот да побара да не добива барања и линк до политиката за приватност —
// правилата на сервисот за е-пошта ги бараат во секоја порака.
//  - Насловот НЕ содржи лични податоци (сервисите за е-пошта го чуваат во записите).
//  - Пораката има и обичен текст (за програми што не прикажуваат HTML).
//  - Логото е вградено во пораката (cid), ништо не се вчитува од интернет.
//  - Сè што доаѓа од формуларот се пишува во HTML само преку `esc()`.
const SITE_URL = `https://${BRAND.site}`;
const PRIVACY_URL = `${SITE_URL}/privatnost/`;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Долниот дел на пораката: кој ја праќа и како давателот да се откаже. Давател што сам ги внел
// условите (пристап за даватели) барањата ги запира и адресата ја менува сам, во пристапот.
const mailFooter = (inst) => {
  const about = 'KikoCredit · независна и бесплатна споредба на кредити';
  const reply = `одговорете на оваа порака или пишете на ${CONTACT.email}.`;
  if (inst.lenderEntered) {
    const url = `${SITE_URL}${PARTNER_PATH}`;
    const lead = 'Барањата можете сами да ги запрете, а адресата да ја смените, во';
    return {
      about,
      optOutText: `${lead} пристапот за даватели (${url}). За сè друго ${reply}`,
      optOutHtml: `${lead} <a href="${url}" style="color:${BRAND.primary};">пристапот за даватели</a>. За сè друго ${esc(reply)}`,
    };
  }
  const optOutText = `Не сакате вакви барања или сакате да стигнуваат на друга адреса? ${reply[0].toUpperCase()}${reply.slice(1)}`;
  return { about, optOutText, optOutHtml: esc(optOutText) };
};

export function buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo, when = new Date(), test = false }) {
  const subject = `${test ? '[ПРОБА] ' : ''}Барање за кредит преку KikoCredit: ${formatNumber(amount)} ден., ${months} месеци (${requestNo})`;
  const time = skopjeTime(when);
  const call = `Клиентот ве избра на ${BRAND.site} и се согласи да го контактирате за ова барање.`;
  const { about, optOutText, optOutHtml } = mailFooter(inst);
  const rows = [
    ['Износ', `${formatNumber(amount)} ден.`],
    ['Месечна рата', `${formatNumber(monthlyPayment)} ден.`],
    ['Пресметан рок', `${months} месеци`],
  ];

  const text = [
    `Ново барање за кредит за ${inst.name}`,
    `Број на барање: ${requestNo} · ${time}`,
    '',
    `Име и презиме: ${fullName}`,
    `Телефон: ${phone}`,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    call,
    '',
    '-- ',
    `${about} · ${SITE_URL}`,
    optOutText,
    `Политика за приватност: ${PRIVACY_URL}`,
    `${CONTACT.name}, KikoCredit`,
  ].join('\n');

  const B = BRAND;
  const F = 'font-family:Arial,Helvetica,sans-serif';
  const dataRows = rows.map(([k, v], i) => {
    const line = i ? `border-top:1px solid ${B.border};` : '';
    return `<tr>
<td valign="middle" style="${F};font-size:14px;line-height:20px;color:${B.muted};padding:10px 0;vertical-align:middle;${line}">${esc(k)}</td>
<td valign="middle" align="right" style="${F};font-size:16px;line-height:20px;font-weight:bold;color:${B.ink};padding:10px 0;vertical-align:middle;${line}">${esc(v)}</td>
</tr>`;
  }).join('\n');
  const testNote = test
    ? `<tr><td style="padding:14px 24px 0;"><div style="${F};font-size:13px;line-height:18px;color:#7A4B00;background:#FFF4D6;border-radius:8px;padding:8px 12px;">Проба: оваа порака не е испратена до давателот.</div></td></tr>\n`
    : '';
  const html = `<!doctype html>
<html lang="mk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${B.bg};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${B.bg}" style="background:${B.bg};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:560px;background:#ffffff;border:1px solid ${B.border};border-radius:16px;">
<tr><td style="padding:22px 24px 0;"><img src="cid:${MAIL_LOGO.cid}" width="${MAIL_LOGO.width}" height="${MAIL_LOGO.height}" alt="KikoCredit" style="display:block;border:0;outline:none;text-decoration:none;"></td></tr>
${testNote}<tr><td style="padding:18px 24px 0;">
<div style="${F};font-size:22px;line-height:28px;font-weight:bold;color:${B.ink};">Ново барање за кредит</div>
<div style="${F};font-size:14px;line-height:20px;color:${B.muted};padding-top:4px;">за ${esc(inst.name)} · бр.&nbsp;${esc(requestNo)} · ${esc(time).replace(', ', ',&nbsp;')}</div>
</td></tr>
<tr><td style="padding:16px 24px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${B.primarySoft}" style="background:${B.primarySoft};border-radius:12px;">
<tr><td style="padding:16px 18px;">
<div style="${F};font-size:13px;line-height:18px;color:${B.muted};">Клиент</div>
<div style="${F};font-size:20px;line-height:26px;font-weight:bold;color:${B.ink};padding-top:2px;">${esc(fullName)}</div>
<div style="${F};font-size:20px;line-height:26px;font-weight:bold;padding-top:6px;"><a href="tel:${esc(phone)}" style="color:${B.primary};text-decoration:none;">${esc(phone)}</a></div>
</td></tr>
</table>
</td></tr>
<tr><td style="padding:8px 24px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${dataRows}
</table>
</td></tr>
<tr><td style="padding:8px 24px 0;">
<div style="${F};font-size:15px;line-height:22px;color:${B.text};">${esc(call)}</div>
</td></tr>
<tr><td style="padding:18px 24px 22px;">
<div style="border-top:1px solid ${B.border};padding-top:14px;${F};font-size:12px;line-height:18px;color:${B.muted};">
${esc(about)} · <a href="${SITE_URL}" style="color:${B.primary};">${esc(B.site)}</a><br>
${optOutHtml}<br>
<a href="${PRIVACY_URL}" style="color:${B.primary};">Политика за приватност</a> · ${esc(CONTACT.name)}
</div>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const attachments = [{
    filename: MAIL_LOGO.filename, content: Buffer.from(MAIL_LOGO.base64, 'base64'),
    contentType: 'image/png', cid: MAIL_LOGO.cid, contentDisposition: 'inline',
  }];
  return { subject, text, html, attachments };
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
      const smtp = smtpConfigured(env);
      if (testTo && smtp) {
        try {
          const mail = buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo, test: true });
          await sendMail({ from: `KikoCredit <${env.MAIL_FROM}>`, to: testTo, replyTo: CONTACT.email, ...mail, headers: { 'X-Mailgun-Track': 'no' } });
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
      const mail = buildMail({ inst, fullName, phone, amount, monthlyPayment, months, requestNo });
      await sendMail({ from: `KikoCredit <${env.MAIL_FROM}>`, to: inst.leadEmail, replyTo: CONTACT.email, ...mail, headers: { 'X-Mailgun-Track': 'no' } });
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
