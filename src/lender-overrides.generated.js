// Одобрени услови внесени од давателите (пристап за даватели). НЕ УРЕДУВАЈ РАЧНО.
// Во репото овој фајл е секогаш празен. На Vercel го презапишува scripts/lender-overrides.mjs
// при секој build, од базата (табели `lender_changes` и `lender_accounts`).
//   LENDER_OVERRIDES: { "<id на давателот>": { interestRate, svt, minAmount, maxAmount, minMonths, maxMonths, takesRequests, approvedAt } }
//                     (е-поштата на давателот не е тука — останува само во базата)
//   LENDER_PAUSED:    [id, …] — даватели што сами ги запреле барањата од клиенти
export const LENDER_OVERRIDES = {};
export const LENDER_PAUSED = [];
