// ============================================================================
//  /api/partner — пристап за даватели (Vercel serverless функција, Node.js, ESM)
// ----------------------------------------------------------------------------
//  POST /api/partner  { action, … }
//
//  Давател (по најава, со `Authorization: Bearer <токен на сесијата>`):
//    login            { username, password }                 → токен на сесија
//    me                                                       → неговите услови, промената што чека, бројки
//    change-password  { currentPassword, newPassword, acceptRules }
//    accept-rules     { acceptRules }                         → кога ќе се сменат правилата за даватели
//    change-username  { currentPassword, newUsername }
//    submit           { values }                              → промена што чека одобрување
//    pause-requests   { paused }                              → ги запира / пушта барањата, веднаш
//    logout
//
//  Сопственик (со лозинката за статистиката, `ADMIN_PASSWORD`, како /api/clicks):
//    admin-list                                               → сметки, промени што чекаат, последни одлуки
//    admin-create     { institutionId }                       → создава сметка или нова еднократна лозинка;
//                                                               лозинката се враќа САМО во овој одговор
//    admin-disable    { institutionId, disabled }
//    admin-decide     { changeId, approve, note }             → одобри / одбиј
//    admin-revoke     { institutionId }                       → врати ги основните податоци за давателот
//
//  Правила:
//   - Лозинките се чуваат само како scrypt-отпечаток; сесиите само како SHA-256 отпечаток.
//   - По 5 погрешни лозинки сметката се заклучува за 15 минути, а секое следно заклучување е двојно
//     подолго (до 24 часа). Одговорот за погрешно корисничко име и за погрешна лозинка е ист и трае
//     исто (server/passwords.js → failDelay); за непостоечко име не се пресметува отпечаток.
//   - Давателот гледа и менува само свои податоци. Условите не се објавуваат без одобрување.
//   - Делот за сопственикот работи само ако ADMIN_PASSWORD има најмалку 16 знаци: со неа се одобрува
//     на која адреса одат барањата со лични податоци.
//   - Одобрените услови стигнуваат на сајтот при следниот build (scripts/lender-overrides.mjs); ако
//     е поставена `DEPLOY_HOOK_URL`, одобрувањето веднаш бара нов build. Испраќањето на барањата
//     (api/apply.js) состојбата ја чита од базата, па адресата и запирањето важат веднаш.
//   - Кога давател ќе испрати услови на одобрување, сопственикот добива кратка порака на
//     kontakt@ (само ако е поставена е-поштата, SMTP_*; најмногу една на час по давател). Во
//     пораката нема податоци за клиенти ни адресата што ја внел давателот.
//   - Надвор од продукција сè оди во табели со префикс `test_` (server/partner-store.js).
//   - Тука нема податоци за клиенти.
// ============================================================================

import { getPool, isAuthorized, readBody } from '../server/db.js';
import { defaultSendMail, smtpConfigured } from '../server/mail.js';
import { partnerStore, tablePrefix } from '../server/partner-store.js';
import { hashPassword, verifyPassword, failDelay, randomPassword, randomSuffix, newToken, tokenHash } from '../server/passwords.js';
import { baseInstitutions, SVT_LEGAL_MAX } from '../src/institutions.js';
import { CONTACT } from '../src/contact.js';
import {
  ADMIN_PASSWORD_MIN, FIRST_PASSWORD_DAYS, PARTNER_RULES, PARTNER_RULES_VERSION,
  checkNewPassword, checkUsername, cleanUsername, emailMatchesWebsite, profileOf, sameProfile, validateProfile,
} from '../src/partner.js';
import { requestsMode } from '../src/requests.js';

const GENERIC_LOGIN_ERROR = 'Погрешно корисничко име или лозинка.';
const PAUSE_DEPLOY_HOURS = 6;
const PASSWORD_MAX = 200;      // подолг внес не се ни проверува
const NOTIFY_HOURS = 1;
const bearer = (req) => { const h = req.headers['authorization'] || ''; return h.startsWith('Bearer ') ? h.slice(7).trim() : ''; };
const minutesLeft = (until) => Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 60000));
const note500 = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) || null;

export function createHandler(deps = {}) {
  const getDb = deps.getDb || getPool;
  const env = deps.env || process.env;
  // Давателите се земаат од ОСНОВНИТЕ податоци во репото; условите што важат се пресметуваат од базата.
  const institutions = deps.institutions || baseInstitutions;
  const fetchImpl = deps.fetch || globalThis.fetch;
  const sendMail = deps.sendMail || defaultSendMail;
  const store = partnerStore(tablePrefix(env));
  const test = store.prefix !== '';
  const instById = (id) => institutions.find((i) => i.id === Number(id) && i.active) || null;

  // Условите што важат за давателот: последната одобрена промена, инаку основните податоци.
  const currentProfile = async (db, inst) => {
    const approved = await store.approvedFor(db, inst.id);
    return { profile: approved ? { ...profileOf(inst), ...approved.proposed } : profileOf(inst), approvedAt: approved?.approved_at || null };
  };

  const triggerDeploy = async () => {
    if (!env.DEPLOY_HOOK_URL) return 'none';
    try {
      const r = await fetchImpl(env.DEPLOY_HOOK_URL, { method: 'POST' });
      return r.ok ? 'started' : 'failed';
    } catch { return 'failed'; }
  };

  // Порака до сопственикот дека давател внел услови што чекаат одобрување. Во продукција оди на
  // kontakt@ (CONTACT.email); надвор од продукција само на REQUESTS_TEST_TO, ако е поставена.
  // Неуспешно известување никогаш не го расипува внесот на давателот.
  const notifyAddress = () => (!smtpConfigured(env) ? null : requestsMode(env) === 'live' ? CONTACT.email : env.REQUESTS_TEST_TO || null);
  const notifyOwner = async (db, inst) => {
    const to = notifyAddress();
    if (!to) return 'none';
    try {
      if (!(await store.claimNotification(db, inst.id, NOTIFY_HOURS))) return 'none';
      await sendMail({
        from: `KikoCredit <${env.MAIL_FROM}>`, to,
        subject: `${test ? '[ПРОБА] ' : ''}KikoCredit: ${inst.name} внесе услови што чекаат одобрување`,
        text: [
          `${inst.name} испрати промена на условите преку пристапот за даватели.`,
          '',
          'Отвори ја статистиката и одобри ја или одбиј ја: https://kikocredit.com/#admin (дел „Пристап за даватели“).',
          'Додека не ја одобриш, на сајтот важат претходните услови.',
        ].join('\n'),
        headers: { 'X-Mailgun-Track': 'no' },
      });
      return 'sent';
    } catch (err) {
      console.error('partner: известувањето до сопственикот не е испратено:', err?.code || err?.responseCode || 'unknown');
      return 'failed';
    }
  };

  // Корисничко име што го создаваме ние: адресата на давателот + случаен додаток (на пр. solidus-k7m2).
  const newUsername = async (db, inst) => {
    for (let n = 0; n < 6; n++) {
      const u = `${inst.slug}-${randomSuffix()}`.slice(0, 40);
      if (!(await store.accountByUsername(db, u))) return u;
    }
    throw new Error('username');
  };

  // Проверка на сегашната лозинка на најавен давател (пред промена на лозинка или корисничко име).
  // Погрешните обиди се бројат како при најава: по 5 сметката се заклучува и сите сесии се бришат,
  // па со украдена сесија не може да се погодува лозинката.
  const checkCurrentPassword = async (db, acct, given) => {
    const pw = String(given || '');
    if (pw && pw.length <= PASSWORD_MAX && await verifyPassword(pw, acct.pass_hash)) return { ok: true };
    const locked = await store.loginFailed(db, acct.institution_id);
    if (locked && new Date(locked) > new Date()) {
      await store.deleteSessions(db, acct.institution_id);
      return { ok: false, status: 429, error: `Премногу неуспешни обиди. Обидете се повторно по ${minutesLeft(locked)} мин.` };
    }
    return { ok: false, status: 400, error: 'Сегашната лозинка не е точна.' };
  };

  return async function handler(req, res) {
    const startedAt = Date.now();
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); return res.status(405).json({ ok: false, error: 'Method Not Allowed' }); }

    const db = getDb();
    if (!db) return res.status(503).json({ ok: false, error: 'Пристапот за даватели не е достапен во моментов.' });
    const b = readBody(req);
    const action = String(b.action || '');

    try {
      // ─────────────────────────── сопственик ───────────────────────────
      if (action.startsWith('admin-')) {
        if (!isAuthorized(req, env)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
        if (String(env.ADMIN_PASSWORD || '').length < ADMIN_PASSWORD_MIN) {
          return res.status(403).json({
            ok: false, code: 'weak-admin-password',
            error: `За пристапот за даватели лозинката за статистиката (ADMIN_PASSWORD на Vercel) мора да има најмалку ${ADMIN_PASSWORD_MIN} знаци, бидејќи со неа се одобрува каде одат барањата на клиентите.`,
          });
        }
        await store.ensureTables(db);

        if (action === 'admin-list') {
          const [accounts, pending, decided, states] = await Promise.all([
            store.listAccounts(db), store.listPending(db), store.listDecided(db), store.lenderStates(db),
          ]);
          const byId = Object.fromEntries(accounts.map((a) => [a.institution_id, a]));
          const describe = (c) => {
            const inst = instById(c.institution_id);
            return {
              ...c,
              institution_name: inst?.name || `#${c.institution_id}`,
              website: inst?.website || '',
              source: inst?.source || '',
              // Е-поштата за барања носи лични податоци на клиенти: ако доменот не е на давателот, сопственикот мора да провери.
              emailDomainOk: c.proposed?.leadEmail ? emailMatchesWebsite(c.proposed.leadEmail, inst?.website) : true,
            };
          };
          return res.status(200).json({
            ok: true, test,
            deployHook: Boolean(env.DEPLOY_HOOK_URL),
            requestsMode: requestsMode(env),
            notifications: Boolean(notifyAddress()),   // дали стигнува порака кога давател ќе внесе услови
            lenders: institutions.filter((i) => i.active).map((i) => ({
              id: i.id, name: i.name, type: i.type, slug: i.slug,
              ownTerms: states.overrides[i.id]?.approvedAt || null,
              account: byId[i.id] || null,
            })),
            pending: pending.map(describe),
            decided: decided.map(describe),
          });
        }

        if (action === 'admin-create') {
          const inst = instById(b.institutionId);
          if (!inst) return res.status(404).json({ ok: false, error: 'Нема таков активен давател.' });
          const existing = await store.accountById(db, inst.id);
          const password = randomPassword();
          const username = await store.upsertAccount(db, {
            institutionId: inst.id, username: existing?.username || await newUsername(db, inst), passHash: await hashPassword(password),
          });
          // Лозинката постои само во овој одговор. Давателот мора да ја смени при првата најава.
          return res.status(201).json({ ok: true, institutionId: inst.id, name: inst.name, username, password, isNew: !existing, validDays: FIRST_PASSWORD_DAYS });
        }

        if (action === 'admin-disable') {
          const ok = await store.setDisabled(db, Number(b.institutionId), b.disabled !== false);
          return ok ? res.status(200).json({ ok: true }) : res.status(404).json({ ok: false, error: 'Давателот нема сметка.' });
        }

        if (action === 'admin-decide') {
          const approve = b.approve === true;
          if (approve) {
            // Пред одобрување уште една проверка со сегашните правила.
            const pend = await store.pendingById(db, Number(b.changeId));
            if (!pend || !instById(pend.institution_id)) return res.status(404).json({ ok: false, error: 'Промената не чека одобрување.' });
            const check = validateProfile(pend.proposed, { svtMax: SVT_LEGAL_MAX });
            if (check.error) return res.status(400).json({ ok: false, error: `Не може да се одобри: ${check.error}` });
          }
          const row = await store.decideChange(db, Number(b.changeId), approve, note500(b.note));
          if (!row) return res.status(404).json({ ok: false, error: 'Промената не чека одобрување.' });
          return res.status(200).json({ ok: true, status: row.status, deploy: approve ? await triggerDeploy() : 'none' });
        }

        if (action === 'admin-revoke') {
          const n = await store.revokeApproved(db, Number(b.institutionId), note500(b.note));
          return res.status(200).json({ ok: true, revoked: n, deploy: n ? await triggerDeploy() : 'none' });
        }

        return res.status(400).json({ ok: false, error: 'Непозната акција.' });
      }

      await store.ensureTables(db);

      // ─────────────────────────── најава ───────────────────────────
      if (action === 'login') {
        const username = cleanUsername(b.username).slice(0, 80);
        const password = String(b.password || '');
        const acct = username && password && password.length <= PASSWORD_MAX ? await store.accountByUsername(db, username) : null;
        if (!acct || acct.disabled || !instById(acct.institution_id)) {
          await failDelay(startedAt);
          return res.status(401).json({ ok: false, error: GENERIC_LOGIN_ERROR });
        }
        if (acct.locked_until && new Date(acct.locked_until) > new Date()) {
          return res.status(429).json({ ok: false, error: `Премногу неуспешни обиди. Обидете се повторно по ${minutesLeft(acct.locked_until)} мин.` });
        }
        if (!(await verifyPassword(password, acct.pass_hash))) {
          const locked = await store.loginFailed(db, acct.institution_id);
          if (locked && new Date(locked) > new Date()) {
            await store.deleteSessions(db, acct.institution_id);
            return res.status(429).json({ ok: false, error: `Премногу неуспешни обиди. Обидете се повторно по ${minutesLeft(locked)} мин.` });
          }
          await failDelay(startedAt);
          return res.status(401).json({ ok: false, error: GENERIC_LOGIN_ERROR });
        }
        // Еднократната лозинка (онаа што ја создал сопственикот) важи ограничено време.
        if (acct.must_change && Date.now() - new Date(acct.password_set_at).getTime() > FIRST_PASSWORD_DAYS * 86400000) {
          return res.status(403).json({ ok: false, code: 'first-password-expired', error: 'Еднократната лозинка истече. Побарајте нова од KikoCredit.' });
        }
        await store.loginOk(db, acct.institution_id);
        const token = newToken();
        await store.createSession(db, acct.institution_id, tokenHash(token));
        return res.status(200).json({ ok: true, token, mustChange: acct.must_change });
      }

      // ─────────────────────────── давател (со сесија) ───────────────────────────
      const token = bearer(req);
      const acct = token ? await store.sessionAccount(db, tokenHash(token)) : null;
      const inst = acct ? instById(acct.institution_id) : null;
      if (!acct || !inst) return res.status(401).json({ ok: false, error: 'Најавете се повторно.' });
      const rulesAccepted = acct.rules_version === PARTNER_RULES_VERSION;

      if (action === 'logout') {
        await store.deleteSession(db, tokenHash(token));
        return res.status(200).json({ ok: true });
      }

      if (action === 'me') {
        const [current, pending, decision, stats] = await Promise.all([
          currentProfile(db, inst), store.pendingChange(db, inst.id), store.lastDecision(db, inst.id), store.lenderStats(db, inst.id),
        ]);
        return res.status(200).json({
          ok: true, test,
          lender: { id: inst.id, name: inst.name, type: inst.type, slug: inst.slug, website: inst.website },
          username: acct.username,
          mustChange: acct.must_change,
          rulesAccepted,
          rules: { version: PARTNER_RULES_VERSION, items: PARTNER_RULES },
          current: current.profile,
          // Од кога важат условите што ги внел самиот давател (null = прикажани се податоците што ги собрал KikoCredit).
          ownTermsSince: current.approvedAt,
          pending: pending ? { id: pending.id, submittedAt: pending.submitted_at, proposed: pending.proposed } : null,
          lastDecision: decision ? { status: decision.status, decidedAt: decision.decided_at, note: decision.note } : null,
          requestsPaused: Boolean(acct.requests_paused_at),
          requestsMode: requestsMode(env),
          stats,
          svtMax: SVT_LEGAL_MAX,
        });
      }

      if (action === 'change-password') {
        const next = String(b.newPassword || '');
        // Прво евтините проверки, па дури потоа лозинките (секоја проверка на отпечаток чини време).
        const weak = checkNewPassword(next, acct.username);
        if (weak) return res.status(400).json({ ok: false, error: weak });
        if (!rulesAccepted && b.acceptRules !== true) return res.status(400).json({ ok: false, error: 'Потребно е да ги прифатите правилата за даватели.' });
        const cur = await checkCurrentPassword(db, acct, b.currentPassword);
        if (!cur.ok) return res.status(cur.status).json({ ok: false, error: cur.error });
        if (await verifyPassword(next, acct.pass_hash)) return res.status(400).json({ ok: false, error: 'Новата лозинка мора да се разликува од сегашната.' });
        await store.setPassword(db, inst.id, await hashPassword(next), {
          rulesVersion: rulesAccepted ? null : PARTNER_RULES_VERSION, keepTokenHash: tokenHash(token),
        });
        return res.status(200).json({ ok: true });
      }

      // Сè подолу бара давателот веќе да ја сменил еднократната лозинка и да ги прифатил правилата.
      if (acct.must_change) return res.status(403).json({ ok: false, error: 'Прво сменете ја лозинката.' });

      // Нова верзија на правилата (PARTNER_RULES_VERSION): давателот ги прифаќа повторно, без нова лозинка.
      if (action === 'accept-rules') {
        if (b.acceptRules !== true) return res.status(400).json({ ok: false, error: 'Потребно е да ги прифатите правилата за даватели.' });
        await store.acceptRules(db, inst.id, PARTNER_RULES_VERSION);
        return res.status(200).json({ ok: true });
      }
      if (!rulesAccepted) return res.status(403).json({ ok: false, error: 'Прво прифатете ги правилата за даватели.' });

      if (action === 'change-username') {
        const next = cleanUsername(b.newUsername);
        const bad = checkUsername(next);
        if (bad) return res.status(400).json({ ok: false, error: bad });
        if (next === acct.username) return res.status(400).json({ ok: false, error: 'Тоа е сегашното корисничко име.' });
        const cur = await checkCurrentPassword(db, acct, b.currentPassword);
        if (!cur.ok) return res.status(cur.status).json({ ok: false, error: cur.error });
        // Името на туѓа страница (на пр. „mint-sn“) не смее да се земе: би личело на сметка на друг давател.
        const taken = institutions.some((i) => i.slug === next && i.id !== inst.id) || !(await store.setUsername(db, inst.id, next));
        if (taken) return res.status(400).json({ ok: false, error: 'Тоа корисничко име е зафатено. Изберете друго.' });
        return res.status(200).json({ ok: true, username: next });
      }

      if (action === 'pause-requests') {
        const paused = b.paused !== false;
        const { changed, previousChange } = await store.setRequestsPaused(db, inst.id, paused);
        // Барањата запираат веднаш (api/apply.js ја чита базата). Формуларот на сајтот се трга при
        // следниот build; нов build се бара најмногу еднаш на 6 часа по давател.
        const cooled = !previousChange || Date.now() - new Date(previousChange).getTime() > PAUSE_DEPLOY_HOURS * 3600000;
        return res.status(200).json({ ok: true, requestsPaused: paused, deploy: changed && cooled ? await triggerDeploy() : 'none' });
      }

      if (action === 'submit') {
        const { value, error } = validateProfile(b.values, { svtMax: SVT_LEGAL_MAX });
        if (error) return res.status(400).json({ ok: false, error });
        const { profile: current } = await currentProfile(db, inst);
        const pending = await store.pendingChange(db, inst.id);
        if (sameProfile(value, current)) {
          // Исто како условите што важат: ако нешто чекало одобрување, се повлекува.
          if (!pending) return res.status(400).json({ ok: false, error: 'Нема промена во однос на условите што важат.' });
          await store.withdrawPending(db, inst.id);
          return res.status(200).json({ ok: true, withdrawn: true });
        }
        if (pending && sameProfile(value, pending.proposed)) return res.status(400).json({ ok: false, error: 'Истата промена веќе чека одобрување.' });
        const row = await store.submitChange(db, inst.id, value, current);
        await notifyOwner(db, inst);
        return res.status(201).json({ ok: true, id: row.id, submittedAt: row.submitted_at });
      }

      return res.status(400).json({ ok: false, error: 'Непозната акција.' });
    } catch (err) {
      console.error(`partner API (${/^[a-z-]{1,24}$/.test(action) ? action : 'непозната акција'}) error:`, err?.code || err?.message || 'unknown');
      return res.status(500).json({ ok: false, error: 'Грешка на серверот' });
    }
  };
}

export default createHandler();
