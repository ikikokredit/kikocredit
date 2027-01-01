// ============================================================================
//  scripts/prerender.mjs — се извршува по `vite build` (види package.json → build)
// ----------------------------------------------------------------------------
//  1. Ја пред-генерира почетната страница (React → HTML во dist/index.html), за
//     пребарувачите и AI-асистентите да ја видат содржината без JavaScript.
//  2. Прави статични страници за секој АКТИВЕН давател и за секоја група:
//       /krediti/                      сите даватели + чести прашања
//       /krediti/banki/                банки и штедилници
//       /krediti/finansiski-drustva/   финансиски друштва
//       /krediti/<slug>/               еден давател
//       /vodici/ и /vodici/<slug>/     водичи (текст во scripts/guides.mjs)
//       /za-nas/                       „За KikoCredit“: кој стои зад сајтот и како се споредува
//       /privatnost/                   политика за приватност (што се обработува, кому оди, колку се чува)
//  3. Ги генерира dist/sitemap.xml и dist/llms.txt од истите податоци.
//
//  Сè се црта од src/institutions.js — при ажурирање на условите страниците се
//  обновуваат сами. Неактивни даватели (active: false) НЕ добиваат страница и не
//  смеат да се споменат никаде (на пр. Тиго Фајнанс, на негово барање).
// ============================================================================

import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GUIDES, guidePath, GUIDES_UPDATED, PENALTY_RATE } from './guides.mjs';
import { BRAND as B, mascotImg, wordmarkSvg, ICONS } from '../src/brand.js';
import {
  activeInstitutions, financialInstitutions, lenderEnteredCount, typeLabel, DATA_UPDATED,
} from '../src/institutions.js';
import { calculateLoan, formatMKD, formatNumber, formatPct } from '../src/loan.js';
import { CONTACT, SOCIAL, PARTNER_PATH } from '../src/contact.js';
import { BANNER_CSS, bannerInner } from '../src/banner.js';
import {
  REQUESTS_MODE, PRIVACY_PATH, PRIVACY_UPDATED, CONSENT_VERSION, MAIL_SERVICE, FUNCTION_REGION,
  acceptsRequests, consentText,
} from '../src/requests.js';

// Барања до давателите преку „Аплицирај“ (src/requests.js). Додека се исклучени (продукција без
// поставена е-пошта), страниците ги носат старите тврдења: сајтот тогаш навистина не бара лични податоци.
const REQ_ON = REQUESTS_MODE !== 'off';
const takesRequests = (i) => REQ_ON && acceptsRequests(i);

// Пристап за даватели (src/partner.js, src/overrides.js): дел од давателите може да се прикажани со
// услови што ги внеле самите (`lenderEntered`), откако ќе ги одобри сопственикот. Додека нема таков
// давател, страниците ги носат тврдењата како порано: сè е од официјалните страници.
// ⚠️ Исто како REQ_ON: секое тврдење за изворот на податоците мора да има и варијанта за OWN.
const OWN = lenderEnteredCount > 0;
// Најраниот датум на одобрување меѓу условите што сега се прикажани — од тогаш важи текстот за OWN.
const OWN_SINCE = activeInstitutions.map((i) => i.lenderEntered).filter(Boolean).sort()[0] || '';
const laterOf = (a, b) => (b && b > a ? b : a);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const SITE = 'https://kikocredit.com';
const YEAR = DATA_UPDATED.slice(0, 4);

// ── помошни ─────────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };
const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const write = (rel, content) => {
  const file = join(DIST, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
const nameKey = (i) => i.name.toLowerCase();
const byName = (a, b) => (nameKey(a) > nameKey(b)) - (nameKey(a) < nameKey(b)); // ист редослед како App.jsx
const bySvt = (a, b) => a.svt - b.svt || byName(a, b);
const isBankish = (i) => i.type === 'bank' || i.type === 'savings';

const GROUPS = {
  bank: {
    slug: 'banki', short: 'Банки и штедилници', icon: '🏦',
    h1: 'Потрошувачки кредити од банки и штедилници',
    title: 'Потрошувачки кредити од банки во Македонија — споредба',
    items: activeInstitutions.filter(isBankish),
  },
  finance: {
    slug: 'finansiski-drustva', short: 'Финансиски друштва', icon: '💳',
    h1: 'Кредити од финансиски друштва',
    title: 'Кредити од финансиски друштва во Македонија — споредба',
    items: activeInstitutions.filter((i) => i.type === 'finance'),
  },
};
const groupOf = (i) => (isBankish(i) ? GROUPS.bank : GROUPS.finance);
const lenderPath = (i) => `/krediti/${i.slug}/`;

const amountText = (i) => (i.minAmount != null
  ? `од ${formatNumber(i.minAmount)} до ${formatMKD(i.maxAmount)}`
  : `до ${formatMKD(i.maxAmount)}`);
const monthsText = (i) => (i.minMonths > 1
  ? `од ${i.minMonths} до ${i.maxMonths} месеци`
  : `до ${i.maxMonths} месеци`);
const svtText = (i) => formatPct(i.svt) + (i.svtVerified ? '' : '*');

// Пример пресметка со истата логика како калкулаторот на почетната страница.
function examplePlan(i) {
  const bankish = isBankish(i);
  const lo = i.minAmount ?? 0;
  const amount = Math.min(Math.max(bankish ? 300000 : 30000, lo), i.maxAmount);
  const months = Math.min(Math.max(bankish ? 60 : 12, i.minMonths), i.maxMonths);
  const r = i.svt / 100 / 12;
  const annuity = r === 0 ? amount / months : amount * r / (1 - Math.pow(1 + r, -months));
  const payment = Math.ceil(annuity / 100) * 100;
  const res = calculateLoan(amount, payment, i.svt);
  if (!res || res.months > i.maxMonths) return null;
  return { amount, payment, ...res };
}

// ── заеднички изглед („Кико": лисица, виолетов градиент, бели картички 24px) ──
// Клик на „Оди на страницата на X“ (a[data-ga-inst]) се бележи на две места, исто како „Аплицирај“
// во калкулаторот: Google Analytics (apply_click) и /api/clicks (source: lender_page). Без лични податоци.
const GA = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-90CTTKZNVH"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-90CTTKZNVH');
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[data-ga-inst]');if(!a)return;var n=a.getAttribute('data-ga-inst'),t=a.getAttribute('data-ga-type');
try{gtag('event','apply_click',{institution:n,institution_type:t,source_page:'lender_page',transport_type:'beacon'});}catch(_){}
try{var p=JSON.stringify({institutionId:Number(a.getAttribute('data-ga-id')),institutionName:n,type:t,source:'lender_page',website:''});
if(navigator.sendBeacon)navigator.sendBeacon('/api/clicks',new Blob([p],{type:'application/json'}));
else fetch('/api/clicks',{method:'POST',headers:{'Content-Type':'application/json'},body:p,keepalive:true}).catch(function(){});}catch(_){}});</script>`;

const CSS = `*{box-sizing:border-box}
body{margin:0;font-family:'Segoe UI','Roboto','Helvetica Neue',Arial,sans-serif;color:${B.text};line-height:1.5;background:${B.bg}}
.app{min-height:100vh;background:${B.bg}}
.topbar{background:#fff;border-bottom:1px solid ${B.border}}
.topbar-in{max-width:600px;margin:0 auto;padding:8px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px}
.logo-link{display:inline-flex;align-items:center;gap:8px;text-decoration:none;min-width:0}
.logo-link img{height:46px;width:auto;flex-shrink:0}
.brand svg{height:21px;width:auto}
.brand{display:block;line-height:0}
.descriptor{display:block;font-size:12px;color:${B.muted};margin-top:3px;line-height:1.2;letter-spacing:.2px}
.top-cta{font-size:14px;font-weight:700;color:#fff;background:${B.primary};text-decoration:none;border-radius:10px;padding:9px 12px;white-space:nowrap;flex-shrink:0}
.top-cta:hover{background:${B.primaryDark}}
.trustbar{background:${B.primaryDark}}
.trustbar-in{max-width:600px;margin:0 auto;padding:8px 16px;display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12.5px;color:rgba(255,255,255,.9)}
.trustbar span{display:inline-flex;align-items:center;gap:6px}
.container{max-width:600px;margin:0 auto;padding:16px;display:flex;flex-direction:column;gap:16px}
.stack{display:flex;flex-direction:column;gap:16px;min-width:0}
a{color:${B.primary}}
.crumbs{font-size:13px;color:${B.muted}}
.crumbs a{color:${B.primary};text-decoration:none}
.crumbs a:hover{text-decoration:underline}
.card{background:#fff;border:1px solid ${B.border};border-radius:16px;padding:24px 20px;box-shadow:0 1px 2px rgba(27,26,61,.04);display:flex;flex-direction:column;gap:16px;min-width:0}
.card h1{font-size:24px;font-weight:800;margin:0;line-height:1.25;color:${B.ink}}
.card h2{font-size:18px;font-weight:800;margin:4px 0 0;color:${B.ink}}
.card h3{color:${B.ink}}
.card p{margin:0}
.lead{color:${B.text};font-size:15px}
.ident{display:flex;align-items:center;gap:12px}
.ident .emoji{font-size:26px;line-height:1;width:46px;height:46px;border-radius:12px;background:${B.bg};border:1px solid ${B.border};display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.ident .name{font-size:18px;font-weight:700;display:block;color:${B.ink}}
.badge{font-size:11px;color:${B.primary};background:${B.primarySoft};padding:2px 8px;border-radius:10px}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.fact{text-align:center;padding:10px 8px;background:${B.bg};border-radius:10px}
.fact .k{display:block;font-size:11.5px;color:${B.muted};margin-bottom:4px}
.fact .v{display:block;font-size:15px;font-weight:700;color:${B.ink}}
.example{background:${B.primarySoft};border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:8px}
.example .total{display:flex;justify-content:space-between;align-items:baseline;gap:12px;border-top:1px dashed #cfcdf0;padding-top:10px;font-weight:600}
.example .total span:last-child{font-size:20px;font-weight:800;color:${B.ink}}
.btn-out{display:block;text-align:center;text-decoration:none;font-weight:700;font-size:16px;color:${B.primary};background:#fff;border:2px solid ${B.primary};border-radius:12px;padding:13px}
.btn-out:hover{background:${B.primarySoft}}
.btn{display:block;text-align:center;text-decoration:none;font-weight:700;font-size:17px;color:#fff;background:${B.primary};border-radius:12px;padding:15px}
.btn:hover{background:${B.primaryDark}}
.small{font-size:12px;color:${B.muted}}
.note{font-size:12px;color:${B.muted}}
.section{display:flex;flex-direction:column;gap:10px}
.section-title{color:${B.ink};font-size:17px;font-weight:800;margin:0}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{font-size:13px;color:${B.text};background:#fff;border:1px solid ${B.border};border-radius:14px;padding:5px 11px;text-decoration:none}
.chip:hover{border-color:${B.primary};color:${B.primary}}
.white-link{display:block;text-align:center;color:${B.primary};font-weight:700;font-size:14px;text-decoration:none;background:${B.primarySoft};border-radius:12px;padding:12px}
.table-wrap{overflow-x:auto;margin:0 -6px}
table{border-collapse:collapse;width:100%;min-width:420px;font-size:14px}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:${B.muted};font-weight:700;text-align:left;padding:8px 6px;border-bottom:2px solid ${B.border}}
td{padding:10px 6px;border-bottom:1px solid ${B.border};vertical-align:top}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
td a{font-weight:600;text-decoration:none}
.faq{display:flex;flex-direction:column;gap:14px}
.faq h3{font-size:15px;margin:0 0 4px}
.prose{gap:14px}
table.fit{min-width:0;font-size:13px}
table.fit td,table.fit th{padding:8px 4px}
.prose h2{margin-top:10px}
.prose ul,.prose ol{margin:0;padding-left:22px;display:flex;flex-direction:column;gap:8px}
.prose li{padding-left:2px}
.sources{margin:0;padding-left:18px;font-size:12px;color:${B.muted};display:flex;flex-direction:column;gap:4px}
.sources a{color:${B.muted};word-break:break-word}
.guide-list{display:flex;flex-direction:column;gap:12px}
.guide-item{display:block;text-decoration:none;color:inherit;background:${B.bg};border:1px solid ${B.border};border-radius:14px;padding:16px}
.guide-item:hover{border-color:${B.primary}}
.guide-item strong{display:block;font-size:16px;color:${B.primary};margin-bottom:4px}
.guide-item span{font-size:14px;color:${B.text}}
.footer{text-align:center;color:${B.muted};font-size:12px;padding:4px 0 16px}
.footer p{margin:0}
.footer .small{color:${B.muted};font-size:11.5px;margin-top:8px}
.footer .contact{margin-top:10px}
.footer .contact a{color:${B.primary}}
@media (max-width:420px){.card{padding:20px 16px}.top-cta{padding:8px 10px;font-size:13px}.logo-link img{height:40px}.brand svg{height:17px}.descriptor{font-size:11px}}
${BANNER_CSS}`;

// Лента под логото на секоја статична страница — кратки знаци на доверба (исти тврдења како на почетната).
const TRUSTBAR = ['Независна споредба', REQ_ON ? 'Споредување без лични податоци' : 'Без лични податоци', OWN ? 'Услови од официјални извори' : 'Услови од официјалните страници']
  .map((t) => `<span>${ICONS.check(14, '#9FE3B4')}${t}</span>`).join('');

// Летечки банер на дното на екранот — ист како на почетната (текст и изглед: src/banner.js),
// тука целата лента води кон калкулаторот.
const BANNER_HTML = `<a class="kb" href="/">${bannerInner(true)}</a>`;

// Наслов подолг од 65 знаци пребарувачот го сече. Тогаш „ | KikoCredit“ на крајот се изоставува
// (водичи и листи): името на сајтот Google и онака го прикажува над насловот. `keepTitle` го
// остава насловот како што е — така се сите страници на давателите (види lenderPage).
const TITLE_SUFFIX = ' | KikoCredit';
const fitTitle = (t) => (t.length > 65 && t.endsWith(TITLE_SUFFIX) ? t.slice(0, -TITLE_SUFFIX.length) : t);

// Линкови во подножјето на секоја статична страница (исти како на почетната, src/App.jsx)
const FOOTER_LINKS = `<a href="/za-nas/">За KikoCredit</a> · <a href="${PRIVACY_PATH}">Приватност</a> · <a href="${PARTNER_PATH}">За даватели</a> · <a href="${SOCIAL.facebook}" target="_blank" rel="noopener noreferrer">Facebook</a> · <a href="${SOCIAL.instagram}" target="_blank" rel="noopener noreferrer">Instagram</a>`;

function layout({ path, title: rawTitle, description, crumbs, main, jsonLd, ogType = 'website', keepTitle = false }) {
  const url = SITE + path;
  const title = keepTitle ? rawTitle : fitTitle(rawTitle);
  if (description.length > 160) console.warn(`⚠️  ${path}: описот има ${description.length} знаци (над 160) — пребарувачот ќе го скрати.`);
  const crumbHtml = crumbs.map((c, n) => (n === crumbs.length - 1
    ? `<span>${esc(c.name)}</span>`
    : `<a href="${c.path}">${esc(c.name)}</a>`)).join(' › ');
  const breadcrumbLd = {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, n) => ({ '@type': 'ListItem', position: n + 1, name: c.name, item: SITE + c.path })),
  };
  const ld = { '@context': 'https://schema.org', '@graph': [breadcrumbLd, ...jsonLd] };
  return `<!DOCTYPE html>
<html lang="mk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${GA}
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="${url}">
<meta property="og:type" content="${ogType}">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${SITE}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="mk_MK">
<meta property="og:site_name" content="KikoCredit">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${SITE}/og-image.png">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="theme-color" content="${B.primaryDark}">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>${CSS}</style>
</head>
<body>
<div class="app kb-pad">
<header class="topbar"><div class="topbar-in">
<a href="/" class="logo-link" aria-label="KikoCredit — почетна">${mascotImg(46)}<span><span class="brand">${wordmarkSvg(21)}</span><span class="descriptor">${B.descriptor}</span></span></a>
<a class="top-cta" href="/">Спореди →</a>
</div></header>
<div class="trustbar"><div class="trustbar-in">${TRUSTBAR}</div></div>
<div class="container">
<nav class="crumbs" aria-label="Каде си">${crumbHtml}</nav>
<main class="stack">
${main}
</main>
<footer class="footer">
<p>© ${YEAR} KikoCredit.com — независна споредба на кредити</p>
<p class="small">KikoCredit не е давател на кредит и не наплаќа ништо од корисниците. Податоците се преземени од официјалните страници на институциите${OWN ? ' или ги внеле самите институции' : ''}; за точните услови важи понудата на самата институција.</p>
<p class="contact">Контакт: ${esc(CONTACT.name)} · <a href="mailto:${CONTACT.email}">${CONTACT.email}</a></p>
<p class="contact">${FOOTER_LINKS}</p>
</footer>
</div>
${BANNER_HTML}
</div>
</body>
</html>
`;
}

const CRUMB_HOME = { name: 'Почетна', path: '/' };
const CRUMB_ALL = { name: 'Сите даватели', path: '/krediti/' };
const groupCrumb = (g) => ({ name: g.short, path: `/krediti/${g.slug}/` });

const svtNote = `<p class="note">* СВТ не е објавена на сајтот на институцијата — пресметката е приближна.</p>`;

function lenderTable(items) {
  // Ознаката за тип се прикажува само кога табелата меша типови (банка / штедилница)
  const mixed = new Set(items.map((i) => i.type)).size > 1;
  const typeTag = (i) => (mixed ? `<br><span class="small">${esc(typeLabel(i.type).replace(/^\S+\s/, ''))}</span>` : '');
  const rows = [...items].sort(bySvt).map((i) => `<tr>
<td><a href="${lenderPath(i)}">${esc(i.name)}</a>${typeTag(i)}</td>
<td class="num">${formatMKD(i.maxAmount)}</td>
<td class="num">${i.maxMonths} мес.</td>
<td class="num">${svtText(i)}</td>
</tr>`).join('\n');
  return `<div class="table-wrap"><table>
<thead><tr><th>Давател</th><th class="num">Износ до</th><th class="num">Рок до</th><th class="num">СВТ</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>`;
}

const itemListLd = (items) => ({
  '@type': 'ItemList',
  itemListElement: [...items].sort(bySvt).map((i, n) => ({
    '@type': 'ListItem', position: n + 1, name: i.name, url: SITE + lenderPath(i),
  })),
});

const ctaCalc = `<a class="btn" href="/">Пресметај рата за твојот износ →</a>`;

// Бела лента со линкови до водичите (на збирните страници и кај давателите)
const CRUMB_GUIDES = { name: 'Водичи', path: '/vodici/' };
const guidesNav = (except) => `<section class="section">
<h2 class="section-title">Водичи</h2>
<div class="chips">${GUIDES.filter((g) => g.slug !== except).map((g) => `<a class="chip" href="${guidePath(g)}">${g.icon} ${esc(g.short)}</a>`).join('')}</div>
</section>`;

// ── водичи ────────────────────────────────────────────────────────────────
const faqLdOf = (faq) => ({
  '@type': 'FAQPage',
  mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});

// Организацијата во schema.org — истиот @id како во index.html, за пребарувачите да ги поврзат
// водичите и страницата „За KikoCredit“ со истиот сајт и со профилите на мрежите.
const ORG_ID = `${SITE}/#organization`;
const ORG_LOGO = `${SITE}/apple-touch-icon.png`;
const orgRef = { '@type': 'Organization', '@id': ORG_ID, name: 'KikoCredit', url: `${SITE}/` };

// Датум на водичот: свој `updated` (нов водич) или заедничкиот GUIDES_UPDATED
const guideDate = (g) => g.updated || GUIDES_UPDATED;
const guidesLatest = GUIDES.map(guideDate).reduce((a, b) => (b > a ? b : a), GUIDES_UPDATED);

function guidePage(g) {
  const path = guidePath(g);
  const main = `<article class="card prose">
<h1>${esc(g.h1)}</h1>
<p class="lead">${esc(g.lead)}</p>
${g.body}
${ctaCalc}
<p class="small">Ажурирано: ${fmtDate(guideDate(g))}. Ова е општа информација, не финансиски или правен совет.</p>
<h2 style="font-size:14px;margin:0">Извори</h2>
<ul class="sources">${g.sources.map(([name, url]) => `<li><a href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(name)}</a></li>`).join('')}</ul>
</article>
<section class="card">
<h2 style="margin:0">Чести прашања</h2>
<div class="faq">
${g.faq.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('\n')}
</div>
</section>
${guidesNav(g.slug)}
<a class="white-link" href="/krediti/">Сите даватели и услови →</a>`;
  const article = {
    '@type': 'Article',
    headline: g.h1,
    description: g.description,
    inLanguage: 'mk',
    // `published` го има само водич што подоцна е преработен: првата објава останува точна
    datePublished: g.published || guideDate(g),
    dateModified: guideDate(g),
    mainEntityOfPage: SITE + path,
    image: `${SITE}/og-image.png`,
    author: orgRef,
    publisher: { ...orgRef, logo: { '@type': 'ImageObject', url: ORG_LOGO } },
  };
  return layout({
    path, title: g.title, description: g.description, ogType: 'article',
    crumbs: [CRUMB_HOME, CRUMB_GUIDES, { name: g.short, path }],
    main, jsonLd: [article, faqLdOf(g.faq)],
  });
}

function guidesHubPage() {
  const path = '/vodici/';
  const main = `<section class="card">
<h1>Водичи за потрошувачки кредити</h1>
<p class="lead">Кратки објаснувања со бројки од калкулаторот и од условите на давателите во Македонија.</p>
<div class="guide-list">
${GUIDES.map((g) => `<a class="guide-item" href="${guidePath(g)}"><strong>${g.icon} ${esc(g.h1)}</strong><span>${esc(g.teaser)}</span></a>`).join('\n')}
</div>
${ctaCalc}
</section>
<a class="white-link" href="/krediti/">Сите даватели и услови →</a>`;
  return layout({
    path, title: 'Водичи за кредити: СВТ, брз кредит, банка или друштво | KikoCredit',
    description: 'Водичи за потрошувачки кредити во Македонија: што е СВТ, колку чини брз кредит, банка или финансиско друштво. Со пример пресметки.',
    crumbs: [CRUMB_HOME, CRUMB_GUIDES],
    main,
    jsonLd: [{
      '@type': 'ItemList',
      itemListElement: GUIDES.map((g, n) => ({ '@type': 'ListItem', position: n + 1, name: g.h1, url: SITE + guidePath(g) })),
    }],
  });
}

// ── страница за еден давател ───────────────────────────────────────────────
// Проба од 27.11.2026: двете страници со најмногу прикажувања на Google и најмалку кликови
// (28 дена до 25.11: easy-finance 350 прикажувања / 2 клика, solidus 194 / 2, позиција 8,5)
// добиваат наслов со прашање и опис со датумот на проверка. Другите страници остануваат
// како споредба. Ако CTR порасне → примени на сите; ако не → избриши ги од листата.
const TITLE_TEST_SLUGS = new Set(['easy-finance', 'solidus']);

function lenderPage(i) {
  const g = groupOf(i);
  const path = lenderPath(i);
  // Ако институцијата објавила свој репрезентативен пример (во notes), не прикажуваме
  // наш приближен пример што би можел да се разликува од нејзиниот.
  const hasOwnExample = /реп\.\s*пример/i.test(i.notes);
  const ex = hasOwnExample ? null : examplePlan(i);
  const others = g.items.filter((o) => o.id !== i.id).sort(byName);
  // Наслов и опис за Google: бројки + јасно дека е независна споредба (KikoCredit), не официјалниот
  // сајт на давателот. Повеќето пребарувања се по име на давателот („moneymax mk“), па во описот
  // стои и неговиот домен. Непотврдена СВТ не оди во насловот.
  // Привремено паузиран давател (`paused` + `notice`): наслов и опис по известувањето,
  // известување на врвот и без копче кон давателот.
  const paused = i.paused && i.notice;
  const test = TITLE_TEST_SLUGS.has(i.slug);
  // Кај непотврдена СВТ прикажаната вредност е или објавената камата (кај некои банки: svt === interestRate)
  // или приближна СВТ (објаснувањето е во notes). „Камата“ се пишува само во првиот случај.
  const showsRate = !i.svtVerified && isBankish(i) && i.svt === i.interestRate;
  const svtShort = i.svtVerified ? `СВТ ${formatPct(i.svt)}` : showsRate ? `камата ${formatPct(i.svt)} (СВТ не е објавена)` : `СВТ околу ${formatPct(i.svt)}`;
  const title = paused
    ? `${i.notice.title} | KikoCredit`
    : test
      ? `${i.name}: колку чини кредитот? ${i.svtVerified ? `СВТ ${formatPct(i.svt)}, до ${formatNumber(i.maxAmount)} ден.` : `До ${formatNumber(i.maxAmount)} ден., рок до ${i.maxMonths} мес.`} | KikoCredit`
      : `${i.name}: кредит до ${formatNumber(i.maxAmount)} ден., ${i.svtVerified ? `СВТ ${formatPct(i.svt)}` : `до ${i.maxMonths} мес.`} | KikoCredit`;
  const nameSite = i.name.includes('(') ? `${i.name}, ${i.website}` : `${i.name} (${i.website})`;
  // Описот не смее да мине 160 знаци: кога е подолг, се скратува повикот на крајот, не бројките.
  const nOthers = activeInstitutions.length - 1;
  const descBase = `${nameSite}: кредит ${amountText(i)}, рок ${monthsText(i)}, ${svtShort}.`;
  const descDefault = [
    `${descBase} Спореди ја ратата со уште ${nOthers} даватели, бесплатно.`,
    `${descBase} Спореди со уште ${nOthers} даватели, бесплатно.`,
    `${descBase} Спореди со уште ${nOthers} даватели.`,
  ].find((d) => d.length <= 160) || descBase;
  const description = paused
    ? i.notice.description
    : test
      ? `Колку чини кредит од ${nameSite}? ${svtShort}, ${i.minAmount != null ? `од ${formatNumber(i.minAmount)} ` : ''}до ${formatNumber(i.maxAmount)} ден., ${i.minMonths}–${i.maxMonths} мес. ${i.lenderEntered ? 'Објавено' : 'Проверено'} ${fmtDate(i.verifiedAt)}. Спореди со уште ${nOthers} даватели, бесплатно.`
      : descDefault;
  // Чести прашања за давателот (од 20.12.2026) — составени само од податоците во institutions.js,
  // па се точни колку и табелата погоре. Истите прашања луѓето ги пишуваат во пребарувач и им ги
  // поставуваат на AI-асистентите. Паузиран давател нема чести прашања (страницата е известување).
  // Што точно пишува за непотврдената СВТ и за необјавениот рок е во `notes` (се прикажува погоре на
  // страницата), затоа одговорите тука не тврдат повеќе од тоа: „нема објавена СВТ во условите што ги проверивме“.
  const termUnpublished = /рок[^.]*не (е|се) објав/i.test(i.notes || '');
  const seeNotes = 'Објаснувањето е во делот „Што треба да знаеш“ на оваа страница.';
  const faq = paused ? null : [
    [`Колкава е СВТ кај ${i.name}?`, i.lenderEntered
      ? `Според условите што ги внесе ${i.name}, стапката на вкупни трошоци (СВТ) е ${formatPct(i.svt)}. Објавено на ${fmtDate(i.lenderEntered)}.`
      : i.svtVerified
      ? `Според објавените услови, стапката на вкупни трошоци (СВТ) кај ${i.name} е ${formatPct(i.svt)}. Проверено на ${fmtDate(i.verifiedAt)}.`
      : showsRate
        ? `За ${i.name} нема објавена стапка на вкупни трошоци (СВТ) во условите што ги проверивме. Прикажана е објавената камата од ${formatPct(i.svt)}, па пресметките на оваа страница се приближни. ${seeNotes}`
        : `За ${i.name} нема објавена стапка на вкупни трошоци (СВТ) во условите што ги проверивме. Прикажаната вредност од ${formatPct(i.svt)} е приближна, па и пресметките на оваа страница се приближни. ${seeNotes}`],
    [`Колку пари може да се земат кај ${i.name}?`, termUnpublished
      ? `Според условите што ги прикажуваме, кај ${i.name} може да се земе потрошувачки кредит ${amountText(i)}, а рокот не е објавен: прикажаниот рок (${monthsText(i)}) е приближен.`
      : `Според условите што ги прикажуваме, кај ${i.name} може да се земе потрошувачки кредит ${amountText(i)}, со рок ${monthsText(i)}.`],
    [`Како се аплицира за кредит кај ${i.name}?`, takesRequests(i)
      ? `На два начина. Преку калкулаторот на KikoCredit: избери ја понудата на ${i.name}, внеси име и презиме и телефон и потврди ја согласноста. Барањето го испраќаме на службената е-пошта на ${i.name}, а името и телефонот не ги чуваме. Или директно: копчето „Оди на страницата на ${i.name}“ води на официјалната страница на институцијата. За кредитот одлучува ${i.name}.`
      : `Барањето се поднесува директно кај ${i.name}. Копчето „Оди на страницата на ${i.name}“ води на официјалната страница на институцијата. ${REQ_ON ? `За ${i.name} KikoCredit не проследува барања.` : 'KikoCredit не прима барања и не бара лични податоци.'}`],
    [`Дали KikoCredit е поврзан со ${i.name}?`, i.lenderEntered
      ? `Не. KikoCredit е независна споредба на кредити и не е давател на кредит. Условите на оваа страница ги внесе ${i.name} преку бесплатниот пристап за даватели, а KikoCredit ги објави по проверка. ${i.name} не плаќа за прикажувањето ни за местото во листата; за точните услови важи понудата на самата институција.`
      : `Не. KikoCredit е независна споредба на кредити и не е давател на кредит. Условите на оваа страница се преземени од официјалната страница на ${i.name}; за точните услови важи понудата на самата институција.`],
  ];
  const faqHtml = faq ? `<section class="card">
<h2 style="margin:0">Чести прашања за ${esc(i.name)}</h2>
<div class="faq">
${faq.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('\n')}
</div>
</section>` : '';
  const noticeHtml = paused ? `<div class="example" role="note">
<p style="margin:0"><strong>Состојба на ${fmtDate(i.notice.date)}.</strong> ${esc(i.notice.text)}</p>
<a href="${esc(i.notice.guide)}"><strong>Што значи ова за клиентите →</strong></a>
</div>` : '';
  const applyHtml = paused
    ? `<p class="btn-out" style="color:${B.muted};border-color:${B.border};border-style:dashed;margin:0">Апликациите се привремено исклучени</p>`
    : `<a class="btn-out" href="${esc(i.applyUrl)}" data-ga-inst="${esc(i.name)}" data-ga-type="${i.type}" data-ga-id="${i.id}" target="_blank" rel="noopener noreferrer nofollow">Оди на страницата на ${esc(i.name)} ↗</a>${takesRequests(i) ? `
<p class="small">Барање до ${esc(i.name)} можеш да испратиш и преку <a href="/">калкулаторот</a>: со име и телефон, кои ги проследуваме само до ${esc(i.name)} и не ги чуваме. <a href="${PRIVACY_PATH}">Политика за приватност</a>.</p>` : ''}`;

  const exampleHtml = ex ? `<div class="example">
<h2 style="margin:0">Пример пресметка</h2>
<p>За <strong>${formatMKD(ex.amount)}</strong> со месечна рата од <strong>${formatMKD(ex.payment)}</strong>:</p>
<div class="facts">
<div class="fact"><span class="k">Бр. рати</span><span class="v">${ex.months}</span></div>
<div class="fact"><span class="k">Вк. камата</span><span class="v">${formatMKD(ex.totalInterest)}</span></div>
</div>
<div class="total"><span>Вкупно за враќање:</span><span>${formatMKD(ex.totalPayment)}</span></div>
<p class="small">Приближно: пресметано со СВТ од ${svtText(i)} како годишна стапка, исто како калкулаторот на почетната страница. Конечните услови ги дава ${esc(i.name)}.</p>
</div>` : '';

  const main = `<article class="card">
<div class="ident"><span class="emoji" aria-hidden="true">${i.logo}</span><div><span class="name">${esc(i.name)}</span><span class="badge">${esc(typeLabel(i.type))}</span></div></div>
<h1>${esc(i.name)} — услови за потрошувачки кредит</h1>
${noticeHtml}
<p class="lead">${paused ? `Објавени услови на ${esc(i.name)} за потрошувачки кредит: ${amountText(i)}, со рок ${monthsText(i)}.` : `Кај ${esc(i.name)} можеш да земеш потрошувачки кредит ${amountText(i)}, со рок ${monthsText(i)}.`}</p>
<div class="facts">
<div class="fact"><span class="k">Износ</span><span class="v">${i.minAmount != null ? formatNumber(i.minAmount) + ' – ' : 'до '}${formatMKD(i.maxAmount)}</span></div>
<div class="fact"><span class="k">Рок</span><span class="v">${i.minMonths}–${i.maxMonths} мес.</span></div>
<div class="fact"><span class="k">Камата (СВТ)</span><span class="v">${svtText(i)}</span></div>
<div class="fact"><span class="k">${i.lenderEntered ? 'Внесено' : 'Проверено'}</span><span class="v">${fmtDate(i.verifiedAt)}</span></div>
</div>
<h2>Што треба да знаеш</h2>
<p>${esc(i.notes)}</p>
${exampleHtml}
${ctaCalc}
${applyHtml}
<p class="small">Официјален сајт: <a href="https://${esc(i.website)}/" target="_blank" rel="noopener nofollow">${esc(i.website)}</a> · ${i.lenderEntered
    ? `Условите ги внесе ${esc(i.name)}`
    : `Извор на условите: <a href="${esc(i.source)}" target="_blank" rel="noopener nofollow">${esc(host(i.source))}</a>`}</p>
${i.svtVerified ? '' : svtNote}
</article>
${faqHtml}
<section class="section">
<h2 class="section-title">Спореди со други: ${esc(g.short.toLowerCase())}</h2>
<div class="chips">${others.map((o) => `<a class="chip" href="${lenderPath(o)}">${esc(o.name)}</a>`).join('')}</div>
<a class="white-link" href="/krediti/${g.slug}/">Табела: ${esc(g.short.toLowerCase())} по СВТ →</a>
</section>
${guidesNav()}`;

  const loan = {
    '@type': 'LoanOrCredit',
    name: `Потрошувачки кредит — ${i.name}`,
    url: SITE + path,
    provider: { '@type': isBankish(i) ? 'BankOrCreditUnion' : 'FinancialService', name: i.name, url: `https://${i.website}/` },
    areaServed: { '@type': 'Country', name: 'Северна Македонија' },
    amount: {
      '@type': 'MonetaryAmount', currency: 'MKD', maxValue: i.maxAmount,
      ...(i.minAmount != null ? { minValue: i.minAmount } : {}),
    },
    loanTerm: { '@type': 'QuantitativeValue', minValue: i.minMonths, maxValue: i.maxMonths, unitCode: 'MON' },
    // СВТ се означува само ако е објавена од институцијата (приближните вредности не)
    ...(i.svtVerified ? { annualPercentageRate: i.svt } : {}),
  };

  return layout({
    // Насловот на давател секогаш го носи „| KikoCredit“: без него страницата би личела на официјалната
    // страница на давателот, а пробата со наслови (TITLE_TEST_SLUGS) би ги изгубила страниците за споредба.
    path, title, description, ogType: 'article', keepTitle: true,
    crumbs: [CRUMB_HOME, CRUMB_ALL, groupCrumb(g), { name: i.name, path }],
    main, jsonLd: faq ? [loan, faqLdOf(faq)] : [loan],
  });
}

// ── страница за група ─────────────────────────────────────────────────────
function groupPage(g) {
  const path = `/krediti/${g.slug}/`;
  const other = g === GROUPS.bank ? GROUPS.finance : GROUPS.bank;
  const n = g.items.length;
  const lead = g === GROUPS.bank
    ? `Споредба на ${n} банки и штедилници во Северна Македонија: највисок износ, најдолг рок и стапка на вкупни трошоци (СВТ), подредени од најниска СВТ. Кај некои банки условите зависат од тоа дали примаш плата или пензија во банката.`
    : `Споредба на ${n} финансиски друштва во Северна Македонија: највисок износ, најдолг рок и стапка на вкупни трошоци (СВТ), подредени од најниска СВТ. Кредитите од друштва се најчесто за помали износи, а СВТ е значително повисока отколку кај банките — затоа спореди ја вкупната цена пред да аплицираш.`;
  const hasUnverified = g.items.some((i) => !i.svtVerified);
  const main = `<section class="card">
<h1>${esc(g.h1)}</h1>
<p class="lead">${lead}</p>
${lenderTable(g.items)}
${hasUnverified ? svtNote : ''}
<p class="small">Последна проверка на условите: ${fmtDate(DATA_UPDATED)}.</p>
${ctaCalc}
</section>
<a class="white-link" href="/krediti/${other.slug}/">${other.icon} ${esc(other.short)} →</a>
${guidesNav()}`;
  return layout({
    path, title: g.title,
    description: `${g.h1} во Македонија: ${n} даватели, износи, рокови и СВТ на едно место. Бесплатна споредба${REQ_ON ? '' : ', без лични податоци'}.`,
    crumbs: [CRUMB_HOME, CRUMB_ALL, groupCrumb(g)],
    main, jsonLd: [itemListLd(g.items)],
  });
}

// ── сите даватели + чести прашања ─────────────────────────────────────────
const FAQ = [
  ['Што е СВТ?', 'Стапка на вкупни трошоци: годишна стапка што ги вклучува и каматата и другите трошоци на кредитот (надоместоци, провизии). Затоа е подобра за споредба од номиналната каматна стапка.'],
  ['Дали KikoCredit наплаќа нешто?', 'Не. KikoCredit не е давател на кредит и не наплаќа ништо од корисниците.'],
  ['Дали треба да внесам лични податоци?', REQ_ON
    ? 'За споредбата не: внесуваш само износ и месечна рата. Ако кај некој давател избереш да го испратиш барањето преку KikoCredit, внесуваш име и презиме и телефон. Ги проследуваме само до тој давател и не ги чуваме. Кај другите даватели „Аплицирај“ те носи на нивната страница.'
    : 'Не. Внесуваш само износ и месечна рата. Со „Аплицирај“ одиш директно на страницата на институцијата и таму поднесуваш барање.'],
  ['Зошто некои стапки имаат ѕвездичка (*)?', 'Институцијата не ја објавила СВТ на својот сајт, па пресметката е приближна. Таквите понуди не добиваат ознака „Најповолно“.'],
  ['Колку се точни податоците?', OWN
    ? 'Условите се преземени од официјалните страници на институциите или ги внеле самите институции; на страницата на секој давател пишува од каде се и од кој датум. За точните услови важи понудата на самата институција.'
    : 'Условите се преземени од официјалните страници на институциите, а датумот на последната проверка стои кај секој давател. За точните услови важи понудата на самата институција.'],
];

function hubPage() {
  const path = '/krediti/';
  const nb = GROUPS.bank.items.length, nf = GROUPS.finance.items.length;
  const main = `<section class="card">
<h1>Сите даватели на потрошувачки кредити во Македонија</h1>
<p class="lead">KikoCredit споредува ${nb + nf} даватели: ${nb} банки и штедилници и ${nf} финансиски друштва. Условите се од официјалните страници на институциите (последна проверка: ${fmtDate(DATA_UPDATED)})${OWN ? '; кај дел од давателите условите ги внел самиот давател, што пишува на неговата страница' : ''}.</p>
<h2>${GROUPS.bank.icon} ${GROUPS.bank.short}</h2>
${lenderTable(GROUPS.bank.items)}
<h2>${GROUPS.finance.icon} ${GROUPS.finance.short}</h2>
${lenderTable(GROUPS.finance.items)}
${svtNote}
${ctaCalc}
</section>
<section class="card">
<h2 style="margin:0">Чести прашања</h2>
<div class="faq">
${FAQ.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('\n')}
</div>
<a href="/vodici/shto-e-svt/">Повеќе: што е СВТ и како да ја користиш →</a>
</section>
${guidesNav()}`;
  const faqLd = faqLdOf(FAQ);
  return layout({
    path, title: 'Сите даватели на кредити во Македонија | KikoCredit',
    description: `Банки, штедилници и финансиски друштва во Македонија на едно место: ${nb + nf} даватели, износи, рокови и СВТ. Бесплатна споредба на потрошувачки кредити.`,
    crumbs: [CRUMB_HOME, CRUMB_ALL],
    main, jsonLd: [itemListLd(activeInstitutions), faqLd],
  });
}

// ── „За KikoCredit“ ───────────────────────────────────────────────────────
// Кој стои зад сајтот, од каде се податоците и како се подредуваат понудите. За финансиски теми
// пребарувачите и AI-асистентите бараат ова да е јасно напишано на едно место.
// ⚠️ Тврдењата мора да се точни, исто како знаците на доверба (TRUST / TRUSTBAR): ако се смени
// моделот (на пр. провизија од давателите), начинот на проверка или сопственикот → прво смени ги овде.
// Податоците за сопственикот ги потврди Pece на 20.12.2026: Битола, физичко лице, сајтот нема приходи.
const ABOUT_UPDATED = laterOf(REQ_ON ? '2027-01-01' : '2026-12-20', OWN_SINCE);
// Реченица за условите што ги внеле самите даватели — само кога ги има (OWN).
const OWN_ABOUT = OWN ? ' Дел од давателите сами ги внесуваат своите услови, преку бесплатен пристап што им го даваме. Секоја таква промена ја проверуваме пред објава, а на страницата на давателот пишува дека условите ги внел тој.' : '';
const ABOUT_FAQ = [
  ['Дали KikoCredit е банка или финансиско друштво?', REQ_ON
    ? 'Не. KikoCredit е независна споредба на потрошувачки кредити. Не дава кредити и не одлучува за нив. Кај дел од давателите барањето може да се испрати преку KikoCredit, кој го проследува до давателот; кредитот се склучува директно со институцијата.'
    : 'Не. KikoCredit е независна споредба на потрошувачки кредити. Не дава кредити, не посредува и не прима барања; кредитот се склучува директно со институцијата.'],
  ['Дали KikoCredit е бесплатен?', 'Да. KikoCredit не наплаќа ништо од корисниците, а давателите не плаќаат за местото во листата.'],
  ['Дали KikoCredit бара лични податоци?', REQ_ON
    ? 'За споредбата не: се внесуваат само износ и месечна рата. Ако испратиш барање до давател преку сајтот, внесуваш име и презиме и телефон. Ги проследуваме само до давателот што си го избрал и не ги чуваме. Не бараме матичен број ни документи.'
    : 'Не. Се внесуваат само износ и месечна рата. Не бараме име, телефон ни матичен број.'],
  ['Од каде се податоците за кредитите?', `Од официјалните страници на банките, штедилниците и финансиските друштва. Се проверуваат редовно, по правило секој понеделник; кај секој давател стои датумот кога неговите услови последен пат се потврдени.${OWN_ABOUT}`],
  ['Кој стои зад KikoCredit?', `Сајтот го води ${CONTACT.name} од ${CONTACT.city}, како физичко лице. Контакт: ${CONTACT.email}.`],
];

function aboutPage() {
  const path = '/za-nas/';
  const nb = GROUPS.bank.items.length, nf = GROUPS.finance.items.length;
  const nPaused = activeInstitutions.filter((i) => i.paused).length;
  const main = `<article class="card prose">
<h1>За KikoCredit: кои сме и како ги споредуваме кредитите</h1>
<p class="lead">KikoCredit е бесплатен сајт за споредба на потрошувачки кредити во Северна Македонија. Внесуваш износ и месечна рата што можеш да ја плаќаш, а сајтот ти покажува колку рати, колкава стапка на вкупни трошоци (СВТ), колку камата и колку вкупно ќе вратиш кај секоја банка, штедилница и финансиско друштво што го покрива тој износ.</p>
<h2>Што не сме</h2>
<p>${REQ_ON
    ? 'Не сме банка ни финансиско друштво. Не даваме кредити и не одлучуваме за нив. Кај дел од давателите барањето можеш да го испратиш преку нас: го проследуваме до давателот што си го избрал, бесплатно. Кај другите те водиме на нивната страница. Кредитот го склучуваш директно со институцијата.'
    : 'Не сме банка ни финансиско друштво. Не даваме кредити, не посредуваме и не примаме барања. Кредитот го склучуваш директно со институцијата, на нејзината страница.'}</p>
<h2>Како ги подредуваме понудите</h2>
<p>По најнизок вкупен трошок за твојот износ и рата. Давателите не плаќаат за местото во листата. Ознаката „Најповолно“ ја добива само понуда со ${OWN ? 'СВТ што е објавена и проверена или ја внел самиот давател' : 'објавена и проверена СВТ'}.</p>
<h2>Од каде се податоците</h2>
<p>Од официјалните страници на институциите: услови, тарифници и репрезентативни примери. Ги проверуваме редовно, по правило секој понеделник; податоците на сајтот последен пат се ажурирани на ${fmtDate(DATA_UPDATED)}. На страницата на секој давател стојат изворот и датумот кога неговите услови последен пат се потврдени. Кога институцијата не објавила СВТ, вредноста е означена со ѕвездичка и пресметката е приближна. Давател што не објавува услови не го прикажуваме.${OWN_ABOUT}</p>
<p>Во моментов на сајтот се <a href="/krediti/">${nb + nf} даватели</a>: ${nb} банки и штедилници и ${nf} финансиски друштва${nPaused ? (nPaused === 1 ? '; еден од нив е привремено паузиран во калкулаторот' : `; ${nPaused} од нив се привремено паузирани во калкулаторот`) : ''}.</p>
<h2>Лични податоци</h2>
<p>${REQ_ON
    ? 'За споредбата не бараме лични податоци. Ако испратиш барање до давател преку сајтот, внесуваш име и презиме и телефон. Ги праќаме само на службената е-пошта на давателот што си го избрал и не ги запишуваме кај нас: останува само запис без име и телефон (број на барањето, давател, износ, рок и време). Не бараме матичен број ни документи.'
    : 'Не бараме име, телефон ни матичен број.'} Броиме ${REQ_ON ? 'и' : 'само'} анонимни кликови на копчињата што водат кон давателите: кој давател, внесените износ и рата со пресметката што ја гледаш, видот на уредот (телефон или компјутер) и времето на кликот. Во нашата база не запишуваме име, телефон ни IP-адреса. Посетите ги мериме со Google Analytics. Сè е опишано во <a href="${PRIVACY_PATH}">Политиката за приватност</a>.</p>
<h2>Кој стои зад сајтот</h2>
<p>Сајтот го води ${esc(CONTACT.name)} од ${esc(CONTACT.city)}, како физичко лице. По образование е економист, со работно искуство во банкарство и кредитирање. KikoCredit го направи за секој да може, пред да аплицира, на едно место и бесплатно да види колку вкупно чини кредитот кај различни даватели.</p>
<h2>Како се финансира</h2>
<p>Сајтот во моментов нема приходи, ни од давателите ни од корисниците.${REQ_ON ? ' Проследувањето на барањата е бесплатно и за корисниците и за давателите.' : ''} Ако тоа се смени, ќе го напишеме овде.</p>
<h2>Водичите</h2>
<p>Во <a href="/vodici/">водичите</a> секое законско тврдење има наведен член и извор. Примерите се илустративни.</p>
<h2>Најде грешка или имаш прашање?</h2>
<p>Пиши на <a href="mailto:${CONTACT.email}">${CONTACT.email}</a>. Нè има и на <a href="${SOCIAL.facebook}" target="_blank" rel="noopener noreferrer">Facebook</a> и на <a href="${SOCIAL.instagram}" target="_blank" rel="noopener noreferrer">Instagram</a>.</p>
${ctaCalc}
<p class="small">Ажурирано: ${fmtDate(ABOUT_UPDATED)}.</p>
</article>
<section class="card">
<h2 style="margin:0">Чести прашања</h2>
<div class="faq">
${ABOUT_FAQ.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('\n')}
</div>
</section>
<a class="white-link" href="/krediti/">Сите даватели и услови →</a>
${guidesNav()}`;
  const aboutLd = {
    '@type': 'AboutPage',
    name: 'За KikoCredit',
    url: SITE + path,
    inLanguage: 'mk',
    dateModified: ABOUT_UPDATED,
    mainEntity: {
      ...orgRef,
      logo: ORG_LOGO,
      email: CONTACT.email,
      description: 'Независна и бесплатна споредба на потрошувачки кредити од банки, штедилници и финансиски друштва во Северна Македонија.',
      founder: { '@type': 'Person', name: CONTACT.name },
      areaServed: { '@type': 'Country', name: 'Северна Македонија' },
      sameAs: [SOCIAL.facebook, SOCIAL.instagram],
    },
  };
  return layout({
    path, title: 'За KikoCredit: кои сме и како ги споредуваме кредитите',
    description: 'KikoCredit е независна и бесплатна споредба на кредити во Македонија. Кој стои зад сајтот, од каде се податоците и како ги подредуваме понудите.',
    crumbs: [CRUMB_HOME, { name: 'За KikoCredit', path }],
    main, jsonLd: [aboutLd, faqLdOf(ABOUT_FAQ)],
  });
}

// ── Политика за приватност ────────────────────────────────────────────────
// ⚠️ Секоја реченица мора да е точна (исто како знаците на доверба и „За KikoCredit“). Ако се смени
// што собираме, кому оди, каде се обработува или сервисот за е-пошта: прво смени ги src/requests.js
// (MAIL_SERVICE, FUNCTION_REGION, consentText, CONSENT_VERSION) и текстот тука, па PRIVACY_UPDATED.
// Делот за барањата се прикажува само кога барањата се вклучени (REQ_ON).
function privacyPage() {
  const path = PRIVACY_PATH;
  const lenders = activeInstitutions.filter(takesRequests).sort(byName);
  const mail = `<a href="mailto:${CONTACT.email}">${CONTACT.email}</a>`;
  const requests = REQ_ON ? `<h2>Кога испраќаш барање до давател</h2>
<p>Кај дел од давателите „Аплицирај“ отвора краток формулар. Ако го пополниш и го испратиш:</p>
<ul>
<li><strong>Што внесуваш:</strong> име и презиме и телефон. Со нив одат износот, месечната рата и рокот од твојата пресметка, бројот на барањето и времето на испраќање. Не бараме матичен број, лична карта ни други документи.</li>
<li><strong>Зошто:</strong> за да го проследиме твоето барање до давателот што си го избрал, за тој да те контактира за кредитот.</li>
<li><strong>По која основа:</strong> твоја согласност. Ја даваш така што пред испраќање сам го означуваш полето за согласност, во кое стои името на давателот. Без согласност барањето не се испраќа.</li>
<li><strong>Кому одат:</strong> само на давателот што си го избрал, на неговата службена е-пошта${activeInstitutions.some((i) => i.leadEmailByLender) ? ' (адресата е од неговата официјална страница или ја определил самиот давател)' : ''}. Не ги даваме на други даватели ни на трети лица и не ги користиме за реклами.</li>
<li><strong>Колку ги чуваме:</strong> името и телефонот не ги запишуваме кај нас. По испраќањето кај нас останува само запис без име и телефон: број на барањето, време, давател, износ, рата, рок, вид на уред и верзијата на текстот на согласноста. Од тој запис не можеме да дознаеме чие е барањето.</li>
</ul>
<p>Откако давателот ќе го прими барањето, тој ги обработува твоите податоци според своите правила и за тоа одговара тој. Ако сакаш увид, исправка или бришење на податоците што се кај него, обрати се до давателот; неговите контакти се на неговата страница.</p>
<p>Текстот на согласноста гласи: „${esc(consentText('[име на давателот]'))}“ Верзија од ${fmtDate(CONSENT_VERSION)}.</p>
${lenders.length ? `<p>Даватели до кои во моментов може да се испрати барање преку KikoCredit: ${lenders.map((i) => `<a href="${lenderPath(i)}">${esc(i.name)}</a>`).join(', ')}.</p>` : ''}
<h2>Кој технички учествува во испраќањето</h2>
<ul>
<li><strong>Vercel Inc. (САД):</strong> хостинг на сајтот. Функцијата што го прима и го проследува барањето работи во ${esc(FUNCTION_REGION)}.</li>
<li><strong>${esc(MAIL_SERVICE.name)} (регион: ${esc(MAIL_SERVICE.region)}):</strong> сервис преку кој ја испраќаме е-пораката до давателот. Не ја чува содржината на пораката. Технички запис за испраќањето (адресата на давателот, насловот без твоето име и телефон, и времето) чува најмногу ${MAIL_SERVICE.logDays === 1 ? 'еден ден' : `${MAIL_SERVICE.logDays} дена`}.</li>
<li><strong>База на податоци (Neon, поврзана преку Vercel):</strong> ги чува анонимните кликови и записите за барањата без име и телефон.</li>
</ul>
<p>Тоа значи дека податоците од барањето се обработуваат на сервери надвор од Северна Македонија.</p>` : '';
  const main = `<article class="card prose">
<h1>Политика за приватност</h1>
<p class="lead">Накратко: за споредбата на кредити не внесуваш лични податоци.${REQ_ON ? ' Име и телефон внесуваш само ако самиот испратиш барање до давател преку сајтот. Нив ги праќаме само на давателот што си го избрал и не ги чуваме.' : ''}</p>
<h2>Кој одговара за податоците</h2>
<p>Сајтот kikocredit.com го води ${esc(CONTACT.name)} од ${esc(CONTACT.city)}, како физичко лице. Тој одлучува зошто и како се обработуваат податоците опишани овде. За сè во врска со твоите податоци пиши на ${mail}.</p>
<h2>Кога споредуваш кредити</h2>
<p>Внесуваш само износ и месечна рата. Кога ќе кликнеш „Аплицирај“ или линк кон давател, броиме анонимен клик: кој давател, износот, ратата и пресметката што ја гледаш, видот на уредот (телефон или компјутер) и времето. Во нашата база не запишуваме име, телефон ни IP-адреса.</p>
${requests}
<h2>Мерење на посетите</h2>
<p>Посетите ги мериме со Google Analytics. Тој поставува колачиња во твојот прелистувач и бележи податоци како отворените страници, видот на уредот и приближната локација. Колачињата можеш да ги блокираш во поставките на прелистувачот.${REQ_ON ? ' Името и телефонот од формуларот не одат во Google Analytics.' : ''}</p>
<h2>Твоите права</h2>
<p>Имаш право да побараш увид во своите лични податоци, нивна исправка или бришење, ограничување на обработката и пренос на податоците, како и да приговориш на обработката.${REQ_ON ? ' Согласноста можеш да ја повлечеш во секое време; тоа не влијае на она што е направено пред повлекувањето. Бидејќи името и телефонот не ги чуваме, по испраќањето на барањето кај нас нема што да се исправи или избрише. За податоците што ги има давателот обрати се до него; ако ни пишеш, ќе ти помогнеме да стигнеш до вистинскиот контакт.' : ''}</p>
<p>Ако сметаш дека твоите податоци се обработуваат спротивно на законот, можеш да поднесеш барање до Агенцијата за заштита на личните податоци (<a href="https://azlp.mk/" target="_blank" rel="noopener noreferrer">azlp.mk</a>).</p>
${REQ_ON ? `<h2>Дали мораш да ги дадеш податоците</h2>
<p>Не. Споредбата работи без нив, а кај секој давател можеш да аплицираш и директно на неговата страница. KikoCredit не носи одлуки за кредити и не прави автоматско оценување; дали ќе добиеш кредит одлучува давателот.</p>
<h2>За кого е услугата</h2>
<p>Барање можат да испратат само полнолетни лица. Испраќај само свои податоци.</p>` : ''}
<h2>Што е, а што не е KikoCredit</h2>
<p>KikoCredit е бесплатна споредба на кредити. Не е давател на кредит, не наплаќа ништо ни од корисниците ни од давателите и не гарантира дека барањето ќе биде одобрено. Условите на сајтот се преземени од официјалните страници на давателите${OWN ? ' или ги внеле самите даватели,' : ''} и се информативни; за точните услови важи понудата на самиот давател.</p>
<h2>Ако сте давател со пристап</h2>
<p>Банките, штедилниците и финансиските друштва можат да добијат <a href="${PARTNER_PATH}">пристап за даватели</a>, преку кој сами ги внесуваат своите услови. За тој пристап чуваме: корисничко име, отпечаток на лозинката (самата лозинка не ја знаеме), кога е прифатена која верзија на правилата за даватели, времето на последната најава, внесените услови со датумите и е-поштата на која давателот сака да ги прима барањата. Таа адреса не ја објавуваме. Сметката ја бришеме на барање, на ${mail}.</p>
<h2>Измени</h2>
<p>Кога ќе се смени нешто во начинот на кој ги обработуваме податоците, ќе ја смениме оваа страница и датумот под неа.</p>
<p class="small">Последна измена: ${fmtDate(laterOf(PRIVACY_UPDATED, OWN_SINCE))}.</p>
</article>
<a class="white-link" href="/za-nas/">За KikoCredit: кои сме и како споредуваме →</a>`;
  const pageLd = {
    '@type': 'WebPage', name: 'Политика за приватност', url: SITE + path, inLanguage: 'mk',
    dateModified: laterOf(PRIVACY_UPDATED, OWN_SINCE), publisher: orgRef,
  };
  return layout({
    path, title: 'Политика за приватност | KikoCredit',
    description: 'Кои податоци ги обработува KikoCredit, зошто, кому ги праќа и колку ги чува. За споредбата на кредити не требаат лични податоци.',
    crumbs: [CRUMB_HOME, { name: 'Политика за приватност', path }],
    main, jsonLd: [pageLd],
  });
}

// ── sitemap.xml и llms.txt ────────────────────────────────────────────────
function sitemap() {
  const urls = [
    ['/', DATA_UPDATED], ['/za-nas/', ABOUT_UPDATED > DATA_UPDATED ? ABOUT_UPDATED : DATA_UPDATED], [PRIVACY_PATH, laterOf(PRIVACY_UPDATED, OWN_SINCE)], ['/krediti/', DATA_UPDATED],
    [`/krediti/${GROUPS.bank.slug}/`, DATA_UPDATED], [`/krediti/${GROUPS.finance.slug}/`, DATA_UPDATED],
    ...[...activeInstitutions].sort(byName).map((i) => [lenderPath(i), i.verifiedAt]),
    ['/vodici/', guidesLatest],
    ...GUIDES.map((g) => [guidePath(g), guideDate(g)]),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([p, d]) => `  <url><loc>${SITE}${p}</loc><lastmod>${d}</lastmod></url>`).join('\n')}
</urlset>
`;
}

function llms() {
  const line = (i) => `- [${i.name}](${SITE}${lenderPath(i)}): ${amountText(i)}, рок ${monthsText(i)}, СВТ ${formatPct(i.svt)}${i.lenderEntered ? ' (условите ги внесе давателот)' : i.svtVerified ? '' : ' (приближно, не е објавена)'}`;
  return `# KikoCredit

> Бесплатен портал за споредба на потрошувачки кредити во Северна Македонија.
> Внесуваш износ и месечна рата и гледаш број на рати, стапка на вкупни трошоци (СВТ),
> вкупна камата и вкупен износ за враќање кај банки, штедилници и финансиски друштва.

## Како работи
- Понудите се подредени по најнизок вкупен трошок
${REQ_ON
    ? `- Кај дел од давателите „Аплицирај“ го испраќа барањето (име, телефон, износ и рок) на е-поштата на давателот, со согласност на корисникот; кај другите води на страницата на институцијата
- KikoCredit не е давател на кредит и не наплаќа ништо ни од корисниците ни од давателите; името и телефонот од барањата не ги чува`
    : `- Копчето „Аплицирај“ води директно на страницата на институцијата
- KikoCredit не е давател на кредит, не наплаќа ништо од корисниците и не бара лични податоци`}
- Условите се од официјалните страници на институциите; последна проверка: ${fmtDate(DATA_UPDATED)}${OWN ? '\n- Кај дел од давателите условите ги внел самиот давател, преку бесплатен пристап; објавени се по проверка и тоа е означено кај давателот' : ''}

## Каде
Северна Македонија. Износите се во денари (MKD).

## Кој стои зад сајтот
- Сајтот го води ${CONTACT.name} од ${CONTACT.city}, како физичко лице
- Сајтот во моментов нема приходи, ни од давателите ни од корисниците
- Повеќе: [За KikoCredit](${SITE}/za-nas/)

## Контакт
${CONTACT.name} — ${CONTACT.email}
Facebook: ${SOCIAL.facebook} · Instagram: ${SOCIAL.instagram}

## In English
KikoCredit (kikocredit.com) is a free, independent comparison site for consumer loans in North Macedonia. The site lists the published terms of ${activeInstitutions.length} banks, savings houses and non-bank lenders. You enter a loan amount and the monthly installment you can afford, and it shows the number of installments, the annual percentage rate (СВТ), total interest and total repayment for each lender that covers the amount, sorted by lowest total cost. ${REQ_ON
    ? 'KikoCredit is not a lender, does not decide on loans and charges nothing. For some lenders a user can send a contact request (name, phone, amount and term) through the site with explicit consent; it is forwarded to that lender by e-mail and the name and phone are not stored. For the other lenders "Apply" links to the lender\'s own page.'
    : 'KikoCredit is not a lender or a broker, charges nothing and asks for no personal data.'} Terms come from the institutions' official pages and are checked regularly, as a rule every Monday (data last updated: ${DATA_UPDATED}).${OWN ? ' For some lenders the terms were entered by the lender itself through a free lender login and published after review; this is marked on the lender\'s page.' : ''} Amounts are in Macedonian denars (MKD).

## Клучни страници
- [Калкулатор и споредба](${SITE}/)
- [За KikoCredit: кои сме и како ги споредуваме кредитите](${SITE}/za-nas/)
- [Политика за приватност](${SITE}${PRIVACY_PATH})
- [Сите даватели](${SITE}/krediti/)
- [Банки и штедилници](${SITE}/krediti/${GROUPS.bank.slug}/)
- [Финансиски друштва](${SITE}/krediti/${GROUPS.finance.slug}/)

## Банки и штедилници
${[...GROUPS.bank.items].sort(bySvt).map(line).join('\n')}

## Финансиски друштва
${[...GROUPS.finance.items].sort(bySvt).map(line).join('\n')}

## Водичи
${GUIDES.map((g) => `- [${g.h1}](${SITE}${guidePath(g)}): ${g.teaser}`).join('\n')}
`;
}

// ── извршување ────────────────────────────────────────────────────────────
// 1) Почетна страница: React → HTML
const { render } = await import(pathToFileURL(join(ROOT, 'dist-ssr', 'entry-server.js')).href);
const indexFile = join(DIST, 'index.html');
const indexHtml = readFileSync(indexFile, 'utf8');
const MARK = '<div id="root"></div>';
if (!indexHtml.includes(MARK)) throw new Error('dist/index.html: не најдов <div id="root"></div>');
const appHtml = render();
if (!appHtml.includes('Колку ти треба?')) throw new Error('Пред-генерирањето не го даде калкулаторот');
// Профилите на мрежите во schema.org (index.html → sameAs) мора да се исти како во src/contact.js
for (const url of Object.values(SOCIAL)) {
  if (!indexHtml.includes(`"${url}"`)) throw new Error(`index.html: во schema.org (sameAs) недостасува ${url} — усогласи со SOCIAL во src/contact.js`);
}
writeFileSync(indexFile, indexHtml.replace(MARK, `<div id="root">${appHtml}</div>`));

// 2) Страници
rmSync(join(DIST, 'krediti'), { recursive: true, force: true });
write('krediti/index.html', hubPage());
for (const g of Object.values(GROUPS)) write(`krediti/${g.slug}/index.html`, groupPage(g));
for (const i of activeInstitutions) write(`krediti/${i.slug}/index.html`, lenderPage(i));
rmSync(join(DIST, 'vodici'), { recursive: true, force: true });
write('vodici/index.html', guidesHubPage());
for (const g of GUIDES) write(`vodici/${g.slug}/index.html`, guidePage(g));
rmSync(join(DIST, 'za-nas'), { recursive: true, force: true });
write('za-nas/index.html', aboutPage());
rmSync(join(DIST, 'privatnost'), { recursive: true, force: true });
write('privatnost/index.html', privacyPage());

// 3) sitemap.xml, llms.txt
write('sitemap.xml', sitemap());
write('llms.txt', llms());
rmSync(join(ROOT, 'dist-ssr'), { recursive: true, force: true });

// 4) Заштита: неактивни даватели не смеат да се појават во генерираните фајлови
const inactive = financialInstitutions.filter((i) => !i.active);
const generated = [];
const walk = (dir) => readdirSync(dir).forEach((f) => {
  const p = join(dir, f);
  if (statSync(p).isDirectory()) { if (f !== 'assets') walk(p); } else if (/\.(html|xml|txt)$/.test(f)) generated.push(p);
});
walk(DIST);
for (const file of generated) {
  const txt = readFileSync(file, 'utf8');
  for (const i of inactive) {
    if (txt.includes(i.name) || txt.includes(`/krediti/${i.slug}/`)) {
      throw new Error(`Неактивен давател „${i.name}“ се појавува во ${file.replace(DIST, 'dist')}`);
    }
  }
}

// 5) Водичите на почетната мора да постојат
const { FEATURED_GUIDES } = await import(pathToFileURL(join(ROOT, 'src', 'featuredGuides.js')).href);
for (const f of FEATURED_GUIDES) {
  if (!GUIDES.some((g) => g.slug === f.slug)) throw new Error(`src/featuredGuides.js: водичот „${f.slug}“ не постои во scripts/guides.mjs`);
}

// 6) Потсетник: законската граница на СВТ во водичите зависи од казнената камата за полугодието
if (new Date().toISOString().slice(0, 10) > PENALTY_RATE.to) {
  console.warn(`⚠️  PENALTY_RATE во scripts/guides.mjs важеше до ${PENALTY_RATE.to} — ажурирај ја од објавата на НБРМ (1 јануари / 1 јули).`);
}

console.log(`prerender: почетна + ${activeInstitutions.length} даватели + 3 збирни страници + ${GUIDES.length} водичи + „За KikoCredit“ + политика за приватност, sitemap.xml, llms.txt (барања: ${REQUESTS_MODE}, ${activeInstitutions.filter(takesRequests).length} даватели; услови внесени од давател: ${lenderEnteredCount})`);
