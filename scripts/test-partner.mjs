// ============================================================================
//  scripts/test-partner.mjs — проба на пристапот за даватели (/api/partner) со ВИСТИНСКА Postgres-база.
//  Команда:  TEST_DATABASE_URL=postgres://kiko@127.0.0.1:5433/kikotest npm run test:partner
//
//  ⚠️ Пробата ги БРИШЕ табелите на пристапот за даватели (пробните и продукциските), lead_requests
//  и clicks. Затоа работи само со локална база чие име содржи „test“ — никогаш со базата на сајтот.
//
//  Најважното што се проверува:
//   - еднократната лозинка се враќа само еднаш и во базата ја нема (само отпечаток);
//   - по 5 погрешни обиди сметката се заклучува; одговорот не открива дали постои корисничко име;
//   - давателот мора да ја смени лозинката и да ги прифати правилата пред да внесе услови;
//   - давателот гледа и менува само свои податоци; условите не важат без одобрување;
//   - запирањето на барањата важи веднаш; адресата за барања е секогаш онаа што важи во базата;
//   - пробата и продукцијата се во одвоени табели;
//   - одобрените услови стигнуваат во податоците на сајтот преку scripts/lender-overrides.mjs.
// ============================================================================
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const URL_ = process.env.TEST_DATABASE_URL || '';
let parsed;
try { parsed = new URL(URL_); } catch { parsed = null; }
if (!parsed || !['localhost', '127.0.0.1'].includes(parsed.hostname) || !/test/i.test(parsed.pathname)) {
  console.error('test:partner бара TEST_DATABASE_URL кон ЛОКАЛНА база чие име содржи „test“, на пр.\n  TEST_DATABASE_URL=postgres://kiko@127.0.0.1:5433/kikotest npm run test:partner');
  process.exit(1);
}
const ADMIN = 'проба-админ-лозинка-2027';
process.env.ADMIN_PASSWORD = ADMIN;          // за статистиката на барањата (api/apply.js)

const { createHandler } = await import('../api/partner.js');
const { createHandler: createApply } = await import('../api/apply.js');
const { partnerStore, tablePrefix } = await import('../server/partner-store.js');
const { hashPassword, verifyPassword, randomPassword, randomSuffix, tokenHash } = await import('../server/passwords.js');
const { activeInstitutions, baseInstitutions, SVT_LEGAL_MAX } = await import('../src/institutions.js');
const { applyLenderOverrides } = await import('../src/overrides.js');
const {
  ADMIN_PASSWORD_MIN, FIRST_PASSWORD_DAYS, PARTNER_RULES_VERSION, checkNewPassword, checkUsername, validateProfile, profileOf, sameProfile, emailMatchesWebsite,
} = await import('../src/partner.js');
const { CONSENT_VERSION, acceptsRequests } = await import('../src/requests.js');

const db = new pg.Pool({ connectionString: URL_, max: 3 });
await db.query(`DROP TABLE IF EXISTS lender_accounts, lender_sessions, lender_changes,
  test_lender_accounts, test_lender_sessions, test_lender_changes, lead_requests, clicks`);

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };
const quiet = async (fn) => { const orig = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = orig; } };

function fakeRes() {
  return { statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
}
const hooks = [];
const fetchHook = async (u) => { hooks.push(u); return { ok: true }; };
const TEST_ENV = { ADMIN_PASSWORD: ADMIN };                                   // преглед / локално → табели test_…
const PROD_ENV = { VERCEL_ENV: 'production', ADMIN_PASSWORD: ADMIN, DEPLOY_HOOK_URL: 'https://hook.example/deploy' };
const notices = [];                                                           // пораки до сопственикот
const sendNotice = async (m) => { notices.push(m); };
const handler = createHandler({ getDb: () => db, env: TEST_ENV, fetch: fetchHook, sendMail: sendNotice });
const prod = createHandler({ getDb: () => db, env: PROD_ENV, fetch: fetchHook, sendMail: sendNotice });
const b64 = (s) => 'b64:' + Buffer.from(s, 'utf8').toString('base64');
const call = async (body, token, h = handler) => {
  const res = fakeRes();
  await h({ method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body }, res);
  return res;
};
const admin = (body, h) => call(body, b64(ADMIN), h);
const T = partnerStore('test_');
const P = partnerStore('');

const A = baseInstitutions.find((i) => i.slug === 'solidus');
const B = baseInstitutions.find((i) => i.slug === 'mint-sn');
const NEW_PW = 'Nova-Lozinka-2027';
const good = { interestRate: '9,5', svt: 39.9, minAmount: 10000, maxAmount: 250000, minMonths: 6, maxMonths: 36, leadEmail: 'Krediti@Solidus.mk' };

console.log('Пред прва употреба на пристапот (табелите уште не постојат)');
const LIVE = { VERCEL_ENV: 'production', SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'baranja@mg.kikocredit.com' };
const sent = [];
const apply = createApply({ getDb: () => db, sendMail: async (m) => sent.push(m), env: LIVE });
const sendRequest = async (instId, amount = 30000, monthlyPayment = 5000) => {
  const res = fakeRes();
  await quiet(() => apply({ method: 'POST', headers: { host: 'kikocredit.com', origin: 'https://kikocredit.com', 'user-agent': 'iPhone' },
    body: { institutionId: instId, amount, monthlyPayment, fullName: 'Марија Петровска', phone: '070 123 456', consent: true, consentVersion: CONSENT_VERSION } }, res));
  return res;
};
await test('без пристап за даватели: основната адреса, ред без име и телефон', async () => {
  const res = await sendRequest(A.id);
  assert.equal(res.statusCode, 201); assert.equal(sent.length, 1); assert.equal(sent[0].to, A.leadEmail);
  const rows = (await db.query('SELECT * FROM lead_requests')).rows;
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'sent'); assert.equal(rows[0].request_no, res.body.requestNo);
  assert.ok(!JSON.stringify(rows).includes('Марија') && !JSON.stringify(rows).includes('070123456'));
});

console.log('Лозинки и проверки');
await test('отпечаток на лозинка', async () => {
  const h = await hashPassword('Тајна-лозинка-1');
  assert.match(h, /^scrypt\$32768\$8\$3\$/);
  assert.ok(!h.includes('Тајна'));
  assert.equal(await verifyPassword('Тајна-лозинка-1', h), true);
  assert.equal(await verifyPassword('тајна-лозинка-1', h), false);
  assert.equal(await verifyPassword('x', 'не-е-отпечаток'), false);
  assert.equal(await verifyPassword('x', 'scrypt$16384$8$1$AAAA$AAAA'), false);   // прекраток клуч
  assert.notEqual(h, await hashPassword('Тајна-лозинка-1'));                     // различна сол секој пат
  assert.match(randomPassword(), /^[a-hjkmnp-zA-HJKMNP-Z2-9]{14}$/);
  assert.match(randomSuffix(), /^[a-hjkmnp-z2-9]{4}$/);
});
await test('правила за лозинка и корисничко име', () => {
  assert.ok(checkNewPassword('кратка'));
  assert.ok(checkNewPassword('solidus-2027-x', 'solidus'));
  assert.ok(checkNewPassword('aaaaaaaaaaaa'));
  assert.equal(checkNewPassword(NEW_PW, 'solidus-k7m2'), null);
  assert.ok(checkUsername('abc'));
  assert.ok(checkUsername('Солидус-кредити'));
  assert.ok(checkUsername('solidus krediti'));
  assert.ok(checkUsername('-solidus'));
  assert.equal(checkUsername('solidus.krediti_2027'), null);
});
await test('проверка на условите', () => {
  const v = validateProfile(good, { svtMax: SVT_LEGAL_MAX }).value;
  assert.deepEqual(v, { interestRate: 9.5, svt: 39.9, minAmount: 10000, maxAmount: 250000, minMonths: 6, maxMonths: 36, leadEmail: 'krediti@solidus.mk' });
  assert.ok(validateProfile({ ...good, svt: 5 }).error);                   // СВТ под каматата
  assert.ok(validateProfile({ ...good, svt: 75 }, { svtMax: 60 }).error);  // над законската граница
  assert.ok(validateProfile({ ...good, minAmount: 300000 }).error);
  assert.ok(validateProfile({ ...good, maxMonths: 3 }).error);
  assert.ok(validateProfile({ ...good, maxAmount: 'многу' }).error);
  assert.ok(validateProfile({ ...good, leadEmail: 'не е адреса' }).error);
  assert.ok(validateProfile({ ...good, leadEmail: 'a@b.mk\nBcc: x@y.z' }).error);
  assert.equal(validateProfile({ ...good, minAmount: '', leadEmail: '' }).value.minAmount, null);
  assert.equal(emailMatchesWebsite('info@solidus.mk', 'solidus.mk'), true);
  assert.equal(emailMatchesWebsite('info@mail.solidus.mk', 'https://www.solidus.mk/krediti'), true);
  assert.equal(emailMatchesWebsite('nekoj@gmail.com', 'solidus.mk'), false);
  assert.equal(emailMatchesWebsite('nekoj@com.mk', 'stb.com.mk'), false);
  assert.equal(emailMatchesWebsite('info@solidus.mk.evil.example', 'solidus.mk'), false);
});
await test('условите на давателот врз основните податоци', () => {
  const o = { interestRate: 9.5, svt: 39.9, minAmount: 10000, maxAmount: 250000, minMonths: 6, maxMonths: 36, leadEmail: '', approvedAt: '2027-01-15' };
  const out = applyLenderOverrides(baseInstitutions, { [A.id]: o });
  const a = out.find((i) => i.id === A.id);
  assert.equal(a.svt, 39.9); assert.equal(a.svtVerified, true); assert.equal(a.maxAmount, 250000);
  assert.equal(a.lenderEntered, '2027-01-15'); assert.equal(a.verifiedAt, '2027-01-15');
  assert.equal(a.leadEmail, undefined);                                    // празна е-пошта = без барања
  assert.ok(a.notes.includes(`ги внесе ${A.name}`) && a.notes.includes('15.01.2027'));
  assert.deepEqual(out.find((i) => i.id === B.id), B);                     // другите недопрени
  const inactive = baseInstitutions.find((i) => !i.active);
  assert.equal(applyLenderOverrides(baseInstitutions, { [inactive.id]: { svt: 1 } }, [inactive.id]).find((i) => i.id === inactive.id), inactive);
  // запрени барања: условите остануваат, адресата ја нема
  const stopped = applyLenderOverrides(baseInstitutions, {}, [B.id]).find((i) => i.id === B.id);
  assert.equal(stopped.leadEmail, undefined); assert.equal(stopped.requestsPaused, true); assert.equal(stopped.svt, B.svt);
  assert.equal(acceptsRequests(stopped), false); assert.equal(acceptsRequests(B), true);
  const both = applyLenderOverrides(baseInstitutions, { [A.id]: { ...o, leadEmail: 'a@solidus.mk' } }, [A.id]).find((i) => i.id === A.id);
  assert.equal(both.leadEmail, undefined); assert.equal(both.svt, 39.9);
  // на серверот: вистинската адреса; на сајтот: само знак
  const server = applyLenderOverrides([A], { [A.id]: { ...o, leadEmail: 'a@solidus.mk' } })[0];
  assert.equal(server.leadEmail, 'a@solidus.mk'); assert.equal(server.leadEmailByLender, undefined);
  const site = applyLenderOverrides([A], { [A.id]: { ...o, takesRequests: true } })[0];
  assert.equal(site.leadEmail, undefined); assert.equal(site.leadEmailByLender, true); assert.equal(acceptsRequests(site), true);
});

console.log('Сопственик: создавање пристап');
let userA; let pwA; let tokenA;
await test('без лозинката за статистика нема пристап; прекратка лозинка не го отвора делот', async () => {
  assert.equal((await call({ action: 'admin-list' })).statusCode, 401);
  assert.equal((await call({ action: 'admin-create', institutionId: A.id }, b64('погрешна'))).statusCode, 401);
  assert.equal(ADMIN_PASSWORD_MIN, 16);
  const weak = createHandler({ getDb: () => db, env: { ADMIN_PASSWORD: 'kiko2026' } });
  const r = await call({ action: 'admin-list' }, b64('kiko2026'), weak);
  assert.equal(r.statusCode, 403); assert.equal(r.body.code, 'weak-admin-password');
  assert.equal((await call({ action: 'admin-create', institutionId: A.id }, b64('kiko2026'), weak)).statusCode, 403);
  assert.equal((await db.query(`SELECT to_regclass('test_lender_accounts') AS t`)).rows[0].t, null);   // ништо не е создадено
});
await test('создава сметка; лозинката се враќа еднаш и ја нема во базата', async () => {
  const r = await admin({ action: 'admin-create', institutionId: A.id });
  assert.equal(r.statusCode, 201);
  assert.match(r.body.username, /^solidus-[a-hjkmnp-z2-9]{4}$/);
  assert.match(r.body.password, /^[a-zA-Z2-9]{14}$/);
  assert.equal(r.body.isNew, true); assert.equal(r.body.validDays, FIRST_PASSWORD_DAYS);
  userA = r.body.username; pwA = r.body.password;
  const row = (await db.query('SELECT * FROM test_lender_accounts WHERE institution_id = $1', [A.id])).rows[0];
  assert.ok(row.pass_hash.startsWith('scrypt$') && row.must_change === true);
  assert.ok(!JSON.stringify(row).includes(pwA));
  assert.equal((await admin({ action: 'admin-create', institutionId: 99999 })).statusCode, 404);
  const inactive = baseInstitutions.find((i) => !i.active);
  assert.equal((await admin({ action: 'admin-create', institutionId: inactive.id })).statusCode, 404);
});
await test('пробата и продукцијата се одвоени', async () => {
  assert.equal(tablePrefix({}), 'test_'); assert.equal(tablePrefix({ VERCEL_ENV: 'preview' }), 'test_'); assert.equal(tablePrefix({ VERCEL_ENV: 'production' }), '');
  const list = (await admin({ action: 'admin-list' }, prod)).body;
  assert.equal(list.test, false);
  assert.ok(list.lenders.every((l) => l.account === null));                 // сметката од пробата ја нема во продукција
  assert.equal((await call({ action: 'login', username: userA, password: pwA }, null, prod)).statusCode, 401);
  assert.equal((await admin({ action: 'admin-list' })).body.test, true);
});

console.log('Давател: најава');
await test('погрешна лозинка и непостоечко име даваат ист одговор и траат исто', async () => {
  const timed = async (body) => { const t = Date.now(); const r = await call(body); return [r, Date.now() - t]; };
  const [wrong, tWrong] = await timed({ action: 'login', username: userA, password: 'погрешна-лозинка' });
  const [nobody, tNobody] = await timed({ action: 'login', username: 'nepostoi', password: 'погрешна-лозинка' });
  assert.equal(wrong.statusCode, 401); assert.equal(nobody.statusCode, 401);
  assert.deepEqual(wrong.body, nobody.body);
  for (const t of [tWrong, tNobody]) assert.ok(t >= 440 && t < 900, `траење ${t} ms`);            // задржано до ист праг + случаен додаток
  const [huge, tHuge] = await timed({ action: 'login', username: userA, password: 'x'.repeat(5000) });   // предолг внес не се ни проверува
  assert.equal(huge.statusCode, 401); assert.ok(tHuge >= 440 && tHuge < 900);
  assert.equal((await call({ action: 'login', username: '', password: '' })).statusCode, 401);
  assert.equal((await call({ action: 'login', username: 'solidus', password: pwA })).statusCode, 401);   // без случајниот додаток
});
const lockMinutes = async (id) => Math.round((await db.query(`SELECT EXTRACT(EPOCH FROM (locked_until - now())) / 60 AS m FROM test_lender_accounts WHERE institution_id = $1`, [id])).rows[0].m);
await test('заклучување по 5 погрешни обиди, и со точна лозинка; секое следно е двојно подолго', async () => {
  let last;
  for (let n = 0; n < 4; n++) last = await call({ action: 'login', username: userA, password: 'x' + n });   // вкупно 5 со претходниот
  assert.equal(last.statusCode, 429);
  assert.equal((await call({ action: 'login', username: userA, password: pwA })).statusCode, 429);
  assert.equal(await lockMinutes(A.id), 15);
  for (const expected of [30, 60]) {
    await db.query('UPDATE test_lender_accounts SET locked_until = NULL WHERE institution_id = $1', [A.id]);
    for (let n = 0; n < 5; n++) last = await call({ action: 'login', username: userA, password: 'y' + n });
    assert.equal(last.statusCode, 429); assert.equal(await lockMinutes(A.id), expected);
  }
  await db.query('UPDATE test_lender_accounts SET locked_until = NULL, lock_level = 20 WHERE institution_id = $1', [A.id]);
  for (let n = 0; n < 5; n++) await call({ action: 'login', username: userA, password: 'z' + n });
  assert.equal(await lockMinutes(A.id), 1440);                                                            // најмногу 24 часа
  await db.query('UPDATE test_lender_accounts SET locked_until = NULL WHERE institution_id = $1', [A.id]);
});
await test('еднократната лозинка истекува', async () => {
  await db.query(`UPDATE test_lender_accounts SET password_set_at = now() - interval '${FIRST_PASSWORD_DAYS + 1} days' WHERE institution_id = $1`, [A.id]);
  const r = await call({ action: 'login', username: userA, password: pwA });
  assert.equal(r.statusCode, 403); assert.equal(r.body.code, 'first-password-expired');
  assert.equal((await call({ action: 'login', username: userA, password: 'погрешна' })).statusCode, 401);   // без точна лозинка не се дознава
  const again = await admin({ action: 'admin-create', institutionId: A.id });                              // нова еднократна лозинка
  assert.equal(again.body.username, userA); assert.equal(again.body.isNew, false); assert.notEqual(again.body.password, pwA);
  assert.equal((await call({ action: 'login', username: userA, password: pwA })).statusCode, 401);
  pwA = again.body.password;
});
await test('успешна најава: токен, во базата само отпечаток', async () => {
  const r = await call({ action: 'login', username: `  ${userA.toUpperCase()} `, password: pwA });
  assert.equal(r.statusCode, 200); assert.equal(r.body.mustChange, true);
  tokenA = r.body.token;
  const s = (await db.query('SELECT * FROM test_lender_sessions')).rows;
  assert.equal(s.length, 1); assert.equal(s[0].token_hash, tokenHash(tokenA)); assert.ok(!JSON.stringify(s).includes(tokenA));
  assert.equal((await call({ action: 'me' }, 'измислен-токен')).statusCode, 401);
  assert.equal((await call({ action: 'me' })).statusCode, 401);
  assert.equal((await call({ action: 'me' }, tokenA, prod)).statusCode, 401);     // токен од пробата не важи во продукција
});
await test('пред промена на лозинката не може ништо друго', async () => {
  assert.equal((await call({ action: 'submit', values: good }, tokenA)).statusCode, 403);
  assert.equal((await call({ action: 'pause-requests', paused: true }, tokenA)).statusCode, 403);
  assert.equal((await call({ action: 'change-username', currentPassword: pwA, newUsername: 'solidus-krediti' }, tokenA)).statusCode, 403);
  assert.equal((await call({ action: 'me' }, tokenA)).body.mustChange, true);
});
await test('промена на лозинка: правила, прифаќање, старата повеќе не важи', async () => {
  const second = (await call({ action: 'login', username: userA, password: pwA })).body.token;   // втора сесија
  assert.equal((await call({ action: 'change-password', currentPassword: 'не-е-таа', newPassword: NEW_PW, acceptRules: true }, tokenA)).statusCode, 400);
  assert.equal((await call({ action: 'change-password', currentPassword: pwA, newPassword: 'кратка', acceptRules: true }, tokenA)).statusCode, 400);
  assert.equal((await call({ action: 'change-password', currentPassword: pwA, newPassword: pwA, acceptRules: true }, tokenA)).statusCode, 400);
  assert.equal((await call({ action: 'change-password', currentPassword: pwA, newPassword: `${userA}-2027`, acceptRules: true }, tokenA)).statusCode, 400);
  assert.equal((await call({ action: 'change-password', currentPassword: pwA, newPassword: NEW_PW }, tokenA)).statusCode, 400);      // без правилата
  assert.equal((await call({ action: 'change-password', currentPassword: pwA, newPassword: NEW_PW, acceptRules: true }, tokenA)).statusCode, 200);
  assert.equal((await call({ action: 'login', username: userA, password: pwA })).statusCode, 401);
  assert.equal((await call({ action: 'me' }, second)).statusCode, 401);            // другите сесии се избришани
  const me = (await call({ action: 'me' }, tokenA)).body;
  assert.equal(me.mustChange, false); assert.equal(me.rulesAccepted, true); assert.equal(me.rules.version, PARTNER_RULES_VERSION);
  assert.equal(me.test, true); assert.equal(me.lender.name, A.name); assert.deepEqual(me.current, profileOf(A));
  assert.equal(me.pending, null); assert.equal(me.ownTermsSince, null); assert.equal(me.requestsPaused, false);
  assert.deepEqual(me.stats, { clicks30: 0, clicksTotal: 0, requests30: 1, requestsTotal: 1 });     // барањето од почетокот на пробата
  const row = (await db.query('SELECT * FROM test_lender_accounts WHERE institution_id = $1', [A.id])).rows[0];
  assert.equal(row.rules_version, PARTNER_RULES_VERSION); assert.ok(row.rules_accepted_at);
  assert.equal(row.lock_level, 0);                                                 // успешната најава го врати заклучувањето на почеток
  const all = JSON.stringify((await db.query('SELECT * FROM test_lender_accounts')).rows);
  assert.ok(!all.includes(NEW_PW) && !all.includes(pwA), 'лозинка во базата');
});

await test('нова верзија на правилата: давателот ги прифаќа повторно пред да продолжи', async () => {
  await db.query(`UPDATE test_lender_accounts SET rules_version = '2026-01-01' WHERE institution_id = $1`, [A.id]);
  assert.equal((await call({ action: 'me' }, tokenA)).body.rulesAccepted, false);
  assert.equal((await call({ action: 'submit', values: good }, tokenA)).statusCode, 403);
  assert.equal((await call({ action: 'accept-rules' }, tokenA)).statusCode, 400);
  assert.equal((await call({ action: 'accept-rules', acceptRules: true }, tokenA)).statusCode, 200);
  assert.equal((await call({ action: 'me' }, tokenA)).body.rulesAccepted, true);
});

console.log('Давател: внес на услови');
await test('невалидни услови се одбиваат', async () => {
  for (const bad of [{ ...good, svt: 5 }, { ...good, svt: 99 }, { ...good, leadEmail: 'x@' }, { ...good, maxAmount: 0 }, null]) {
    assert.equal((await call({ action: 'submit', values: bad }, tokenA)).statusCode, 400);
  }
  assert.equal((await call({ action: 'submit', values: profileOf(A) }, tokenA)).statusCode, 400);   // нема промена
});
await test('промената чека; ништо не важи без одобрување', async () => {
  const r = await call({ action: 'submit', values: good }, tokenA);
  assert.equal(r.statusCode, 201);
  const me = (await call({ action: 'me' }, tokenA)).body;
  assert.equal(me.pending.proposed.svt, 39.9); assert.deepEqual(me.current, profileOf(A));
  assert.deepEqual(await T.lenderStates(db), { overrides: {}, paused: [] });
  assert.equal((await call({ action: 'submit', values: good }, tokenA)).statusCode, 400);            // истата веќе чека
  const back = await call({ action: 'submit', values: profileOf(A) }, tokenA);                        // се премислил
  assert.equal(back.body.withdrawn, true);
  assert.equal((await call({ action: 'me' }, tokenA)).body.pending, null);
  assert.equal((await call({ action: 'submit', values: { ...good, leadEmail: 'lead@gmail.com' } }, tokenA)).statusCode, 201);
});
let tokenB; let userB;
await test('друг давател гледа само свои податоци', async () => {
  const c = await admin({ action: 'admin-create', institutionId: B.id });
  userB = c.body.username;
  const l = await call({ action: 'login', username: userB, password: c.body.password });
  tokenB = l.body.token;
  await call({ action: 'change-password', currentPassword: c.body.password, newPassword: 'Druga-Lozinka-2027', acceptRules: true }, tokenB);
  const me = (await call({ action: 'me' }, tokenB)).body;
  assert.equal(me.lender.id, B.id); assert.equal(me.pending, null); assert.deepEqual(me.current, profileOf(B));
  assert.ok(!JSON.stringify(me).includes(A.name) && !JSON.stringify(me).includes('lead@gmail.com'));
  assert.equal((await call({ action: 'admin-list' }, tokenB)).statusCode, 401);                      // сесија на давател не е админ
  assert.equal((await call({ action: 'admin-decide', changeId: 1, approve: true }, tokenB)).statusCode, 401);
});
await test('корисничко име: само слободно и исправно, со лозинка', async () => {
  const pw = 'Druga-Lozinka-2027';
  assert.equal((await call({ action: 'change-username', currentPassword: 'погрешна', newUsername: 'mint-krediti' }, tokenB)).statusCode, 400);
  assert.equal((await call({ action: 'change-username', currentPassword: pw, newUsername: 'ab' }, tokenB)).statusCode, 400);
  assert.equal((await call({ action: 'change-username', currentPassword: pw, newUsername: userA }, tokenB)).statusCode, 400);     // зафатено
  assert.equal((await call({ action: 'change-username', currentPassword: pw, newUsername: 'solidus' }, tokenB)).statusCode, 400);  // име на туѓа страница
  assert.equal((await call({ action: 'change-username', currentPassword: pw, newUsername: userB }, tokenB)).statusCode, 400);     // исто
  const r = await call({ action: 'change-username', currentPassword: pw, newUsername: ' Mint.Krediti ' }, tokenB);
  assert.equal(r.statusCode, 200); assert.equal(r.body.username, 'mint.krediti');
  assert.equal((await call({ action: 'me' }, tokenB)).body.username, 'mint.krediti');               // сесијата останува
  assert.equal((await call({ action: 'login', username: userB, password: pw })).statusCode, 401);   // старото име повеќе не важи
  assert.equal((await call({ action: 'login', username: 'mint.krediti', password: pw })).statusCode, 200);
  assert.equal((await call({ action: 'change-username', currentPassword: pw, newUsername: 'mint-sn' }, tokenB)).statusCode, 200);  // своето име на страницата смее
});

await test('погодување на лозинката од најавена сесија: сметката се заклучува и сесиите се бришат', async () => {
  const c = await admin({ action: 'admin-create', institutionId: 5 });
  const t5 = (await call({ action: 'login', username: c.body.username, password: c.body.password })).body.token;
  await call({ action: 'change-password', currentPassword: c.body.password, newPassword: 'Treta-Lozinka-2027', acceptRules: true }, t5);
  let last;
  for (let n = 0; n < 5; n++) last = await call({ action: n % 2 ? 'change-username' : 'change-password', currentPassword: 'pogoduvam-' + n, newPassword: 'Cetvrta-Lozinka-2027', newUsername: 'one.finance' }, t5);
  assert.equal(last.statusCode, 429);
  assert.equal((await call({ action: 'me' }, t5)).statusCode, 401);                                    // сесијата е избришана
  assert.equal((await call({ action: 'login', username: c.body.username, password: 'Treta-Lozinka-2027' })).statusCode, 429);
  assert.equal((await db.query('SELECT username FROM test_lender_accounts WHERE institution_id = 5')).rows[0].username, c.body.username);
  await db.query('DELETE FROM test_lender_accounts WHERE institution_id = 5');
});

console.log('Сопственик: одобрување');
let changeId;
await test('листа: промената чека, туѓ домен на е-поштата е означен', async () => {
  const r = (await admin({ action: 'admin-list' })).body;
  assert.equal(r.pending.length, 1);
  changeId = r.pending[0].id;
  assert.equal(r.pending[0].institution_name, A.name); assert.equal(r.pending[0].emailDomainOk, false);
  assert.equal(r.pending[0].previous.svt, A.svt); assert.equal(r.pending[0].proposed.svt, 39.9); assert.equal(r.pending[0].source, A.source);
  assert.equal(r.lenders.find((l) => l.id === A.id).account.username, userA);
  assert.equal(r.lenders.find((l) => l.id === 1).account, null);
  assert.equal(r.deployHook, false);
  assert.ok(!JSON.stringify(r).includes('pass_hash') && !JSON.stringify(r).includes('scrypt$'));
});
await test('одбивање со забелешка: ништо не важи', async () => {
  const r = await admin({ action: 'admin-decide', changeId, approve: false, note: 'Адресата не е на вашиот домен.' });
  assert.equal(r.body.status, 'rejected'); assert.equal(r.body.deploy, 'none');
  const me = (await call({ action: 'me' }, tokenA)).body;
  assert.equal(me.lastDecision.status, 'rejected'); assert.equal(me.lastDecision.note, 'Адресата не е на вашиот домен.');
  assert.deepEqual(me.current, profileOf(A)); assert.deepEqual((await T.lenderStates(db)).overrides, {});
  assert.equal((await admin({ action: 'admin-decide', changeId, approve: true })).statusCode, 404);  // веќе одлучено
});
await test('одобрување: условите важат (во пробата без барање за нов build)', async () => {
  await call({ action: 'submit', values: good }, tokenA);
  const id = (await admin({ action: 'admin-list' })).body.pending[0].id;
  hooks.length = 0;
  const r = await admin({ action: 'admin-decide', changeId: id, approve: true });
  assert.equal(r.body.status, 'approved'); assert.equal(r.body.deploy, 'none'); assert.deepEqual(hooks, []);
  const o = (await T.lenderStates(db)).overrides;
  assert.deepEqual(Object.keys(o), [String(A.id)]);
  assert.equal(o[A.id].svt, 39.9); assert.equal(o[A.id].leadEmail, 'krediti@solidus.mk'); assert.match(o[A.id].approvedAt, /^\d{4}-\d{2}-\d{2}$/);
  const me = (await call({ action: 'me' }, tokenA)).body;
  assert.equal(me.current.svt, 39.9); assert.match(me.ownTermsSince, /^\d{4}-\d{2}-\d{2}$/); assert.equal(me.lastDecision.status, 'approved');
  assert.equal(sameProfile(me.current, validateProfile(good).value), true);
  assert.equal((await admin({ action: 'admin-list' })).body.lenders.find((l) => l.id === A.id).ownTerms, me.ownTermsSince);
  assert.deepEqual(await P.lenderStates(db), { overrides: {}, paused: [] });                         // продукцијата е недопрена
});
await test('давателот ги запира и ги пушта барањата, веднаш', async () => {
  const r = await call({ action: 'pause-requests', paused: true }, tokenA);
  assert.equal(r.body.requestsPaused, true);
  assert.deepEqual((await T.lenderStates(db)).paused, [A.id]);
  assert.deepEqual(await T.lenderState(db, A.id).then((s) => [s.paused, s.override.leadEmail]), [true, 'krediti@solidus.mk']);
  assert.equal((await call({ action: 'me' }, tokenA)).body.requestsPaused, true);
  assert.equal((await admin({ action: 'admin-list' })).body.lenders.find((l) => l.id === A.id).account.requests_paused_at != null, true);
  await call({ action: 'pause-requests', paused: false }, tokenA);
  assert.deepEqual((await T.lenderStates(db)).paused, []);
  assert.deepEqual(await T.lenderState(db, B.id), { override: null, paused: false });
});
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const runBuildStep = (env) => {
  const file = join(tmpdir(), `lender-overrides-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  execFileSync(process.execPath, ['scripts/lender-overrides.mjs', '--write'], { cwd: root, env: { PATH: process.env.PATH, DATABASE_URL: URL_, LENDER_OVERRIDES_FILE: file, ...env }, stdio: 'pipe' });
  return import(pathToFileURL(file).href).finally(() => rmSync(file));
};
await test('build-от ги запишува одобрените услови во податоците (проба и продукција одвоено)', async () => {
  await call({ action: 'pause-requests', paused: true }, tokenB);
  const t = await runBuildStep({});
  const list = applyLenderOverrides(baseInstitutions, t.LENDER_OVERRIDES, t.LENDER_PAUSED);
  const a = list.find((i) => i.id === A.id);
  assert.equal(a.svt, 39.9); assert.equal(a.maxAmount, 250000); assert.ok(a.lenderEntered);
  // адресата што ја внел давателот не стигнува до сајтот: само знак дека прима барања
  assert.equal(a.leadEmail, undefined); assert.equal(a.leadEmailByLender, true); assert.equal(acceptsRequests(a), true);
  assert.equal(t.LENDER_OVERRIDES[A.id].takesRequests, true);
  assert.ok(!JSON.stringify(t).includes('solidus.mk') && !('leadEmail' in t.LENDER_OVERRIDES[A.id]));
  assert.deepEqual(t.LENDER_PAUSED, [B.id]);
  assert.equal(acceptsRequests(list.find((i) => i.id === B.id)), false);
  const p = await runBuildStep({ VERCEL_ENV: 'production' });
  assert.deepEqual(p.LENDER_OVERRIDES, {}); assert.deepEqual(p.LENDER_PAUSED, []);
  const repoFile = readFileSync(join(root, 'src', 'lender-overrides.generated.js'), 'utf8');
  assert.ok(repoFile.includes('LENDER_OVERRIDES = {};') && repoFile.includes('LENDER_PAUSED = [];'), 'фајлот во репото мора да остане празен');
  await call({ action: 'pause-requests', paused: false }, tokenB);
});
await test('build-от паѓа во продукција ако базата не одговара; на преглед продолжува', async () => {
  const bad = { PATH: process.env.PATH, DATABASE_URL: 'postgres://kiko@127.0.0.1:1/kikotest', LENDER_OVERRIDES_FILE: join(tmpdir(), 'не-се-запишува.mjs') };
  assert.throws(() => execFileSync(process.execPath, ['scripts/lender-overrides.mjs', '--write'], { cwd: root, env: { ...bad, VERCEL_ENV: 'production' }, stdio: 'pipe' }));
  execFileSync(process.execPath, ['scripts/lender-overrides.mjs', '--write'], { cwd: root, env: { ...bad, VERCEL_ENV: 'preview' }, stdio: 'pipe' });
});
await test('нова одобрена промена ја заменува старата; повлекување ги враќа основните податоци', async () => {
  await call({ action: 'submit', values: { ...good, svt: 41 } }, tokenA);
  const id = (await admin({ action: 'admin-list' })).body.pending[0].id;
  await admin({ action: 'admin-decide', changeId: id, approve: true });
  assert.equal((await T.lenderStates(db)).overrides[A.id].svt, 41);
  assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM test_lender_changes WHERE status = 'approved'`)).rows[0].n, 1);
  const r = await admin({ action: 'admin-revoke', institutionId: A.id, note: 'Проверка' });
  assert.equal(r.body.revoked, 1);
  assert.deepEqual((await T.lenderStates(db)).overrides, {});
  const me = (await call({ action: 'me' }, tokenA)).body;
  assert.deepEqual(me.current, profileOf(A)); assert.equal(me.ownTermsSince, null); assert.equal(me.lastDecision.status, 'revoked');
});

console.log('Сесии и исклучување');
await test('истечена сесија, одјава, исклучена сметка, нова лозинка', async () => {
  await db.query(`UPDATE test_lender_sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [tokenHash(tokenB)]);
  assert.equal((await call({ action: 'me' }, tokenB)).statusCode, 401);
  assert.equal((await call({ action: 'logout' }, tokenA)).statusCode, 200);
  assert.equal((await call({ action: 'me' }, tokenA)).statusCode, 401);
  tokenA = (await call({ action: 'login', username: userA, password: NEW_PW })).body.token;
  assert.equal((await admin({ action: 'admin-disable', institutionId: A.id, disabled: true })).statusCode, 200);
  assert.equal((await call({ action: 'me' }, tokenA)).statusCode, 401);
  assert.equal((await call({ action: 'login', username: userA, password: NEW_PW })).statusCode, 401);
  await admin({ action: 'admin-disable', institutionId: A.id, disabled: false });
  const reset = await admin({ action: 'admin-create', institutionId: A.id });                       // нова еднократна лозинка за истата сметка
  assert.equal(reset.body.username, userA);
  assert.equal((await call({ action: 'login', username: userA, password: NEW_PW })).statusCode, 401);
  const l = await call({ action: 'login', username: userA, password: reset.body.password });
  assert.equal(l.body.mustChange, true);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM test_lender_accounts')).rows[0].n, 2);
  assert.equal((await call({ action: 'нешто' }, l.body.token)).statusCode, 403);                       // прво мора нова лозинка
  const okB = (await call({ action: 'login', username: 'mint-sn', password: 'Druga-Lozinka-2027' })).body.token;
  assert.equal((await call({ action: 'нешто' }, okB)).statusCode, 400);
  const res = fakeRes(); await handler({ method: 'GET', headers: {} }, res); assert.equal(res.statusCode, 405);
  const noDb = fakeRes(); await createHandler({ getDb: () => null, env: TEST_ENV })({ method: 'POST', headers: {}, body: { action: 'login' } }, noDb); assert.equal(noDb.statusCode, 503);
});

console.log('Продукција: барањата одат каде што кажал давателот (api/apply.js со вистинска база)');
let prodToken;
await test('одобрена адреса на давателот важи веднаш и бара нов build', async () => {
  const c = await admin({ action: 'admin-create', institutionId: A.id }, prod);
  prodToken = (await call({ action: 'login', username: c.body.username, password: c.body.password }, null, prod)).body.token;
  await call({ action: 'change-password', currentPassword: c.body.password, newPassword: NEW_PW, acceptRules: true }, prodToken, prod);
  await call({ action: 'submit', values: good }, prodToken, prod);
  assert.equal((await sendRequest(A.id)).statusCode, 201);
  assert.equal(sent.at(-1).to, A.leadEmail);                                                          // додека чека одобрување: старата адреса
  const list = (await admin({ action: 'admin-list' }, prod)).body;
  assert.equal(list.deployHook, true); assert.equal(list.requestsMode, 'off');                        // PROD_ENV нема SMTP
  hooks.length = 0;
  const d = await admin({ action: 'admin-decide', changeId: list.pending[0].id, approve: true }, prod);
  assert.equal(d.body.deploy, 'started'); assert.deepEqual(hooks, ['https://hook.example/deploy']);
  const res = await sendRequest(A.id);
  assert.equal(res.statusCode, 201); assert.equal(sent.at(-1).to, 'krediti@solidus.mk');
  assert.ok(sent.at(-1).text.includes('пристапот за даватели'));
  assert.equal(Number((await db.query('SELECT svt FROM lead_requests ORDER BY id DESC LIMIT 1')).rows[0].svt), 39.9);
  assert.equal((await sendRequest(A.id, 260000, 20000)).statusCode, 400);                             // над неговиот највисок износ
});
await test('известување до сопственикот кога давател ќе внесе услови (само со поставена е-пошта)', async () => {
  assert.equal(notices.length, 0);                                                                    // досега никаде немаше SMTP
  const SMTP = { SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'baranja@mg.kikocredit.com' };
  const withMail = createHandler({ getDb: () => db, env: { ...PROD_ENV, ...SMTP }, fetch: fetchHook, sendMail: sendNotice });
  const r = await call({ action: 'submit', values: { ...good, svt: 38.5, leadEmail: 'tajna.adresa@solidus.mk' } }, prodToken, withMail);
  assert.equal(r.statusCode, 201); assert.equal(notices.length, 1);
  const m = notices[0];
  assert.equal(m.to, 'kontakt@kikocredit.com'); assert.equal(m.from, 'KikoCredit <baranja@mg.kikocredit.com>');
  assert.ok(m.subject.includes(A.name) && m.text.includes('https://kikocredit.com/#admin'));
  assert.ok(!JSON.stringify(m).includes('tajna.adresa') && !JSON.stringify(m).includes('38'));        // без адресата и без бројките
  await call({ action: 'submit', values: { ...good, svt: 38.6 } }, prodToken, withMail);              // втора промена во истиот час
  assert.equal(notices.length, 1);
  await db.query(`UPDATE lender_accounts SET notified_at = now() - interval '2 hours' WHERE institution_id = $1`, [A.id]);
  const failing = createHandler({ getDb: () => db, env: { ...PROD_ENV, ...SMTP }, fetch: fetchHook, sendMail: async () => { throw Object.assign(new Error('smtp'), { code: 'ECONNECTION' }); } });
  const f = await quiet(() => call({ action: 'submit', values: { ...good, svt: 38.7 } }, prodToken, failing));
  assert.equal(f.statusCode, 201);                                                                    // внесот успева и кога пораката не оди
  // надвор од продукција: само на пробната адреса, ако е поставена
  assert.equal((await call({ action: 'submit', values: good }, prodToken, prod)).body.withdrawn, true);   // исто како одобрените → промената се повлекува
  assert.equal((await admin({ action: 'admin-list' }, withMail)).body.notifications, true);
  assert.equal((await admin({ action: 'admin-list' }, prod)).body.notifications, false);
  const preview = createHandler({ getDb: () => db, env: { ...TEST_ENV, ...SMTP, REQUESTS_TEST_TO: 'proba@example.com' }, fetch: fetchHook, sendMail: sendNotice });
  const c = await admin({ action: 'admin-create', institutionId: 6 }, preview);
  const t6 = (await call({ action: 'login', username: c.body.username, password: c.body.password }, null, preview)).body.token;
  await call({ action: 'change-password', currentPassword: c.body.password, newPassword: 'Peta-Lozinka-2027', acceptRules: true }, t6, preview);
  const six = baseInstitutions.find((i) => i.id === 6);
  await call({ action: 'submit', values: { ...profileOf(six), maxAmount: six.maxAmount - 10000 } }, t6, preview);
  assert.equal(notices.length, 2); assert.equal(notices[1].to, 'proba@example.com'); assert.ok(notices[1].subject.startsWith('[ПРОБА]'));
  await db.query('DELETE FROM test_lender_changes WHERE institution_id = 6'); await db.query('DELETE FROM test_lender_accounts WHERE institution_id = 6');
});
await test('запрени барања: до давателот не оди ништо; пуштени: пак оди', async () => {
  const before = sent.length;
  hooks.length = 0;
  const p1 = await call({ action: 'pause-requests', paused: true }, prodToken, prod);
  assert.equal(p1.body.deploy, 'started');
  assert.equal((await sendRequest(A.id)).statusCode, 409);
  assert.equal(sent.length, before);
  const p2 = await call({ action: 'pause-requests', paused: false }, prodToken, prod);
  assert.equal(p2.body.deploy, 'none');                                                                // втора промена во 6 часа: без нов build
  assert.equal((await call({ action: 'pause-requests', paused: false }, prodToken, prod)).body.deploy, 'none');   // нема промена
  assert.equal(hooks.length, 1);
  assert.equal((await sendRequest(A.id)).statusCode, 201);
  assert.equal(sent.at(-1).to, 'krediti@solidus.mk');
});
await test('давателот ја трга адресата (одобрено) → нема барања; повлечени услови → основната адреса', async () => {
  await call({ action: 'submit', values: { ...good, leadEmail: '' } }, prodToken, prod);
  const id = (await admin({ action: 'admin-list' }, prod)).body.pending[0].id;
  await admin({ action: 'admin-decide', changeId: id, approve: true }, prod);
  const before = sent.length;
  assert.equal((await sendRequest(A.id)).statusCode, 409);
  assert.equal(sent.length, before);
  await admin({ action: 'admin-revoke', institutionId: A.id }, prod);
  assert.equal((await sendRequest(A.id)).statusCode, 201);
  assert.equal(sent.at(-1).to, A.leadEmail);
});
await test('статистика: сопственикот и давателот ги гледаат бројките, без лични податоци', async () => {
  const stats = fakeRes();
  await apply({ method: 'GET', headers: { authorization: `Bearer ${b64(ADMIN)}` } }, stats);
  assert.equal(stats.body.totals.sent, 5); assert.equal(stats.body.byInstitution[0].institution_name, A.name);
  const me = (await call({ action: 'me' }, prodToken, prod)).body;
  assert.equal(me.stats.requests30, 5); assert.equal(me.stats.requestsTotal, 5); assert.equal(me.test, false);
  assert.equal((await P.lenderStats(db, B.id)).requests30, 0);
  const everything = JSON.stringify([
    (await db.query('SELECT * FROM lead_requests')).rows, (await db.query('SELECT * FROM lender_changes')).rows,
    (await db.query('SELECT * FROM lender_accounts')).rows, stats.body, me,
  ]);
  assert.ok(!everything.includes('Марија') && !everything.includes('Петровска') && !everything.includes('070123456'), 'личен податок на клиент');
});

await db.end();
console.log(`\nOK — ${passed} проверки поминаа (Postgres ${parsed.hostname}:${parsed.port}${parsed.pathname}).`);
