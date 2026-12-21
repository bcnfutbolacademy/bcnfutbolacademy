// BCN Fútbol Academy — shared portal helpers (owner + player)
// Requires @supabase/supabase-js v2 UMD loaded before this file.
(function () {
    const SUPABASE_URL  = 'https://zixwfpkisslcejlehmpm.supabase.co';
    const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InppeHdmcGtpc3NsY2VqbGVobXBtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxMjg1MDUsImV4cCI6MjA5MTcwNDUwNX0.md_A1PKKY6Vmai7gzcPa_QxwbZJolg9iwpeBUAOcuxk';
    const EDGE_BASE     = SUPABASE_URL + '/functions/v1';
    const TZ            = 'America/Chicago';

    const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });

    // Package names for keys that may not be in booking_types
    const PROGRAM_LABEL = {
        individual: 'Individual', indhg: 'Individual', indapc: 'Individual',
        group: 'Group', winter: 'Winter', winteru8: 'Winter', winteru13: 'Winter', winterrec: 'Winter',
        summer: 'Summer Dev', preseason: 'Preseason Lab', other: 'Other',
    };
    function programOfKey(key) {
        const p = String(key || '').split('-')[0];
        if (p.startsWith('ind')) return 'individual';
        if (p.startsWith('winter')) return 'winter';
        return ['group', 'summer', 'preseason'].includes(p) ? p : 'other';
    }

    // ── Auth ────────────────────────────────────────────────────────────────
    async function getProfile() {
        const { data: { session } } = await sb.auth.getSession();
        if (!session) return null;
        const { data: profile } = await sb.from('profiles')
            .select('id,email,full_name,role').eq('id', session.user.id).maybeSingle();
        return {
            session,
            user: session.user,
            email: (session.user.email || '').toLowerCase(),
            role: profile?.role || 'player',
            full_name: profile?.full_name || '',
        };
    }

    // Guard a page. role = 'owner' | 'player' | null (any signed-in user)
    async function requireAuth(role) {
        const me = await getProfile();
        if (!me) { location.replace('login.html?next=' + encodeURIComponent(location.pathname.split('/').pop())); return null; }
        if (role === 'owner' && me.role !== 'owner') { location.replace('player.html'); return null; }
        return me;
    }

    async function signOut() {
        await sb.auth.signOut();
        location.replace('login.html');
    }

    // ── Edge function: BCN calendar (owner actions send the login token) ────
    async function calFn(body) {
        const { data: { session } } = await sb.auth.getSession();
        const res = await fetch(`${EDGE_BASE}/calendar`, {
            method: 'POST',
            headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + (session?.access_token || SUPABASE_ANON), 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || out.error) throw new Error(out.error || ('HTTP ' + res.status));
        return out;
    }

    // Sessions + attendees from the calendar tables, flattened to one item per player.
    // Item shape: { uid, sessionId, title, start, end, status, attendance, program, location,
    //              capacity, attendees:[{name,email}], token, bookingId, source }
    const programOfPrefixes = (prefixes) => programOfKey(((prefixes || [])[0] || 'other') + '-0');
    function flattenSessions(rows, { includeEmpty = false } = {}) {
        const out = [];
        (rows || []).forEach(cs => {
            const base = {
                sessionId: cs.id, title: cs.title, start: cs.starts_at, end: cs.ends_at, location: cs.location,
                capacity: cs.capacity, program: programOfPrefixes(cs.prefixes), prefixes: cs.prefixes,
                sessionStatus: cs.status, ruleId: cs.rule_id, eventTypeId: cs.id,
            };
            const live = (cs.session_bookings || []).filter(b => b.status !== 'cancelled');
            live.forEach(b => out.push({
                ...base, uid: b.id, status: cs.status === 'cancelled' ? 'cancelled' : 'accepted', attendance: b.status,
                attendees: [{ name: b.player_name, email: b.email }], token: b.manage_token, bookingId: b.booking_id, source: b.source,
            }));
            if (!live.length && includeEmpty && cs.status === 'scheduled') out.push({ ...base, uid: 'empty:' + cs.id, status: 'accepted', attendees: [] });
        });
        return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
    }
    const SESSION_SELECT = 'id,title,location,starts_at,ends_at,capacity,status,prefixes,rule_id,session_bookings(id,email,player_name,status,booking_id,manage_token,source)';

    // ── Formatting ──────────────────────────────────────────────────────────
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = {
        date: (d) => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' }),
        day: (d) => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }),
        longDay: (d) => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }),
        time: (d) => new Date(d).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }),
        dayNum: (d) => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, day: 'numeric' }),
        mon: (d) => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, month: 'short' }),
        money: (n) => '$' + Math.round(n || 0).toLocaleString('en-US'),
        money2: (n) => '$' + (n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    };
    // "$440" / "440.00" / 440 → 440
    const parseMoney = (v) => {
        if (typeof v === 'number') return v;
        const n = parseFloat(String(v || '').replace(/[^0-9.]/g, ''));
        return isNaN(n) ? 0 : n;
    };
    // Y-M-D key in academy timezone
    const dayKey = (d) => {
        const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
        return p; // YYYY-MM-DD
    };
    // Hours+minutes in academy timezone, as decimal hours
    const tzHours = (d) => {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(d));
        const h = +parts.find(p => p.type === 'hour').value % 24;
        const m = +parts.find(p => p.type === 'minute').value;
        return h + m / 60;
    };

    function toast(msg, isErr) {
        let t = document.getElementById('toast');
        if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
        t.textContent = msg;
        t.className = isErr ? 'err' : '';
        t.style.display = 'block';
        clearTimeout(t._h);
        t._h = setTimeout(() => (t.style.display = 'none'), 3200);
    }

    function drawer(html) {
        closeDrawer();
        const o = document.createElement('div');
        o.className = 'overlay';
        o.id = 'drawer-overlay';
        o.innerHTML = `<div class="drawer" role="dialog" aria-modal="true">${html}</div>`;
        o.addEventListener('click', e => { if (e.target === o) closeDrawer(); });
        document.body.appendChild(o);
        o.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeDrawer));
        document.addEventListener('keydown', escClose);
        return o.querySelector('.drawer');
    }
    function escClose(e) { if (e.key === 'Escape') closeDrawer(); }
    function closeDrawer() {
        document.getElementById('drawer-overlay')?.remove();
        document.removeEventListener('keydown', escClose);
    }

    const loader = (txt = 'Loading…') => `<div class="loader"><i class="fas fa-spinner fa-spin"></i>${esc(txt)}</div>`;
    const stars = (n) => n ? `<span class="stars">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>` : '';
    const statusPill = (s) => {
        const v = String(s || '').toLowerCase();
        if (v === 'cancelled' || v === 'rejected') return '<span class="pill red">Cancelled</span>';
        if (v === 'unconfirmed' || v === 'pending') return '<span class="pill yellow">Pending</span>';
        return '';
    };

    function downloadCSV(filename, rows) {
        const csv = rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = filename;
        a.click();
    }

    // Sidebar hash router: <a data-view="x" href="#x">
    function router(views, fallback) {
        const go = () => {
            const v = (location.hash || '#' + fallback).slice(1).split('?')[0];
            const view = views[v] ? v : fallback;
            document.querySelectorAll('.p-nav a').forEach(a => a.classList.toggle('active', a.dataset.view === view));
            window.scrollTo(0, 0);
            views[view]();
        };
        window.addEventListener('hashchange', go);
        go();
    }


    // ── Password: offered once after the first email-link login, and from the sidebar ──
    function passwordDialog(me, firstTime) {
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><h2>${firstTime ? 'Set a password?' : 'Set or change your password'}</h2>
                <p class="muted small" style="margin:.25rem 0 0">${firstTime
                    ? 'Optional. With a password you can log in straight away, without waiting for an email link.'
                    : 'Log in with this password next time, or keep using email links.'}</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            <section><form id="pw-form">
                <div class="field"><label>Email</label><input class="inp" value="${esc(me.email)}" readonly autocomplete="username"></div>
                <div class="field"><label>New password</label><input class="inp" name="pw" type="password" minlength="8" required autocomplete="new-password" placeholder="At least 8 characters"></div>
                <div class="field"><label>Repeat password</label><input class="inp" name="pw2" type="password" minlength="8" required autocomplete="new-password"></div>
                <p class="small" id="pw-err" style="color:#b91c1c;min-height:1.2em;margin:.2rem 0 .6rem"></p>
                <div class="row">
                    <button class="btn btn-primary" type="submit"><i class="fas fa-lock"></i>Save password</button>
                    ${firstTime ? '<button class="btn btn-ghost" type="button" id="pw-later">Not now</button>' : ''}
                </div>
            </form></section>`);
        const done = () => sb.auth.updateUser({ data: { password_prompted: true } }).catch(() => {});
        d.querySelector('#pw-later')?.addEventListener('click', () => { done(); closeDrawer(); });
        d.querySelector('#pw-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target, err = d.querySelector('#pw-err');
            if (f.pw.value !== f.pw2.value) { err.textContent = 'The two passwords do not match.'; return; }
            const btn = f.querySelector('button[type=submit]'); btn.disabled = true; err.textContent = '';
            const { error } = await sb.auth.updateUser({ password: f.pw.value, data: { password_set: true, password_prompted: true } });
            btn.disabled = false;
            if (error) { err.textContent = error.message; return; }
            closeDrawer(); toast('Password saved — you can use it next time you log in');
        });
    }
    // ── Settings: account email + password ──────────────────────────────────
    function settingsDialog(me) {
        const md = me.user?.user_metadata || {};
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><h2>Settings</h2><p class="muted small" style="margin:.25rem 0 0">Your account at BCN Fútbol Academy.</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            <section><h3>Account</h3>
                <div class="field"><label>Email</label><input class="inp" value="${esc(me.email)}" readonly autocomplete="username"></div>
                ${me.role === 'owner' ? '' : '<p class="small muted" style="margin:.3rem 0 0">This is the email your packages and bookings are linked to. To use a different one, <a class="text-primary" href="contact.html">contact the academy</a>.</p>'}
            </section>
            <section><h3>Password</h3>
                <p class="small muted" style="margin:-.2rem 0 .6rem">${md.password_set ? 'Change the password you use to log in.' : 'Set a password to log in without waiting for an email link. Email links keep working too.'}</p>
                <form id="st-pw">
                    <div class="field"><label>New password</label><input class="inp" name="pw" type="password" minlength="8" required autocomplete="new-password" placeholder="At least 8 characters"></div>
                    <div class="field"><label>Repeat password</label><input class="inp" name="pw2" type="password" minlength="8" required autocomplete="new-password"></div>
                    <p class="small" id="st-err" style="color:#b91c1c;min-height:1.2em;margin:.2rem 0 .6rem"></p>
                    <button class="btn btn-primary" type="submit"><i class="fas fa-lock"></i>${md.password_set ? 'Change password' : 'Set password'}</button>
                </form>
            </section>`);
        d.querySelector('#st-pw').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target, err = d.querySelector('#st-err');
            if (f.pw.value !== f.pw2.value) { err.textContent = 'The two passwords do not match.'; return; }
            const btn = f.querySelector('button[type=submit]'); btn.disabled = true; err.textContent = '';
            const { data, error } = await sb.auth.updateUser({ password: f.pw.value, data: { password_set: true, password_prompted: true } });
            btn.disabled = false;
            if (error) { err.textContent = error.message; return; }
            if (data?.user && me.user) me.user.user_metadata = data.user.user_metadata;
            closeDrawer(); toast('Password saved');
        });
    }
    function offerPassword(me) {
        const md = me.user?.user_metadata || {};
        if (!md.password_set && !md.password_prompted) setTimeout(() => passwordDialog(me, true), 600);
    }

    // ── Owner: change a package's sessions (and expiry) ─────────────────────
    function editPackage(b, { name, hasExpiry, onSaved }) {
        const unlimited = b.sessions_total === null && b.sessions_remaining === null;
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><h2>Edit package</h2><p class="muted small" style="margin:.25rem 0 0">${esc(name)} · ${esc(b.player_name || b.email)} · bought ${fmt.date(b.created_at)}</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            <section><form id="pk-form" class="grid g-2">
                ${unlimited ? '<p class="small muted" style="grid-column:1/-1">This is an unlimited package; it has no session count.</p>' : `
                <div class="field"><label>Sessions left</label><input class="inp" name="left" type="number" min="0" step="1" required value="${b.sessions_remaining ?? 0}"></div>
                <div class="field"><label>Total sessions</label><input class="inp" name="total" type="number" min="0" step="1" required value="${b.sessions_total ?? 0}"></div>`}
                ${hasExpiry ? `<label class="small" style="grid-column:1/-1;display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="exempt" ${b.expiry_exempt ? 'checked' : ''}> Never expires (ignore the 30/60/90-day limit)</label>` : ''}
                <p class="small" id="pk-err" style="grid-column:1/-1;color:#b91c1c;min-height:1.2em;margin:0"></p>
                <div style="grid-column:1/-1" class="row"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save</button></div>
            </form></section>`);
        d.querySelector('#pk-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target, err = d.querySelector('#pk-err'), patch = {};
            if (!unlimited) {
                const left = parseInt(f.left.value, 10), total = parseInt(f.total.value, 10);
                if (!(left >= 0) || !(total >= 0)) { err.textContent = 'Use whole numbers, 0 or more.'; return; }
                if (left > total) { err.textContent = 'Sessions left can\'t be more than the total.'; return; }
                patch.sessions_remaining = left; patch.sessions_total = total;
            }
            if (hasExpiry) patch.expiry_exempt = f.exempt.checked;
            if (!Object.keys(patch).length) { closeDrawer(); return; }
            const { error } = await sb.from('bookings').update(patch).eq('id', b.id);
            if (error) { err.textContent = error.message; return; }
            Object.assign(b, patch);
            closeDrawer(); toast('Package updated');
            onSaved && onSaved(b);
        });
    }

    window.BCN = {
        sb, calFn, flattenSessions, SESSION_SELECT, programOfPrefixes, TZ, esc, fmt, parseMoney, dayKey, tzHours, toast, drawer, closeDrawer, loader, stars,
        statusPill, downloadCSV, router, requireAuth, getProfile, signOut, programOfKey, PROGRAM_LABEL,
        passwordDialog, settingsDialog, offerPassword, editPackage,
    };
})();
