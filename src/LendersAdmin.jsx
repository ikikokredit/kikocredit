import React, { useEffect, useState } from 'react';
import { BRAND } from './brand.js';
import { CONTACT, PARTNER_PATH } from './contact.js';
import { typeLabel } from './institutions.js';
import { formatNumber } from './loan.js';
import { PROFILE_FIELDS, sameProfile } from './partner.js';

// ============================================================================
//  Пристап за даватели — дел за сопственикот во статистиката (kikocredit.com/#admin)
//  Тука сопственикот: создава пристап за давател (корисничко име + еднократна лозинка, се
//  прикажуваат само еднаш), ги одобрува или одбива условите што ги внел давателот, ја исклучува
//  сметката или го враќа давателот на основните услови. Сè оди преку /api/partner со лозинката за
//  статистиката. Нема податоци за клиенти.
//  ⚠️ Со одобрување на е-пошта одлучуваш каде ќе одат барањата со име и телефон на клиенти —
//  пред да одобриш, провери дека адресата навистина е на давателот.
// ============================================================================

// Датуми и бројки се пишуваат рачно: не зависат од тоа дали прелистувачот го знае македонскиот формат.
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtDay = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${d}.${m}.${y}` : ''; };
const isRate = (key) => key === 'interestRate' || key === 'svt';
const showValue = ({ key, unit }, v) => (key === 'leadEmail' ? (v || 'без барања') : v == null || v === '' ? '—' : `${isRate(key) ? String(v).replace('.', ',') : formatNumber(v)} ${unit}`);
const sameField = (key, a, b) => sameProfile({ [key]: a?.[key] }, { [key]: b?.[key] });
const STATUS = { approved: 'одобрено', replaced: 'одобрено (заменето со поново)', rejected: 'одбиено', revoked: 'повлечено' };
const DEPLOY = {
  started: 'Побаран е нов build: сајтот ќе се обнови за неколку минути.',
  failed: 'Барањето за нов build не успеа. Објави рачно (Redeploy на Vercel).',
  none: 'На сајтот ќе се види по следното објавување (не е поставена DEPLOY_HOOK_URL).',
};

// Порака што сопственикот му ја праќа на давателот. Лозинката намерно ја нема: се дава одделно.
const inviteText = (c) => `Почитувани,

Ви испраќам бесплатен пристап до KikoCredit (kikocredit.com), независна споредба на кредити во Македонија. Преку него сами ги внесувате условите што ги нудите (камата, СВТ, износ и рок) и е-поштата на која сакате да ги добивате барањата од клиенти.

Адреса: https://kikocredit.com${PARTNER_PATH}
Корисничко име: ${c.username}
Еднократната лозинка ќе ја добиете одделно. Важи ${c.validDays} дена; при првата најава избирате своја лозинка.

${CONTACT.name}, KikoCredit
${CONTACT.email}`;

export default function LendersAdmin({ endpoint, authHeaders }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(null);   // { name, username, password, isNew, validDays } — само до затворање
  const [notes, setNotes] = useState({});         // забелешка по промена
  const [copied, setCopied] = useState('');
  const [pick, setPick] = useState('');           // избран давател во „Создај пристап“

  const call = async (action, body = {}) => {
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ action, ...body }) });
      const d = await res.json().catch(() => ({}));
      return { ok: res.ok && d.ok === true, status: res.status, data: d };
    } catch (e) {
      return { ok: false, status: 0, data: { error: 'Серверот не одговара.' } };
    }
  };
  const load = async () => {
    const r = await call('admin-list');
    if (r.ok) { setData(r.data); setError(''); } else { setData(null); setError(r.data.error || `Грешка ${r.status}`); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const run = async (fn) => { if (busy) return; setBusy(true); setInfo(''); setError(''); try { await fn(); } finally { setBusy(false); } };
  const copy = async (label, text) => { try { await navigator.clipboard.writeText(text); setCopied(label); } catch (e) { setCopied(''); } };

  const create = (l) => run(async () => {
    if (l.account && !window.confirm(`Нова еднократна лозинка за ${l.name}? Сегашната лозинка на давателот веднаш престанува да важи.`)) return;
    const r = await call('admin-create', { institutionId: l.id });
    if (!r.ok) { setError(r.data.error || 'Не успеа.'); return; }
    setCreated(r.data); setCopied('');
    await load();
  });
  const disable = (l, disabled) => run(async () => {
    if (disabled && !window.confirm(`Да се исклучи сметката на ${l.name}? Давателот нема да може да се најави. Неговите објавени услови остануваат.`)) return;
    const r = await call('admin-disable', { institutionId: l.id, disabled });
    if (!r.ok) { setError(r.data.error || 'Не успеа.'); return; }
    await load();
  });
  const revoke = (l) => run(async () => {
    if (!window.confirm(`Да се повлечат условите што ги внесе ${l.name}? На сајтот ќе се вратат основните услови, а барањата ќе одат на адресата од неговата официјална страница (ако ја има).`)) return;
    const r = await call('admin-revoke', { institutionId: l.id });
    if (!r.ok) { setError(r.data.error || 'Не успеа.'); return; }
    setInfo(`Условите на ${l.name} се повлечени. ${DEPLOY[r.data.deploy] || ''}`);
    await load();
  });
  const decide = (c, approve) => run(async () => {
    const email = c.proposed.leadEmail;
    const question = approve
      ? `Да се одобрат условите на ${c.institution_name}?${email && !sameField('leadEmail', c.proposed, c.previous) ? `\n\nБарањата со име и телефон на клиенти ќе одат на: ${email}` : ''}`
      : `Да се одбие промената на ${c.institution_name}?`;
    if (!window.confirm(question)) return;
    const r = await call('admin-decide', { changeId: c.id, approve, note: notes[c.id] || '' });
    if (!r.ok) { setError(r.data.error || 'Не успеа.'); return; }
    setInfo(approve ? `Одобрено: ${c.institution_name}. ${DEPLOY[r.data.deploy] || ''}` : `Одбиено: ${c.institution_name}.`);
    await load();
  });

  const withAccount = data ? data.lenders.filter((l) => l.account || l.ownTerms) : [];
  const without = data ? data.lenders.filter((l) => !l.account && !l.ownTerms) : [];

  return (
    <div style={s.card}>
      <h3 style={s.h3}>Пристап за даватели</h3>
      {data?.test && <p style={s.note}>ПРОБА: ова не е продукција. Сметките и одобрувањата тука не важат на kikocredit.com.</p>}
      {error && <p style={s.error}>{error}</p>}
      {info && <p style={s.ok}>{info}</p>}

      {created && (
        <div style={s.created}>
          <strong>{created.isNew ? 'Пристапот е создаден' : 'Нова еднократна лозинка'}: {created.name}</strong>
          <p style={s.credLine}>Корисничко име: <code style={s.code}>{created.username}</code> <button type="button" style={s.tiny} onClick={() => copy('user', created.username)}>{copied === 'user' ? 'Копирано' : 'Копирај'}</button></p>
          <p style={s.credLine}>Еднократна лозинка: <code style={s.code}>{created.password}</code> <button type="button" style={s.tiny} onClick={() => copy('pass', created.password)}>{copied === 'pass' ? 'Копирано' : 'Копирај'}</button></p>
          <p style={s.small}>
            Лозинката се гледа <b>само сега</b> и ја нема во базата. Важи {created.validDays} дена; при првата најава давателот избира своја.
            Корисничкото име прати го со пораката подолу, а лозинката одделно (телефон или друга порака).
          </p>
          <div style={s.btnRow}>
            <button type="button" style={s.btn} onClick={() => copy('msg', inviteText(created))}>{copied === 'msg' ? 'Пораката е копирана' : 'Копирај порака за давателот (без лозинката)'}</button>
            <button type="button" style={s.btn} onClick={() => { setCreated(null); setCopied(''); }}>Затвори</button>
          </div>
        </div>
      )}

      {data && (
        <>
          {data.pending.length > 0 && <h4 style={s.h4}>Чекаат одобрување ({data.pending.length})</h4>}
          {data.pending.map((c) => {
            const changed = PROFILE_FIELDS.filter((f) => !sameField(f.key, c.proposed, c.previous));
            const emailChanged = changed.some((f) => f.key === 'leadEmail') && c.proposed.leadEmail;
            return (
              <div key={c.id} style={s.change}>
                <div style={s.rowHead}><strong style={s.name}>{c.institution_name}</strong><span style={s.muted}>{fmtDate(c.submitted_at)}</span></div>
                <ul style={s.diff}>
                  {changed.map((f) => <li key={f.key}>{f.label}: {showValue(f, c.previous[f.key])} → <b>{showValue(f, c.proposed[f.key])}</b></li>)}
                </ul>
                {emailChanged && (
                  <p style={c.emailDomainOk ? s.note : s.error}>
                    {c.emailDomainOk
                      ? `Адресата е на доменот на давателот (${c.website}). На неа ќе одат барањата со име и телефон на клиенти.`
                      : `⚠️ Адресата НЕ е на доменот на давателот (${c.website}). На неа би оделе име и телефон на клиенти: одобри само ако си проверил кај давателот дека е негова.`}
                  </p>
                )}
                {c.source && <p style={s.small}>Спореди со она што го објавил давателот: <a href={c.source} target="_blank" rel="noopener noreferrer" style={s.link}>извор на условите ↗</a></p>}
                <input style={s.input} placeholder="Забелешка (по желба)" aria-label="Забелешка за давателот" maxLength={500} value={notes[c.id] || ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
                <div style={s.btnRow}>
                  <button type="button" style={s.approve} disabled={busy} onClick={() => decide(c, true)}>Одобри</button>
                  <button type="button" style={s.btn} disabled={busy} onClick={() => decide(c, false)}>Одбиј</button>
                </div>
              </div>
            );
          })}
          {data.pending.length === 0 && <p style={s.muted}>Нема промени што чекаат одобрување.</p>}

          {withAccount.length > 0 && <h4 style={s.h4}>Даватели со пристап ({withAccount.length})</h4>}
          {withAccount.map((l) => (
            <div key={l.id} style={s.row}>
              <div style={s.rowHead}>
                <div><strong style={s.name}>{l.name}</strong> <span style={s.type}>{typeLabel(l.type)}</span></div>
              </div>
              <p style={s.meta}>
                {l.account ? <>Корисничко име: <code style={s.code}>{l.account.username}</code></> : 'Нема сметка'}
                {l.account?.disabled && <b style={{ color: BRAND.danger }}> · исклучена</b>}
                {l.account && (l.account.must_change ? ' · чека прва најава' : l.account.last_login_at ? ` · последна најава ${fmtDate(l.account.last_login_at)}` : '')}
                {l.account?.requests_paused_at && <b style={{ color: '#8A4B08' }}> · ги запре барањата</b>}
                {l.ownTerms && <> · свои услови од {fmtDay(l.ownTerms)}</>}
              </p>
              <div style={s.btnRow}>
                <button type="button" style={s.btn} disabled={busy} onClick={() => create(l)}>{l.account ? 'Нова лозинка' : 'Создај пристап'}</button>
                {l.account && <button type="button" style={s.btn} disabled={busy} onClick={() => disable(l, !l.account.disabled)}>{l.account.disabled ? 'Вклучи ја сметката' : 'Исклучи ја сметката'}</button>}
                {l.ownTerms && <button type="button" style={s.btn} disabled={busy} onClick={() => revoke(l)}>Врати ги основните услови</button>}
              </div>
            </div>
          ))}

          {without.length > 0 && (
            <>
              <h4 style={s.h4}>Создај пристап</h4>
              <div style={s.pickRow}>
                <select style={s.select} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Давател">
                  <option value="">Избери давател ({without.length} без пристап)</option>
                  {without.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
                <button type="button" style={s.btn} disabled={busy || !pick}
                  onClick={() => { const l = without.find((x) => String(x.id) === pick); if (l) { setPick(''); create(l); } }}>Создај пристап</button>
              </div>
            </>
          )}

          {data.decided.length > 0 && <h4 style={s.h4}>Последни одлуки</h4>}
          {data.decided.slice(0, 6).map((c) => (
            <p key={c.id} style={s.meta}>{fmtDate(c.decided_at)} · <b>{c.institution_name}</b> · {STATUS[c.status] || c.status}{c.note ? ` · „${c.note}“` : ''}</p>
          ))}

          <p style={s.small}>
            Давателите се најавуваат на <code style={s.code}>kikocredit.com{PARTNER_PATH}</code>. Условите што ќе ги внесат се објавуваат дури откако ќе ги одобриш тука;
            барањата давателот може сам да ги запре. {data.deployHook ? 'По одобрување сајтот се обновува сам.' : 'По одобрување сајтот се обновува при следното објавување (за веднаш: DEPLOY_HOOK_URL на Vercel).'}
            {data.requestsMode !== 'live' ? ' Испраќањето барања во моментов не е вклучено.' : ''}
            {data.notifications
              ? ` Кога давател ќе испрати услови, стигнува порака на ${CONTACT.email}.`
              : ' Порака за нови услови ќе стигнува кога ќе се постави е-поштата (SMTP); дотогаш проверувај тука.'}
          </p>
        </>
      )}
    </div>
  );
}

const s = {
  card: { background: '#fff', border: `1px solid ${BRAND.border}`, borderRadius: '16px', padding: '22px', boxShadow: '0 1px 2px rgba(27,26,61,0.04)', marginBottom: '16px' },
  h3: { margin: '0 0 14px', fontSize: '16px', fontWeight: '800', color: BRAND.ink },
  h4: { margin: '18px 0 8px', fontSize: '14px', fontWeight: '800', color: BRAND.ink },
  note: { margin: '0 0 10px', padding: '8px 12px', background: '#FFF4E5', color: '#8A4B08', borderRadius: '10px', fontSize: '12.5px', lineHeight: 1.45 },
  error: { margin: '0 0 10px', padding: '10px 12px', background: '#FDECEA', color: BRAND.danger, borderRadius: '10px', fontSize: '13px', lineHeight: 1.45 },
  ok: { margin: '0 0 10px', padding: '10px 12px', background: BRAND.successSoft, color: BRAND.success, borderRadius: '10px', fontSize: '13px', lineHeight: 1.45, fontWeight: '600' },
  created: { margin: '0 0 14px', padding: '14px', border: `2px solid ${BRAND.success}`, borderRadius: '12px', background: '#fff', fontSize: '14px', color: BRAND.ink },
  credLine: { margin: '8px 0 0', fontSize: '14px', color: BRAND.text },
  code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '13.5px', background: BRAND.bg, padding: '2px 6px', borderRadius: '6px', color: BRAND.ink, overflowWrap: 'anywhere' },
  tiny: { marginLeft: '6px', padding: '3px 8px', fontSize: '12px', fontWeight: '600', color: BRAND.primary, background: '#fff', border: `1px solid ${BRAND.border}`, borderRadius: '8px', cursor: 'pointer' },
  small: { margin: '10px 0 0', fontSize: '12.5px', color: BRAND.muted, lineHeight: 1.45 },
  muted: { margin: 0, fontSize: '12.5px', color: BRAND.muted },
  meta: { margin: '4px 0 8px', fontSize: '12.5px', color: BRAND.muted, lineHeight: 1.5 },
  change: { padding: '12px', border: `1px solid ${BRAND.border}`, borderRadius: '12px', marginBottom: '10px', background: BRAND.bg },
  row: { padding: '10px 0', borderTop: `1px solid ${BRAND.border}` },
  pickRow: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  select: { flex: '1 1 200px', minWidth: 0, padding: '9px 10px', fontSize: '14px', color: BRAND.ink, background: '#fff', border: `2px solid ${BRAND.border}`, borderRadius: '10px', fontFamily: 'inherit' },
  rowHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' },
  name: { fontSize: '14.5px', color: BRAND.ink },
  type: { fontSize: '11px', color: BRAND.primary, background: BRAND.primarySoft, padding: '2px 8px', borderRadius: '10px', whiteSpace: 'nowrap' },
  diff: { margin: '8px 0', paddingLeft: '18px', fontSize: '13.5px', color: BRAND.text, lineHeight: 1.5, wordBreak: 'break-word' },
  link: { color: BRAND.primary },
  input: { width: '100%', padding: '10px 12px', fontSize: '14px', border: `2px solid ${BRAND.border}`, borderRadius: '10px', outline: 'none', boxSizing: 'border-box', background: '#fff', margin: '8px 0', fontFamily: 'inherit' },
  btnRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' },
  btn: { padding: '9px 12px', fontSize: '13px', fontWeight: '600', color: BRAND.primary, background: '#fff', border: `2px solid ${BRAND.border}`, borderRadius: '10px', cursor: 'pointer', fontFamily: 'inherit' },
  approve: { padding: '9px 16px', fontSize: '13px', fontWeight: '700', color: '#fff', background: BRAND.success, border: `2px solid ${BRAND.success}`, borderRadius: '10px', cursor: 'pointer', fontFamily: 'inherit' },
};
