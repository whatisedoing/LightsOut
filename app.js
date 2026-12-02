/* F1 Fantasy League - app v0.3.0
   Plain JavaScript, no build step. Talks to Supabase; all scoring lives in the database. */
'use strict';
const VERSION = '0.3.0';
const cfg = window.APP_CONFIG || {};
const PERMS = [
  ['schedule', 'Schedule & drivers'], ['sheets', 'Selection sheets'], ['results', 'Results'],
  ['picks', "Edit owners' picks"], ['payments', 'Payments'], ['owners', 'Owners & invites'], ['settings', 'Season settings']
];
const S = { sb: null, session: null, me: null, season: null, seasons: [], races: [], tab: 'home', adminTab: 'owners', recovery: false, flash: null };
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Number(n || 0).toFixed(2);
const shortName = n => String(n || '').replace(/ Grand Prix$/i, '');

/* ---------- time helpers (everything is stored in UTC, shown in a chosen time zone) ---------- */
function tzParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const o = {}; f.formatToParts(date).forEach(p => o[p.type] = p.value); return o;
}
function tzOffsetMs(date, tz) {
  const p = tzParts(date, tz);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(date.getTime() / 1000) * 1000;
}
function zonedToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let off = tzOffsetMs(new Date(guess), tz);
  off = tzOffsetMs(new Date(guess - off), tz);
  return new Date(guess - off);
}
const toLocalInput = (iso, tz) => { if (!iso) return ''; const p = tzParts(new Date(iso), tz); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
function fromLocalInput(v, tz) {
  if (!v) return null; const [d, t] = v.split('T'); const [y, m, dd] = d.split('-').map(Number); const [hh, mm] = t.split(':').map(Number);
  return zonedToUtc(y, m, dd, hh, mm, tz).toISOString();
}
function eveningBefore(fp1Iso, tz, hhmm) {            // "the evening before first practice", e.g. Thursday 21:30
  const p = tzParts(new Date(fp1Iso), tz);
  const base = new Date(Date.UTC(+p.year, +p.month - 1, +p.day)); base.setUTCDate(base.getUTCDate() - 1);
  const [hh, mm] = hhmm.split(':').map(Number);
  return zonedToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hh, mm, tz).toISOString();
}
const viewTz = () => S.me?.timezone || S.season?.timezone || 'America/Winnipeg';
function fmt(iso, opts) {
  if (!iso) return 'not set';
  return new Intl.DateTimeFormat('en-US', { timeZone: viewTz(), ...(opts || { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) }).format(new Date(iso));
}
function countdown(iso) {
  if (!iso) return '';
  let ms = new Date(iso) - Date.now(); if (ms <= 0) return 'Locked';
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mi = m % 60;
  return d > 0 ? `${d}d ${String(h).padStart(2, '0')}h` : h > 0 ? `${h}h ${String(mi).padStart(2, '0')}m` : `${mi}m`;
}

/* ---------- permissions ---------- */
const can = p => !!S.me && (S.me.is_admin || (S.me.permissions || []).includes(p));
const anyAdmin = () => !!S.me && (S.me.is_admin || (S.me.permissions || []).length > 0);

/* ---------- small UI helpers ---------- */
const icons = {
  home: '<path d="M5 20V10M12 20V4M19 20v-7"/>', picks: '<path d="M4 7l2 2 3-4M4 17l2 2 3-4M13 8h7M13 18h7"/>',
  race: '<path d="M5 21V4M5 5h13l-2 4 2 4H5"/>', money: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M9.5 10.5c0-1 1-1.5 2.5-1.5s2.5.6 2.5 1.6-1 1.4-2.5 1.8-2.5.8-2.5 1.8 1 1.6 2.5 1.6 2.5-.5 2.5-1.5"/>',
  admin: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[k]}</svg>`;
function flash(text, kind = 'ok') { S.flash = { text, kind }; }
function flashHtml() { if (!S.flash) return ''; const f = S.flash; S.flash = null; return `<div class="msg ${f.kind}" role="status">${esc(f.text)}</div>`; }
async function run(fn, okText) {            // run a database call, show the result as a message
  try { const r = await fn(); if (r && r.error) throw r.error; if (okText) flash(okText, 'ok'); return r; }
  catch (e) { flash(e.message || String(e), 'err'); return null; }
}
function dialog(html) { const d = $('#dlg'); d.innerHTML = html; if (!d.open) d.showModal(); return d; }
function closeDialog() { const d = $('#dlg'); if (d.open) d.close(); }

/* ---------- boot ---------- */
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    $('#app').innerHTML = `<div class="center"><div class="h2">Almost there</div><div class="msg err">config.js is still empty. Open it, paste your Supabase URL and anon key between the quotes, and save.</div></div>`; return;
  }
  S.sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const { data } = await S.sb.auth.getSession();
  S.session = data.session;
  S.sb.auth.onAuthStateChange((ev, sess) => {
    if (ev === 'PASSWORD_RECOVERY') S.recovery = true;
    const changed = (sess?.user?.id || null) !== (S.session?.user?.id || null);
    S.session = sess;
    if (changed || ev === 'PASSWORD_RECOVERY') { S.me = null; S.season = null; S.seasonsLoaded = false; setTimeout(render, 0); }
  });
  window.addEventListener('hashchange', () => { parseHash(); render(); });
  parseHash(); await render();
  setInterval(tick, 30000);
}
function parseHash() {
  const h = (location.hash || '#/home').replace('#/', '').split('/');
  S.tab = ['home', 'picks', 'race', 'money', 'admin', 'profile'].includes(h[0]) ? h[0] : 'home';
  if (h[0] === 'admin' && ['owners', 'season', 'schedule', 'grid', 'sheets', 'results'].includes(h[1])) S.adminTab = h[1];
}
function tick() { document.querySelectorAll('[data-deadline]').forEach(el => el.textContent = countdown(el.dataset.deadline)); }

async function loadMe() {
  const { data, error } = await S.sb.from('profiles').select('*').eq('user_id', S.session.user.id).maybeSingle();
  if (error) throw error;
  S.me = data;
}
async function loadSeason(force) {
  if (S.season && !force) return;
  const { data, error } = await S.sb.from('seasons').select('*').order('year', { ascending: false });
  if (error) throw error;
  S.seasons = data || [];
  const saved = Number(localStorage.getItem('seasonId'));
  S.season = S.seasons.find(s => s.id === saved) || S.seasons[0] || null;
  await loadRaces();
}
async function loadRaces() {
  if (!S.season) { S.races = []; return; }
  const { data, error } = await S.sb.from('races').select('*').eq('season_id', S.season.id).order('round');
  if (error) throw error;
  S.races = data || [];
}

/* ---------- render ---------- */
async function render() {
  const app = $('#app');
  try {
    if (!S.session) return authView(app);
    if (S.recovery) return recoveryView(app);
    if (!S.me) await loadMe();
    if (!S.me) { app.innerHTML = `<div class="center"><div class="msg err">Your profile was not found. Sign out and back in.</div><button class="btn" data-act="signout">Sign out</button></div>`; return; }
    if (!S.me.approved) return pendingView(app);
    if (!S.season && !S.seasonsLoaded) { await loadSeason(); S.seasonsLoaded = true; }
    let body = '';
    if (S.tab === 'home') body = await homeView();
    else if (S.tab === 'admin') body = anyAdmin() ? await adminView() : soon('Admin');
    else if (S.tab === 'profile') body = profileView();
    else if (S.tab === 'picks') body = await picksView();
    else if (S.tab === 'race') body = await raceView();
    else body = soon('Money');
    const tabs = [['home', 'Standings'], ['picks', 'Picks'], ['race', 'Race'], ['money', 'Money']];
    if (anyAdmin()) tabs.push(['admin', 'Admin']);
    app.innerHTML = `
      <div class="top"><div class="brand"><span class="bar"></span>F1 Fantasy League${S.season ? ' · ' + S.season.year : ''}</div>
        <div style="display:flex;align-items:center;gap:2px"><span class="ver">v${VERSION}</span>
        <a class="iconbtn" href="#/profile" aria-label="Profile and settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">${icons.gear}</svg></a></div></div>
      <main>${flashHtml()}${body}</main>
      <nav class="tabs" aria-label="Main">${tabs.map(([k, l]) => `<a href="#/${k}" class="${S.tab === k ? 'on' : ''}">${svg(k)}${l}</a>`).join('')}</nav>`;
    tick();
  } catch (e) {
    app.innerHTML = `<div class="center"><div class="msg err">${esc(e.message || e)}</div><button class="btn" data-act="reload">Try again</button></div>`;
  }
}
const soon = title => `<div class="card plain"><div class="h2">${esc(title)}</div><div class="muted">This screen arrives in the next build. Everything you need for sign-in, invites and season setup is working now.</div></div>`;

/* ---------- sign in / account ---------- */
function authView(app, mode = 'in') {
  const create = mode === 'create';
  app.innerHTML = `<div class="center">
    <div class="brand" style="font-size:20px"><span class="bar"></span>F1 Fantasy League</div>
    <div class="seg" role="tablist"><a href="#" data-act="authmode" data-mode="in" class="${create ? '' : 'on'}">Sign in</a><a href="#" data-act="authmode" data-mode="create" class="${create ? 'on' : ''}">Create account</a></div>
    ${flashHtml()}
    <form data-form="${create ? 'signup' : 'signin'}" style="display:flex;flex-direction:column;gap:12px">
      ${create ? `<div class="field"><label for="a-name">Your name</label><input class="inp" id="a-name" name="name" autocomplete="name" placeholder="Shown to the other owners"></div>` : ''}
      <div class="field"><label for="a-email">Email</label><input class="inp" id="a-email" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="a-pw">Password</label><input class="inp" id="a-pw" name="password" type="password" minlength="6" autocomplete="${create ? 'new-password' : 'current-password'}" required></div>
      <button class="btn" type="submit">${create ? 'Create account' : 'Sign in'}</button>
    </form>
    ${create ? `<div class="muted small">Use the email address the admin invited. Anyone else will see a "not invited" screen.</div>` : `<a href="#" class="muted small" data-act="forgot">Forgot your password?</a>`}
    <div class="ver" style="text-align:center">v${VERSION}</div></div>`;
  app.dataset.mode = mode;
}
function recoveryView(app) {
  app.innerHTML = `<div class="center"><div class="h2">Choose a new password</div>${flashHtml()}
    <form data-form="newpw" style="display:flex;flex-direction:column;gap:12px">
      <div class="field"><label for="np">New password</label><input class="inp" id="np" name="password" type="password" minlength="6" autocomplete="new-password" required></div>
      <button class="btn" type="submit">Save password</button></form></div>`;
}
function pendingView(app) {
  app.innerHTML = `<div class="center"><div class="brand" style="font-size:20px"><span class="bar"></span>F1 Fantasy League</div>
    <div class="card plain"><div class="h2">Not invited yet</div>
    <div class="muted">You're signed in as ${esc(S.session.user.email)}, but this email isn't on the owner list. Ask the admin to invite this address, then reopen the app.</div>
    <button class="btn" data-act="reload">Check again</button><button class="btn ghost" data-act="signout">Sign out</button></div>
    <div class="ver" style="text-align:center">v${VERSION}</div></div>`;
}

/* ---------- home: next race + standings ---------- */
async function homeView() {
  const s = S.season;
  if (!s) return `<div class="card plain"><div class="h2">No season yet</div><div class="muted">${can('settings') ? 'Open Admin, then Season, to create the first season.' : 'The admin has not set up a season yet.'}</div>${can('settings') ? '<a class="btn" href="#/admin/season">Set up a season</a>' : ''}</div>`;
  const [tot, rp, so] = await Promise.all([
    S.sb.from('v_owner_season_totals').select('*').eq('season_id', s.id).order('earned', { ascending: false }).order('display_name'),
    S.sb.from('v_owner_race_points').select('round,owner_id,payout').eq('season_id', s.id).eq('race_status', 'final'),
    S.sb.from('season_owners').select('owner_id').eq('season_id', s.id)
  ]);
  for (const r of [tot, rp, so]) if (r.error) throw r.error;
  await loadRaces();
  const next = S.races.find(r => !['final', 'cancelled'].includes(r.status));
  const lastRound = rp.data.reduce((m, r) => Math.max(m, r.round), 0);
  const gains = {}; rp.data.filter(r => r.round === lastRound).forEach(r => gains[r.owner_id] = Number(r.payout));
  const gv = Object.values(gains); const best = gv.length ? Math.max(...gv) : null; const avg = gv.length ? gv.reduce((a, b) => a + b, 0) / (so.data.length || 1) : 0;
  const purse = so.data.length * Number(s.buy_in) - (s.podium_prizes || []).reduce((a, b) => a + Number(b), 0);
  let card = '';
  if (next) {
    const pot = purse * Number(next.pot_pct) / 100;
    const open = next.status === 'open' && next.sheet_published;
    card = `<div class="card"><div class="eyebrow">Next race · Round ${next.round} of ${S.races.filter(r => r.status !== 'cancelled').length}</div>
      <div class="split"><div><div class="big">${esc(shortName(next.name))}</div>
        <div class="mono small muted" style="margin-top:6px">${next.race_start ? esc(fmt(next.race_start, { month: 'short', day: 'numeric' }).toUpperCase()) : ''}</div></div>
        <div style="text-align:right"><div class="eyebrow">Race pot</div><div class="mono" style="font-weight:700;font-size:26px">${next.pot_pct > 0 ? money(pot) : '—'}</div></div></div>
      <div class="split" style="align-items:center;border-top:1px solid var(--line);padding-top:10px">
        <span class="small muted">${next.pick_deadline ? 'Picks lock ' + esc(fmt(next.pick_deadline)) : 'Pick deadline not set'}</span>
        ${next.pick_deadline ? `<span class="pill" data-deadline="${esc(next.pick_deadline)}"></span>` : ''}</div>
      <a class="btn" href="#/picks">${open ? 'Edit your picks' : 'Picks open when the sheet is published'}</a></div>`;
  } else card = `<div class="card plain"><div class="h2">${S.races.length ? 'Season complete' : 'No races yet'}</div><div class="muted">${S.races.length ? 'All races are finished.' : 'The schedule has not been added yet.'}</div></div>`;
  const rows = (tot.data || []).map((t, i) => {
    const you = t.owner_id === S.me.user_id; const g = gains[t.owner_id] ?? 0;
    const col = lastRound === 0 ? '' : (best !== null && g === best && g > 0) ? 'var(--purple)' : g > avg ? 'var(--green)' : 'var(--mute)';
    return `<div class="tr${you ? ' you' : ''}"><span class="pos${t.season_rank <= 3 ? ' top' : ''}">${t.season_rank}</span>
      <span class="nm">${esc(t.display_name)}${you ? '<span class="tag">YOU</span>' : ''}</span>
      <span class="num">${money(t.earned)}</span><span class="num" style="font-size:12px;color:${col}">${lastRound ? '+' + g.toFixed(2) : ''}</span></div>`;
  }).join('');
  return `${card}
    <div class="sect"><span class="h2">Season standings</span><span class="mono small muted">${lastRound ? 'AFTER R' + lastRound : 'NO RACES YET'} · $ EARNED</span></div>
    <div class="list">${rows || '<div class="muted" style="padding:12px 4px">No owners in this season yet.</div>'}</div>`;
}

/* ---------- profile ---------- */
function allTimezones() {
  const base = ['America/Winnipeg', 'America/Toronto', 'America/Edmonton', 'America/Vancouver', 'America/Halifax', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'UTC'];
  const all = (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []);
  return [...new Set([...base, ...all])];
}
function profileView() {
  const m = S.me;
  const seasonSel = S.seasons.length > 1 ? `<div class="field"><label for="p-season">Season shown</label><select class="inp" id="p-season" data-change="season">${S.seasons.map(s => `<option value="${s.id}" ${s.id === S.season?.id ? 'selected' : ''}>${s.year}</option>`).join('')}</select></div>` : '';
  return `<div class="card plain"><div class="h2">Your profile</div>
    <form data-form="profile" style="display:flex;flex-direction:column;gap:12px">
      <div class="field"><label for="p-name">Display name</label><input class="inp" id="p-name" name="name" value="${esc(m.display_name)}" required></div>
      <div class="field"><label for="p-tz">Time zone (all times are shown in this)</label><select class="inp" id="p-tz" name="tz">${allTimezones().map(z => `<option ${z === m.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></div>
      <label class="check"><input type="checkbox" name="email" ${m.notify_email ? 'checked' : ''}> Email me pick reminders</label>
      <label class="check"><input type="checkbox" name="push" ${m.notify_push ? 'checked' : ''}> Push reminders on this device <span class="muted small">(switched on in a later build)</span></label>
      <button class="btn" type="submit">Save</button></form></div>
    ${seasonSel ? `<div class="card plain">${seasonSel}</div>` : ''}
    <div class="card plain"><div class="muted small">Signed in as ${esc(S.session.user.email)}</div>
      <button class="btn ghost" data-act="signout">Sign out</button><div class="ver">App version v${VERSION}</div></div>`;
}

/* ---------- admin ---------- */
async function adminView() {
  const t = S.adminTab;
  const seg = `<div class="seg" style="gap:2px">${[['owners', 'Owners'], ['season', 'Season'], ['schedule', 'Races'], ['grid', 'Grid'], ['sheets', 'Sheets'], ['results', 'Results']].map(([k, l]) => `<a href="#/admin/${k}" class="${t === k ? 'on' : ''}">${l}</a>`).join('')}</div>`;
  const body = t === 'owners' ? await ownersAdmin() : t === 'season' ? await seasonAdmin() : t === 'grid' ? await gridAdmin() : t === 'sheets' ? await sheetsAdmin() : t === 'results' ? await resultsAdmin() : await scheduleAdmin();
  return seg + body;
}

async function ownersAdmin() {
  if (!can('owners')) return '<div class="card plain muted">You do not have the Owners privilege.</div>';
  const [pr, inv, so] = await Promise.all([
    S.sb.from('profiles').select('*').order('display_name'),
    S.sb.from('invites').select('*').order('created_at'),
    S.season ? S.sb.from('season_owners').select('owner_id').eq('season_id', S.season.id) : Promise.resolve({ data: [] })
  ]);
  for (const r of [pr, inv, so]) if (r.error) throw r.error;
  const inSeason = new Set(so.data.map(r => r.owner_id));
  const pending = inv.data.filter(i => !i.claimed_by);
  const people = pr.data.map(p => {
    const me = p.user_id === S.me.user_id;
    const badge = p.is_admin ? '<span class="pill">ADMIN</span>' : (p.permissions || []).length ? '<span class="pill grey">CO-ADMIN</span>' : '';
    return `<div class="item"><div class="head"><div><b>${esc(p.display_name)}</b> ${me ? '<span class="muted small">(you)</span>' : ''} ${badge}
        ${p.approved ? '' : '<span class="pill red">BLOCKED / NOT INVITED</span>'}</div></div>
      <div class="rowbtns">
        ${S.season ? `<button class="btn small ${inSeason.has(p.user_id) ? '' : 'ghost'}" data-act="toggleSeason" data-id="${p.user_id}" data-in="${inSeason.has(p.user_id) ? 1 : 0}">${inSeason.has(p.user_id) ? 'In ' + S.season.year + ' ✓' : 'Add to ' + S.season.year}</button>` : ''}
        <button class="btn small ghost" data-act="renameOwner" data-id="${p.user_id}" data-name="${esc(p.display_name)}">Rename</button>
        ${me ? '' : `<button class="btn small ghost" data-act="toggleApproved" data-id="${p.user_id}" data-ok="${p.approved ? 1 : 0}">${p.approved ? 'Block' : 'Approve'}</button>`}
        ${S.me.is_admin && !me ? `<button class="btn small ghost" data-act="privileges" data-id="${p.user_id}">Privileges</button>` : ''}
      </div></div>`;
  }).join('');
  const pend = pending.map(i => `<div class="item"><div class="head"><div><b>${esc(i.display_name)}</b><div class="muted small">${esc(i.email)} · waiting to sign up${i.season_id ? '' : ''}</div></div>
      <button class="btn small ghost" data-act="cancelInvite" data-email="${esc(i.email)}">Cancel</button></div></div>`).join('');
  return `<div class="card plain"><div class="h2">Invite an owner</div>
      <div class="muted small">Enter their name (exactly as it should appear) and email. Then send them the app link. When they create an account with that email, they're approved automatically.</div>
      <form data-form="invite" style="display:flex;flex-direction:column;gap:10px">
        <div class="field"><label for="i-name">Name</label><input class="inp" id="i-name" name="name" placeholder="Connor H." required></div>
        <div class="field"><label for="i-email">Email</label><input class="inp" id="i-email" name="email" type="email" required></div>
        ${S.season ? `<label class="check"><input type="checkbox" name="addSeason" checked> Add to the ${S.season.year} season</label>` : ''}
        <button class="btn" type="submit">Add invite</button></form>
      <div class="rowbtns"><button class="btn small ghost" data-act="shareLink">Share the app link</button></div></div>
    ${pending.length ? `<div class="sect"><span class="h2">Waiting to sign up (${pending.length})</span></div><div class="list">${pend}</div>` : ''}
    <div class="sect"><span class="h2">People (${pr.data.length})</span><span class="small muted">${S.season ? inSeason.size + ' in ' + S.season.year : ''}</span></div>
    <div class="list">${people}</div>`;
}

async function seasonAdmin() {
  if (!can('settings')) return '<div class="card plain muted">You do not have the Season settings privilege.</div>';
  const s = S.season;
  const yearNext = (S.seasons[0]?.year || new Date().getFullYear()) + (S.seasons.length ? 1 : 0);
  const create = `<div class="card plain"><div class="h2">${s ? 'Start another season' : 'Create the first season'}</div>
    <form data-form="newseason" style="display:flex;gap:10px;align-items:flex-end">
      <div class="field" style="flex:1"><label for="ns-y">Year</label><input class="inp" id="ns-y" name="year" type="number" value="${yearNext}" min="2020" max="2100" required></div>
      <button class="btn" type="submit">Create</button></form></div>`;
  if (!s) return create;
  const pc = await S.sb.from('v_pot_check').select('*').eq('season_id', s.id).maybeSingle();
  const pot = pc.data;
  const potTxt = !pot ? 'No races yet' : pot.ok ? `Pots add up to 100% across ${pot.races} races ✓` : `Pots total ${Number(pot.total_pct).toFixed(4)}% across ${pot.races} races`;
  const mins = (() => { const v = String(s.pick_deadline_before_fp1 || '00:00:00'); const m = v.match(/(\d+):(\d+)/); return m ? (+m[1]) * 60 + (+m[2]) : 0; })();
  return `<div class="card plain"><div class="h2">${s.year} season settings</div>
    <form data-form="season" style="display:flex;flex-direction:column;gap:12px">
      <div class="grid2"><div class="field"><label for="s-buy">Buy-in per owner ($)</label><input class="inp" id="s-buy" name="buy_in" type="number" step="0.01" value="${s.buy_in}"></div>
        <div class="field"><label for="s-pk">Picks per owner</label><input class="inp" id="s-pk" name="picks" type="number" min="1" max="10" value="${s.picks_per_owner}"></div></div>
      <div class="field"><label for="s-pod">Podium prizes, 1st / 2nd / 3rd ($, comma separated)</label><input class="inp" id="s-pod" name="podium" value="${(s.podium_prizes || []).join(', ')}"></div>
      <div class="grid2"><div class="field"><label for="s-min">Race pot min (% of purse)</label><input class="inp" id="s-min" name="pmin" type="number" step="0.01" value="${s.pot_min_pct}"></div>
        <div class="field"><label for="s-max">Race pot max (%)</label><input class="inp" id="s-max" name="pmax" type="number" step="0.01" value="${s.pot_max_pct}"></div></div>
      <div class="field"><label for="s-step">Pot rounding</label><select class="inp" id="s-step" name="pstep">${[['1', 'Whole percents'], ['0.5', 'Halves (0.5)'], ['0.25', 'Quarters (0.25)'], ['0.01', 'Any decimal (0.01)']].map(([v, l]) => `<option value="${v}" ${Number(s.pot_step) === Number(v) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label for="s-mult">Multipliers by sheet row (row 1 first, one per driver)</label><textarea class="inp" id="s-mult" name="mult">${(s.multipliers || []).join(' ')}</textarea></div>
      <div class="field"><label for="s-tz">Season time zone (used for deadlines)</label><select class="inp" id="s-tz" name="tz">${allTimezones().map(z => `<option ${z === s.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></div>
      <div class="field"><label for="s-fp">If a race has no deadline, lock picks this many minutes before First Practice</label><input class="inp" id="s-fp" name="fpmin" type="number" min="0" value="${mins}"></div>
      <label class="check"><input type="checkbox" name="rev_sheets" ${s.review_sheets ? 'checked' : ''}> Admin reviews each selection sheet before it goes live</label>
      <label class="check"><input type="checkbox" name="rev_results" ${s.review_results ? 'checked' : ''}> Admin reviews results before they count</label>
      <label class="check"><input type="checkbox" name="redis" ${s.redistribute_unscored_pot ? 'checked' : ''}> Move the pot of a race nobody scored in to the remaining races</label>
      <button class="btn" type="submit">Save settings</button></form></div>
    <div class="card plain"><div class="h2">Race pots</div><div class="muted small">${esc(potTxt)}</div>
      <div class="muted small">Pots are shared out at random between the min and max, then add up to exactly 100%. Only races that haven't started are changed.</div>
      <button class="btn ghost" data-act="genPots">${pot ? 'Re-roll the race pots' : 'Generate the race pots'}</button></div>
    ${create}`;
}

async function scheduleAdmin() {
  if (!can('schedule')) return '<div class="card plain muted">You do not have the Schedule privilege.</div>';
  const s = S.season;
  if (!s) return '<div class="card plain muted">Create a season first (Season tab).</div>';
  await loadRaces();
  const tz = s.timezone;
  const list = S.races.map(r => `<div class="item"><div class="head"><div><b>R${r.round} · ${esc(shortName(r.name))}</b>
      <div class="muted small">Race ${esc(fmt(r.race_start))}</div><div class="muted small">Picks lock ${esc(fmt(r.pick_deadline))}</div></div>
      <div style="text-align:right"><span class="pill ${r.status === 'final' ? 'green' : r.status === 'cancelled' ? 'red' : 'grey'}">${esc(r.status.replace('_', ' ').toUpperCase())}</span>
      <div class="mono small muted" style="margin-top:4px">${Number(r.pot_pct).toFixed(2)}%</div></div></div>
      <div class="rowbtns"><button class="btn small ghost" data-act="editRace" data-id="${r.id}">Edit</button>
      ${r.status !== 'final' ? `<button class="btn small danger" data-act="delRace" data-id="${r.id}">Delete</button>` : ''}</div></div>`).join('');
  return `<div class="card plain"><div class="h2">Load the ${s.year} calendar</div>
      <div class="muted small">Pulls the race dates and First Practice times from the public Jolpica F1 database. Races you already have are left alone. The pick deadline is set to the evening before First Practice, in ${esc(tz)}.</div>
      <form data-form="import" style="display:flex;gap:10px;align-items:flex-end">
        <div class="field" style="flex:1"><label for="im-t">Deadline time</label><input class="inp" id="im-t" name="t" type="time" value="21:30"></div>
        <button class="btn" type="submit">Load calendar</button></form></div>
    <div class="card plain"><div class="h2">Add a race by hand</div>
      <form data-form="addrace" style="display:flex;flex-direction:column;gap:10px">
        <div class="grid2"><div class="field"><label for="ar-r">Round</label><input class="inp" id="ar-r" name="round" type="number" min="1" value="${(S.races.at(-1)?.round || 0) + 1}" required></div>
          <div class="field"><label for="ar-n">Name</label><input class="inp" id="ar-n" name="name" placeholder="Abu Dhabi" required></div></div>
        <div class="field"><label for="ar-f">First Practice starts (${esc(tz)})</label><input class="inp" id="ar-f" name="fp1" type="datetime-local"></div>
        <div class="field"><label for="ar-s">Race starts (${esc(tz)})</label><input class="inp" id="ar-s" name="race" type="datetime-local"></div>
        <button class="btn ghost" type="submit">Add race</button></form></div>
    <div class="sect"><span class="h2">Races (${S.races.length})</span><span class="small muted">times shown in ${esc(viewTz())}</span></div>
    <div class="list">${list || '<div class="muted" style="padding:8px 4px">No races yet.</div>'}</div>`;
}

/* ---------- team colours ---------- */
const TEAM_COLORS = [['mercedes', '#27F4D2'], ['ferrari', '#E8002D'], ['mclaren', '#FF8000'], ['red bull', '#3671C6'], ['racing bulls', '#6692FF'], ['rb f1', '#6692FF'],
  ['alpine', '#2293D1'], ['haas', '#B6BABD'], ['audi', '#C8102E'], ['sauber', '#C8102E'], ['williams', '#64C4FF'], ['aston', '#229971'], ['cadillac', '#B8B8C8']];
const teamColor = t => { const k = String(t || '').toLowerCase(); const m = TEAM_COLORS.find(([n]) => k.includes(n)); return m ? m[1] : '#9AA0A8'; };
const tbar = t => `<span style="display:block;width:3px;height:26px;border-radius:2px;background:${teamColor(t)};flex:none"></span>`;
const fmtPts = n => (Math.round(Number(n) * 100) / 100).toString();

/* ---------- picks (owners) ---------- */
async function loadSheet(race) {
  const [rows, fs, sc, mine, season] = await Promise.all([
    S.sb.from('sheet_rows').select('row_rank,multiplier,driver_id,drivers(code,name,team)').eq('race_id', race.id).order('row_rank'),
    S.sb.from('fia_standings').select('after_round,driver_id,points').eq('season_id', race.season_id).lt('after_round', race.round).order('after_round', { ascending: false }),
    S.sb.from('season_scoring').select('*').eq('season_id', race.season_id).eq('session_type', 'race').maybeSingle(),
    S.sb.from('picks').select('row_rank').eq('race_id', race.id).eq('owner_id', S.me.user_id),
    Promise.resolve(S.season)
  ]);
  for (const r of [rows, fs, sc, mine]) if (r.error) throw r.error;
  const latest = fs.data.length ? fs.data[0].after_round : null;
  const pts = {}; fs.data.filter(x => x.after_round === latest).forEach(x => pts[x.driver_id] = Number(x.points));
  return { raceId: race.id, rows: rows.data.map(r => ({ ...r, fia: pts[r.driver_id] ?? 0 })), p1: Number((sc.data?.points_table || [12])[0]), mine: mine.data.map(x => x.row_rank).sort((a, b) => a - b) };
}
async function picksView() {
  const s = S.season;
  if (!s) return soon('Your picks');
  await loadRaces();
  const race = S.races.find(r => r.status === 'open' && r.sheet_published) || S.races.find(r => !['final', 'cancelled'].includes(r.status));
  if (!race) return `<div class="card plain"><div class="h2">Your picks</div><div class="muted">There is no race to pick for right now.</div></div>`;
  if (!race.sheet_published) return `<div class="card plain"><div class="h2">${esc(shortName(race.name))} · R${race.round}</div><div class="muted">The selection sheet isn't published yet. You'll see it here as soon as it is${race.pick_deadline ? ' (picks lock ' + esc(fmt(race.pick_deadline)) + ')' : ''}.</div></div>`;
  const need = s.picks_per_owner;
  if (!S.pc || S.pc.raceId !== race.id || S.pcStale) { S.pc = await loadSheet(race); S.sel = [...S.pc.mine]; S.pcStale = false; }
  const locked = !race.pick_deadline || new Date(race.pick_deadline) <= new Date() || race.status !== 'open';
  const byRank = Object.fromEntries(S.pc.rows.map(r => [r.row_rank, r]));
  const head = `<div class="split" style="align-items:center;padding:4px 4px 0"><div><div class="eyebrow">Round ${race.round} · your picks</div><div class="big" style="font-size:30px;margin-top:4px">${esc(shortName(race.name))}</div></div>
    ${race.pick_deadline ? (locked ? '<span class="pill grey">LOCKED</span>' : `<span class="pill" data-deadline="${esc(race.pick_deadline)}"></span>`) : ''}</div>`;
  const colHead = `<div class="eyebrow" style="display:grid;grid-template-columns:30px 1fr 52px 56px;padding:0 12px">
    <span>Row</span><span>Driver</span><span style="text-align:right">FIA pts</span><span style="text-align:right">1st pays</span></div>`;
  const rows = S.pc.rows.map((r, i) => {
    const on = S.sel.includes(r.row_rank);
    const tag = locked ? 'div' : 'button';
    return `<${tag} ${locked ? '' : `type="button" data-act="togglePick" data-row="${r.row_rank}" aria-pressed="${on}"`} class="tr" style="width:100%;border:0;color:inherit;text-align:left;grid-template-columns:30px 1fr 52px 56px;min-height:46px;cursor:${locked ? 'default' : 'pointer'};background:${on ? 'var(--you)' : i % 2 ? 'var(--row2)' : 'var(--row)'};${on ? 'box-shadow:inset 0 0 0 1px var(--brick);' : ''}">
      <span class="mono small ${on ? '' : 'muted'}" style="font-weight:700">${r.row_rank}</span>
      <span style="display:flex;align-items:center;gap:9px">${tbar(r.drivers?.team)}<span style="display:flex;flex-direction:column;gap:1px">
        <span class="nm">${esc(r.drivers?.name || '?')}${on ? ' <span style="color:var(--brick)">✓</span>' : ''}</span>
        <span class="mono" style="font-size:10px;color:${on ? 'var(--amber)' : 'var(--mute)'}">× ${Number(r.multiplier).toFixed(1)}</span></span></span>
      <span class="num muted" style="font-size:12px">${fmtPts(r.fia)}</span>
      <span class="num" style="font-weight:700;font-size:13px">${(Number(r.multiplier) * S.pc.p1).toFixed(1)}</span></${tag}>`;
  }).join('');
  const names = S.sel.map(x => (byRank[x]?.drivers?.name || '').split(' ').slice(-1)[0]).join(' · ');
  const footer = locked ? '' : `<div class="card" style="position:sticky;bottom:calc(64px + env(safe-area-inset-bottom));gap:10px;border-radius:16px">
      <div class="split" style="align-items:center"><span class="small muted">${S.sel.length ? esc(names) : 'Tap ' + need + ' rows'}</span><span class="mono small" style="color:${S.sel.length === need ? 'var(--green)' : 'var(--mute)'}">${S.sel.length} / ${need}</span></div>
      <button class="btn" data-act="savePicks" ${S.sel.length === need ? '' : 'disabled'}>${S.pc.mine.length ? 'Update picks' : 'Save picks'}</button></div>`;
  let everyone = '';
  if (locked) {
    const all = await S.sb.from('picks').select('owner_id,row_rank,profiles(display_name)').eq('race_id', race.id);
    if (!all.error && all.data.length) {
      const g = {}; all.data.forEach(p => { (g[p.owner_id] ||= { name: p.profiles?.display_name || '?', rows: [] }).rows.push(p.row_rank); });
      everyone = `<div class="sect"><span class="h2">Everyone's picks</span></div><div class="list">${Object.entries(g).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, o], i) =>
        `<div class="tr${id === S.me.user_id ? ' you' : ''}" style="grid-template-columns:1fr;padding:8px 12px;gap:2px"><span class="nm">${esc(o.name)}${id === S.me.user_id ? '<span class="tag">YOU</span>' : ''}</span>
        <span class="small muted">${o.rows.sort((a, b) => a - b).map(r => esc(byRank[r]?.drivers?.name || '?') + ' (×' + Number(byRank[r]?.multiplier).toFixed(1) + ')').join(' · ')}</span></div>`).join('')}</div>`;
    }
  }
  return `${head}<div class="muted small" style="padding:0 4px">${locked ? 'Picks are locked.' : 'Pick ' + need + ' rows. Your pick is the row, so if a driver is swapped, you keep that row and its multiplier.' + (race.pick_deadline ? ' Locks ' + esc(fmt(race.pick_deadline)) + '.' : '')}</div>
    <div class="list">${colHead}${rows}</div>${footer}${everyone}`;
}

/* ---------- admin: drivers & grid ---------- */
const JOLPICA = 'https://api.jolpi.ca/ergast/f1';
async function jolpica(path) {
  const res = await fetch(`${JOLPICA}/${path}`);
  if (!res.ok) throw new Error('The F1 data service answered with an error (' + res.status + ').');
  return (await res.json()).MRData;
}
async function gridAdmin() {
  if (!can('schedule')) return '<div class="card plain muted">You do not have the Schedule privilege.</div>';
  const s = S.season; if (!s) return '<div class="card plain muted">Create a season first.</div>';
  await loadRaces();
  const [dr, ent, fsr] = await Promise.all([
    S.sb.from('drivers').select('*').order('name'),
    S.sb.from('race_entries').select('race_id,driver_id').in('race_id', S.races.length ? S.races.map(r => r.id) : [-1]),
    S.sb.from('fia_standings').select('after_round').eq('season_id', s.id)
  ]);
  for (const r of [dr, ent, fsr]) if (r.error) throw r.error;
  const next = S.races.find(r => r.status === 'scheduled') || S.races[0];
  const onGrid = new Set(ent.data.filter(e => next && e.race_id === next.id).map(e => e.driver_id));
  const rounds = [...new Set(fsr.data.map(x => x.after_round))].sort((a, b) => a - b);
  const nMult = (s.multipliers || []).length;
  const list = dr.data.map((d, i) => `<label class="tr" style="grid-template-columns:30px 1fr;min-height:44px;gap:8px;background:${i % 2 ? 'var(--row2)' : 'var(--row)'}">
      <input type="checkbox" data-change="gridtoggle" value="${d.id}" ${onGrid.has(d.id) ? 'checked' : ''} style="width:22px;height:22px;accent-color:var(--brick)">
      <span style="display:flex;align-items:center;gap:9px">${tbar(d.team)}<span><span class="nm">${esc(d.name)}</span> <span class="mono small muted">${esc(d.code || '')}</span><div class="small muted">${esc(d.team || 'team not set')}</div></span></span></label>`).join('');
  return `<div class="card plain"><div class="h2">1 · Drivers</div>
      <div class="muted small">Loads driver names, codes and teams from the F1 data service. For a new season that isn't published yet, it uses last season's list; you can then add or untick drivers.</div>
      <form data-form="importdrivers" style="display:flex;gap:10px;align-items:flex-end"><div class="field" style="flex:1"><label for="id-y">Take drivers from</label>
        <select class="inp" id="id-y" name="year">${[s.year, s.year - 1, s.year - 2].map(y => `<option value="${y}">${y} season</option>`).join('')}</select></div><button class="btn" type="submit">Load drivers</button></form>
      <details><summary class="small muted" style="min-height:44px;display:flex;align-items:center;cursor:pointer">Add one by hand</summary>
        <form data-form="adddriver" style="display:flex;flex-direction:column;gap:10px">
          <div class="grid2"><div class="field"><label for="ad-n">Name</label><input class="inp" id="ad-n" name="name" placeholder="Rafael Camara" required></div><div class="field"><label for="ad-c">3-letter code</label><input class="inp" id="ad-c" name="code" maxlength="3" placeholder="CAM" required></div></div>
          <div class="field"><label for="ad-t">Team</label><input class="inp" id="ad-t" name="team" placeholder="Mercedes"></div><button class="btn ghost" type="submit">Add driver</button></form></details></div>
    <div class="card plain"><div class="h2">2 · Who is on the grid</div>
      <div class="muted small">Tick the drivers on the ${s.year} grid. Each tick is saved straight away to every race that hasn't had its sheet built. You need exactly ${nMult} (one per multiplier).</div>
      <div id="gridcount" class="msg" role="status">${onGrid.size} ticked · ${nMult} needed ${onGrid.size === nMult ? '✓' : ''}</div>
      <div class="list">${list || '<div class="muted small" style="padding:6px">Load the drivers first.</div>'}</div></div>
    <div class="card plain"><div class="h2">3 · FIA standings</div>
      <div class="muted small">The selection sheet is ordered by the FIA standings after the previous round. Round 0 is the starting order before the season (last season's final standings). Loaded so far: ${rounds.length ? 'after rounds ' + rounds.join(', ') : 'none'}.</div>
      <form data-form="importstandings" style="display:flex;gap:10px;align-items:flex-end"><div class="field" style="flex:1"><label for="is-r">Standings after round</label>
        <input class="inp" id="is-r" name="round" type="number" min="0" max="30" value="${Math.max(0, ...rounds) ? Math.max(...rounds) + 1 : 0}"></div><button class="btn" type="submit">Load standings</button></form></div>`;
}

function updateGridCount() {
  const n = document.querySelectorAll('input[data-change=gridtoggle]:checked').length, m = (S.season.multipliers || []).length, c = $('#gridcount');
  if (c) c.textContent = `${n} ticked · ${m} needed ${n === m ? '✓' : ''}`;
}
async function gridToggle(el) {
  const targets = S.races.filter(r => r.status === 'scheduled').map(r => r.id);
  if (!targets.length) { el.checked = !el.checked; flash('There are no upcoming races yet. Add the race calendar first (Races tab).', 'err'); return render(); }
  const did = +el.value;
  const { error } = el.checked
    ? await S.sb.from('race_entries').upsert(targets.map(race_id => ({ race_id, driver_id: did })), { onConflict: 'race_id,driver_id' })
    : await S.sb.from('race_entries').delete().in('race_id', targets).eq('driver_id', did);
  if (error) { el.checked = !el.checked; flash(error.message, 'err'); return render(); }
  updateGridCount();
}
/* ---------- admin: selection sheets ---------- */
async function sheetsAdmin() {
  if (!can('sheets')) return '<div class="card plain muted">You do not have the Selection sheets privilege.</div>';
  const s = S.season; if (!s) return '<div class="card plain muted">Create a season first.</div>';
  await loadRaces();
  const open = S.races.filter(r => !['final', 'cancelled'].includes(r.status));
  if (!open.length) return '<div class="card plain muted">No upcoming races.</div>';
  if (!open.find(r => r.id === S.sheetRace)) {
    const fs = await S.sb.from('fia_standings').select('after_round').eq('season_id', s.id).order('after_round', { ascending: false }).limit(1);
    const lastRd = fs.data?.[0]?.after_round;
    S.sheetRace = (lastRd != null && open.find(r => r.round === lastRd + 1)?.id) || open[0].id;
  }
  const sel = open.find(r => r.id === S.sheetRace);
  const [sh, ent] = await Promise.all([
    loadSheet(sel),
    S.sb.from('race_entries').select('driver_id', { count: 'exact', head: true }).eq('race_id', sel.id)
  ]);
  const nEnt = ent.count || 0, nMult = (s.multipliers || []).length;
  const table = sh.rows.map((r, i) => `<div class="tr" style="grid-template-columns:30px 1fr 56px 56px;min-height:40px;background:${i % 2 ? 'var(--row2)' : 'var(--row)'}"><span class="mono small muted">${r.row_rank}</span>
      <span style="display:flex;align-items:center;gap:9px">${tbar(r.drivers?.team)}<span class="nm">${esc(r.drivers?.name)} <span class="mono small muted">${esc(r.drivers?.code || '')}</span></span></span>
      <span class="num muted" style="font-size:12px">${fmtPts(r.fia)}</span><span class="num" style="font-size:12px">× ${Number(r.multiplier).toFixed(1)}</span></div>`).join('');
  return `<div class="card plain"><div class="field"><label for="sh-r">Race</label><select class="inp" id="sh-r" data-change="sheetrace">${open.map(r => `<option value="${r.id}" ${r.id === sel.id ? 'selected' : ''}>R${r.round} · ${esc(shortName(r.name))}</option>`).join('')}</select></div>
      <div class="rowbtns"><span class="pill ${sel.sheet_published ? 'green' : 'grey'}">${sel.sheet_published ? 'PUBLISHED' : sh.rows.length ? 'DRAFT' : 'NO SHEET YET'}</span>
        <span class="small muted">${nEnt} drivers on the grid · ${nMult} multipliers ${nEnt === nMult ? '✓' : '(these must match)'}</span></div>
      ${nEnt === 0 ? '<div class="msg err">No drivers are on the grid for this race yet. Tick them under Admin → Grid first.</div>' : ''}</div>
    <div class="card plain"><div class="h2">Build the sheet</div>
      <div class="muted small">Orders drivers by the FIA standings after round ${sel.round - 1}, with the multipliers by row. To place a driver in a particular row, list them below, like <b>CAM:22, OCO:21</b>.</div>
      <form data-form="gensheet" style="display:flex;flex-direction:column;gap:10px"><div class="field"><label for="gs-p">Pin drivers to rows (optional)</label><input class="inp" id="gs-p" name="pins" placeholder="CAM:22"></div>
        <button class="btn" type="submit">${sh.rows.length ? 'Rebuild sheet' : 'Build sheet'}</button></form></div>
    ${sh.rows.length ? `<div class="sect"><span class="h2">Preview</span><span class="small muted">${sh.rows.length} rows</span></div><div class="list">${table}</div>
      <div class="rowbtns">${sel.sheet_published ? '' : `<button class="btn" style="flex:1" data-act="publishSheet" data-id="${sel.id}">Publish to owners</button>`}</div>
      <div class="card plain"><div class="h2">Swap a driver</div><div class="muted small">A late change keeps the owners' rows and multipliers.</div>
        <form data-form="swapdriver" style="display:flex;gap:10px;align-items:flex-end"><div class="field" style="flex:1"><label for="sw-o">Out (code)</label><input class="inp" id="sw-o" name="out" maxlength="3" required></div>
          <div class="field" style="flex:1"><label for="sw-i">In (code)</label><input class="inp" id="sw-i" name="inn" maxlength="3" required></div><button class="btn" type="submit">Swap</button></form></div>` : ''}`;
}

/* ---------- race breakdown (everyone) ---------- */
const STATUS_LABEL = { classified: 'FINISHED', nc: 'NOT CLASSIFIED', dnf: 'DNF', dns: 'DNS', dq: 'DQ' };
async function raceView() {
  const s = S.season; if (!s) return soon('Race breakdown');
  await loadRaces();
  const done = S.races.filter(r => ['final', 'results_pending'].includes(r.status));
  if (!done.length) return `<div class="card plain"><div class="h2">Race breakdown</div><div class="muted">No race has results yet. The breakdown appears here after each race.</div></div>`;
  if (!done.find(r => r.id === S.raceSel)) S.raceSel = done.at(-1).id;
  const race = done.find(r => r.id === S.raceSel);
  const [sc, sr, dr, rp, ps, pk] = await Promise.all([
    S.sb.from('v_session_scores').select('driver_id,finish_position,status,effective_position,base_points,row_rank,multiplier,driver_points').eq('race_id', race.id).eq('session_type', 'race'),
    S.sb.from('sheet_rows').select('row_rank,multiplier,driver_id').eq('race_id', race.id),
    S.sb.from('drivers').select('id,code,name,team'),
    S.sb.from('v_owner_race_points').select('owner_id,display_name,points,all_owner_points,race_pot,payout').eq('race_id', race.id),
    S.sb.from('v_owner_session_points').select('owner_id,n_scoring,bonus_points').eq('race_id', race.id).eq('session_type', 'race'),
    S.sb.from('picks').select('owner_id,row_rank').eq('race_id', race.id)
  ]);
  for (const r of [sc, sr, dr, rp, ps, pk]) if (r.error) throw r.error;
  const drv = Object.fromEntries(dr.data.map(d => [d.id, d]));
  const byRow = {}; sr.data.forEach(r => byRow[r.row_rank] = r);
  const scoreByDriver = Object.fromEntries(sc.data.map(x => [x.driver_id, x]));
  const rowInfo = rank => { const r = byRow[rank]; if (!r) return null; const sd = scoreByDriver[r.driver_id]; const d = drv[r.driver_id];
    return { rank, name: d?.name || '?', team: d?.team, mult: Number(r.multiplier), pos: sd?.finish_position, status: sd?.status, base: Number(sd?.base_points || 0), pts: Number(sd?.driver_points || 0) }; };
  const bonus = Object.fromEntries(ps.data.map(x => [x.owner_id, Number(x.bonus_points)]));
  const picksBy = {}; pk.data.forEach(p => (picksBy[p.owner_id] ||= []).push(p.row_rank));
  const top = sc.data.filter(x => x.status === 'classified').sort((a, b) => a.finish_position - b.finish_position).slice(0, 6);
  const best = sc.data.filter(x => x.row_rank).sort((a, b) => Number(b.driver_points) - Number(a.driver_points))[0];
  const owners = [...rp.data].sort((a, b) => Number(b.points) - Number(a.points) || a.display_name.localeCompare(b.display_name));
  const pot = Number(owners[0]?.race_pot || 0), totalPts = Number(owners[0]?.all_owner_points || 0);
  const mine = owners.find(o => o.owner_id === S.me.user_id);
  const detail = o => { const rows = (picksBy[o.owner_id] || []).sort((a, b) => a - b).map(rowInfo).filter(Boolean);
    return `<div style="padding:4px 4px 8px;display:flex;flex-direction:column;gap:6px">${rows.map(r => `<div style="display:flex;align-items:center;gap:9px">${tbar(r.team)}
      <div style="flex:1"><div class="nm" style="font-size:13px">${esc(r.name)}</div><div class="small muted">${r.status && r.status !== 'classified' ? STATUS_LABEL[r.status] : r.pos ? 'P' + r.pos : 'no result'} · ${r.base} × ${r.mult.toFixed(1)}</div></div>
      <span class="mono" style="font-weight:700">${r.pts.toFixed(1)}</span></div>`).join('')}
      ${bonus[o.owner_id] ? `<div class="small" style="color:var(--green)">+${bonus[o.owner_id]} bonus for scoring with all picks</div>` : ''}</div>`; };
  const list = owners.map((o, i) => { const you = o.owner_id === S.me.user_id;
    return `<details class="tr${you ? ' you' : ''}" style="display:block;padding:0;${you ? '' : `background:${i % 2 ? 'var(--row2)' : 'var(--row)'}`}"><summary style="display:grid;grid-template-columns:34px 1fr 64px 70px;align-items:center;min-height:38px;padding:0 10px;cursor:pointer;list-style:none">
      <span class="pos${i === 0 && Number(o.points) > 0 ? ' top' : ''}">${i + 1}</span><span class="nm">${esc(o.display_name)}${you ? '<span class="tag">YOU</span>' : ''}</span>
      <span class="num muted" style="font-size:12px">${Number(o.points).toFixed(1)} pts</span><span class="num" style="font-weight:700">${money(o.payout)}</span></summary>${detail(o)}</details>`; }).join('');
  const sel = `<select class="inp" data-change="raceselect" aria-label="Race" style="min-height:40px">${done.map(r => `<option value="${r.id}" ${r.id === race.id ? 'selected' : ''}>R${r.round} · ${esc(shortName(r.name))}</option>`).join('')}</select>`;
  return `<div class="card"><div class="split" style="align-items:center"><div class="eyebrow">Round ${race.round} · ${race.status === 'final' ? 'Final' : 'Provisional'}</div><div style="width:150px">${sel}</div></div>
      <div class="split"><div class="big" style="font-size:36px">${esc(shortName(race.name))}</div><div style="text-align:right"><div class="eyebrow">Pot · ${totalPts.toFixed(1)} pts</div><div class="mono" style="font-weight:700;font-size:24px">${money(pot)}</div></div></div></div>
    ${race.status === 'results_pending' ? '<div class="msg">These results are provisional until the admin finalizes the race. Payouts can still change.</div>' : ''}
    ${mine ? `<div class="card" style="border-top-color:var(--amber)"><div class="split" style="align-items:center"><div><div class="eyebrow">Your race</div><div class="small muted">${Number(mine.points).toFixed(1)} points</div></div><div class="mono" style="font-size:26px;font-weight:700">${money(mine.payout)}</div></div></div>` : ''}
    <div class="card plain" style="padding:10px 12px;gap:6px"><div class="eyebrow">Top finishers</div><div style="display:flex;gap:12px;flex-wrap:wrap" class="mono small">${top.map(t => `<span style="display:inline-flex;align-items:center;gap:5px"><b>${t.finish_position}</b><i style="display:block;width:3px;height:12px;border-radius:2px;background:${teamColor(drv[t.driver_id]?.team)}"></i>${esc(drv[t.driver_id]?.code || '?')}</span>`).join('')}</div>
      ${best && Number(best.driver_points) > 0 ? `<div class="small" style="color:var(--purple)">Best pick this race: ${esc(drv[best.driver_id]?.name)} · ${Number(best.driver_points).toFixed(1)} pts (row ${best.row_rank})</div>` : ''}</div>
    <div class="sect"><span class="h2">Owners this race</span><span class="small muted">tap a row for details</span></div>
    <div class="list">${list || '<div class="muted" style="padding:8px 4px">No picks were made for this race.</div>'}</div>`;
}

/* ---------- admin: results ---------- */
async function resultsAdmin() {
  if (!can('results')) return '<div class="card plain muted">You do not have the Results privilege.</div>';
  const s = S.season; if (!s) return '<div class="card plain muted">Create a season first.</div>';
  await loadRaces();
  const list = S.races.filter(r => r.status !== 'cancelled');
  if (!list.length) return '<div class="card plain muted">No races yet.</div>';
  if (!list.find(r => r.id === S.resRace)) {
    const now = Date.now();
    S.resRace = (list.find(r => r.status !== 'final' && r.race_start && new Date(r.race_start) <= now) || list.find(r => r.status !== 'final') || list.at(-1)).id;
  }
  const race = list.find(r => r.id === S.resRace);
  const [res, ent] = await Promise.all([
    S.sb.from('results').select('driver_id,finish_position,status,raw_position_text,raw_status,needs_review,drivers(code,name,team)').eq('race_id', race.id).eq('session_type', 'race').order('finish_position'),
    S.sb.from('race_entries').select('driver_id', { count: 'exact', head: true }).eq('race_id', race.id)
  ]);
  if (res.error) throw res.error;
  const flagged = res.data.filter(r => r.needs_review).length;
  const rows = res.data.map((r, i) => `<div class="tr" style="grid-template-columns:30px 1fr auto auto;gap:8px;min-height:42px;background:${i % 2 ? 'var(--row2)' : 'var(--row)'}">
      <span class="mono small muted">${r.finish_position >= 999 ? '–' : r.finish_position}</span>
      <span style="display:flex;align-items:center;gap:9px">${tbar(r.drivers?.team)}<span><span class="nm">${esc(r.drivers?.name)}</span><div class="small muted">${esc(r.raw_status || '')}</div></span></span>
      <span class="pill ${r.status === 'classified' ? 'grey' : r.status === 'dq' ? 'red' : ''}" style="font-size:10px">${STATUS_LABEL[r.status]}${r.needs_review ? ' ⚑' : ''}</span>
      <button class="btn small ghost" style="min-height:36px;padding:0 10px" data-act="editResult" data-code="${esc(r.drivers?.code)}" data-status="${r.status}" data-pos="${r.finish_position}" data-name="${esc(r.drivers?.name)}">Edit</button></div>`).join('');
  return `<div class="card plain"><div class="field"><label for="rs-r">Race</label><select class="inp" id="rs-r" data-change="resrace">${list.map(r => `<option value="${r.id}" ${r.id === race.id ? 'selected' : ''}>R${r.round} · ${esc(shortName(r.name))} (${esc(r.status.replace('_', ' '))})</option>`).join('')}</select></div>
      <div class="rowbtns"><span class="pill ${race.status === 'final' ? 'green' : 'grey'}">${esc(race.status.replace('_', ' ').toUpperCase())}</span>
        <span class="small muted">${res.data.length} results loaded${ent.count ? ' · ' + ent.count + ' on the grid' : ''}${s.review_results ? ' · review is ON' : ' · review is OFF (finalizes itself)'}</span></div></div>
    <div class="card plain"><div class="h2">Get the results</div><div class="muted small">Loads the official classification from the F1 data service. Loading again replaces earlier rows, but your manual edits are overwritten, so edit after loading.</div>
      <form data-form="importresults"><button class="btn" type="submit">Load results for round ${race.round}</button></form></div>
    ${res.data.length ? `<div class="sect"><span class="h2">Classification</span>${flagged ? `<span class="pill red">${flagged} TO CHECK</span>` : ''}</div>
      ${flagged ? '<div class="msg">⚑ marks a driver who has a finishing position but isn\'t a clean finish. Check it, tap Edit if it needs changing, then finalize.</div>' : ''}
      <div class="list">${rows}</div>
      <div class="rowbtns">${race.status === 'final' ? '<button class="btn ghost" style="flex:1" data-act="reopenRace" data-id="' + race.id + '">Reopen (late penalty)</button>' : '<button class="btn" style="flex:1" data-act="finalizeRace" data-id="' + race.id + '" data-flagged="' + flagged + '">Finalize and pay out</button>'}</div>
      <div class="card plain"><div class="h2">After finalizing</div><div class="muted small">Load the FIA standings for this round (Grid tab) so the next sheet is ordered correctly.</div></div>` : ''}`;
}

/* ---------- actions (buttons) ---------- */
const act = {
  reload: () => location.reload(),
  async signout() { await S.sb.auth.signOut(); S.me = null; S.season = null; S.pc = null; S.seasonsLoaded = false; location.hash = '#/home'; render(); },
  authmode(el, ev) { ev.preventDefault(); authView($('#app'), el.dataset.mode); },
  async forgot(el, ev) {
    ev.preventDefault(); const email = prompt('Enter your email and we will send a reset link:'); if (!email) return;
    const r = await run(() => S.sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.origin + location.pathname }), 'Reset link sent. Check your email.');
    authView($('#app'));
  },
  async toggleSeason(el) {
    const id = el.dataset.id;
    await run(() => el.dataset.in === '1' ? S.sb.from('season_owners').delete().eq('season_id', S.season.id).eq('owner_id', id) : S.sb.from('season_owners').insert({ season_id: S.season.id, owner_id: id }));
    render();
  },
  async toggleApproved(el) {
    const ok = el.dataset.ok === '1';
    if (ok && !confirm('Block this person from the app? Their history stays.')) return;
    await run(() => S.sb.rpc('set_member_approved', { p_user: el.dataset.id, p_approved: !ok }), ok ? 'Blocked.' : 'Approved.'); render();
  },
  async renameOwner(el) {
    const n = prompt('New display name:', el.dataset.name); if (!n || n === el.dataset.name) return;
    await run(() => S.sb.rpc('rename_owner', { p_user: el.dataset.id, p_name: n }), 'Renamed.'); render();
  },
  async cancelInvite(el) { await run(() => S.sb.rpc('cancel_invite', { p_email: el.dataset.email }), 'Invite cancelled.'); render(); },
  async shareLink() {
    const url = location.origin + location.pathname;
    const text = `Join our F1 fantasy league: ${url}\nTap "Create account" and use this email address. Then add it to your home screen.`;
    if (navigator.share) { try { await navigator.share({ title: 'F1 Fantasy League', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text); flash('Link and instructions copied. Paste them into a message.', 'ok'); } catch { prompt('Copy this message:', text); }
    render();
  },
  async privileges(el) {
    const { data: p } = await S.sb.from('profiles').select('*').eq('user_id', el.dataset.id).single();
    dialog(`<form data-form="privs" data-id="${p.user_id}" style="display:flex;flex-direction:column;gap:6px">
      <div class="h2">${esc(p.display_name)} · privileges</div>
      <label class="check"><input type="checkbox" name="is_admin" ${p.is_admin ? 'checked' : ''}> Full admin (everything)</label>
      <div class="lbl">Or choose individual privileges:</div>
      ${PERMS.map(([k, l]) => `<label class="check"><input type="checkbox" name="perm" value="${k}" ${(p.permissions || []).includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}
      <div class="rowbtns" style="margin-top:6px"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-act="closeDlg">Cancel</button></div></form>`);
  },
  togglePick(el) {
    const r = +el.dataset.row; const need = S.season.picks_per_owner;
    if (S.sel.includes(r)) S.sel = S.sel.filter(x => x !== r); else if (S.sel.length < need) S.sel = [...S.sel, r]; else { flash(`You can only pick ${need}. Tap one to remove it first.`, 'err'); }
    const y = window.scrollY; render().then(() => window.scrollTo(0, y));
  },
  async savePicks() {
    const r = await run(() => S.sb.rpc('submit_picks', { p_race_id: S.pc.raceId, p_rows: [...S.sel].sort((a, b) => a - b) }), 'Picks saved.');
    S.pcStale = true; render();
  },
  async publishSheet(el) {
    if (!confirm('Publish this sheet? Owners will be able to see it and make picks.')) return;
    await run(() => S.sb.rpc('publish_sheet', { p_race_id: +el.dataset.id }), 'Sheet published. Owners can pick now.'); S.pcStale = true; render();
  },
  editResult(el) {
    dialog(`<form data-form="editresult" data-code="${esc(el.dataset.code)}" style="display:flex;flex-direction:column;gap:10px">
      <div class="h2">${esc(el.dataset.name)}</div>
      <div class="field"><label for="er-s">Result</label><select class="inp" id="er-s" name="status">${['classified', 'nc', 'dnf', 'dns', 'dq'].map(k => `<option value="${k}" ${k === el.dataset.status ? 'selected' : ''}>${STATUS_LABEL[k]}</option>`).join('')}</select></div>
      <div class="field"><label for="er-p">Finishing position (as classified)</label><input class="inp" id="er-p" name="pos" type="number" min="1" max="999" value="${el.dataset.pos}"></div>
      <div class="muted small">A DQ moves everyone behind up. A DNF or DNS never scores and doesn't move anyone up.</div>
      <div class="rowbtns"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-act="closeDlg">Cancel</button></div></form>`);
  },
  async finalizeRace(el) {
    const flagged = +el.dataset.flagged;
    if (!confirm(flagged ? `${flagged} result(s) are flagged. Finalize anyway? Payouts will be calculated.` : 'Finalize this race? Payouts will be calculated and counted in the standings.')) return;
    await run(() => S.sb.rpc('finalize_race', { p_race_id: +el.dataset.id, p_acknowledge_reviews: flagged > 0 }), 'Race finalized.'); render();
  },
  async reopenRace(el) {
    if (!confirm('Reopen this race so results can be corrected? Standings will treat it as provisional until you finalize again.')) return;
    await run(() => S.sb.rpc('reopen_race', { p_race_id: +el.dataset.id }), 'Race reopened.'); render();
  },
  closeDlg: closeDialog,
  async genPots() {
    if (!confirm('Generate random race pots for the races that have not started? Existing pots on those races are replaced.')) return;
    await run(() => S.sb.rpc('generate_pots', { p_season_id: S.season.id }), 'Race pots generated.'); render();
  },
  async delRace(el) { if (!confirm('Delete this race, its sheet and any picks?')) return; await run(() => S.sb.from('races').delete().eq('id', el.dataset.id), 'Race deleted.'); render(); },
  editRace(el) {
    const r = S.races.find(x => x.id === +el.dataset.id); const tz = S.season.timezone;
    dialog(`<form data-form="editrace" data-id="${r.id}" style="display:flex;flex-direction:column;gap:10px">
      <div class="h2">Edit round ${r.round}</div>
      <div class="field"><label for="er-n">Name</label><input class="inp" id="er-n" name="name" value="${esc(r.name)}" required></div>
      <div class="field"><label for="er-f">First Practice (${esc(tz)})</label><input class="inp" id="er-f" name="fp1" type="datetime-local" value="${toLocalInput(r.fp1_start, tz)}"></div>
      <div class="field"><label for="er-r">Race start (${esc(tz)})</label><input class="inp" id="er-r" name="race" type="datetime-local" value="${toLocalInput(r.race_start, tz)}"></div>
      <div class="field"><label for="er-d">Picks lock (${esc(tz)})</label><input class="inp" id="er-d" name="dl" type="datetime-local" value="${toLocalInput(r.pick_deadline, tz)}"></div>
      <div class="field"><label for="er-p">Race pot (% of purse)</label><input class="inp" id="er-p" name="pot" type="number" step="0.0001" value="${r.pot_pct}"></div>
      <div class="rowbtns"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-act="closeDlg">Cancel</button></div></form>`);
  }
};

/* ---------- forms ---------- */
const forms = {
  async signin(f) {
    const d = new FormData(f);
    const { error } = await S.sb.auth.signInWithPassword({ email: d.get('email').trim(), password: d.get('password') });
    if (error) { flash(error.message.includes('Invalid login') ? 'Wrong email or password.' : error.message, 'err'); authView($('#app')); }
  },
  async signup(f) {
    const d = new FormData(f);
    const { data, error } = await S.sb.auth.signUp({ email: d.get('email').trim(), password: d.get('password'), options: { data: { display_name: (d.get('name') || '').trim() } } });
    if (error) { flash(error.message, 'err'); authView($('#app'), 'create'); return; }
    if (!data.session) { flash('Account created. Check your email to confirm it, then sign in.', 'ok'); authView($('#app')); }
  },
  async importdrivers(f) {
    const year = +new FormData(f).get('year');
    let st; try { st = (await jolpica(`${year}/driverStandings.json?limit=100`)).StandingsTable.StandingsLists[0]?.DriverStandings || []; } catch (e) { flash(e.message, 'err'); return render(); }
    if (!st.length) { flash(`The ${year} driver list isn't available yet. Try last season, or add drivers by hand.`, 'err'); return render(); }
    const rows = st.filter(x => x.Driver.code).map(x => ({ code: x.Driver.code, name: `${x.Driver.givenName} ${x.Driver.familyName}`, team: x.Constructors?.at(-1)?.name || null }));
    const r = await run(() => S.sb.from('drivers').upsert(rows, { onConflict: 'code' }), `Loaded ${rows.length} drivers.`); render();
  },
  async adddriver(f) {
    const d = new FormData(f);
    await run(() => S.sb.from('drivers').upsert({ code: d.get('code').trim().toUpperCase(), name: d.get('name').trim(), team: d.get('team').trim() || null }, { onConflict: 'code' }), 'Driver saved.'); render();
  },
  async savegrid(f) {
    const ids = new FormData(f).getAll('d').map(Number); const s = S.season;
    if (ids.length !== (s.multipliers || []).length && !confirm(`You ticked ${ids.length} drivers but there are ${s.multipliers.length} multipliers. A sheet can't be built until they match. Save anyway?`)) return;
    const targets = S.races.filter(r => r.status === 'scheduled').map(r => r.id);
    if (!targets.length) { flash('There are no upcoming races to apply this to. Add the calendar first.', 'err'); return render(); }
    const del = await S.sb.from('race_entries').delete().in('race_id', targets);
    if (del.error) { flash(del.error.message, 'err'); return render(); }
    const rows = targets.flatMap(rid => ids.map(did => ({ race_id: rid, driver_id: did })));
    await run(() => S.sb.from('race_entries').insert(rows), `Grid saved to ${targets.length} races.`); render();
  },
  async importstandings(f) {
    const round = +new FormData(f).get('round'); const s = S.season;
    let list; try {
      const path = round === 0 ? `${s.year - 1}/driverStandings.json?limit=100` : `${s.year}/${round}/driverStandings.json?limit=100`;
      list = (await jolpica(path)).StandingsTable.StandingsLists[0]?.DriverStandings || [];
    } catch (e) { flash(e.message, 'err'); return render(); }
    if (!list.length) { flash(`No standings are published for ${round === 0 ? 'last season' : 'round ' + round} yet.`, 'err'); return render(); }
    const known = new Set((await S.sb.from('drivers').select('code')).data.map(d => d.code));
    const rows = list.filter(x => known.has(x.Driver.code)).map(x => ({ code: x.Driver.code, points: Number(x.points), tiebreak_points: Number(x.points) === 0 ? 1 / Number(x.position) : 0 }));
    const skipped = list.length - rows.length;
    await run(() => S.sb.rpc('import_fia_standings', { p_season_id: s.id, p_after_round: round, p_rows: rows }), `Loaded standings after round ${round} for ${rows.length} drivers${skipped ? ` (${skipped} not on your driver list were skipped)` : ''}.`); render();
  },
  async gensheet(f) {
    const pins = {}; const txt = (new FormData(f).get('pins') || '').trim();
    if (txt) for (const part of txt.split(/[,\s]+/).filter(Boolean)) { const [c, r] = part.split(':'); if (!c || !+r) { flash('Pins look like CAM:22, OCO:21', 'err'); return render(); } pins[c.toUpperCase()] = +r; }
    const race = S.races.find(r => r.id === S.sheetRace);
    const have = await S.sb.from('picks').select('owner_id', { count: 'exact', head: true }).eq('race_id', race.id);
    const replace = (have.count || 0) > 0;
    if (replace && !confirm('Owners have already picked for this race. Rebuilding the sheet clears their picks. Continue?')) return;
    const r = await run(() => S.sb.rpc('generate_sheet', { p_race_id: race.id, p_forced: pins, p_replace: replace }), 'Sheet built. Check the preview, then publish.'); S.pcStale = true; render();
  },
  async swapdriver(f) {
    const d = new FormData(f);
    await run(() => S.sb.rpc('replace_driver', { p_race_id: S.sheetRace, p_out_code: d.get('out').trim().toUpperCase(), p_in_code: d.get('inn').trim().toUpperCase() }), 'Driver swapped.'); S.pcStale = true; render();
  },
  async importresults(f) {
    const race = S.races.find(r => r.id === S.resRace);
    let list; try { list = (await jolpica(`${S.season.year}/${race.round}/results.json?limit=100`)).RaceTable.Races[0]?.Results || []; } catch (e) { flash(e.message, 'err'); return render(); }
    if (!list.length) { flash(`No results are published for round ${race.round} yet.`, 'err'); return render(); }
    const known = new Set((await S.sb.from('drivers').select('code')).data.map(d => d.code));
    const missing = list.filter(x => !known.has(x.Driver.code)).map(x => x.Driver.code);
    if (missing.length) { flash(`These drivers aren't in your driver list: ${missing.join(', ')}. Add them under Grid, then load again.`, 'err'); return render(); }
    const rows = list.map(x => ({ code: x.Driver.code, position: +x.position, position_text: x.positionText, status: x.status }));
    await run(() => S.sb.rpc('import_race_results', { p_race_id: race.id, p_rows: rows, p_session: 'race' }), `Loaded ${rows.length} results.`); render();
  },
  async editresult(f) {
    const d = new FormData(f);
    await run(() => S.sb.rpc('set_result', { p_race_id: S.resRace, p_code: f.dataset.code, p_status: d.get('status'), p_position: +d.get('pos') || null, p_session: 'race' }), 'Result updated.');
    closeDialog(); render();
  },
  async newpw(f) {
    const { error } = await S.sb.auth.updateUser({ password: new FormData(f).get('password') });
    if (error) { flash(error.message, 'err'); } else { S.recovery = false; flash('Password updated.', 'ok'); }
    render();
  },
  async profile(f) {
    const d = new FormData(f);
    const r = await run(() => S.sb.from('profiles').update({ display_name: d.get('name').trim(), timezone: d.get('tz'), notify_email: d.has('email'), notify_push: d.has('push') }).eq('user_id', S.me.user_id), 'Saved.');
    if (r) await loadMe(); render();
  },
  async invite(f) {
    const d = new FormData(f);
    const r = await run(() => S.sb.rpc('invite_owner', { p_email: d.get('email'), p_name: d.get('name'), p_season_id: d.has('addSeason') && S.season ? S.season.id : null }));
    if (r) flash(r.data === 'joined' ? 'They already had an account. They are approved now.' : 'Invite saved. Now send them the app link (button below).', 'ok');
    render();
  },
  async privs(f) {
    const d = new FormData(f);
    await run(() => S.sb.rpc('set_permissions', { p_user: f.dataset.id, p_is_admin: d.has('is_admin'), p_permissions: d.getAll('perm') }), 'Privileges saved.');
    closeDialog(); render();
  },
  async newseason(f) {
    const year = +new FormData(f).get('year');
    const r = await run(() => S.sb.from('seasons').insert({ year }).select().single(), `${year} season created.`);
    if (r) { localStorage.setItem('seasonId', r.data.id); S.season = null; S.seasonsLoaded = false; }
    render();
  },
  async season(f) {
    const d = new FormData(f); const s = S.season;
    const mult = d.get('mult').split(/[\s,]+/).filter(Boolean).map(Number);
    if (mult.some(isNaN) || !mult.length) { flash('Multipliers must be numbers.', 'err'); return render(); }
    const patch = {
      buy_in: +d.get('buy_in'), picks_per_owner: +d.get('picks'), podium_prizes: d.get('podium').split(/[\s,]+/).filter(Boolean).map(Number),
      pot_min_pct: +d.get('pmin'), pot_max_pct: +d.get('pmax'), pot_step: +d.get('pstep'), multipliers: mult, timezone: d.get('tz'),
      pick_deadline_before_fp1: `${+d.get('fpmin') || 0} minutes`,
      review_sheets: d.has('rev_sheets'), review_results: d.has('rev_results'), redistribute_unscored_pot: d.has('redis')
    };
    const r = await run(() => S.sb.from('seasons').update(patch).eq('id', s.id).select().single(), 'Settings saved.');
    if (r) S.season = r.data; render();
  },
  async import(f) {
    const hhmm = new FormData(f).get('t') || '21:30'; const s = S.season;
    let races;
    try {
      const res = await fetch(`https://api.jolpi.ca/ergast/f1/${s.year}.json?limit=100`);
      if (!res.ok) throw new Error('The calendar service answered with an error (' + res.status + ').');
      races = (await res.json()).MRData.RaceTable.Races;
    } catch (e) { flash(`Could not load the calendar: ${e.message}. You can add races by hand below.`, 'err'); return render(); }
    if (!races.length) { flash(`No ${s.year} calendar has been published yet. Try again later, or add races by hand.`, 'err'); return render(); }
    await loadRaces(); const have = new Set(S.races.map(r => r.round));
    const rows = races.filter(x => !have.has(+x.round)).map(x => {
      const fp1 = x.FirstPractice ? `${x.FirstPractice.date}T${x.FirstPractice.time || '00:00:00Z'}` : null;
      const race = `${x.date}T${x.time || '00:00:00Z'}`;
      return { season_id: s.id, round: +x.round, name: x.raceName, fp1_start: fp1 ? new Date(fp1).toISOString() : null, race_start: new Date(race).toISOString(), pick_deadline: fp1 ? eveningBefore(new Date(fp1).toISOString(), s.timezone, hhmm) : null };
    });
    if (!rows.length) { flash('All of those races are already loaded.', 'ok'); return render(); }
    await run(() => S.sb.from('races').insert(rows), `Added ${rows.length} races. Next: generate the race pots on the Season tab.`); render();
  },
  async addrace(f) {
    const d = new FormData(f); const tz = S.season.timezone; const fp1 = fromLocalInput(d.get('fp1'), tz);
    await run(() => S.sb.from('races').insert({ season_id: S.season.id, round: +d.get('round'), name: d.get('name').trim(), fp1_start: fp1, race_start: fromLocalInput(d.get('race'), tz), pick_deadline: fp1 ? eveningBefore(fp1, tz, '21:30') : null }), 'Race added.'); render();
  },
  async editrace(f) {
    const d = new FormData(f); const tz = S.season.timezone;
    await run(() => S.sb.from('races').update({ name: d.get('name').trim(), fp1_start: fromLocalInput(d.get('fp1'), tz), race_start: fromLocalInput(d.get('race'), tz), pick_deadline: fromLocalInput(d.get('dl'), tz), pot_pct: +d.get('pot') || 0 }).eq('id', f.dataset.id), 'Race saved.');
    closeDialog(); render();
  }
};

/* ---------- event wiring ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const fn = act[el.dataset.act]; if (fn) { if (el.tagName === 'A') e.preventDefault(); fn(el, e); }
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault();
  const fn = forms[f.dataset.form]; if (!fn) return;
  const btn = f.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
  try { await fn(f); } catch (err) { flash(err.message || String(err), 'err'); render(); }
});
document.addEventListener('change', e => {
  const el = e.target.closest('[data-change]'); if (!el) return;
  if (el.dataset.change === 'gridtoggle') { gridToggle(el); return; }
  if (el.dataset.change === 'raceselect') { S.raceSel = +el.value; render(); return; }
  if (el.dataset.change === 'resrace') { S.resRace = +el.value; render(); return; }
  if (el.dataset.change === 'sheetrace') { S.sheetRace = +el.value; render(); return; }
  if (el.dataset.change === 'season') { S.pc = null; localStorage.setItem('seasonId', el.value); S.season = S.seasons.find(s => s.id === +el.value); loadRaces().then(render); }
});
boot();
