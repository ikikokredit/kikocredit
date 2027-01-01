import React, { useEffect, useState } from 'react';
import { BRAND, mascotImg, wordmarkSvg } from './brand.js';
import { CONTACT } from './contact.js';
import { typeLabel } from './institutions.js';
import { formatNumber } from './loan.js';
import { PASSWORD_MIN, PROFILE_FIELDS, checkNewPassword, checkUsername, sameProfile, validateProfile } from './partner.js';
import { REQUESTS_MODE } from './requests.js';

// ============================================================================
//  Пристап за даватели — kikocredit.com/#partner
//  Давателот (банка, штедилница, финансиско друштво) се најавува со корисничко име и лозинка што
//  еднаш ги создал сопственикот во /#admin, избира своја лозинка и сам ги внесува условите што ги
//  нуди (камата, СВТ, износ, рок) и е-поштата на која ги прима барањата. Условите се објавуваат
//  откако ќе ги одобри сопственикот; барањата давателот може сам да ги запре и пушти, веднаш.
//  Сè оди преку /api/partner. Тука нема податоци за клиенти — само збирни бројки.
//  Правила и проверки: src/partner.js (исти во прелистувачот и на серверот).
// ============================================================================

const TOKEN_KEY = 'kiko_partner_token';
const TEST = REQUESTS_MODE === 'test';   // сè што не е продукција: сметките и промените се пробни

// Датуми и бројки се пишуваат рачно („01.01.2027“, „250.000“): не зависат од тоа дали прелистувачот го знае македонскиот формат.
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; };
const fmtDay = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${d}.${m}.${y}` : ''; };
const isRate = (key) => key === 'interestRate' || key === 'svt';
// Стапките се пишуваат со запирка (9,5); е-поштата и целите броеви остануваат како што се.
const toForm = (p) => Object.fromEntries(PROFILE_FIELDS.map(({ key }) => [key, p?.[key] == null ? '' : isRate(key) ? String(p[key]).replace('.', ',') : String(p[key])]));
const showValue = ({ key, unit }, v) => (key === 'leadEmail' ? (v || 'без барања') : v == null || v === '' ? '—' : `${isRate(key) ? String(v).replace('.', ',') : formatNumber(v)} ${unit}`);
// Дали едно поле е исто во два профила (sameProfile ги споредува сите полиња; другите тука се празни).
const sameField = (key, a, b) => sameProfile({ [key]: a?.[key] }, { [key]: b?.[key] });

const HINTS = {
  interestRate: 'Номинална годишна каматна стапка.',
  svt: 'Со СВТ ги подредуваме понудите. Мора да ги вклучува сите трошоци.',
  minAmount: 'Оставете празно ако немате најмал износ.',
  leadEmail: 'На оваа адреса стигнуваат барањата од клиенти: име, телефон, износ и рок. Адресата не се објавува. Оставете празно ако не сакате барања.',
};

export default function PartnerView({ onClose, endpoint }) {
  const [token, setToken] = useState('');
  const [me, setMe] = useState(null);
  const [screen, setScreen] = useState('loading');   // loading | login | home
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [login, setLogin] = useState({ username: '', password: '' });
  const [firstPw, setFirstPw] = useState('');        // лозинката од најавата, само во меморија, за првата промена
  const [form, setForm] = useState(toForm({}));
  const [pw, setPw] = useState({ current: '', next: '', repeat: '', accept: false });
  const [uname, setUname] = useState({ value: '', password: '' });
  const [open, setOpen] = useState('');               // кој дел од „Сметка“ е отворен: '' | 'password' | 'username'

  const call = async (action, body = {}, t = token) => {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
        body: JSON.stringify({ action, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, ok: res.ok && data.ok === true, data };
    } catch (e) {
      return { status: 0, ok: false, data: { error: 'Нема врска со серверот. Обидете се повторно.' } };
    }
  };

  const forget = () => { try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } setToken(''); setMe(null); setFirstPw(''); setScreen('login'); };

  const loadMe = async (t = token) => {
    const r = await call('me', {}, t);
    if (!r.ok) { if (r.status === 401) forget(); else setError(r.data.error || 'Грешка на серверот.'); return null; }
    setMe(r.data);
    setForm(toForm(r.data.pending ? r.data.pending.proposed : r.data.current));
    setScreen('home');
    return r.data;
  };

  useEffect(() => {
    let saved = '';
    try { saved = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* ignore */ }
    if (!saved) { setScreen('login'); return; }
    setToken(saved);
    loadMe(saved);
    /* eslint-disable-next-line */
  }, []);

  const run = async (fn) => { if (busy) return; setBusy(true); setError(''); setNotice(''); try { await fn(); } finally { setBusy(false); } };
  // Неуспешен повик на најавен давател: сесијата можеби повеќе не важи (истечена, или сметката е
  // заклучена по премногу погрешни лозинки) — тогаш назад на најава, со пораката од серверот.
  const failed = (r) => {
    if (r.status === 401 || r.status === 429) forget();
    setError(r.data.error || 'Не успеа. Обидете се повторно.');
  };

  const doLogin = (e) => { e.preventDefault(); run(async () => {
    const r = await call('login', { username: login.username, password: login.password }, '');
    if (!r.ok) { setError(r.data.error || 'Најавата не успеа.'); return; }
    try { sessionStorage.setItem(TOKEN_KEY, r.data.token); } catch (err) { /* ignore */ }
    setToken(r.data.token);
    setFirstPw(r.data.mustChange ? login.password : '');
    setLogin({ username: '', password: '' });
    await loadMe(r.data.token);
  }); };

  const doLogout = () => run(async () => { await call('logout'); forget(); });

  const doFirst = (e) => { e.preventDefault(); run(async () => {
    if (me.mustChange) {
      const weak = checkNewPassword(pw.next, me.username);
      if (weak) { setError(weak); return; }
      if (pw.next !== pw.repeat) { setError('Двете нови лозинки не се исти.'); return; }
    }
    if (!pw.accept) { setError('Потребно е да ги прифатите правилата за даватели.'); return; }
    const r = me.mustChange
      ? await call('change-password', { currentPassword: firstPw || pw.current, newPassword: pw.next, acceptRules: true })
      : await call('accept-rules', { acceptRules: true });
    if (!r.ok) { failed(r); return; }
    setPw({ current: '', next: '', repeat: '', accept: false });
    setFirstPw('');
    await loadMe();
  }); };

  const doSubmit = (e) => { e.preventDefault(); run(async () => {
    const check = validateProfile(form, { svtMax: me.svtMax });
    if (check.error) { setError(check.error); return; }
    const r = await call('submit', { values: form });
    if (!r.ok) { failed(r); return; }
    setNotice(r.data.withdrawn ? 'Промената е повлечена. Важат условите што беа објавени.' : 'Испратено. Ќе ги објавиме откако ќе ги провериме.');
    await loadMe();
  }); };

  const doWithdraw = () => run(async () => {
    const r = await call('submit', { values: me.current });
    if (!r.ok) { failed(r); return; }
    setNotice('Промената е повлечена.');
    await loadMe();
  });

  const doPause = (paused) => run(async () => {
    const r = await call('pause-requests', { paused });
    if (!r.ok) { failed(r); return; }
    setNotice(paused ? 'Барањата се запрени. До вас повеќе не стигнува ништо.' : 'Барањата се пуштени.');
    await loadMe();
  });

  const doPassword = (e) => { e.preventDefault(); run(async () => {
    const weak = checkNewPassword(pw.next, me.username);
    if (weak) { setError(weak); return; }
    if (pw.next !== pw.repeat) { setError('Двете нови лозинки не се исти.'); return; }
    const r = await call('change-password', { currentPassword: pw.current, newPassword: pw.next });
    if (!r.ok) { failed(r); return; }
    setPw({ current: '', next: '', repeat: '', accept: false }); setOpen('');
    setNotice('Лозинката е сменета.');
  }); };

  const doUsername = (e) => { e.preventDefault(); run(async () => {
    const bad = checkUsername(uname.value);
    if (bad) { setError(bad); return; }
    const r = await call('change-username', { currentPassword: uname.password, newUsername: uname.value });
    if (!r.ok) { failed(r); return; }
    setUname({ value: '', password: '' }); setOpen('');
    setNotice(`Корисничкото име е сменето во „${r.data.username}“.`);
    await loadMe();
  }); };

  const field = (f, extra = {}) => (
    <div key={f.key} style={{ ...s.field, ...(f.key === 'leadEmail' ? s.fieldWide : {}) }}>
      <label htmlFor={`pf-${f.key}`} style={s.label}>{f.label}{f.unit ? <span style={s.unit}> ({f.unit})</span> : null}</label>
      <input id={`pf-${f.key}`} style={s.input} value={form[f.key]} maxLength={f.key === 'leadEmail' ? 120 : 12}
        type={f.key === 'leadEmail' ? 'email' : 'text'} inputMode={f.key === 'leadEmail' ? 'email' : isRate(f.key) ? 'decimal' : 'numeric'}
        autoComplete="off" onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} {...extra} />
      {HINTS[f.key] && <span style={s.hint}>{HINTS[f.key]}</span>}
    </div>
  );

  const header = (
    <header style={s.header}>
      <a href="/" style={s.logoRow} aria-label="KikoCredit — почетна">
        <span style={s.logo} dangerouslySetInnerHTML={{ __html: mascotImg(40) }} />
        <span style={s.brand} dangerouslySetInnerHTML={{ __html: wordmarkSvg(20) }} />
        <span style={s.badge}>За даватели</span>
      </a>
      <button type="button" onClick={onClose} style={s.closeBtn} title="Назад кон сајтот" aria-label="Назад кон сајтот">✕</button>
    </header>
  );
  const testNote = TEST ? <p style={s.testNote}>ПРОБА: ова е преглед на сајтот. Сметките и промените тука не важат на kikocredit.com.</p> : null;
  const messages = (
    <>
      {error && <p style={s.error} role="alert">{error}</p>}
      {notice && <p style={s.notice} role="status">{notice}</p>}
    </>
  );
  const contact = <a href={`mailto:${CONTACT.email}`} style={s.link}>{CONTACT.email}</a>;

  if (screen === 'loading') return <div style={s.container}>{header}<div style={s.card}><p style={s.muted}>Се вчитува…</p>{messages}</div></div>;

  if (screen === 'login') {
    return (
      <div style={s.container}>
        {header}
        {testNote}
        <form onSubmit={doLogin} style={s.card}>
          <h1 style={s.h1}>Пристап за даватели</h1>
          <p style={s.text}>
            За банки, штедилници и финансиски друштва прикажани на KikoCredit. Сами ги внесувате условите што ги нудите и
            е-поштата на која ги примате барањата од клиенти. Бесплатно.
          </p>
          <div style={s.field}>
            <label htmlFor="pl-user" style={s.label}>Корисничко име</label>
            <input id="pl-user" style={s.input} value={login.username} autoComplete="username" autoCapitalize="none" spellCheck={false}
              onChange={(e) => setLogin({ ...login, username: e.target.value })} />
          </div>
          <div style={s.field}>
            <label htmlFor="pl-pass" style={s.label}>Лозинка</label>
            <input id="pl-pass" type="password" style={s.input} value={login.password} autoComplete="current-password"
              onChange={(e) => setLogin({ ...login, password: e.target.value })} />
          </div>
          {messages}
          <button type="submit" disabled={busy || !login.username || !login.password} style={{ ...s.primaryBtn, opacity: busy ? 0.7 : 1 }}>{busy ? 'Се проверува…' : 'Најава'}</button>
          <p style={s.small}>Немате пристап или ја заборавивте лозинката? Пишете на {contact}.</p>
        </form>
      </div>
    );
  }

  // ── прва најава (нова лозинка + правила) или нова верзија на правилата ──
  if (me.mustChange || !me.rulesAccepted) {
    return (
      <div style={s.container}>
        {header}
        {testNote}
        <form onSubmit={doFirst} style={s.card}>
          <h1 style={s.h1}>{me.lender.name}</h1>
          <p style={s.text}>{me.mustChange
            ? 'Добре дојдовте. Пред да продолжите, изберете своја лозинка. Еднократната лозинка потоа повеќе не важи.'
            : 'Правилата за даватели се сменети. Прочитајте ги и прифатете ги за да продолжите.'}</p>
          {me.mustChange && (
            <>
              {!firstPw && (
                <div style={s.field}>
                  <label htmlFor="pf-cur" style={s.label}>Еднократна лозинка</label>
                  <input id="pf-cur" type="password" style={s.input} value={pw.current} autoComplete="current-password" onChange={(e) => setPw({ ...pw, current: e.target.value })} />
                </div>
              )}
              <div style={s.field}>
                <label htmlFor="pf-new" style={s.label}>Нова лозинка <span style={s.unit}>(најмалку {PASSWORD_MIN} знаци)</span></label>
                <input id="pf-new" type="password" style={s.input} value={pw.next} autoComplete="new-password" onChange={(e) => setPw({ ...pw, next: e.target.value })} />
              </div>
              <div style={s.field}>
                <label htmlFor="pf-rep" style={s.label}>Новата лозинка уште еднаш</label>
                <input id="pf-rep" type="password" style={s.input} value={pw.repeat} autoComplete="new-password" onChange={(e) => setPw({ ...pw, repeat: e.target.value })} />
              </div>
            </>
          )}
          <h2 style={s.h2}>Правила за даватели</h2>
          <ol style={s.rules}>{me.rules.items.map((r) => <li key={r}>{r}</li>)}</ol>
          <label style={s.checkRow}>
            <input type="checkbox" checked={pw.accept} onChange={(e) => setPw({ ...pw, accept: e.target.checked })} style={s.checkBox} />
            <span>Ги прифаќам правилата за даватели во име на {me.lender.name}.</span>
          </label>
          {messages}
          <button type="submit" disabled={busy} style={{ ...s.primaryBtn, opacity: busy ? 0.7 : 1 }}>{busy ? 'Се зачувува…' : 'Продолжи'}</button>
          <button type="button" onClick={doLogout} style={s.linkBtn}>Одјава</button>
        </form>
      </div>
    );
  }

  // ── почетна на давателот ──
  const shown = me.pending ? me.pending.proposed : me.current;
  const checked = validateProfile(form, { svtMax: me.svtMax });
  const unchanged = !checked.error && sameProfile(checked.value, shown);
  const changed = me.pending ? PROFILE_FIELDS.filter((f) => !sameField(f.key, me.pending.proposed, me.current)) : [];
  const d = me.lastDecision;

  return (
    <div style={s.container}>
      {header}
      {testNote}

      <div style={s.card}>
        <div style={s.titleRow}>
          <div>
            <h1 style={{ ...s.h1, textAlign: 'left', margin: 0 }}>{me.lender.name}</h1>
            <span style={s.type}>{typeLabel(me.lender.type)}</span>
          </div>
          <button type="button" onClick={doLogout} style={s.secondaryBtn} disabled={busy}>Одјава</button>
        </div>
        <p style={{ ...s.small, marginTop: '12px' }}>
          Вашата страница на KikoCredit: <a href={`/krediti/${me.lender.slug}/`} target="_blank" rel="noopener" style={s.link}>kikocredit.com/krediti/{me.lender.slug}/</a>
        </p>
        {messages}
      </div>

      <form onSubmit={doSubmit} style={s.card}>
        <h2 style={s.h2}>Услови што ги нудите</h2>
        {me.pending ? (
          <div style={s.pending}>
            <strong>Чека одобрување</strong> (испратено на {fmtDate(me.pending.submittedAt)}). На сајтот сè уште важат претходните услови.
            {changed.length > 0 && (
              <ul style={s.diff}>{changed.map((f) => <li key={f.key}>{f.label}: {showValue(f, me.current[f.key])} → <b>{showValue(f, me.pending.proposed[f.key])}</b></li>)}</ul>
            )}
            <button type="button" onClick={doWithdraw} disabled={busy} style={s.linkBtnLeft}>Повлечи ја промената</button>
          </div>
        ) : d && d.status !== 'approved' ? (
          <p style={s.rejected}>
            {d.status === 'rejected' ? `Последната промена не е објавена (${fmtDate(d.decidedAt)}).` : `Вашите услови се повлечени од сајтот (${fmtDate(d.decidedAt)}); прикажани се условите што ги собравме ние.`}
            {d.note ? ` Забелешка: ${d.note}` : ''}
          </p>
        ) : me.ownTermsSince ? (
          <p style={s.okNote}>Објавени се условите што ги внесовте (одобрени на {fmtDay(me.ownTermsSince)}). На сајтот се гледаат по неговото следно обновување.</p>
        ) : (
          <p style={s.small}>Сега се прикажани условите што ги собравме од вашата официјална страница. Ако ги смените, на вашата страница на KikoCredit ќе пишува дека условите ги внесовте вие.</p>
        )}
        <div style={s.grid}>{PROFILE_FIELDS.map((f) => field(f))}</div>
        <button type="submit" disabled={busy || unchanged} style={{ ...s.primaryBtn, opacity: busy || unchanged ? 0.55 : 1 }}>
          {busy ? 'Се испраќа…' : 'Испрати на одобрување'}
        </button>
        <p style={s.small}>Секоја промена ја проверуваме пред објава. Понудите се подредуваат по вкупен трошок; местото во листата не се плаќа.</p>
      </form>

      <div style={s.card}>
        <h2 style={s.h2}>Барања од клиенти</h2>
        {me.requestsMode === 'off' && <p style={s.pending}>Испраќањето барања преку KikoCredit уште не е вклучено. Кога ќе се вклучи, ќе стигнуваат на адресата подолу.</p>}
        <p style={s.text}>
          {me.current.leadEmail
            ? <>Барањата одат на: <strong style={s.breakAll}>{me.current.leadEmail}</strong></>
            : 'Немате е-пошта за барања, па до вас не стигнуваат барања. Внесете ја погоре во условите.'}
        </p>
        {me.current.leadEmail && (me.requestsPaused ? (
          <>
            <p style={s.rejected}>Барањата се запрени. До вас не стигнува ништо додека не ги пуштите.</p>
            <button type="button" onClick={() => doPause(false)} disabled={busy} style={s.secondaryBtn}>Пушти ги барањата</button>
          </>
        ) : (
          <button type="button" onClick={() => doPause(true)} disabled={busy} style={s.secondaryBtn}>Запри ги барањата</button>
        ))}
        <p style={s.small}>
          Барање содржи име и презиме, телефон, износ и рок на клиент што самиот ве избрал и дал согласност да го контактирате за тоа барање.
          KikoCredit не ги чува името и телефонот. Запирањето важи веднаш.
        </p>
        <div style={s.statsRow}>
          <div style={s.stat}><span style={s.statNum}>{me.stats.requests30}</span><span style={s.statLabel}>барања, 30 дена</span></div>
          <div style={s.stat}><span style={s.statNum}>{me.stats.requestsTotal}</span><span style={s.statLabel}>барања вкупно</span></div>
          <div style={s.stat}><span style={s.statNum}>{me.stats.clicks30}</span><span style={s.statLabel}>кликови, 30 дена</span></div>
          <div style={s.stat}><span style={s.statNum}>{me.stats.clicksTotal}</span><span style={s.statLabel}>кликови вкупно</span></div>
        </div>
        <p style={s.small}>Кликови: колку пати посетители на KikoCredit кликнале на вашата понуда или на линкот кон вашата страница. Бројките се збирни, без податоци за лица.</p>
      </div>

      <div style={s.card}>
        <h2 style={s.h2}>Сметка</h2>
        <p style={s.text}>Корисничко име: <strong style={s.breakAll}>{me.username}</strong></p>
        <div style={s.btnRow}>
          <button type="button" onClick={() => { setOpen(open === 'password' ? '' : 'password'); setError(''); }} style={s.secondaryBtn}>Смени лозинка</button>
          <button type="button" onClick={() => { setOpen(open === 'username' ? '' : 'username'); setError(''); }} style={s.secondaryBtn}>Смени корисничко име</button>
        </div>
        {open === 'password' && (
          <form onSubmit={doPassword} style={s.sub}>
            <div style={s.field}><label htmlFor="pp-cur" style={s.label}>Сегашна лозинка</label>
              <input id="pp-cur" type="password" style={s.input} value={pw.current} autoComplete="current-password" onChange={(e) => setPw({ ...pw, current: e.target.value })} /></div>
            <div style={s.field}><label htmlFor="pp-new" style={s.label}>Нова лозинка <span style={s.unit}>(најмалку {PASSWORD_MIN} знаци)</span></label>
              <input id="pp-new" type="password" style={s.input} value={pw.next} autoComplete="new-password" onChange={(e) => setPw({ ...pw, next: e.target.value })} /></div>
            <div style={s.field}><label htmlFor="pp-rep" style={s.label}>Новата лозинка уште еднаш</label>
              <input id="pp-rep" type="password" style={s.input} value={pw.repeat} autoComplete="new-password" onChange={(e) => setPw({ ...pw, repeat: e.target.value })} /></div>
            <button type="submit" disabled={busy} style={s.primaryBtn}>Зачувај ја новата лозинка</button>
          </form>
        )}
        {open === 'username' && (
          <form onSubmit={doUsername} style={s.sub}>
            <div style={s.field}><label htmlFor="pu-new" style={s.label}>Ново корисничко име</label>
              <input id="pu-new" style={s.input} value={uname.value} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={40} onChange={(e) => setUname({ ...uname, value: e.target.value })} />
              <span style={s.hint}>5–40 знаци: мали латинични букви, цифри, точка, цртичка.</span></div>
            <div style={s.field}><label htmlFor="pu-pass" style={s.label}>Лозинка (за потврда)</label>
              <input id="pu-pass" type="password" style={s.input} value={uname.password} autoComplete="current-password" onChange={(e) => setUname({ ...uname, password: e.target.value })} /></div>
            <button type="submit" disabled={busy} style={s.primaryBtn}>Зачувај го новото корисничко име</button>
          </form>
        )}
        <details style={s.details}>
          <summary style={s.summary}>Правила за даватели (верзија {fmtDay(me.rules.version)})</summary>
          <ol style={s.rules}>{me.rules.items.map((r) => <li key={r}>{r}</li>)}</ol>
        </details>
        <p style={s.small}>Прашања, грешка во податоците или сакате да не ве прикажуваме: {contact}.</p>
      </div>

      <footer style={s.footer}><p>© {new Date().getFullYear()} KikoCredit.com — независна споредба на кредити</p></footer>
    </div>
  );
}

const s = {
  container: { maxWidth: '560px', margin: '0 auto', padding: '16px', minHeight: '100vh', boxSizing: 'border-box', fontFamily: "'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif", color: BRAND.text },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '16px' },
  logoRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', textDecoration: 'none', minWidth: 0 },
  logo: { display: 'inline-block', lineHeight: 0 },
  brand: { display: 'inline-block', lineHeight: 0 },
  badge: { background: BRAND.primarySoft, color: BRAND.primary, padding: '4px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: '700' },
  closeBtn: { flexShrink: 0, background: '#fff', border: `1px solid ${BRAND.border}`, borderRadius: '50%', width: '40px', height: '40px', fontSize: '18px', color: BRAND.text, cursor: 'pointer' },
  card: { background: '#fff', border: `1px solid ${BRAND.border}`, borderRadius: '16px', padding: '20px 18px', boxShadow: '0 1px 2px rgba(27,26,61,0.04)', marginBottom: '16px' },
  titleRow: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' },
  h1: { fontSize: '22px', fontWeight: '800', color: BRAND.ink, margin: '0 0 10px', textAlign: 'center', lineHeight: 1.25 },
  h2: { fontSize: '17px', fontWeight: '800', color: BRAND.ink, margin: '0 0 12px' },
  type: { display: 'inline-block', marginTop: '6px', fontSize: '11px', color: BRAND.primary, background: BRAND.primarySoft, padding: '2px 8px', borderRadius: '10px' },
  text: { margin: '0 0 14px', fontSize: '14.5px', lineHeight: 1.5, color: BRAND.text },
  muted: { margin: 0, textAlign: 'center', color: BRAND.muted },
  small: { margin: '12px 0 0', fontSize: '12.5px', color: BRAND.muted, lineHeight: 1.45 },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '14px' },
  field: { marginBottom: '12px', minWidth: 0 },
  fieldWide: { gridColumn: '1 / -1' },
  label: { display: 'block', fontSize: '13.5px', fontWeight: '600', color: BRAND.text, marginBottom: '6px' },
  unit: { fontWeight: '400', color: BRAND.muted },
  input: { width: '100%', padding: '12px 12px', fontSize: '16px', color: BRAND.ink, background: '#fff', border: `2px solid ${BRAND.border}`, borderRadius: '12px', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' },
  hint: { display: 'block', marginTop: '5px', fontSize: '12px', color: BRAND.muted, lineHeight: 1.4 },
  primaryBtn: { width: '100%', padding: '15px', fontSize: '16.5px', fontWeight: '700', color: '#fff', background: BRAND.primary, border: 'none', borderRadius: '12px', cursor: 'pointer', marginTop: '6px', fontFamily: 'inherit' },
  secondaryBtn: { padding: '11px 14px', fontSize: '14px', fontWeight: '600', color: BRAND.primary, background: '#fff', border: `2px solid ${BRAND.border}`, borderRadius: '12px', cursor: 'pointer', fontFamily: 'inherit' },
  btnRow: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  linkBtn: { display: 'block', width: '100%', marginTop: '10px', padding: '8px', background: 'none', border: 'none', color: BRAND.primary, fontSize: '14px', fontWeight: '600', textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit' },
  linkBtnLeft: { display: 'block', marginTop: '8px', padding: 0, background: 'none', border: 'none', color: BRAND.primary, fontSize: '13.5px', fontWeight: '600', textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit' },
  link: { color: BRAND.primary, wordBreak: 'break-word' },
  breakAll: { wordBreak: 'break-all', color: BRAND.ink },
  error: { margin: '12px 0', padding: '10px 12px', background: '#FDECEA', color: BRAND.danger, borderRadius: '10px', fontSize: '13.5px', lineHeight: 1.4 },
  notice: { margin: '12px 0', padding: '10px 12px', background: BRAND.successSoft, color: BRAND.success, borderRadius: '10px', fontSize: '13.5px', lineHeight: 1.4, fontWeight: '600' },
  pending: { margin: '0 0 12px', padding: '10px 12px', background: '#FFF4E5', color: '#8A4B08', borderRadius: '10px', fontSize: '13.5px', lineHeight: 1.45 },
  rejected: { margin: '0 0 12px', padding: '10px 12px', background: '#FDECEA', color: BRAND.danger, borderRadius: '10px', fontSize: '13.5px', lineHeight: 1.45 },
  okNote: { margin: '0 0 12px', padding: '10px 12px', background: BRAND.successSoft, color: BRAND.success, borderRadius: '10px', fontSize: '13.5px', lineHeight: 1.45 },
  testNote: { margin: '0 0 12px', padding: '8px 12px', background: '#FFF4E5', color: '#8A4B08', borderRadius: '10px', fontSize: '12.5px', fontWeight: '600' },
  diff: { margin: '8px 0 0', paddingLeft: '18px' },
  rules: { margin: '0 0 14px', paddingLeft: '20px', fontSize: '13.5px', lineHeight: 1.5, color: BRAND.text, display: 'flex', flexDirection: 'column', gap: '6px' },
  checkRow: { display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '14px', lineHeight: 1.45, cursor: 'pointer', marginBottom: '6px' },
  checkBox: { flexShrink: 0, width: '22px', height: '22px', margin: '1px 0 0', accentColor: BRAND.primary },
  statsRow: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '14px' },
  stat: { background: BRAND.bg, borderRadius: '12px', padding: '10px', textAlign: 'center' },
  statNum: { display: 'block', fontSize: '22px', fontWeight: '800', color: BRAND.ink },
  statLabel: { fontSize: '11.5px', color: BRAND.muted },
  sub: { marginTop: '14px', paddingTop: '14px', borderTop: `1px dashed ${BRAND.border}` },
  details: { marginTop: '16px' },
  summary: { cursor: 'pointer', fontSize: '14px', fontWeight: '600', color: BRAND.primary, marginBottom: '10px' },
  footer: { textAlign: 'center', padding: '8px 8px 24px', color: BRAND.muted, fontSize: '12px' },
};
