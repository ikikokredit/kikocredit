// ============================================================================
//  База за пристапот на давателите (api/partner.js). Три табели, се создаваат сами:
//    lender_accounts – по една сметка за давател: корисничко име + scrypt-отпечаток на лозинката
//    lender_sessions – сесии по најава (само SHA-256 отпечаток на токенот, со рок)
//    lender_changes  – внесени услови: што било, што се предлага, статус и одлука
//  Во ниедна нема податоци за клиенти.
//
//  ПРОБА И ПРОДУКЦИЈА СЕ ОДВОЕНИ: надвор од продукција (преглед на PR, локално) табелите имаат
//  префикс `test_`, дури и кога базата е иста. Така сметка или одобрување направени на преглед
//  никогаш не стигнуваат на kikocredit.com.
// ============================================================================

export const tablePrefix = (env = {}) => (env.VERCEL_ENV === 'production' ? '' : 'test_');

const one = (r) => r.rows[0] || null;
const stores = new Map();

// `prefix` е само '' или 'test_' (никогаш не доаѓа од барање) — затоа смее да влезе во SQL-текстот.
export function partnerStore(prefix = '') {
  if (prefix !== '' && prefix !== 'test_') throw new Error('partnerStore: непознат префикс');
  if (stores.has(prefix)) return stores.get(prefix);
  const A = `${prefix}lender_accounts`;
  const S = `${prefix}lender_sessions`;
  const C = `${prefix}lender_changes`;

  const ready = new WeakMap();
  function ensureTables(db) {
    if (!ready.has(db)) {
      ready.set(db, db.query(`
        CREATE TABLE IF NOT EXISTS ${A} (
          institution_id     INTEGER PRIMARY KEY,
          username           TEXT NOT NULL UNIQUE,
          pass_hash          TEXT NOT NULL,
          must_change        BOOLEAN NOT NULL DEFAULT true,
          disabled           BOOLEAN NOT NULL DEFAULT false,
          created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
          password_set_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          rules_version      TEXT,
          rules_accepted_at  TIMESTAMPTZ,
          last_login_at      TIMESTAMPTZ,
          failed_count       INTEGER NOT NULL DEFAULT 0,
          lock_level         INTEGER NOT NULL DEFAULT 0,
          locked_until       TIMESTAMPTZ,
          requests_paused_at TIMESTAMPTZ,
          pause_changed_at   TIMESTAMPTZ,
          notified_at        TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS ${S} (
          token_hash     TEXT PRIMARY KEY,
          institution_id INTEGER NOT NULL,
          created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
          expires_at     TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${S}_inst_idx ON ${S} (institution_id);
        CREATE TABLE IF NOT EXISTS ${C} (
          id             SERIAL PRIMARY KEY,
          institution_id INTEGER NOT NULL,
          submitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
          proposed       JSONB NOT NULL,
          previous       JSONB NOT NULL,
          status         TEXT NOT NULL DEFAULT 'pending',
          decided_at     TIMESTAMPTZ,
          note           TEXT
        );
        CREATE INDEX IF NOT EXISTS ${C}_inst_idx ON ${C} (institution_id, status);
      `).catch((err) => { ready.delete(db); throw err; }));
    }
    return ready.get(db);
  }

  // ── сметки ──
  const accountByUsername = async (db, username) => one(await db.query(`SELECT * FROM ${A} WHERE username = $1`, [username]));
  const accountById = async (db, institutionId) => one(await db.query(`SELECT * FROM ${A} WHERE institution_id = $1`, [institutionId]));
  const listAccounts = async (db) => (await db.query(
    `SELECT institution_id, username, must_change, disabled, created_at, password_set_at, rules_accepted_at, last_login_at, requests_paused_at
       FROM ${A} ORDER BY institution_id`)).rows;

  // Нова сметка, или нова еднократна лозинка за постоечка (корисничкото име тогаш останува исто).
  // Лозинката мора да се смени при првата најава; сите сесии на давателот се бришат.
  async function upsertAccount(db, { institutionId, username, passHash }) {
    const row = one(await db.query(
      `INSERT INTO ${A} (institution_id, username, pass_hash) VALUES ($1, $2, $3)
       ON CONFLICT (institution_id) DO UPDATE
         SET pass_hash = EXCLUDED.pass_hash, must_change = true, password_set_at = now(), failed_count = 0, lock_level = 0, locked_until = NULL
       RETURNING username`, [institutionId, username, passHash]));
    await db.query(`DELETE FROM ${S} WHERE institution_id = $1`, [institutionId]);
    return row.username;
  }

  async function setDisabled(db, institutionId, disabled) {
    const r = await db.query(`UPDATE ${A} SET disabled = $2 WHERE institution_id = $1`, [institutionId, disabled]);
    if (disabled) await db.query(`DELETE FROM ${S} WHERE institution_id = $1`, [institutionId]);
    return r.rowCount > 0;
  }

  // Погрешна лозинка: по `max` обиди сметката се заклучува. Првпат за `minutes` минути, а секое
  // следно заклучување е двојно подолго (15, 30, 60 … најмногу 24 часа), сè до прва успешна најава
  // или нова лозинка од сопственикот. Така и упорно погодување троши најмногу неколку проверки дневно.
  async function loginFailed(db, institutionId, { max = 5, minutes = 15 } = {}) {
    const r = one(await db.query(
      `UPDATE ${A}
          SET failed_count = CASE WHEN failed_count + 1 >= $2 THEN 0 ELSE failed_count + 1 END,
              locked_until = CASE WHEN failed_count + 1 >= $2
                                  THEN now() + (LEAST($3::int * power(2, LEAST(lock_level, 10))::int, 1440) || ' minutes')::interval
                                  ELSE locked_until END,
              lock_level   = CASE WHEN failed_count + 1 >= $2 THEN lock_level + 1 ELSE lock_level END
        WHERE institution_id = $1 RETURNING locked_until`, [institutionId, max, minutes]));
    return r?.locked_until || null;
  }
  const loginOk = (db, institutionId) => db.query(
    `UPDATE ${A} SET failed_count = 0, lock_level = 0, locked_until = NULL, last_login_at = now() WHERE institution_id = $1`, [institutionId]);
  // Заклучена сметка: сите сесии се бришат (некој погодува лозинка, можеби со украдена сесија).
  const deleteSessions = (db, institutionId) => db.query(`DELETE FROM ${S} WHERE institution_id = $1`, [institutionId]);

  async function setPassword(db, institutionId, passHash, { rulesVersion = null, keepTokenHash = null } = {}) {
    await db.query(
      `UPDATE ${A}
          SET pass_hash = $2, must_change = false, password_set_at = now(),
              rules_version = COALESCE($3, rules_version),
              rules_accepted_at = CASE WHEN $3::text IS NULL THEN rules_accepted_at ELSE now() END
        WHERE institution_id = $1`, [institutionId, passHash, rulesVersion]);
    // Сите други сесии на давателот се бришат — старата лозинка повеќе не отвора ништо.
    await db.query(`DELETE FROM ${S} WHERE institution_id = $1 AND token_hash <> $2`, [institutionId, keepTokenHash || '']);
  }

  const acceptRules = (db, institutionId, rulesVersion) => db.query(
    `UPDATE ${A} SET rules_version = $2, rules_accepted_at = now() WHERE institution_id = $1`, [institutionId, rulesVersion]);

  // Ново корисничко име. Враќа false ако името е зафатено.
  async function setUsername(db, institutionId, username) {
    try {
      const r = await db.query(`UPDATE ${A} SET username = $2 WHERE institution_id = $1`, [institutionId, username]);
      return r.rowCount > 0;
    } catch (err) {
      if (err?.code === '23505') return false;        // unique_violation
      throw err;
    }
  }

  // Давателот сам ги запира или пушта барањата од клиенти — важи веднаш, без одобрување.
  // Враќа { changed, previousChange }: дали состојбата навистина се сменила и кога била претходната промена.
  async function setRequestsPaused(db, institutionId, paused) {
    const row = one(await db.query(
      `WITH old AS (SELECT requests_paused_at, pause_changed_at FROM ${A} WHERE institution_id = $1 FOR UPDATE)
       UPDATE ${A} a
          SET requests_paused_at = CASE WHEN $2::boolean THEN now() ELSE NULL END, pause_changed_at = now()
         FROM old
        WHERE a.institution_id = $1 AND (old.requests_paused_at IS NOT NULL) <> $2::boolean
        RETURNING old.pause_changed_at AS previous_change`, [institutionId, Boolean(paused)]));
    return { changed: Boolean(row), previousChange: row?.previous_change || null };
  }

  // Известување до сопственикот дека давателот внел услови: најмногу едно на `hours` часа по давател.
  // Враќа true ако сега смее да се испрати (и веднаш го запишува времето).
  async function claimNotification(db, institutionId, hours = 1) {
    const r = await db.query(
      `UPDATE ${A} SET notified_at = now()
        WHERE institution_id = $1 AND (notified_at IS NULL OR notified_at < now() - ($2 || ' hours')::interval)`, [institutionId, String(hours)]);
    return r.rowCount > 0;
  }

  // ── сесии ──
  async function createSession(db, institutionId, hash, hours = 12) {
    await db.query(`DELETE FROM ${S} WHERE expires_at < now()`);
    await db.query(
      `INSERT INTO ${S} (token_hash, institution_id, expires_at) VALUES ($1, $2, now() + ($3 || ' hours')::interval)`,
      [hash, institutionId, String(hours)]);
  }
  const sessionAccount = async (db, hash) => one(await db.query(
    `SELECT a.* FROM ${S} s JOIN ${A} a ON a.institution_id = s.institution_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT a.disabled`, [hash]));
  const deleteSession = (db, hash) => db.query(`DELETE FROM ${S} WHERE token_hash = $1`, [hash]);

  // ── промени на условите ──
  const pendingChange = async (db, institutionId) => one(await db.query(
    `SELECT id, submitted_at, proposed, previous FROM ${C}
      WHERE institution_id = $1 AND status = 'pending' ORDER BY submitted_at DESC LIMIT 1`, [institutionId]));
  const lastDecision = async (db, institutionId) => one(await db.query(
    `SELECT id, status, decided_at, note, proposed FROM ${C}
      WHERE institution_id = $1 AND status IN ('approved', 'rejected', 'revoked') ORDER BY decided_at DESC LIMIT 1`, [institutionId]));
  // Условите што важат за давателот: последната одобрена промена (ако ја има и не е повлечена).
  const approvedFor = async (db, institutionId) => one(await db.query(
    `SELECT id, proposed, decided_at, to_char(decided_at AT TIME ZONE 'Europe/Skopje', 'YYYY-MM-DD') AS approved_at FROM ${C}
      WHERE institution_id = $1 AND status = 'approved' ORDER BY decided_at DESC LIMIT 1`, [institutionId]));

  async function submitChange(db, institutionId, proposed, previous) {
    await db.query(`UPDATE ${C} SET status = 'superseded', decided_at = now() WHERE institution_id = $1 AND status = 'pending'`, [institutionId]);
    return one(await db.query(
      `INSERT INTO ${C} (institution_id, proposed, previous) VALUES ($1, $2::jsonb, $3::jsonb) RETURNING id, submitted_at`,
      [institutionId, JSON.stringify(proposed), JSON.stringify(previous)]));
  }
  // Давателот се премислил: промената што чека се повлекува.
  async function withdrawPending(db, institutionId) {
    const r = await db.query(`UPDATE ${C} SET status = 'superseded', decided_at = now() WHERE institution_id = $1 AND status = 'pending'`, [institutionId]);
    return r.rowCount;
  }

  const listPending = async (db) => (await db.query(
    `SELECT id, institution_id, submitted_at, proposed, previous FROM ${C} WHERE status = 'pending' ORDER BY submitted_at`)).rows;
  const pendingById = async (db, changeId) => one(await db.query(
    `SELECT id, institution_id, proposed FROM ${C} WHERE id = $1 AND status = 'pending'`, [changeId]));
  const listDecided = async (db, limit = 20) => (await db.query(
    `SELECT id, institution_id, submitted_at, proposed, previous, status, decided_at, note FROM ${C}
      WHERE status IN ('approved', 'replaced', 'rejected', 'revoked') ORDER BY decided_at DESC LIMIT $1`, [limit])).rows;

  // Одлука за промена што чека. Враќа ред само ако промената навистина чекала.
  async function decideChange(db, changeId, approve, note = null) {
    const row = one(await db.query(
      `UPDATE ${C} SET status = $2, decided_at = now(), note = $3
        WHERE id = $1 AND status = 'pending' RETURNING id, institution_id, proposed, status`,
      [changeId, approve ? 'approved' : 'rejected', note]));
    // Постарите одобрени промени на истиот давател се заменети со новата.
    if (row && approve) {
      await db.query(`UPDATE ${C} SET status = 'replaced' WHERE institution_id = $1 AND status = 'approved' AND id <> $2`, [row.institution_id, row.id]);
    }
    return row;
  }
  // Повлекување: давателот повторно се прикажува со основните податоци од src/institutions.js.
  async function revokeApproved(db, institutionId, note = null) {
    const r = await db.query(
      `UPDATE ${C} SET status = 'revoked', decided_at = now(), note = COALESCE($2, note)
        WHERE institution_id = $1 AND status = 'approved'`, [institutionId, note]);
    return r.rowCount;
  }

  // ── состојба што ја користат сајтот (при build) и испраќањето на барањата (api/apply.js) ──
  // Ако табелите уште не постојат (пристапот никогаш не е користен), нема ни сопствени услови.
  const missingTable = (err) => err?.code === '42P01';

  // Сите одобрени услови и сите даватели што ги запреле барањата:
  //   { overrides: { "<id>": { …услови, approvedAt: 'ГГГГ-ММ-ДД' } }, paused: [id, …] }
  async function lenderStates(db) {
    try {
      const o = await db.query(
        `SELECT DISTINCT ON (institution_id) institution_id, proposed, to_char(decided_at AT TIME ZONE 'Europe/Skopje', 'YYYY-MM-DD') AS approved_at
           FROM ${C} WHERE status = 'approved' ORDER BY institution_id, decided_at DESC`);
      const p = await db.query(`SELECT institution_id FROM ${A} WHERE requests_paused_at IS NOT NULL ORDER BY institution_id`);
      const overrides = {};
      for (const row of o.rows) overrides[row.institution_id] = { ...row.proposed, approvedAt: row.approved_at };
      return { overrides, paused: p.rows.map((r) => r.institution_id) };
    } catch (err) {
      if (missingTable(err)) return { overrides: {}, paused: [] };
      throw err;
    }
  }
  // Истото за еден давател: { override | null, paused }
  async function lenderState(db, institutionId) {
    try {
      const approved = await approvedFor(db, institutionId);
      const acct = await db.query(`SELECT requests_paused_at FROM ${A} WHERE institution_id = $1`, [institutionId]);
      const proposed = approved?.proposed && typeof approved.proposed === 'object' ? approved.proposed : null;
      return {
        override: proposed && approved.approved_at ? { ...proposed, approvedAt: approved.approved_at } : null,
        paused: Boolean(acct.rows[0]?.requests_paused_at),
      };
    } catch (err) {
      if (missingTable(err)) return { override: null, paused: false };
      throw err;
    }
  }

  // ── бројки за давателот (без лични податоци; табелите `clicks` и `lead_requests` се заеднички
  //    за проба и продукција и можеби уште не постојат) ──
  async function lenderStats(db, institutionId) {
    const stats = { clicks30: 0, clicksTotal: 0, requests30: 0, requestsTotal: 0 };
    try {
      const c = one(await db.query(
        `SELECT COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS c30, COUNT(*)::int AS total
           FROM clicks WHERE institution_id = $1`, [institutionId]));
      stats.clicks30 = c.c30; stats.clicksTotal = c.total;
    } catch { /* табелата `clicks` уште не постои */ }
    try {
      const q = one(await db.query(
        `SELECT COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS r30, COUNT(*)::int AS total
           FROM lead_requests WHERE institution_id = $1 AND status = 'sent'`, [institutionId]));
      stats.requests30 = q.r30; stats.requestsTotal = q.total;
    } catch { /* табелата `lead_requests` уште не постои */ }
    return stats;
  }

  const store = {
    prefix, ensureTables,
    accountByUsername, accountById, listAccounts, upsertAccount, setDisabled, loginFailed, loginOk, setPassword, acceptRules, setUsername, setRequestsPaused, claimNotification,
    createSession, sessionAccount, deleteSession, deleteSessions,
    pendingChange, lastDecision, approvedFor, submitChange, withdrawPending, listPending, pendingById, listDecided, decideChange, revokeApproved,
    lenderStates, lenderState, lenderStats,
  };
  stores.set(prefix, store);
  return store;
}
