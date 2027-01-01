// ============================================================================
//  Услови што ги внел самиот давател (пристап за даватели, src/partner.js).
// ----------------------------------------------------------------------------
//  Одобрените промени се во базата (`lender_changes`, статус `approved`). При build на Vercel
//  scripts/lender-overrides.mjs ги чита и ги запишува во src/lender-overrides.generated.js, а
//  src/institutions.js ги става врз основните податоци со функцијата подолу. Истата функција ја
//  користи и api/apply.js, кој состојбата ја чита од базата при секое барање (за адресата на
//  примачот да е секогаш онаа што важи во тој момент).
//
//  Кај давател со одобрени сопствени услови:
//   - камата, СВТ, износ и рок се неговите; СВТ се смета за потврдена (ја внел давателот);
//   - `verifiedAt` е датумот на одобрувањето, `lenderEntered` го носи истиот датум;
//   - `notes` (јавен текст) кажува дека условите ги внел давателот — старата белешка повеќе не важи;
//   - е-поштата за барања е онаа што ја внел (или никаква, ако ја оставил празна).
//  Давател што сам ги запрел барањата (`paused`) нема е-пошта за барања додека не ги пушти пак.
//
//  АДРЕСАТА ШТО ЈА ВНЕЛ ДАВАТЕЛОТ НЕ СЕ ОБЈАВУВА: при build во фајлот оди само `takesRequests`
//  (да/не), па на сајтот давателот добива `leadEmailByLender: true` без самата адреса. Вистинската
//  адреса (`leadEmail` во условите) ја гледа само серверот, кој ја чита од базата при испраќање.
// ============================================================================

const fmtDate = (iso) => { const [y, m, d] = String(iso).split('-'); return `${d}.${m}.${y}`; };

const dropLeadEmail = (o) => { delete o.leadEmail; delete o.leadEmailSource; delete o.leadEmailVerifiedAt; delete o.leadEmailByLender; };

export function applyLenderOverrides(list, overrides = {}, paused = []) {
  const pausedIds = new Set((paused || []).map(Number));
  return list.map((i) => {
    if (!i.active) return i;
    const o = overrides[i.id] ?? overrides[String(i.id)];
    const stop = pausedIds.has(i.id);
    if (!o && !stop) return i;
    let out = { ...i };
    if (o) {
      out = {
        ...out,
        interestRate: o.interestRate,
        svt: o.svt,
        svtVerified: true,
        minAmount: o.minAmount ?? null,
        maxAmount: o.maxAmount,
        minMonths: o.minMonths,
        maxMonths: o.maxMonths,
        verifiedAt: o.approvedAt,
        lenderEntered: o.approvedAt,
        notes: `Условите ги внесе ${i.name} преку пристапот за даватели на KikoCredit. Објавени се по проверка, на ${fmtDate(o.approvedAt)}.`,
      };
      dropLeadEmail(out);
      if (o.leadEmail) {
        // на серверот (api/apply.js): вистинската адреса од базата
        out.leadEmail = o.leadEmail;
        out.leadEmailSource = 'partner';
        out.leadEmailVerifiedAt = o.approvedAt;
      } else if (o.takesRequests) {
        // на сајтот (build): само знак дека давателот прима барања
        out.leadEmailByLender = true;
      }
    }
    if (stop) {
      dropLeadEmail(out);
      out.requestsPaused = true;
    }
    return out;
  });
}
