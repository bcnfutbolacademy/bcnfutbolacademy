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

    window.BCN = {
        sb, calFn, flattenSessions, SESSION_SELECT, programOfPrefixes, TZ, esc, fmt, parseMoney, dayKey, tzHours, toast, drawer, closeDrawer, loader, stars,
        statusPill, downloadCSV, router, requireAuth, getProfile, signOut, programOfKey, PROGRAM_LABEL,
    };
})();
