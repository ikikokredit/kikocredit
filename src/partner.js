// ============================================================================
//  Пристап за даватели (од 01.01.2027, барање на сопственикот) — заеднички правила
// ----------------------------------------------------------------------------
//  Давателот добива корисничко име и лозинка што еднаш ги создаваме ние (во /#admin). Се најавува
//  на kikocredit.com/#partner, ја менува лозинката (подоцна може и корисничкото име) и сам ги
//  внесува условите (камата, СВТ, износ, рок) и е-поштата на која сака да ги добива барањата.
//  Секоја промена чека одобрување од сопственикот пред да се објави; барањата давателот може сам
//  да ги запре и да ги пушти, веднаш (api/partner.js, src/PartnerView.jsx, src/StatsView.jsx).
//
//  Овој фајл го користат прелистувачот и серверот: исти полиња, исти проверки, ист текст.
//
//  ⚠️ Правилата подолу (PARTNER_RULES) се тврдења кон давателите и мора да се точни, исто како
//  знаците на доверба на сајтот. Ако се смени моделот (на пр. наплата) → прво смени ги нив и
//  верзијата, па давателите ќе ги прифатат повторно.
// ============================================================================


// Правилата што давателот ги прифаќа при првата најава. Ако се сменат → нова верзија (датум),
// па давателите ги прифаќаат повторно.
export const PARTNER_RULES_VERSION = '2027-01-01';
export const PARTNER_RULES = [
  'Пристапот е бесплатен. KikoCredit не наплаќа ништо ни од давателите ни од корисниците.',
  'Ги внесувате условите што навистина ги нудите; за нивната точност одговарате вие. СВТ ги вклучува сите трошоци на кредитот.',
  'Секоја промена ја проверуваме пред објава и може да не ја објавиме. На вашата страница на KikoCredit пишува дека условите сте ги внеле вие. Понудите се подредуваат по вкупен трошок; местото во листата не се плаќа.',
  'Барањата што ги добивате на е-пошта содржат име и телефон на клиент што дал согласност само за контакт за тоа барање. Ги користите само за таа цел, а за нив понатаму одговарате вие.',
  'Барањата можете сами да ги запрете и да ги пуштите во секое време. Можете да побарате и воопшто да не ве прикажуваме.',
  'Корисничкото име и лозинката ги чувате вие и не ги давате надвор од вашата институција. Ако се сомневате дека некој друг ги знае, јавете ни.',
];

// Еднократната лозинка што ја создаваме ние важи толку дена; потоа сопственикот создава нова.
export const FIRST_PASSWORD_DAYS = 14;
// Со лозинката за статистиката (ADMIN_PASSWORD) се создаваат пристапи и се одобрува на која адреса
// одат барањата со лични податоци. Затоа делот за даватели работи само ако таа има најмалку толку знаци.
export const ADMIN_PASSWORD_MIN = 16;

export const PASSWORD_MIN = 10;
// Враќа текст на грешката или null ако лозинката е во ред.
export function checkNewPassword(password, username = '') {
  const pw = String(password ?? '');
  if (pw.length < PASSWORD_MIN) return `Лозинката треба да има најмалку ${PASSWORD_MIN} знаци.`;
  if (pw.length > 200) return 'Лозинката е предолга.';
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) return 'Лозинката не смее да го содржи корисничкото име.';
  if (/^(.)\1+$/.test(pw)) return 'Лозинката не смее да биде еден ист знак.';
  return null;
}

// Корисничко име: 5–40 знаци, мали латинични букви и цифри, со точка, цртичка или долна црта внатре.
// Враќа текст на грешката или null.
export const cleanUsername = (v) => String(v ?? '').trim().toLowerCase();
export function checkUsername(username) {
  const u = cleanUsername(username);
  if (u.length < 5 || u.length > 40) return 'Корисничкото име треба да има од 5 до 40 знаци.';
  if (!/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(u)) return 'Корисничкото име може да има мали латинични букви, цифри, точка, цртичка и долна црта.';
  return null;
}

// Што давателот може да смени. Сè друго (име, тип, адреса на страницата) останува кај нас.
export const PROFILE_FIELDS = [
  { key: 'interestRate', label: 'Камата', unit: '% годишно' },
  { key: 'svt', label: 'СВТ', unit: '%' },
  { key: 'minAmount', label: 'Износ од', unit: 'ден.' },
  { key: 'maxAmount', label: 'Износ до', unit: 'ден.' },
  { key: 'minMonths', label: 'Рок од', unit: 'мес.' },
  { key: 'maxMonths', label: 'Рок до', unit: 'мес.' },
  { key: 'leadEmail', label: 'Е-пошта за барања', unit: '' },
];

// Вредностите на давателот во облик за споредба и за формуларот.
export const profileOf = (i) => ({
  interestRate: i.interestRate, svt: i.svt,
  minAmount: i.minAmount ?? null, maxAmount: i.maxAmount,
  minMonths: i.minMonths, maxMonths: i.maxMonths,
  leadEmail: i.leadEmail || '',
});

const normVal = (key, v) => (key === 'leadEmail' ? (v || '') : (v ?? null));
export const sameProfile = (a, b) => PROFILE_FIELDS.every(({ key }) => normVal(key, a?.[key]) === normVal(key, b?.[key]));

const toNum = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};
const round2 = (n) => Math.round(n * 100) / 100;

// Проверка на внесените услови. `svtMax` е законската граница што ја користи сајтот (SVT_LEGAL_MAX).
export function validateProfile(input, { svtMax = 60 } = {}) {
  const v = input && typeof input === 'object' ? input : {};
  const interestRate = toNum(v.interestRate);
  const svt = toNum(v.svt);
  const minAmount = toNum(v.minAmount);
  const maxAmount = toNum(v.maxAmount);
  const minMonths = toNum(v.minMonths);
  const maxMonths = toNum(v.maxMonths);
  const leadEmail = String(v.leadEmail ?? '').trim().toLowerCase();

  if (interestRate == null || Number.isNaN(interestRate) || interestRate < 0 || interestRate > 100) return { error: 'Внесете ја годишната камата во проценти (од 0 до 100).' };
  if (svt == null || Number.isNaN(svt) || svt <= 0) return { error: 'Внесете ја стапката на вкупни трошоци (СВТ) во проценти.' };
  if (svt > svtMax) return { error: `СВТ не може да биде над ${String(svtMax).replace('.', ',')} %.` };
  if (svt < interestRate) return { error: 'СВТ не може да биде пониска од каматата, бидејќи ги вклучува и сите други трошоци.' };
  if (Number.isNaN(minAmount) || (minAmount != null && (!Number.isInteger(minAmount) || minAmount < 500))) return { error: 'Најмалиот износ треба да е цел број, најмалку 500 денари (или оставете празно).' };
  if (maxAmount == null || Number.isNaN(maxAmount) || !Number.isInteger(maxAmount) || maxAmount < 1000 || maxAmount > 10_000_000) return { error: 'Внесете го највисокиот износ во денари, како цел број (од 1.000 до 10.000.000).' };
  if (minAmount != null && minAmount > maxAmount) return { error: 'Најмалиот износ не може да биде поголем од највисокиот.' };
  if (minMonths == null || Number.isNaN(minMonths) || !Number.isInteger(minMonths) || minMonths < 1) return { error: 'Внесете го најкраткиот рок во месеци, како цел број.' };
  if (maxMonths == null || Number.isNaN(maxMonths) || !Number.isInteger(maxMonths) || maxMonths > 360) return { error: 'Внесете го најдолгиот рок во месеци, како цел број (најмногу 360).' };
  if (minMonths > maxMonths) return { error: 'Најкраткиот рок не може да биде подолг од најдолгиот.' };
  if (leadEmail && (leadEmail.length > 120 || !/^[a-z0-9._-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(leadEmail))) return { error: 'Е-поштата за барања не е важечка адреса.' };

  return { value: { interestRate: round2(interestRate), svt: round2(svt), minAmount, maxAmount, minMonths, maxMonths, leadEmail } };
}

// Дали доменот на е-поштата е ист со доменот на страницата на давателот (предупредување за сопственикот).
export function emailMatchesWebsite(email, website) {
  const domain = String(email || '').split('@')[1] || '';
  const site = String(website || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').toLowerCase();
  return Boolean(domain) && Boolean(site) && (domain === site || domain.endsWith('.' + site));
}
