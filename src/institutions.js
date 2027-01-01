// ============================================================================
//  Даватели на потрошувачки кредити во Македонија — единствен извор на податоци
// ----------------------------------------------------------------------------
//  Последна проверка: 28.12.2026 (постапка: CLAUDE.md → „проверка/ажурирање на условите")
//
//  Полиња:
//    id            – стабилен идентификатор (не се менува; се користи во статистиката)
//    active        – false = не се прикажува (не постои / не работи / побара да не се прикажува)
//    type          – 'bank' | 'savings' | 'finance'
//    minAmount / maxAmount   – износ во денари (minAmount: null = нема објавен минимум)
//    minMonths / maxMonths   – рок во месеци
//    interestRate  – номинална годишна каматна стапка (%), информативно
//    svt           – стапка на вкупни трошоци (%) — СЕ КОРИСТИ ВО ПРЕСМЕТКАТА И СОРТИРАЊЕТО
//    svtVerified   – true само ако СВТ е прочитана од сајтот (репрезентативен пример/тарифник);
//                    false = објавена не е, па е употребена номиналната или последната позната
//    applyUrl      – страница на институцијата каде клиентот аплицира (копчето „Аплицирај")
//    leadEmail     – (опционално) службена е-пошта на давателот на која одат барањата од формуларот
//                    „Аплицирај“ (src/requests.js, api/apply.js). САМО адреса прочитана од официјалната
//                    страница на давателот (`leadEmailSource`, датум `leadEmailVerifiedAt`) — на неа
//                    одат име и телефон на корисници. Без `leadEmail` „Аплицирај“ е линк кон `applyUrl`.
//                    Ако давателот побара да не добива барања → избриши ги трите полиња.
//    verifiedAt    – датум на последна проверка (ISO)
//    source        – страница од која се проверени податоците
//    slug          – стабилен дел од адресата: kikocredit.com/krediti/<slug>/ (не се менува)
//    notes         – услови, ограничувања, што не е потврдено. ЈАВНО: се прикажува на
//                    страницата на давателот, па се пишува за корисници
//    internalNote  – (опционално) работна забелешка, НЕ се прикажува никаде
//
//  Услови внесени од самиот давател (пристап за даватели, од 01.01.2027): одобрените промени не се
//  впишуваат овде, туку при build се ставаат ВРЗ овие податоци (src/overrides.js). Таков давател
//  во `financialInstitutions` има `lenderEntered` (датум) и неговите камата, СВТ, износ и рок. Ако
//  внел и е-пошта за барања, има `leadEmailByLender: true` — самата адреса не е во кодот ни на
//  сајтот, туку само во базата. Листата подолу (`BASE_INSTITUTIONS`) останува она што го проверуваме ние.
// ============================================================================

import { applyLenderOverrides } from './overrides.js';
import { LENDER_OVERRIDES, LENDER_PAUSED } from './lender-overrides.generated.js';

export const DATA_UPDATED = '2026-12-28';
export const DATA_UPDATED_LABEL = 'Декември 2026';

// Законски максимум на вкупните трошоци што го наведуваат самите друштва: 60 %.
export const SVT_LEGAL_MAX = 60;

export const TYPE_LABELS = {
  bank: '🏦 Банка',
  savings: '🏦 Штедилница',
  finance: '💳 Фин. друштво',
};

const BASE_INSTITUTIONS = [
  // ───────────────────────────── ФИНАНСИСКИ ДРУШТВА ─────────────────────────────
  {
    id: 1, slug: 'iute-kredit', active: true, type: 'finance', name: 'Иуте Кредит', logo: '⚡',
    minAmount: 6000, maxAmount: 500000, minMonths: 2, maxMonths: 60,
    interestRate: 12.25, svt: 32.71, svtVerified: true,
    applyUrl: 'https://iute.mk/cash-kredit/', website: 'iute.mk', phone: '13333',
    verifiedAt: '2026-12-28', source: 'https://iute.mk/cash-kredit/',
    notes: 'Нови клиенти до 500.000, повторни до 1.000.000. Реп. пример: 60.000 ден. / 18 мес. → рата 4.139, надомест за одобрување 14.487, вкупно 74.487; СВТ 32,71 %. За нови клиенти постои и прв кредит до 50.000 ден. со 0 % трошоци.',
    internalNote: 'Ценовник: https://iute.mk/en/pricelist/ (30.11.2026: 6.000–500.000 нови / до 1.000.000 повторни, 2–60 мес., 12,25 %; порано 300.000/600.000). Калкулаторот оди до 1.000.000.',
  },
  {
    id: 2, slug: 'tigo-fajnans', active: false, type: 'finance', name: 'Тиго Фајнанс', logo: '🐯',
    minAmount: 500, maxAmount: 720000, minMonths: 3, maxMonths: 72,
    interestRate: 3.5, svt: 38.0, svtVerified: false,
    applyUrl: 'https://www.tigo.mk/', website: 'tigo.mk', phone: '13700',
    verifiedAt: '2026-09-14', source: 'https://www.tigo.mk/info/kredit-na-rati',
    notes: 'ДЕАКТИВИРАНО 14.09.2026: друштвото (ФД ФИНМАК ДОО Скопје) писмено побара засега да не се прикажува на платформата.',
  },
  {
    id: 3, slug: 'solidus', active: true, type: 'finance', name: 'Солидус', logo: '🔷',
    minAmount: 10000, maxAmount: 300000, minMonths: 6, maxMonths: 48,
    interestRate: 9.0, svt: 40.0, svtVerified: false,
    applyUrl: 'https://solidus.mk/Apply', website: 'solidus.mk', phone: '071231202',
    leadEmail: 'info@solidus.mk', leadEmailSource: 'https://solidus.mk/PotrosuvackiKredit', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://solidus.mk/PotrosuvackiKredit',
    notes: 'Потрошувачки кредит од 10.000 до 300.000 ден., рок од 6 до 48 месеци. Каматата и СВТ не се објавени на сајтот — прикажаната СВТ е последната позната вредност. Еднократен надомест за обработка 5 % (тарифник).',
    internalNote: 'Други страници на сајтот (Crediting, meta) уште пишуваат „до 180.000". Старата /apliciraj/ е празна страница.',
  },
  {
    id: 4, slug: 'mint-sn', active: true, type: 'finance', name: 'Минт СН', logo: '🌿',
    minAmount: 6000, maxAmount: 300000, minMonths: 2, maxMonths: 30,
    interestRate: 9.0, svt: 45.0, svtVerified: false,
    applyUrl: 'https://krediti.com.mk/', website: 'krediti.com.mk', phone: '15007',
    leadEmail: 'info@mintsn.mk', leadEmailSource: 'https://krediti.com.mk', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://krediti.com.mk',
    notes: 'Кредити од 6.000 до 300.000 ден. Рок за потрошувачкиот кредит и СВТ не се објавени — прикажаните вредности се приближни. Надомест за одобрување 0–13 % според кредитот.',
    internalNote: 'Страницата „услови при аплицирање" наведува 100–30.000 EUR и 2–240 мес. (веројатно сите производи) — макс. рок за рачна проверка.',
  },
  {
    id: 5, slug: 'one-finance', active: true, type: 'finance', name: 'One Finance', logo: '1️⃣',
    minAmount: 15000, maxAmount: 120000, minMonths: 1, maxMonths: 24,
    interestRate: 9.0, svt: 48.0, svtVerified: false,
    applyUrl: 'https://onefinance.mk/', website: 'onefinance.mk', phone: '022720072',
    leadEmail: 'info@onefinance.mk', leadEmailSource: 'https://onefinance.mk', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://onefinance.mk',
    notes: 'Кредити од 15.000 до 120.000 ден., рок од 1 до 24 месеци. СВТ не е објавена; месечен надомест за издавање и администрирање 4,5 % од главнината (тарифник). Апликацијата е на почетната страница.',
  },
  {
    id: 6, slug: 'moneymax', active: true, type: 'finance', name: 'MoneyMAX (Монимакс)', logo: '💰',
    minAmount: 10000, maxAmount: 250000, minMonths: 4, maxMonths: 30,
    interestRate: 2.0, svt: 57.54, svtVerified: true,
    applyUrl: 'https://moneymax.mk/', website: 'moneymax.mk', phone: '046230233',
    leadEmail: 'info@moneymax.mk', leadEmailSource: 'https://moneymax.mk/', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://www.moneymax.mk/loans/01997af5-49f6-7236-87a4-ceeaa74e53de/potrosuvacki-kredit',
    notes: 'ФД Монимакс Финансиско ДООЕЛ Охрид. Потрошувачки кредит од 10.000 до 250.000 ден., од 4 до 30 месечни рати според износот; договорна камата 2 % годишно (фиксна). Реп. пример: 30.000 ден. / 12 мес. без брза обработка → рата 2.959, еднократен надомест 1.980 (се одбива од исплатата) + месечни трошоци 432, вкупно за враќање 35.508; СВТ 57,54 %. Опционалната брза обработка (според тарифникот) дополнително ги зголемува трошоците.',
    internalNote: '19.10.2026: сајтот е JS — читливи само „до 250.000" и „до 30 месеци". 30.11.2026: тарифник https://www.moneymax.mk/tarifnik (опсези од 10.000, 4–30 рати); камата 10 → 2 %. 07.12.2026: страницата на производот објавува реп. пример со СВТ 57,54 % → svt 50 (проценка) → 57,54, svtVerified: true; мин. 10.000, 4–30 рати.',
  },
  {
    id: 7, slug: 'moj-kredit', active: true, type: 'finance', name: 'Мој Кредит', logo: '🏠',
    minAmount: 3000, maxAmount: 250000, minMonths: 2, maxMonths: 120,
    interestRate: 9.0, svt: 52.0, svtVerified: false,
    applyUrl: 'https://www.mojkredit.mk/#loan-calculator', website: 'mojkredit.mk', phone: '023223309',
    leadEmail: 'office@mojkredit.mk', leadEmailSource: 'https://www.mojkredit.mk/', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://www.mojkredit.mk/',
    notes: 'СВТ не е објавена; тарифникот содржи само надоместоци за доцнење.',
  },
  {
    id: 8, slug: 'kredo-kard', active: true, type: 'finance', name: 'Кредо Кард', logo: '💳',
    minAmount: 7000, maxAmount: 120000, minMonths: 1, maxMonths: 24,
    interestRate: 9.0, svt: 54.0, svtVerified: false,
    applyUrl: 'https://www.kredokard.mk/#apliciraj', website: 'kredokard.mk', phone: '023243003',
    verifiedAt: '2026-12-28', source: 'https://www.kredokard.mk/opsti-uslovi',
    notes: 'Кредити од 7.000 до 120.000 ден. Рокот и СВТ не се објавени („се утврдуваат во договорот") — прикажани се приближни вредности. Еднократна провизија за одобрување 5–10 %.',
  },
  {
    id: 9, slug: 'flexcredit', active: true, type: 'finance', name: 'FlexCredit', logo: '🔄',
    minAmount: null, maxAmount: 600000, minMonths: 1, maxMonths: 24,
    interestRate: 9.0, svt: 55.0, svtVerified: false,
    applyUrl: 'https://flexcredit.mk/', website: 'flexcredit.mk', phone: '13505',
    verifiedAt: '2026-09-20', source: 'https://flexcredit.mk/',
    notes: 'Нуди потрошувачки кредит до 600.000 ден. Рокот и СВТ не се објавени на сајтот — прикажаните вредности се приближни.',
    internalNote: 'Сајтот блокира автоматско читање (robots, и 19.10.2026); рок и СВТ за рачна проверка. Има и страница за кредит со 0 % камата.',
  },
  {
    id: 10, slug: 'crediyes', active: false, type: 'finance', name: 'CrediYES', logo: '✅',
    minAmount: 3000, maxAmount: 120000, minMonths: 1, maxMonths: 24,
    interestRate: 9.0, svt: 56.0, svtVerified: false,
    applyUrl: 'https://crediyes.mk', website: 'crediyes.mk', phone: '026147444',
    verifiedAt: '2026-09-13', source: 'https://crediyes.mk',
    notes: 'ОТСТРАНЕТО: „Креди Јес ДОО Скопје – во ликвидација".',
  },
  {
    id: 11, slug: 'fixcredit', active: true, type: 'finance', name: 'FixCredit', logo: '🔧',
    minAmount: 5000, maxAmount: 150000, minMonths: 3, maxMonths: 16,
    interestRate: 36.0, svt: 59.68, svtVerified: true,
    applyUrl: 'https://fixcredit.mk/#calculator', website: 'fixcredit.mk', phone: '025120002',
    leadEmail: 'info@fixcredit.mk', leadEmailSource: 'https://fixcredit.mk', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://fixcredit.mk',
    notes: 'Потрошувачки кредит до 150.000 ден., рок од 3 до 16 месеци. Реп. пример: 10.000 ден. / 3 мес. → камата 400 + адм. трошок 600 = 11.000; СВТ 59,68 %. Сајтот нуди и прв кредит со 0 % камата (условите не се наведени).',
    internalNote: 'Номиналната стапка (поранешни „3 % месечно") веќе не е објавена; interestRate 36 е стара вредност (информативно). Рок: картичка 3–16 мес., калкулатор 3–24 мес. — задржано 16. 28.12.2026: нов реп. пример за кредит на рати (камата 400 + адм. 600 = 11.000, СВТ 59,68 %; порано 828 + 800 = 11.628, СВТ 57 %). Кредит до плата: 10.000 / 1 мес., 3 %, вкупно 10.375, СВТ 56,44 %.',
  },
  {
    id: 12, slug: 'smartkredit', active: false, type: 'finance', name: 'SmartKredit', logo: '🧠',
    minAmount: null, maxAmount: 100000, minMonths: 2, maxMonths: 12,
    interestRate: 9.0, svt: 60.0, svtVerified: false,
    applyUrl: 'https://smartkredit.mk/', website: 'smartkredit.mk', phone: '071299288',
    verifiedAt: '2026-11-30', source: 'https://smartkredit.mk/',
    notes: 'ДЕАКТИВИРАНО 30.11.2026 (одлука на сопственикот): сајтот smartkredit.mk од 09.11.2026 прикажува само „Страницата е во изработка“ и не објавува услови.',
    internalNote: '09.11.2026: smartkredit.mk прикажува само „Страницата е во изработка“ (noindex) — условите не можат да се проверат; ако остане така, размисли за active: false. 30.11.2026: сè уште „Страницата е во изработка“ (трета проверка по ред) → active: false по барање на Pece. Ако сајтот се врати со објавени услови — провери и прашај го Pece за враќање. Тарифник PDF (без датум): номинална 1 % (Нов Смарт 20 %), адм. 4–10 %, експресна 3 %/мес., советување 4–40 %; колоните се изместени — рачна проверка. Макс. 100.000 не е објавен.',
  },
  {
    id: 13, slug: 'mcash', active: true, type: 'finance', name: 'М Кеш', logo: '💵',
    minAmount: 5000, maxAmount: 150000, minMonths: 1, maxMonths: 12,
    interestRate: 12.0, svt: 60.0, svtVerified: false,
    applyUrl: 'https://mcash.mk/krediti/kredit-na-rati', website: 'mcash.mk', phone: '025115000',
    verifiedAt: '2026-12-28', source: 'https://mcash.mk/tarifa',
    notes: 'Камата 12 % + опционална „експресна обработка" 18–60 % од главнината според производот (тарифа од 06.10.2026); вкупните надоместоци не надминуваат 60 % од кредитот. СВТ не е објавена — прикажан е законскиот максимум.',
  },
  {
    id: 14, slug: 'credissimo', active: true, type: 'finance', name: 'Credissimo', logo: '🎯',
    minAmount: 3000, maxAmount: 200000, minMonths: 1, maxMonths: 36,
    interestRate: 9.0, svt: 59.33, svtVerified: true,
    applyUrl: 'https://credissimo.mk/', website: 'credissimo.mk', phone: '15020',
    leadEmail: 'support@credissimo.mk', leadEmailSource: 'https://credissimo.mk/', leadEmailVerifiedAt: '2027-01-01',
    verifiedAt: '2026-12-28', source: 'https://credissimo.mk/mk/plus',
    notes: '„Credissimo плус": од 6.000 до 200.000 ден., на рати од 3 до 36 месеци. Реп. пример: 30.000 / 6 мес., 9 % фиксна → рата 5.715, камата 792 + трошоци 3.498 = 34.290; СВТ 59,33 %. Првиот кредит (за нови клиенти, до 30.000 / 3 мес.) е бескаматен ако се врати во грејс-периодот.',
  },
  {
    id: 15, slug: 'xtracredit', active: false, type: 'finance', name: 'XtraCredit', logo: '✖️',
    minAmount: 3000, maxAmount: 300000, minMonths: 1, maxMonths: 24,
    interestRate: 9.0, svt: 60.0, svtVerified: false,
    applyUrl: 'https://xtracredit.mk', website: 'xtracredit.mk', phone: '13114',
    verifiedAt: '2026-09-13', source: 'https://xtracredit.mk',
    notes: 'ОТСТРАНЕТО: доменот пренасочува кон credissimo.mk.',
  },
  {
    id: 16, slug: 'easy-finance', active: true, type: 'finance', name: 'Easy Finance', logo: '⚡',
    minAmount: 5000, maxAmount: 50000, minMonths: 3, maxMonths: 24,
    interestRate: 23.0, svt: 48.2, svtVerified: true,
    applyUrl: 'https://easyfinance.mk/', website: 'easyfinance.mk', phone: '023113333',
    verifiedAt: '2026-12-28', source: 'https://easyfinance.mk/',
    notes: 'Реп. пример: 20.000 / 12 мес. → рата 2.050, камата 4.600, СВТ 48,20 %. Мин. и макс. износ не се објавени.',
    internalNote: 'Тарифникот е .docx — не е прочитан. Калкулаторот нуди 3 и 24 мес.',
  },

  // ───────────────────────────────── БАНКИ ─────────────────────────────────
  {
    id: 17, slug: 'komercijalna-banka', active: true, type: 'bank', name: 'Комерцијална банка', logo: '🏛️',
    minAmount: 10000, maxAmount: 2600000, minMonths: 12, maxMonths: 95,
    interestRate: 4.9, svt: 5.42, svtVerified: true,
    applyUrl: 'https://www.kb.mk/online-kredit.nspx', website: 'kb.mk', phone: '023296800',
    verifiedAt: '2026-12-28', source: 'https://www.kb.mk/potrosuvacki-2600000.nspx',
    notes: 'Потрошувачки кредит до 2.600.000 ден.: 4,9 % фиксна првите 3 г., потоа 5,9 % променлива. Реп. пример: 2.600.000 / 95 мес. → рата 33.078 (со фиксна), вкупно 3.197.475; СВТ 5,42 %. Трошоци: 2.000 (одобрување) + 300 (апликација) + меница 500. Услов: плата на сметка во банката; до 500.000 за вработени на определено (со жирант). Банката нуди и онлајн аплицирање (мБанка + OneID).',
    internalNote: '09.11.2026: стапки/СВТ од страницата „Потрошувачки кредит до 2.600.000“ (порано 5,1 % / СВТ 5,53 % од online-kredit, која сè уште се вчитува со JS и не е прочитана). Мин. износ 10.000 и рок 12–95 не се наведени на новиот извор — задржани.',
  },
  {
    id: 18, slug: 'stopanska-banka', active: true, type: 'bank', name: 'Стопанска банка', logo: '🏦',
    minAmount: 15000, maxAmount: 1500000, minMonths: 6, maxMonths: 120,
    interestRate: 5.5, svt: 9.5, svtVerified: false,
    applyUrl: 'https://www.stb.com.mk/appForm/potrosuvacki-kredit-bez-obezbeduvanje-1500000', website: 'stb.com.mk', phone: '15110',
    verifiedAt: '2026-12-28', source: 'https://www.stb.com.mk/naselenie/krediti/potroshuvacki-kredit/do-1-500-000-denari-25-000-evra/',
    notes: 'Без обезбедување до 1.500.000: фиксна првите 2 г. 5,30 % (со животно осигурување, за износи 300.001–1.500.000) или 5,50 % (со осигурување од незгода), потоа променлива 7,65 % (плата/пензија во банката) или 8,50 % (останати). СВТ не е објавена на страницата со производот — прикажана е приближна вредност (9,50 %). Трошоци: 600 + 2.000 ден.; над 920.000 и нотарски трошоци. Рок 60/84/120 мес. според износот.',
    internalNote: 'СВТ PDF (октомври 2026) не може да се прочита машински; 9,50 % е во табелата за 300.001–1.500.000 но без јасна колона — рачна проверка. applyUrl пренасочува (302) кон services.stb.com.mk/alo-credit/… (поддомен на банката; и копчето на страницата води таму). 30.11.2026: износ и рок потврдени; ценовните услови и примерот не се читаат машински.',
  },
  {
    id: 19, slug: 'nlb-banka', active: true, type: 'bank', name: 'НЛБ Банка', logo: '💠',
    minAmount: null, maxAmount: 600000, minMonths: 1, maxMonths: 60,
    interestRate: 9.3, svt: 10.2, svtVerified: true,
    applyUrl: 'https://www.nlb.mk/fizicki-lica/krediti/potrosuvacki-krediti/potrosuvacki-kredit', website: 'nlb.mk', phone: '0215600',
    verifiedAt: '2026-12-28', source: 'https://www.nlb.mk/fizicki-lica/krediti/potrosuvacki-krediti/potrosuvacki-kredit',
    notes: 'Реп. пример: 600.000 / 60 мес., 9,30 % фиксна, СВТ 10,20 %, ануитет 12.484, вкупно 758.954. Трошоци: 4.000 + 700 (плата во НЛБ) / 900 (останати) + полиса 1.000/год. За приматели и неприматели на плата.',
  },
  {
    id: 20, slug: 'halkbank', active: true, type: 'bank', name: 'Халкбанк', logo: '🔶',
    minAmount: null, maxAmount: 2500000, minMonths: 1, maxMonths: 120,
    interestRate: 5.4, svt: 5.57, svtVerified: true,
    applyUrl: 'https://www.halkbank.mk/mk-MK/krediti/potrosuvacki-krediti/do-2500000', website: 'halkbank.mk', phone: '023240800',
    verifiedAt: '2026-12-28', source: 'https://www.halkbank.mk/mk-MK/krediti/potrosuvacki-krediti/do-2500000',
    notes: 'До 2.500.000: 5,4 % фиксна (до 95 мес., СВТ 5,57 %) / 5,9 % (до 120 мес., СВТ 6,09 %), со осигурување. Трошоци: 500 + 450 ден.',
  },
  {
    id: 21, slug: 'sparkasse-banka', active: true, type: 'bank', name: 'Шпаркасе Банка', logo: '🔺',
    minAmount: null, maxAmount: 2400000, minMonths: 1, maxMonths: 95,
    interestRate: 5.1, svt: 6.16, svtVerified: true,
    applyUrl: 'https://www.sparkasse.mk/mk/forms/online-application', website: 'sparkasse.mk', phone: '023200500',
    verifiedAt: '2026-12-28', source: 'https://www.sparkasse.mk/mk/private-clients/krediti/s-plus-potroshuvachki-kredit-so-zivotno-osiguruvanje/s-plus-potroshuvachki-kredit',
    notes: 'S Plus: фиксна од 5,1 % за целиот период (со пакет-понуда), реп. пример 2.400.000 / 95 мес. со животно осигурување → СВТ 6,16 %.',
  },
  {
    id: 22, slug: 'prokredit-banka', active: true, type: 'bank', name: 'ПроКредит Банка', logo: '🟢',
    minAmount: null, maxAmount: 3000000, minMonths: 1, maxMonths: 95,
    interestRate: 5.5, svt: 6.03, svtVerified: true,
    applyUrl: 'https://www.pcb.mk/potroshuvacki-kredit.nspx', website: 'pcb.mk', phone: '023219899',
    verifiedAt: '2026-11-30', source: 'https://www.pcb.mk/potroshuvacki-kredit.nspx',
    notes: 'Промотивен потрошувачки пакет: од 5,5 % фиксна за целиот период, СВТ од 6,03 % (без премијата за осигурување). До 3.000.000 ден., рок до 95 месеци; со полиса за животно осигурување до 120 месеци, но со камата од 6 %. Провизија за исплата 1 % (мин. 4.500 ден.; 0 % ако 80 % од кредитот е за рефинансирање од друга банка или е обезбеден со полиса за животно осигурување) + апликација 1.000 ден. Без гаранти; без нотарска заверка за износи под 1.000.000 ден. Задолжително дозволено пречекорување од најмалку една плата. За тековни и нови приматели на плата во банката. Апликацијата е таб на истата страница.',
    internalNote: 'Условите се вчитуваат со JS — автоматската проверка не го чита телото на страницата. Meta-описот („фиксна 4,9 %“) е застарен — НЕ го користи (на 30.11.2026 накратко беше внесено 4,9 % и вратено). 30.11.2026: потврдено од слики од страницата што ги испрати Pece (5,5 % / СВТ од 6,03 %, до 3.000.000, до 95 мес., 120 со полиса и камата од 6 %). Ако неделната проверка не може да ја прочита страницата — не менувај ништо и побарај од Pece слика.',
  },
  {
    id: 23, slug: 'unibanka', active: true, type: 'bank', name: 'УНИБанка', logo: '🟣',
    minAmount: null, maxAmount: 2000000, minMonths: 1, maxMonths: 95,
    interestRate: 4.8, svt: 5.47, svtVerified: true,
    applyUrl: 'https://unibank.mk/mk-MK/pocetna/fizicki-lica/krediti.nspx', website: 'unibank.mk', phone: '023111111',
    verifiedAt: '2026-12-28', source: 'https://unibank.mk/mk-MK/pocetna/fizicki-lica/krediti.nspx',
    notes: 'Фиксна за целиот период од 4,8 % без ризико осигурување (СВТ од 5,468 % за потрошувачкиот кредит, 5,526 % за ONLINE кредитот) или од 4,3 % со осигурување (СВТ 5,703 % / 5,557 %). Надомест за одобрување 2,0–2,5 % (ONLINE 1,5–2,5 %). Рок до 95 месеци, без жиранти до 2.000.000.',
    internalNote: '28.12.2026: условите прочитани од https://www.unibank.mk/krediti.nspx#potroshuvachki (реп. пример 06.07.2026) — без промена; кешираната копија од 21.12 (5,3 % / до 1.500.000) била застарена.',
  },
  {
    id: 24, slug: 'ttk-banka', active: true, type: 'bank', name: 'ТТК Банка', logo: '🟥',
    minAmount: 20000, maxAmount: 1200000, minMonths: 12, maxMonths: 84,
    interestRate: 5.2, svt: 6.86, svtVerified: true,
    applyUrl: 'https://www.ttk.com.mk/Web/%D0%A4%D0%98%D0%97%D0%98%D0%A7%D0%9A%D0%98_%D0%9B%D0%98%D0%A6%D0%90/%D0%9A%D1%80%D0%B5%D0%B4%D0%B8%D1%82%D0%B8/%D0%9A%D1%80%D0%B5%D0%B4%D0%B8%D1%82%D0%B8_%D0%B1%D0%B5%D0%B7_%D1%80%D0%B8%D0%B7%D0%B8%D0%BA%D0%BE_%D0%B6%D0%B8%D0%B2%D0%BE%D1%82%D0%BD%D0%BE_%D0%BE%D1%81%D0%B8%D0%B3%D1%83%D1%80%D1%83%D0%B2%D0%B0%D1%9A%D0%B5/%D0%A1%D0%9C%D0%90%D0%A0%D0%A2_%D0%BF%D0%BE%D1%82%D1%80%D0%BE%D1%88%D1%83%D0%B2%D0%B0%D1%87%D0%BA%D0%B8_%D0%BA%D1%80%D0%B5%D0%B4%D0%B8%D1%82.aspx', website: 'ttk.com.mk', phone: '023247000',
    verifiedAt: '2026-12-28', source: 'https://www.ttk.com.mk/Web/%D0%A4%D0%98%D0%97%D0%98%D0%A7%D0%9A%D0%98_%D0%9B%D0%98%D0%A6%D0%90/%D0%9A%D1%80%D0%B5%D0%B4%D0%B8%D1%82%D0%B8/%D0%9A%D1%80%D0%B5%D0%B4%D0%B8%D1%82%D0%B8_%D0%B1%D0%B5%D0%B7_%D1%80%D0%B8%D0%B7%D0%B8%D0%BA%D0%BE_%D0%B6%D0%B8%D0%B2%D0%BE%D1%82%D0%BD%D0%BE_%D0%BE%D1%81%D0%B8%D0%B3%D1%83%D1%80%D1%83%D0%B2%D0%B0%D1%9A%D0%B5/%D0%A1%D0%9C%D0%90%D0%A0%D0%A2_%D0%BF%D0%BE%D1%82%D1%80%D0%BE%D1%88%D1%83%D0%B2%D0%B0%D1%87%D0%BA%D0%B8_%D0%BA%D1%80%D0%B5%D0%B4%D0%B8%D1%82.aspx',
    notes: 'СМАРТ потрошувачки кредит: 5,20 % фиксна првите 2 г., потоа 7,85 % променлива; реп. пример 400.000 / 60 мес. → СВТ 6,86 %. Трошоци: 600 + 1 % (2.000–4.000) + меница 500. Услов: плата/пензија преку ТТК.',
    internalNote: '19.10.2026: страницата не даваше услови на автоматско читање (JS). 07.12.2026: условите и реп. пример (од 1.7.2026) прочитани од страницата на СМАРТ кредитот — без промена; надоместот за одобрување 1 % е промотивен до 31.1.2027.',
  },
  {
    id: 25, slug: 'centralna-kooperativna-banka', active: true, type: 'bank', name: 'Централна кооперативна банка', logo: '🟩',
    minAmount: null, maxAmount: 1500000, minMonths: 1, maxMonths: 95,
    interestRate: 5.9, svt: 7.16, svtVerified: true,
    applyUrl: 'https://www.ccbank.mk/AplikacijaZaKredit.aspx', website: 'ccbank.mk', phone: '023249300',
    verifiedAt: '2026-12-28', source: 'https://www.ccbank.mk/стандарден_потрошувачки_кредит.aspx',
    notes: 'Стандарден потрошувачки кредит до 95 мес.: за вработени во фирми од листата на банката 5,90 % фиксна првата година, потоа 6,90 % променлива — реп. пример 600.000 / 95 мес. → СВТ 7,16 % (промотивно 5,00 % / 5,40 %, СВТ 5,67 %). За останати 6,10 % / 7,25 % (промотивно 5,80 % / 6,00 %). Надомест за документација 1.500 ден. + административен според изложеноста (0 до 400.000). До 1.000.000 за клиенти надвор од листата.',
  },
  {
    id: 26, slug: 'silk-road-banka', active: true, type: 'bank', name: 'Силк Роуд Банка', logo: '🟠',
    minAmount: 300001, maxAmount: 1500000, minMonths: 6, maxMonths: 95,
    interestRate: 5.95, svt: 6.17, svtVerified: true,
    applyUrl: 'https://www.srb.mk/KreditiPotrosuvacki', website: 'srb.mk', phone: '023250000',
    verifiedAt: '2026-10-19', source: 'https://www.srb.mk/KreditiPotrosuvacki',
    notes: 'Фикс Премиум: 5,95 % фиксна за целиот период (СВТ 6,17 %) без полиса; 5,45 % (СВТ 5,64 %) со осигурување. Износ од 300.001 до 1.500.000. Надоместоци: 800 ден. + 2 % (макс. 2.000 ден.); над 600.000 и нотарски трошоци. Услов: плата/пензија во банката.',
  },
  {
    id: 27, slug: 'mbank', active: true, type: 'bank', name: 'mBank (Капитал банка)', logo: '🔵',
    minAmount: null, maxAmount: 2000000, minMonths: 1, maxMonths: 84,
    interestRate: 5.5, svt: 5.5, svtVerified: false,
    applyUrl: 'https://mbank.mk/loans', website: 'mbank.mk', phone: '023102462',
    verifiedAt: '2026-12-28', source: 'https://mbank.mk/loans',
    notes: '5,5 % фиксна за целиот период (МКД и ЕУР); СВТ и надоместоци не се објавени — прикажана е номиналната стапка. До 900.000 без нотар, жиранти и кокредитобарател.',
  },
  {
    id: 28, slug: 'alta-banka', active: true, type: 'bank', name: 'АЛТА банка', logo: '⬛',
    minAmount: null, maxAmount: 2000000, minMonths: 1, maxMonths: 120,
    interestRate: 6.1, svt: 6.1, svtVerified: false,
    applyUrl: 'https://www.altabanka.com.mk/platen-promet-vo-zemjata-fizicki-lica.nspx/kreditiranje-na-naselenie/potroshuvacki-krediti-paketi/paket-za-vraboteni-vo-privatni-firmi/kredit-za-vraboteni-vo-privatni-firmi.nspx', website: 'altabanka.com.mk', phone: '023087007',
    verifiedAt: '2026-09-20', source: 'https://www.altabanka.com.mk/',
    notes: 'Поранешна Стопанска банка Битола. Кредит за вработени во приватни фирми: 6,10 % фиксна (95 мес.) / 6,30 % (120 мес.) без ризико; 5,70/5,90 % со. Трошоци: 800 + 5.000 ден. СВТ не е објавена — прикажана е номиналната стапка.',
    internalNote: '19.10.2026: сајтот блокира автоматско читање (robots) — рачна проверка. 02.11.2026: paused додека трае привремената администрација на НБРМ (од 01.11.2026, најмногу 3 месеци); кога ќе заврши → избриши `paused` и `notice`.',
    // Привремено: надвор од калкулаторот, без копче „Аплицирај“, известување на страницата.
    paused: true,
    notice: {
      date: '2026-11-04',
      title: 'АЛТА банка Битола: состојба на 04.11.2026 и услови',
      text: 'Народната банка (НБРМ) на 1 ноември 2026 воведе привремена администрација во АЛТА банка АД Битола. Банката работи под управа на лица именувани од НБРМ, која ја опишува како ликвидна и високо капитализирана. Додека трае мерката, физичките лица можат да користат до 10.000 денари неделно преку картичките на банката, а експозитурите привремено не примаат клиенти. Клиентите без картичка од 5 ноември можат да подигнат до 20.000 денари на две недели на посебни шалтери во главната филијала во Битола, во термин што го добиваат со SMS. Додека трае мерката, понудата е исклучена од калкулаторот.',
      description: 'АЛТА банка Битола (altabanka.com.mk) е под привремена администрација на НБРМ од 01.11.2026: лимит 10.000 ден. неделно, кредитите важат, депозитите се осигурени.',
      guide: '/vodici/alta-banka-bitola/',
    },
  },

  // ─────────────────────────────── ШТЕДИЛНИЦИ ───────────────────────────────
  {
    id: 29, slug: 'shtedilnica-moznosti', active: true, type: 'savings', name: 'Штедилница Можности', logo: '🟤',
    minAmount: null, maxAmount: 1500000, minMonths: 1, maxMonths: 132,
    interestRate: 5.7, svt: 10.79, svtVerified: true,
    applyUrl: 'https://moznosti.com.mk/oficijalno-online-baranje/', website: 'moznosti.com.mk', phone: '023401060',
    verifiedAt: '2026-12-28', source: 'https://moznosti.com.mk/credit/potrosuvacki-kredit-mkd/',
    notes: 'Потрошувачки кредит до 1.500.000 ден. и до 132 месеци: 5,7 % фиксна + надомест 1,5 % + провизија за управување 0,206–0,400 % месечно; реп. пример 240.000 / 95 мес. → рата 3.639, вкупно 350.911, СВТ 10,788 %. Целна група: вработени во АД, буџет, ЈП и прифатливи ДОО/ДООЕЛ.',
  },
];

// Основните податоци + одобрените услови што ги внеле самите даватели (види погоре).
export const financialInstitutions = applyLenderOverrides(BASE_INSTITUTIONS, LENDER_OVERRIDES, LENDER_PAUSED);
export const baseInstitutions = BASE_INSTITUTIONS;

export const activeInstitutions = financialInstitutions.filter(i => i.active);
// Колку активни даватели се прикажани со услови што ги внеле самите (за тврдењата на сајтот).
export const lenderEnteredCount = activeInstitutions.filter(i => i.lenderEntered).length;
export const typeLabel = (t) => TYPE_LABELS[t] || TYPE_LABELS.finance;

// Проверка на конзистентност — паѓа при build ако податоците се невалидни
for (const i of financialInstitutions) {
  if (i.svt > SVT_LEGAL_MAX) throw new Error(`${i.name}: svt ${i.svt} > законски максимум ${SVT_LEGAL_MAX}`);
  if (i.minAmount != null && i.minAmount > i.maxAmount) throw new Error(`${i.name}: minAmount > maxAmount`);
  if (i.minMonths > i.maxMonths) throw new Error(`${i.name}: minMonths > maxMonths`);
  if (!/^https?:\/\//.test(i.applyUrl)) throw new Error(`${i.name}: невалиден applyUrl`);
  if (!TYPE_LABELS[i.type]) throw new Error(`${i.name}: непознат type ${i.type}`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(i.slug || '')) throw new Error(`${i.name}: невалиден slug`);
  // Адресата за барања носи лични податоци на корисници: мора да има извор и датум на проверка.
  if (i.leadEmail != null) {
    if (!/^[a-z0-9._-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(i.leadEmail)) throw new Error(`${i.name}: невалидна leadEmail`);
    if (!/^https:\/\//.test(i.leadEmailSource || '')) throw new Error(`${i.name}: leadEmail без извор (leadEmailSource)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.leadEmailVerifiedAt || '')) throw new Error(`${i.name}: leadEmail без датум на проверка (leadEmailVerifiedAt)`);
  }
}
if (new Set(financialInstitutions.map(i => i.slug)).size !== financialInstitutions.length) {
  throw new Error('slug мора да биде единствен за секој давател');
}
