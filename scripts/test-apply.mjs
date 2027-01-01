// ============================================================================
//  scripts/test-apply.mjs — проба на /api/apply без вистинска база и без вистинска е-пошта.
//  Команда: npm run test:apply
//
//  Најважното што се проверува:
//   - пораката оди САМО на адресата на давателот од податоците на серверот;
//   - во базата НЕ влегуваат име и телефон;
//   - без согласност, со погрешен износ или кон давател без `leadEmail` не оди ништо;
//   - надвор од продукција до давателот не оди ништо.
// ============================================================================
import assert from 'node:assert/strict';
import { createHandler, validateApplication, buildMail, newRequestNo, skopjeTime } from '../api/apply.js';
import { financialInstitutions, activeInstitutions } from '../src/institutions.js';
import { CONSENT_VERSION, LIMITS, acceptsRequests, cleanName, cleanPhone, consentText, requestsMode } from '../src/requests.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

const lender = activeInstitutions.find(acceptsRequests);
const noLead = activeInstitutions.find((i) => !i.leadEmail && !i.paused);
assert.ok(lender, 'нема давател со leadEmail');
const amount = Math.max(lender.minAmount ?? 0, 30000);
const good = () => ({
  institutionId: lender.id, amount, monthlyPayment: Math.ceil(amount / 6), fullName: 'Марија Петровска', phone: '070 123 456',
  consent: true, consentVersion: CONSENT_VERSION, website: '',
});

// ── лажна база: ги памети сите прашања и параметри ──
function fakeDb({ lenderCount = 0, totalCount = 0, failInsert = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/CREATE TABLE/.test(sql)) return { rows: [] };
      if (/COUNT\(\*\) FILTER \(WHERE institution_id/.test(sql)) return { rows: [{ lender: lenderCount, total: totalCount }] };
      if (/^\s*INSERT INTO lead_requests/.test(sql)) { if (failInsert) throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' }); return { rows: [{ id: 7 }] }; }
      if (/^\s*UPDATE lead_requests/.test(sql)) return { rows: [] };
      return { rows: [{}] };
    },
  };
}
function fakeRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; },
  };
}
const req = (body, extra = {}) => ({ method: 'POST', headers: { host: 'kikocredit.com', origin: 'https://kikocredit.com', 'user-agent': 'Mozilla/5.0 (iPhone)' }, body, ...extra });
const LIVE = { VERCEL_ENV: 'production', SMTP_HOST: 'smtp.example', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'baranja@mg.kikocredit.com' };

console.log('Проверка на внесеното');
await test('име и презиме', () => {
  assert.equal(cleanName('  Марија   Петровска '), 'Марија Петровска');
  assert.equal(cleanName("Ана-Марија O'Nil"), "Ана-Марија O'Nil");
  assert.equal(cleanName('Марија'), null);
  assert.equal(cleanName('Марија П'), null);
  assert.equal(cleanName('Марија Петровска\nBcc: x@y.z'), null);
  assert.equal(cleanName('<b>Марија Петровска</b>'), null);
  assert.equal(cleanName('a'.repeat(90) + ' bb'), null);
});
await test('телефон', () => {
  assert.equal(cleanPhone('070 123 456'), '070123456');
  assert.equal(cleanPhone('+389 (70) 123-456'), '+38970123456');
  assert.equal(cleanPhone('02/3123-456'), '023123456');
  assert.equal(cleanPhone('12345'), null);
  assert.equal(cleanPhone('070 123 456 a'), null);
  assert.equal(cleanPhone('070123456\r\nTo: x@y.z'), null);
});
await test('режим на работа', () => {
  assert.equal(requestsMode(LIVE), 'live');
  assert.equal(requestsMode({ VERCEL_ENV: 'production' }), 'off');
  assert.equal(requestsMode({ VERCEL_ENV: 'preview', ...LIVE, VERCEL_ENV: 'preview' }), 'test');
  assert.equal(requestsMode({}), 'test');
});
await test('број на барање и време', () => {
  assert.match(newRequestNo(), /^KK-[2-9A-HJ-NP-Z]{6}$/);
  assert.equal(skopjeTime(new Date('2027-01-01T11:30:00Z')), '01.01.2027, 12:30');
  assert.equal(skopjeTime(new Date('2027-07-01T22:05:00Z')), '02.07.2027, 00:05');
});

console.log('Проверка на барањето');
await test('добро барање', () => {
  const r = validateApplication(good());
  assert.equal(r.error, undefined);
  assert.equal(r.value.inst.id, lender.id);
  assert.ok(r.value.months >= 1);
});
await test('без согласност или со стара верзија', () => {
  assert.equal(validateApplication({ ...good(), consent: false }).status, 400);
  assert.equal(validateApplication({ ...good(), consent: 'true' }).status, 400);
  assert.equal(validateApplication({ ...good(), consentVersion: '2026-01-01' }).status, 400);
});
await test('давател без leadEmail, неактивен или непостоечки', () => {
  assert.equal(validateApplication({ ...good(), institutionId: noLead.id }).status, 409);
  const inactive = financialInstitutions.find((i) => !i.active);
  assert.equal(validateApplication({ ...good(), institutionId: inactive.id }).status, 409);
  assert.equal(validateApplication({ ...good(), institutionId: 99999 }).status, 409);
  const paused = [{ ...lender, paused: true }];
  assert.equal(validateApplication(good(), paused).status, 409);
});
await test('износ и рата надвор од условите', () => {
  assert.equal(validateApplication({ ...good(), amount: lender.maxAmount + 1 }).status, 400);
  assert.equal(validateApplication({ ...good(), monthlyPayment: 60 }).status, 400);   // премала рата → предолг рок
  assert.equal(validateApplication({ ...good(), amount: 'abc' }).status, 400);
});
await test('honeypot', () => assert.equal(validateApplication({ ...good(), website: 'http://spam' }).error, 'spam'));

console.log('Порака до давателот');
await test('насловот нема лични податоци, телото ги има', () => {
  const v = validateApplication(good()).value;
  const { subject, text } = buildMail({ ...v, requestNo: 'KK-TEST22', when: new Date('2027-01-01T11:30:00Z') });
  assert.ok(!subject.includes('Марија') && !subject.includes('070'));
  assert.ok(subject.includes('KK-TEST22'));
  assert.ok(text.includes('Име и презиме: Марија Петровска'));
  assert.ok(text.includes('Телефон: 070123456'));
  assert.ok(text.includes('01.01.2027, 12:30'));
});
await test('брендирана порака: лого во самата порака, податоците на врвот, без текстот на согласноста', () => {
  const v = validateApplication(good()).value;
  const { text, html, attachments } = buildMail({ ...v, requestNo: 'KK-TEST22', when: new Date('2027-01-01T11:30:00Z') });
  // логото е прилог во пораката (cid), ништо не се вчитува од интернет
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].contentType, 'image/png');
  assert.equal(attachments[0].contentDisposition, 'inline');
  assert.ok(attachments[0].content.subarray(1, 4).toString() === 'PNG' && attachments[0].content.length < 40_000);
  assert.ok(html.includes(`src="cid:${attachments[0].cid}"`));
  assert.ok(!/<img[^>]+src="https?:/.test(html) && !/<script|<link|<iframe/i.test(html));
  // податоците за клиентот се пред сè друго
  assert.ok(html.includes('Марија Петровска') && html.includes('href="tel:070123456"'));
  assert.ok(html.indexOf('Марија Петровска') < html.indexOf('Износ'));
  assert.ok(html.includes(lender.name) && html.includes('KK-TEST22') && html.includes('01.01.2027,&nbsp;12:30'));
  // одлука на сопственикот (01.01.2027): без текстот на согласноста и без објасненија
  for (const body of [text, html]) {
    assert.ok(!body.includes(consentText(lender.name)));
    assert.ok(!body.includes('Пресметката е информативна'));
    // што останува на дното: кој ја праќа, како да се откажат, политика за приватност
    assert.ok(body.includes('се согласи да го контактирате за ова барање'));
    assert.ok(body.includes('Не сакате вакви барања') && body.includes('kontakt@kikocredit.com'));
    assert.ok(body.includes('https://kikocredit.com/privatnost/'));
  }
});
await test('брендирана порака: она што го внел клиентот не може да стане HTML', () => {
  const v = validateApplication(good()).value;
  const { html } = buildMail({ ...v, fullName: '<b>Марија</b> & "Ко" <img src=x onerror=1>', phone: '070"><i>1', requestNo: 'KK-TEST23' });
  assert.ok(html.includes('&lt;b&gt;Марија&lt;/b&gt; &amp; &quot;Ко&quot; &lt;img src=x onerror=1&gt;'));
  assert.ok(!html.includes('<b>Марија') && !html.includes('<img src=x') && !html.includes('<i>1'));
  assert.equal((html.match(/<img\b/g) || []).length, 1);   // само логото
});

console.log('Функцијата: во живо');
await test('успешно: една порака до давателот, во базата нема име ни телефон', async () => {
  const db = fakeDb(); const sent = [];
  const h = createHandler({ getDb: () => db, sendMail: async (m) => { sent.push(m); }, env: LIVE });
  const res = fakeRes();
  await h(req({ ...good(), to: 'napagac@evil.example', leadEmail: 'napagac@evil.example' }), res);
  assert.equal(res.statusCode, 201);
  assert.match(res.body.requestNo, /^KK-/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, lender.leadEmail);                       // адресата е од серверот, не од барањето
  assert.equal(sent[0].from, 'KikoCredit <baranja@mg.kikocredit.com>');
  assert.ok(sent[0].text.includes('Марија Петровска') && sent[0].html.includes('Марија Петровска'));
  assert.equal(sent[0].attachments.length, 1);                      // логото
  assert.ok(!sent[0].subject.includes('Марија') && !sent[0].subject.includes('070'));
  const stored = JSON.stringify(db.calls.map((c) => c.params));
  assert.ok(!stored.includes('Марија') && !stored.includes('Петровска') && !stored.includes('070123456') && !stored.includes('070 123 456'));
  assert.ok(db.calls.some((c) => /UPDATE lead_requests SET status = 'sent'/.test(c.sql)));
  assert.ok(!JSON.stringify(res.body).includes('Марија'));
});
await test('е-поштата паѓа: статус failed, корисникот добива грешка', async () => {
  const db = fakeDb();
  const h = createHandler({ getDb: () => db, sendMail: async () => { throw Object.assign(new Error('smtp: Марија Петровска 070123456'), { code: 'ECONNECTION' }); }, env: LIVE });
  const res = fakeRes();
  const logged = []; const orig = console.error; console.error = (...a) => logged.push(a.join(' '));
  try { await h(req(good()), res); } finally { console.error = orig; }
  assert.equal(res.statusCode, 502);
  assert.ok(db.calls.some((c) => /UPDATE lead_requests SET status = 'failed'/.test(c.sql)));
  assert.ok(!logged.join(' ').includes('Марија') && !logged.join(' ').includes('070123456'), 'личен податок во логот');
});
await test('дневна граница по давател и вкупно', async () => {
  for (const counts of [{ lenderCount: LIMITS.perLenderPerDay }, { totalCount: LIMITS.totalPerDay }]) {
    const db = fakeDb(counts); const sent = [];
    const res = fakeRes();
    await createHandler({ getDb: () => db, sendMail: async (m) => sent.push(m), env: LIVE })(req(good()), res);
    assert.equal(res.statusCode, 429);
    assert.equal(sent.length, 0);
  }
});
await test('без база или при грешка во базата не се испраќа ништо', async () => {
  const sent = [];
  let res = fakeRes();
  await createHandler({ getDb: () => null, sendMail: async (m) => sent.push(m), env: LIVE })(req(good()), res);
  assert.equal(res.statusCode, 503);
  res = fakeRes();
  const orig = console.error; console.error = () => {};
  try { await createHandler({ getDb: () => fakeDb({ failInsert: true }), sendMail: async (m) => sent.push(m), env: LIVE })(req(good()), res); } finally { console.error = orig; }
  assert.equal(res.statusCode, 500);
  assert.equal(sent.length, 0);
});
await test('туѓ сајт (Origin) и погрешен метод', async () => {
  const h = createHandler({ getDb: () => fakeDb(), sendMail: async () => { throw new Error('не смее'); }, env: LIVE });
  let res = fakeRes();
  await h(req(good(), { headers: { host: 'kikocredit.com', origin: 'https://evil.example' } }), res);
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await h({ method: 'PUT', headers: {} }, res);
  assert.equal(res.statusCode, 405);
});
await test('honeypot: лажен успех, ништо не се праќа ни запишува', async () => {
  const db = fakeDb(); const sent = [];
  const res = fakeRes();
  await createHandler({ getDb: () => db, sendMail: async (m) => sent.push(m), env: LIVE })(req({ ...good(), website: 'x' }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(sent.length, 0);
  assert.equal(db.calls.length, 0);
});

console.log('Функцијата: надвор од продукција и исклучено');
await test('проба без поставена адреса: ништо не оди и ништо не се запишува', async () => {
  const db = fakeDb(); const sent = [];
  const res = fakeRes();
  await createHandler({ getDb: () => db, sendMail: async (m) => sent.push(m), env: { VERCEL_ENV: 'preview' } })(req(good(), { headers: { host: 'x.vercel.app', origin: 'https://x.vercel.app' } }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.test, true);
  assert.equal(sent.length, 0);
  assert.equal(db.calls.length, 0);
});
await test('проба со REQUESTS_TEST_TO: пораката оди само на пробната адреса', async () => {
  const db = fakeDb(); const sent = [];
  const res = fakeRes();
  const env = { ...LIVE, VERCEL_ENV: 'preview', REQUESTS_TEST_TO: 'proba@example.com' };
  await createHandler({ getDb: () => db, sendMail: async (m) => sent.push(m), env })(req(good(), { headers: { host: 'x.vercel.app', origin: 'https://x.vercel.app' } }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'proba@example.com');
  assert.ok(sent[0].subject.startsWith('[ПРОБА]'));
  assert.equal(db.calls.length, 0);
});
await test('продукција без поставена е-пошта: исклучено', async () => {
  const res = fakeRes();
  await createHandler({ getDb: () => fakeDb(), sendMail: async () => { throw new Error('не смее'); }, env: { VERCEL_ENV: 'production' } })(req(good()), res);
  assert.equal(res.statusCode, 503);
});
await test('статистика: само со лозинка', async () => {
  const res = fakeRes();
  await createHandler({ getDb: () => fakeDb(), env: LIVE })({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 401);
});

console.log(`\nOK — ${passed} проверки поминаа. Даватели што примаат барања: ${activeInstitutions.filter(acceptsRequests).map((i) => i.name).join(', ')}`);
