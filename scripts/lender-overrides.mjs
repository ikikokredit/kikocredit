// ============================================================================
//  scripts/lender-overrides.mjs — прв чекор на `npm run build`
// ----------------------------------------------------------------------------
//  Ги чита од базата условите што ги внеле самите даватели и ги одобрил сопственикот (пристап за
//  даватели: табела `lender_changes`, статус `approved`) и кои даватели ги запреле барањата
//  (`lender_accounts`), и ги запишува во src/lender-overrides.generated.js. Оттаму
//  src/institutions.js ги става врз основните податоци, па целиот сајт се гради со нив.
//
//  - Запишува САМО на Vercel (или со `--write`), за да не се смени фајлот во репото при локален build.
//  - Без `DATABASE_URL` не прави ништо: сајтот се гради со основните податоци.
//  - Надвор од продукција ги чита пробните табели (`test_…`), исто како api/partner.js.
//  - Ако базата не одговори ни по три обиди, или некои одобрени услови не се исправни:
//    во продукција build-от ПАЃА (на сајтот останува претходната верзија, со условите на давателите);
//    на преглед на PR само предупредува и продолжува со основните податоци.
// ============================================================================
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// LENDER_OVERRIDES_FILE постои само за пробата (scripts/test-partner.mjs), за да не се допира фајлот во репото.
const FILE = process.env.LENDER_OVERRIDES_FILE || join(ROOT, 'src', 'lender-overrides.generated.js');
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL;
const mayWrite = Boolean(process.env.VERCEL) || process.argv.includes('--write');
const production = process.env.VERCEL_ENV === 'production';

if (!url || !mayWrite) {
  console.log(`lender-overrides: прескокнато (${!url ? 'нема DATABASE_URL' : 'не е Vercel'}) — важи src/lender-overrides.generated.js од репото.`);
  process.exit(0);
}

const fail = (msg) => {
  if (production) { console.error(`lender-overrides: ${msg} — build-от се прекинува за да остане претходната верзија на сајтот. Обиди се повторно (Redeploy).`); process.exit(1); }
  console.warn(`⚠️  lender-overrides: ${msg} — продолжувам со основните податоци (ова не е продукција).`);
  process.exit(0);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let states = null;
let lastError = null;
const { default: pg } = await import('pg');
const { partnerStore, tablePrefix } = await import('../server/partner-store.js');
const store = partnerStore(tablePrefix(process.env));
const isLocal = /localhost|127\.0\.0\.1/.test(url);
for (let attempt = 1; attempt <= 3 && !states; attempt++) {
  const pool = new pg.Pool({ connectionString: url, ssl: isLocal ? false : { rejectUnauthorized: false }, max: 1, connectionTimeoutMillis: 15000 });
  pool.on('error', () => {});
  try {
    states = await store.lenderStates(pool);
  } catch (err) {
    lastError = err?.code || err?.message || 'unknown';
    if (attempt < 3) await sleep(3000);
  } finally {
    await pool.end().catch(() => {});
  }
}
if (!states) fail(`базата не одговори (${lastError})`);

// Во фајлот одат само условите што давателот смее да ги менува, по повторна проверка.
const { validateProfile } = await import('../src/partner.js');
const { SVT_LEGAL_MAX, baseInstitutions } = await import('../src/institutions.js');
const active = new Set(baseInstitutions.filter((i) => i.active).map((i) => i.id));
const overrides = {};
const problems = [];
for (const [id, o] of Object.entries(states.overrides)) {
  if (!active.has(Number(id))) continue;                      // давателот повеќе не се прикажува
  const { value, error } = validateProfile(o, { svtMax: SVT_LEGAL_MAX });
  if (error || !/^\d{4}-\d{2}-\d{2}$/.test(o.approvedAt || '')) { problems.push(`давател ${id}: ${error || 'нема датум на одобрување'}`); continue; }
  // Адресата за барања НЕ оди во фајлот (тој завршува во кодот на сајтот): само дали ја има.
  const { leadEmail, ...terms } = value;
  overrides[Number(id)] = { ...terms, takesRequests: Boolean(leadEmail), approvedAt: o.approvedAt };
}
if (problems.length) fail(`одобрени услови што не се исправни (${problems.join('; ')}). Поправи ги или повлечи ги во /#admin`);
const paused = states.paused.map(Number).filter((id) => active.has(id));

writeFileSync(FILE, `// Одобрени услови внесени од давателите (пристап за даватели). НЕ УРЕДУВАЈ РАЧНО.
// Запишано при build од scripts/lender-overrides.mjs, од базата (табели \`${store.prefix}lender_changes\` и \`${store.prefix}lender_accounts\`).
export const LENDER_OVERRIDES = ${JSON.stringify(overrides, null, 2)};
export const LENDER_PAUSED = ${JSON.stringify(paused)};
`);
console.log(`lender-overrides: ${Object.keys(overrides).length} даватели со сопствени услови, ${paused.length} со запрени барања (${store.prefix ? 'пробни табели' : 'продукција'}).`);
