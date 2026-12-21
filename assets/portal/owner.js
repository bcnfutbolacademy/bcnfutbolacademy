// BCN Fútbol Academy — Owner portal
(async function () {
    const { sb, calFn, flattenSessions, SESSION_SELECT, esc, fmt, parseMoney, dayKey, tzHours, toast, drawer, closeDrawer,
            loader, stars, statusPill, downloadCSV, router, programOfKey } = BCN;
    const view = document.getElementById('view');

    const me = await BCN.requireAuth('owner');
    if (!me) return;
    document.getElementById('shell').style.visibility = 'visible';
    window.__me = me;
    BCN.offerPassword(me);

    const PROGRAMS = ['individual', 'group', 'winter', 'summer', 'preseason', 'other'];
    const PROGRAM_NAME = { individual: 'Individual', group: 'Group', winter: 'Winter Training', summer: 'Summer Development', preseason: 'Preseason Lab', other: 'Other' };
    const PROGRAM_COLOR = { individual: '#449b18', group: '#111827', winter: '#2563eb', summer: '#f59e0b', preseason: '#7c3aed', other: '#6b7280' };

    // ── Data cache ──────────────────────────────────────────────────────────
    const D = { bookings: null, types: [], crm: [], notes: [], plans: [], codes: [], redemptions: [], calCache: {}, rules: [], blocks: [], settings: null };

    async function loadCore(force) {
        if (D.bookings && !force) return;
        const [b, t, c, n, p, dc, dr] = await Promise.all([
            sb.from('bookings').select('*').order('created_at', { ascending: false }),
            sb.from('booking_types').select('*').order('sort_order'),
            sb.from('crm_contacts').select('*'),
            sb.from('session_notes').select('*'),
            sb.from('session_plans').select('*').order('plan_date', { ascending: false }),
            sb.from('discount_codes').select('*').order('created_at', { ascending: false }),
            sb.from('discount_redemptions').select('*').order('created_at', { ascending: false }),
        ]);
        const err = [b, t, c, n, p, dc, dr].find(r => r.error);
        if (err) throw new Error(err.error.message + ' — did you run the portal SQL migration?');
        D.bookings = b.data; D.types = t.data; D.crm = c.data; D.notes = n.data; D.plans = p.data; D.codes = dc.data; D.redemptions = dr.data;
    }

    // Sessions in a time range from BCN's own calendar (one item per player; empty owner-made sessions included)
    async function calRange(fromISO, toISO, force) {
        const k = fromISO + '|' + toISO;
        if (!D.calCache[k] || force) {
            const { data, error } = await sb.from('cal_sessions').select(SESSION_SELECT)
                .gte('starts_at', fromISO).lt('starts_at', toISO).neq('status', 'cancelled').order('starts_at');
            if (error) throw new Error(error.message);
            D.calCache[k] = flattenSessions(data, { includeEmpty: true });
        }
        return D.calCache[k];
    }
    const clearCalCache = () => { D.calCache = {}; };
    async function loadCal(force) {
        if (D.settings && !force) return;
        const [r, b, st] = await Promise.all([
            sb.from('calendar_rules').select('*').order('weekday').order('start_time'),
            sb.from('calendar_blocks').select('*').gte('ends_at', new Date(Date.now() - 30 * 864e5).toISOString()).order('starts_at'),
            sb.from('calendar_settings').select('*').eq('id', 1).maybeSingle(),
        ]);
        const err = [r, b, st].find(x => x.error);
        if (err) throw new Error(err.error.message + ' — did you run the calendar SQL migration?');
        D.rules = r.data; D.blocks = b.data; D.settings = st.data || {};
    }

    const typeOf = (key) => D.types.find(t => t.key === key);
    const pkgName = (key) => typeOf(key)?.name || key || '—';
    const progOf = (key) => typeOf(key)?.program || programOfKey(key);
    const amount = (b) => parseMoney(b.price_paid) - (b.refunded_cents || 0) / 100;   // net of refunds
    const todayKey = () => dayKey(new Date());
    const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const keyToNoon = (k) => new Date(k + 'T12:00:00');
    const localKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const isCancelled = (s) => /cancel|reject/i.test(s.status || '');
    const noteKey = (s, email) => (s.attendees || []).length > 1 ? `${s.uid}::${String(email).toLowerCase()}` : s.uid;   // one player per item → item uid
    const noteOf = (k) => D.notes.find(n => n.cal_booking_uid === k);

    function header(title, sub, right = '') {
        return `<div class="p-top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="row no-print">${right}</div></div>`;
    }
    function errorCard(e) {
        return `<div class="card" style="border-color:#fecaca;background:#fef2f2"><b>Something went wrong.</b><p class="small" style="margin:.4rem 0 0">${esc(e.message || e)}</p></div>`;
    }
    const progDot = (p) => `<span class="dot" style="background:${PROGRAM_COLOR[p] || '#6b7280'}"></span>`;

    // Contacts = everyone who bought (bookings) + manual CRM entries
    function buildContacts() {
        const map = {};
        const get = (email) => (map[email] ||= { email, name: '', phone: '', age: null, level: '', guardian: '', purchases: [], spent: 0, remaining: 0, unlimited: false, last: null, first: null, crm: null });
        D.bookings.forEach(b => {
            if (!b.email) return;
            const c = get(b.email.toLowerCase());
            c.purchases.push(b);
            c.spent += amount(b);
            if (b.sessions_remaining === null) c.unlimited = true; else c.remaining += b.sessions_remaining;
            c.name ||= b.player_name || ''; c.phone ||= b.phone || ''; c.age ??= b.age; c.level ||= b.level || ''; c.guardian ||= b.guardian_name || '';
            if (!c.last || b.created_at > c.last) c.last = b.created_at;
            if (!c.first || b.created_at < c.first) c.first = b.created_at;
        });
        D.crm.forEach(r => {
            const c = get(r.email.toLowerCase());
            c.crm = r;
            if (r.full_name) c.name = r.full_name;
            if (r.phone) c.phone = r.phone;
            if (r.guardian_name) c.guardian = r.guardian_name;
        });
        return Object.values(map).map(c => {
            const auto = c.purchases.length ? ((c.remaining > 0 || c.unlimited) ? 'active' : 'inactive') : 'lead';
            c.status = c.crm?.status || auto;
            return c;
        }).sort((a, b) => String(b.last || '').localeCompare(String(a.last || '')));
    }

    // ════════════════════════════════════════════════════════════════════════
    //  DASHBOARD
    // ════════════════════════════════════════════════════════════════════════
    async function dashboard() {
        view.innerHTML = loader('Loading dashboard…');
        try { await loadCore(); } catch (e) { view.innerHTML = errorCard(e); return; }

        const now = new Date();
        const monthKey = (d) => dayKey(d).slice(0, 7);
        const thisM = monthKey(now);
        const lastM = monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 15));
        const revThis = D.bookings.filter(b => monthKey(b.created_at) === thisM).reduce((a, b) => a + amount(b), 0);
        const revLast = D.bookings.filter(b => monthKey(b.created_at) === lastM).reduce((a, b) => a + amount(b), 0);
        const delta = revLast ? Math.round(((revThis - revLast) / revLast) * 100) : null;
        const contacts = buildContacts();
        const active = contacts.filter(c => c.status === 'active').length;
        const outstanding = D.bookings.reduce((a, b) => a + (b.sessions_remaining || 0), 0);
        const followUps = contacts.filter(c => c.crm?.next_follow_up && c.crm.next_follow_up <= todayKey());

        view.innerHTML = header(`Good ${now.getHours() < 12 ? 'morning' : now.getHours() < 18 ? 'afternoon' : 'evening'}${me.full_name ? ', ' + esc(me.full_name.split(' ')[0]) : ''}`,
                fmt.longDay(now),
                `<a class="btn btn-ghost" href="#planner?new=1"><i class="fas fa-plus"></i>New plan</a><a class="btn btn-primary" href="#schedule"><i class="fas fa-calendar-week"></i>Schedule</a>`) + `
            <div class="grid g-4" style="margin-bottom:1rem">
                <div class="kpi dark"><div class="lbl">Revenue this month</div><div class="val">${fmt.money(revThis)}</div>
                    <div class="sub">${delta === null ? 'vs ' + fmt.money(revLast) + ' last month' : `<span style="color:${delta >= 0 ? '#86efac' : '#fca5a5'}">${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta)}%</span> vs last month`}</div></div>
                <div class="kpi green"><div class="lbl">Active players</div><div class="val">${active}</div><div class="sub">${contacts.length} contacts total</div></div>
                <div class="kpi"><div class="lbl">Sessions this week</div><div class="val" id="k-week">…</div><div class="sub" id="k-week-sub">from Cal.com</div></div>
                <div class="kpi"><div class="lbl">Sessions owed</div><div class="val">${outstanding}</div><div class="sub">prepaid, not yet booked</div></div>
            </div>
            <div class="grid g-2">
                <div class="card"><h2>Next 7 days <a class="small text-primary" href="#schedule" style="font-weight:600">Open schedule →</a></h2><div id="d-upcoming">${loader()}</div></div>
                <div class="card"><h2>Needs feedback <span class="pill yellow" id="d-fb-count">…</span></h2><div id="d-feedback">${loader()}</div></div>
                <div class="card"><h2>Recent purchases <a class="small text-primary" href="#finance" style="font-weight:600">Finance →</a></h2>
                    ${D.bookings.slice(0, 7).map(b => `<div class="list-item">
                        ${progDot(progOf(b.package_key))}
                        <div style="flex:1;min-width:0"><b>${esc(b.player_name || b.email)}</b><div class="small muted">${esc(pkgName(b.package_key))} · ${fmt.date(b.created_at)}</div></div>
                        <b>${esc(b.price_paid || '')}</b></div>`).join('') || '<div class="empty">No purchases yet.</div>'}
                </div>
                <div class="card"><h2>Follow-ups due <a class="small text-primary" href="#crm" style="font-weight:600">CRM →</a></h2>
                    ${followUps.length ? followUps.map(c => `<div class="list-item click" data-contact="${esc(c.email)}" style="cursor:pointer">
                        <i class="fas fa-bell" style="color:#f59e0b"></i>
                        <div style="flex:1"><b>${esc(c.name || c.email)}</b><div class="small muted">Due ${fmt.date(c.crm.next_follow_up + 'T12:00:00')}${c.crm.notes ? ' · ' + esc(c.crm.notes.slice(0, 60)) : ''}</div></div></div>`).join('')
                    : '<div class="empty">Nothing due. Set follow-up dates on contacts in the CRM.</div>'}
                </div>
            </div>`;
        view.querySelectorAll('[data-contact]').forEach(el => el.addEventListener('click', () => openContact(el.dataset.contact)));

        // Calendar: past 14 days → next 8 days
        try {
            const from = addDays(now, -14).toISOString(), to = addDays(now, 8).toISOString();
            const all = (await calRange(from, to)).filter(s => !isCancelled(s) && s.attendees.length);
            const up = all.filter(s => new Date(s.end) >= now && new Date(s.start) <= addDays(now, 7));
            // this week (Mon–Sun)
            const wk = weekDays(new Date());
            const thisWeek = all.filter(s => wk.includes(dayKey(s.start)));
            document.getElementById('k-week').textContent = thisWeek.length;
            document.getElementById('k-week-sub').textContent = `${thisWeek.filter(s => new Date(s.start) > now).length} still to come`;

            document.getElementById('d-upcoming').innerHTML = up.length ? up.slice(0, 8).map(s => `
                <div class="list-item" style="cursor:pointer" data-sess="${esc(s.uid)}">
                    <div class="date-chip ${dayKey(s.start) === todayKey() ? 'green' : ''}"><span>${fmt.mon(s.start)}</span><b>${fmt.dayNum(s.start)}</b></div>
                    <div style="flex:1;min-width:0"><b>${esc(attendeeNames(s))}</b>
                    <div class="small muted">${fmt.day(s.start)} · ${fmt.time(s.start)} · ${esc(PROGRAM_NAME[s.program] || s.title)}</div></div>
                    ${statusPill(s.status)}</div>`).join('') + (up.length > 8 ? `<p class="small muted" style="text-align:center">+${up.length - 8} more</p>` : '')
                : '<div class="empty">No sessions in the next 7 days.</div>';

            const needs = all.filter(s => new Date(s.end) < now)
                .flatMap(s => (s.attendees || []).map(a => ({ s, a, k: noteKey(s, a.email) })))
                .filter(x => !noteOf(x.k)?.coach_feedback).reverse();
            document.getElementById('d-fb-count').textContent = needs.length;
            document.getElementById('d-feedback').innerHTML = needs.length ? needs.slice(0, 7).map(x => `
                <div class="list-item" style="cursor:pointer" data-sess="${esc(x.s.uid)}">
                    <i class="fas fa-pen-to-square text-primary"></i>
                    <div style="flex:1;min-width:0"><b>${esc(x.a.name || x.a.email)}</b><div class="small muted">${fmt.day(x.s.start)} · ${fmt.time(x.s.start)} · ${esc(PROGRAM_NAME[x.s.program] || '')}</div></div>
                    <span class="small text-primary" style="font-weight:600">Write →</span></div>`).join('')
                : '<div class="empty">All caught up</div>';
            const byUid = Object.fromEntries(all.map(s => [s.uid, s]));
            view.querySelectorAll('[data-sess]').forEach(el => el.addEventListener('click', () => openSession([byUid[el.dataset.sess]])));
        } catch (e) {
            ['d-upcoming', 'd-feedback'].forEach(id => document.getElementById(id).innerHTML = `<div class="empty">Couldn't load the calendar: ${esc(e.message)}</div>`);
            document.getElementById('k-week').textContent = '—';
        }
    }
    const attendeeNames = (s) => (s.attendees || []).map(a => a.name || a.email).join(', ') || s.title || 'Session';

    // ════════════════════════════════════════════════════════════════════════
    //  FINANCE
    // ════════════════════════════════════════════════════════════════════════
    let finRange = '90';
    async function finance() {
        view.innerHTML = loader();
        try { await loadCore(); } catch (e) { view.innerHTML = errorCard(e); return; }

        const now = new Date();
        const start = finRange === 'all' ? new Date(0)
            : finRange === 'ytd' ? new Date(now.getFullYear(), 0, 1)
            : addDays(now, -parseInt(finRange, 10));
        const rows = D.bookings.filter(b => new Date(b.created_at) >= start);
        const prevStart = finRange === 'all' ? null : new Date(start.getTime() - (now - start));
        const prevRows = prevStart ? D.bookings.filter(b => new Date(b.created_at) >= prevStart && new Date(b.created_at) < start) : [];

        const rev = rows.reduce((a, b) => a + amount(b), 0);
        const prevRev = prevRows.reduce((a, b) => a + amount(b), 0);
        const buyers = new Set(rows.map(b => (b.email || '').toLowerCase()));
        const allFirst = {};
        D.bookings.slice().reverse().forEach(b => { const e = (b.email || '').toLowerCase(); allFirst[e] ??= b.created_at; });
        const newBuyers = [...buyers].filter(e => new Date(allFirst[e]) >= start).length;
        const counts = {}; D.bookings.forEach(b => { const e = (b.email || '').toLowerCase(); counts[e] = (counts[e] || 0) + 1; });
        const repeat = [...buyers].filter(e => counts[e] > 1).length;
        const liability = D.bookings.reduce((a, b) => {
            if (!b.sessions_remaining || !b.sessions_total) return a;
            return a + (amount(b) / b.sessions_total) * b.sessions_remaining;
        }, 0);
        const sessionsSold = rows.reduce((a, b) => a + (b.sessions_total || 0), 0);
        const pct = (a, b) => b ? Math.round(((a - b) / b) * 100) : null;
        const dRev = pct(rev, prevRev);

        // monthly (last 12 months)
        const months = [];
        for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 15); months.push({ k: localKey(d).slice(0, 7), label: d.toLocaleDateString('en-US', { month: 'short' }), v: 0 }); }
        D.bookings.forEach(b => { const m = months.find(x => x.k === dayKey(b.created_at).slice(0, 7)); if (m) m.v += amount(b); });
        const maxM = Math.max(1, ...months.map(m => m.v));

        // by program / by package
        const byProg = {}; rows.forEach(b => { const p = progOf(b.package_key); byProg[p] = (byProg[p] || 0) + amount(b); });
        const byPkg = {}; rows.forEach(b => { const k = b.package_key; (byPkg[k] ||= { n: 0, v: 0 }); byPkg[k].n++; byPkg[k].v += amount(b); });
        const progList = Object.entries(byProg).sort((a, b) => b[1] - a[1]);
        const maxP = Math.max(1, ...progList.map(p => p[1]));

        const seg = [['30', '30 days'], ['90', '90 days'], ['ytd', 'YTD'], ['365', '12 months'], ['all', 'All time']]
            .map(([v, l]) => `<button data-r="${v}" class="${finRange === v ? 'on' : ''}">${l}</button>`).join('');

        view.innerHTML = header('Finance', 'Revenue and KPIs from Stripe purchases recorded in Supabase.',
                `<div class="seg" id="fin-seg">${seg}</div><button class="btn btn-ghost btn-sm" id="fin-csv"><i class="fas fa-download"></i>CSV</button>`) + `
            <div class="grid g-4" style="margin-bottom:1rem">
                <div class="kpi dark"><div class="lbl">Revenue (net)</div><div class="val">${fmt.money(rev)}</div><div class="sub">${dRev === null ? '&nbsp;' : `<span style="color:${dRev >= 0 ? '#86efac' : '#fca5a5'}">${dRev >= 0 ? '▲' : '▼'} ${Math.abs(dRev)}%</span> vs previous period`}</div></div>
                <div class="kpi"><div class="lbl">Packages sold</div><div class="val">${rows.length}</div><div class="sub">${sessionsSold} sessions sold</div></div>
                <div class="kpi"><div class="lbl">Avg. order value</div><div class="val">${fmt.money(rows.length ? rev / rows.length : 0)}</div><div class="sub">${fmt.money(sessionsSold ? rev / sessionsSold : 0)} per session</div></div>
                <div class="kpi"><div class="lbl">Customers</div><div class="val">${buyers.size}</div><div class="sub">${newBuyers} new · ${buyers.size ? Math.round((repeat / buyers.size) * 100) : 0}% repeat</div></div>
            </div>
            <div class="grid g-3" style="grid-template-columns:2fr 1fr;margin-bottom:1rem">
                <div class="card"><h2>Revenue by month <span class="small muted" style="font-weight:500">last 12 months</span></h2>
                    <div class="bars">${months.map(m => `<div class="b"><div class="bar" style="height:${(m.v / maxM) * 100}%" data-tip="${m.label}: ${fmt.money(m.v)}"></div><small>${m.label}</small></div>`).join('')}</div>
                </div>
                <div class="card"><h2>By program</h2>
                    ${progList.length ? progList.map(([p, v]) => `<div style="margin-bottom:.85rem">
                        <div class="row small" style="justify-content:space-between;margin-bottom:.3rem"><span class="row" style="gap:.4rem">${progDot(p)}<b>${PROGRAM_NAME[p] || p}</b></span><span>${fmt.money(v)} <span class="muted">· ${rev ? Math.round(v / rev * 100) : 0}%</span></span></div>
                        <div class="hbar"><i style="width:${(v / maxP) * 100}%;background:${PROGRAM_COLOR[p]}"></i></div></div>`).join('') : '<div class="empty">No sales in this period.</div>'}
                    <div class="kpi" style="margin-top:1rem;background:#fffbeb;border-color:#fde68a"><div class="lbl">Deferred revenue</div><div class="val" style="font-size:1.3rem">${fmt.money(liability)}</div><div class="sub">value of prepaid sessions not yet used (all time)</div></div>
                </div>
            </div>
            <div class="grid g-2">
                <div class="card"><h2>Top packages</h2><div class="tbl-wrap"><table class="tbl">
                    <thead><tr><th>Package</th><th class="num">Sold</th><th class="num">Revenue</th></tr></thead>
                    <tbody>${Object.entries(byPkg).sort((a, b) => b[1].v - a[1].v).map(([k, x]) => `<tr><td>${progDot(progOf(k))} <b>${esc(pkgName(k))}</b> <span class="small muted">${esc(k)}</span></td><td class="num">${x.n}</td><td class="num">${fmt.money(x.v)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">—</td></tr>'}</tbody></table></div></div>
                <div class="card"><h2>Transactions <span class="pill">${rows.length}</span></h2><div class="tbl-wrap" style="max-height:420px;overflow-y:auto"><table class="tbl">
                    <thead><tr><th>Date</th><th>Customer</th><th>Package</th><th class="num">Amount</th></tr></thead>
                    <tbody>${rows.map(b => `<tr class="click" data-contact="${esc((b.email || '').toLowerCase())}"><td class="small">${fmt.date(b.created_at)}</td><td><b>${esc(b.player_name || '—')}</b><div class="small muted">${esc(b.email || '')}</div></td><td class="small">${esc(pkgName(b.package_key))}${b.discount_code ? ` <span class="pill yellow">${esc(b.discount_code)}</span>` : ''}${b.refunded_cents ? ` <span class="pill red">Refunded ${fmt.money2(b.refunded_cents / 100)}</span>` : ''}</td><td class="num"><b>${esc(b.price_paid || '')}</b></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No transactions.</td></tr>'}</tbody></table></div></div>
            </div>`;

        view.querySelectorAll('#fin-seg button').forEach(b => b.addEventListener('click', () => { finRange = b.dataset.r; finance(); }));
        view.querySelectorAll('[data-contact]').forEach(el => el.addEventListener('click', () => openContact(el.dataset.contact)));
        document.getElementById('fin-csv').addEventListener('click', () => downloadCSV(`bcnfa-transactions-${todayKey()}.csv`,
            [['date', 'email', 'player', 'package_key', 'package', 'program', 'sessions_total', 'sessions_remaining', 'amount', 'discount_code', 'discount', 'stripe_ref'],
             ...rows.map(b => [dayKey(b.created_at), b.email, b.player_name, b.package_key, pkgName(b.package_key), progOf(b.package_key), b.sessions_total, b.sessions_remaining, amount(b), b.discount_code || '', (b.discount_cents || 0) / 100, b.stripe_session_id])]));
    }

    // ════════════════════════════════════════════════════════════════════════
    //  CRM
    // ════════════════════════════════════════════════════════════════════════
    const crmState = { q: '', status: 'all' };
    async function crm() {
        view.innerHTML = loader();
        try { await loadCore(); } catch (e) { view.innerHTML = errorCard(e); return; }
        const all = buildContacts();
        const cnt = (s) => all.filter(c => c.status === s).length;

        view.innerHTML = header('CRM', 'Every player and parent who has bought a package, plus leads you add.',
                `<button class="btn btn-ghost btn-sm" id="crm-csv"><i class="fas fa-download"></i>CSV</button><button class="btn btn-primary" id="crm-add"><i class="fas fa-user-plus"></i>Add contact</button>`) + `
            <div class="card">
                <div class="row" style="justify-content:space-between;margin-bottom:1rem">
                    <div class="seg" id="crm-seg">${[['all', 'All', all.length], ['active', 'Active', cnt('active')], ['lead', 'Leads', cnt('lead')], ['inactive', 'Inactive', cnt('inactive')], ['alumni', 'Alumni', cnt('alumni')]]
                        .map(([v, l, n]) => `<button data-s="${v}" class="${crmState.status === v ? 'on' : ''}">${l} <span class="muted">${n}</span></button>`).join('')}</div>
                    <input class="inp" id="crm-q" placeholder="Search name, email, phone…" style="max-width:280px" value="${esc(crmState.q)}">
                </div>
                <div class="tbl-wrap"><table class="tbl"><thead><tr>
                    <th>Player</th><th>Contact</th><th>Status</th><th class="num">Packages</th><th class="num">Spent</th><th class="num">Remaining</th><th>Last purchase</th><th>Follow-up</th>
                </tr></thead><tbody id="crm-body"></tbody></table></div>
            </div>`;

        const paint = () => {
            const q = crmState.q.toLowerCase();
            const list = all.filter(c => (crmState.status === 'all' || c.status === crmState.status)
                && (!q || [c.name, c.email, c.phone, c.guardian, ...(c.crm?.tags || [])].join(' ').toLowerCase().includes(q)));
            const pillFor = { active: 'green', lead: 'yellow', inactive: '', alumni: 'dark' };
            document.getElementById('crm-body').innerHTML = list.map(c => `<tr class="click" data-contact="${esc(c.email)}">
                <td><b>${esc(c.name || '—')}</b>${c.age ? `<div class="small muted">Age ${c.age}${c.level ? ' · ' + esc(c.level) : ''}</div>` : ''}${(c.crm?.tags || []).map(t => ` <span class="pill">${esc(t)}</span>`).join('')}</td>
                <td class="small">${esc(c.email)}<div class="muted">${esc(c.phone || '')}</div></td>
                <td><span class="pill ${pillFor[c.status] || ''}" style="text-transform:capitalize">${c.status}</span></td>
                <td class="num">${c.purchases.length}</td>
                <td class="num">${fmt.money(c.spent)}</td>
                <td class="num">${c.unlimited ? '∞' : c.remaining}</td>
                <td class="small">${c.last ? fmt.date(c.last) : '—'}</td>
                <td class="small">${c.crm?.next_follow_up ? `<span class="${c.crm.next_follow_up <= todayKey() ? 'pill yellow' : ''}">${fmt.date(c.crm.next_follow_up + 'T12:00:00')}</span>` : ''}</td>
            </tr>`).join('') || '<tr><td colspan="8" class="empty">No contacts match.</td></tr>';
            document.querySelectorAll('#crm-body [data-contact]').forEach(el => el.addEventListener('click', () => openContact(el.dataset.contact)));
        };
        paint();
        document.getElementById('crm-q').addEventListener('input', (e) => { crmState.q = e.target.value; paint(); });
        view.querySelectorAll('#crm-seg button').forEach(b => b.addEventListener('click', () => { crmState.status = b.dataset.s; crm(); }));
        document.getElementById('crm-add').addEventListener('click', () => openContact(null));
        document.getElementById('crm-csv').addEventListener('click', () => downloadCSV(`bcnfa-contacts-${todayKey()}.csv`,
            [['name', 'email', 'phone', 'guardian', 'age', 'level', 'status', 'tags', 'packages', 'spent', 'remaining', 'last_purchase', 'next_follow_up', 'notes'],
             ...all.map(c => [c.name, c.email, c.phone, c.guardian, c.age, c.level, c.status, (c.crm?.tags || []).join('; '), c.purchases.length, c.spent, c.unlimited ? 'unlimited' : c.remaining, c.last ? dayKey(c.last) : '', c.crm?.next_follow_up || '', c.crm?.notes || ''])]));
    }

    async function openContact(email) {
        await loadCore();
        const c = email ? buildContacts().find(x => x.email === email) : null;
        const r = c?.crm || {};
        const notes = email ? D.notes.filter(n => (n.player_email || '').toLowerCase() === email).sort((a, b) => String(b.session_start).localeCompare(String(a.session_start))) : [];
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><h2>${c ? esc(c.name || c.email) : 'New contact'}</h2>${c ? `<p class="small muted" style="margin:.2rem 0 0">${esc(c.email)}${c.first ? ' · customer since ' + fmt.date(c.first) : ''}</p>` : ''}</div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            ${c ? `<div class="row" style="margin-top:1rem">
                <a class="btn btn-ghost btn-sm" href="mailto:${esc(c.email)}"><i class="fas fa-envelope"></i>Email</a>
                ${c.phone ? `<a class="btn btn-ghost btn-sm" href="tel:${esc(c.phone)}"><i class="fas fa-phone"></i>Call</a><a class="btn btn-ghost btn-sm" href="sms:${esc(c.phone)}"><i class="fas fa-message"></i>Text</a>` : ''}
            </div>
            <div class="grid g-3" style="margin-top:1rem">
                <div class="kpi" style="padding:.75rem"><div class="lbl">Spent</div><div class="val" style="font-size:1.25rem">${fmt.money(c.spent)}</div></div>
                <div class="kpi" style="padding:.75rem"><div class="lbl">Packages</div><div class="val" style="font-size:1.25rem">${c.purchases.length}</div></div>
                <div class="kpi green" style="padding:.75rem"><div class="lbl">Remaining</div><div class="val" style="font-size:1.25rem">${c.unlimited ? '∞' : c.remaining}</div></div>
            </div>` : ''}
            <section><h3>Details</h3>
                <form id="ct-form" class="grid g-2">
                    <div class="field" style="grid-column:1/-1"><label>Email</label><input class="inp" name="email" type="email" required value="${esc(c?.email || '')}" ${c ? 'readonly' : ''}></div>
                    <div class="field"><label>Player name</label><input class="inp" name="full_name" value="${esc(r.full_name || c?.name || '')}"></div>
                    <div class="field"><label>Phone</label><input class="inp" name="phone" value="${esc(r.phone || c?.phone || '')}"></div>
                    <div class="field"><label>Parent / guardian</label><input class="inp" name="guardian_name" value="${esc(r.guardian_name || c?.guardian || '')}"></div>
                    <div class="field"><label>Status</label><select class="inp" name="status">${['active', 'lead', 'inactive', 'alumni'].map(s => `<option value="${s}" ${(c?.status || 'lead') === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}</select></div>
                    <div class="field"><label>Tags (comma-separated)</label><input class="inp" name="tags" value="${esc((r.tags || []).join(', '))}" placeholder="U13, goalkeeper, sibling"></div>
                    <div class="field"><label>Next follow-up</label><input class="inp" name="next_follow_up" type="date" value="${esc(r.next_follow_up || '')}"></div>
                    <div class="field" style="grid-column:1/-1"><label>Notes</label><textarea class="inp" name="notes" rows="4">${esc(r.notes || '')}</textarea></div>
                    <div style="grid-column:1/-1" class="row"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save contact</button></div>
                </form>
            </section>
            ${c?.age || c?.level ? `<section><h3>Player profile</h3><dl class="kv">${c.age ? `<dt>Age</dt><dd>${c.age}</dd>` : ''}${c.level ? `<dt>Level</dt><dd style="text-transform:capitalize">${esc(c.level)}</dd>` : ''}</dl></section>` : ''}
            ${c?.purchases.length ? `<section><h3>Purchases</h3>${c.purchases.map(b => `<div class="list-item">${progDot(progOf(b.package_key))}
                <div style="flex:1"><b>${esc(pkgName(b.package_key))}</b><div class="small muted">${fmt.date(b.created_at)} · ${b.sessions_remaining ?? '∞'} of ${b.sessions_total ?? '∞'} left</div></div>
                <b>${esc(b.price_paid || '')}</b>
                <button class="btn btn-ghost btn-sm" data-pk="${esc(b.id)}" title="Edit sessions" style="margin-left:.4rem"><i class="fas fa-pen"></i></button></div>`).join('')}</section>` : ''}
            ${notes.length ? `<section><h3>Session history</h3>${notes.slice(0, 10).map(n => `<div style="margin-bottom:.8rem">
                <div class="small"><b>${n.session_start ? fmt.day(n.session_start) : ''}</b> ${stars(n.rating)}</div>
                ${n.coach_feedback ? `<div class="feedback-box small" style="margin-top:.3rem">${esc(n.coach_feedback)}</div>` : ''}
                ${n.player_comment ? `<div class="comment-box small" style="margin-top:.3rem"><b>Player:</b> ${esc(n.player_comment)}</div>` : ''}</div>`).join('')}</section>` : ''}
        `);
        d.querySelectorAll('[data-pk]').forEach(btn => btn.addEventListener('click', () => {
            const b = D.bookings.find(x => String(x.id) === btn.dataset.pk);
            const t = D.types.find(x => x.key === b?.package_key);
            if (b) BCN.editPackage(b, { name: pkgName(b.package_key), hasExpiry: !!t?.valid_days, onSaved: () => openContact(email) });
        }));
        d.querySelector('#ct-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            const row = {
                email: f.email.trim().toLowerCase(), full_name: f.full_name || null, phone: f.phone || null,
                guardian_name: f.guardian_name || null, status: f.status, notes: f.notes || null,
                next_follow_up: f.next_follow_up || null,
                tags: f.tags.split(',').map(t => t.trim()).filter(Boolean),
                source: r.source || (c?.purchases.length ? 'stripe' : 'manual'),
            };
            const { data, error } = await sb.from('crm_contacts').upsert(row).select().single();
            if (error) return toast(error.message, true);
            const i = D.crm.findIndex(x => x.email === data.email);
            if (i >= 0) D.crm[i] = data; else D.crm.push(data);
            toast('Contact saved');
            closeDrawer();
            if ((location.hash || '').startsWith('#crm')) crm();
        });
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SCHEDULE (list + grid)
    // ════════════════════════════════════════════════════════════════════════
    const sch = { mode: 'grid', anchor: new Date(), program: 'all', span: 'week' };
    function weekDays(anchor) {
        const base = keyToNoon(dayKey(anchor));
        const dow = (base.getDay() + 6) % 7; // Monday = 0
        const mon = addDays(base, -dow);
        return Array.from({ length: 7 }, (_, i) => localKey(addDays(mon, i)));
    }

    async function schedule(force) {
        const days = sch.mode === 'list' && sch.span === 'month'
            ? Array.from({ length: 28 }, (_, i) => localKey(addDays(keyToNoon(weekDays(sch.anchor)[0]), i)))
            : weekDays(sch.anchor);
        const first = days[0], last = days[days.length - 1];
        const rangeLabel = `${fmt.date(first + 'T12:00:00').replace(/, \d{4}$/, '')} – ${fmt.date(last + 'T12:00:00')}`;

        view.innerHTML = header('Schedule', 'Your booking calendar · times in Central Time · grey = working hours',
                `<div class="seg" id="sch-mode"><button data-m="list" class="${sch.mode === 'list' ? 'on' : ''}"><i class="fas fa-list"></i> List</button><button data-m="grid" class="${sch.mode === 'grid' ? 'on' : ''}"><i class="fas fa-table-cells"></i> Grid</button></div>`) + `
            <div class="card" style="margin-bottom:1rem;padding:.8rem 1rem">
                <div class="row" style="justify-content:space-between">
                    <div class="row">
                        <button class="btn btn-ghost btn-sm" id="sch-prev" aria-label="Previous"><i class="fas fa-chevron-left"></i></button>
                        <button class="btn btn-ghost btn-sm" id="sch-today">Today</button>
                        <button class="btn btn-ghost btn-sm" id="sch-next" aria-label="Next"><i class="fas fa-chevron-right"></i></button>
                        <b style="margin-left:.4rem">${rangeLabel}</b>
                        ${sch.mode === 'list' ? `<div class="seg" id="sch-span" style="margin-left:.5rem"><button data-s="week" class="${sch.span === 'week' ? 'on' : ''}">Week</button><button data-s="month" class="${sch.span === 'month' ? 'on' : ''}">4 weeks</button></div>` : ''}
                    </div>
                    <div class="row">
                        <select class="inp" id="sch-prog" style="width:auto;padding:.35rem .6rem;font-size:.85rem">
                            <option value="all">All programs</option>${PROGRAMS.map(p => `<option value="${p}" ${sch.program === p ? 'selected' : ''}>${PROGRAM_NAME[p]}</option>`).join('')}
                        </select>
                        <button class="btn btn-ghost btn-sm" id="sch-block"><i class="fas fa-ban"></i>Block time</button>
                        <button class="btn btn-ghost btn-sm" id="sch-new"><i class="fas fa-plus"></i>Session</button>
                        <button class="btn btn-ghost btn-sm" id="sch-refresh" title="Refresh"><i class="fas fa-rotate"></i></button>
                    </div>
                </div>
            </div>
            <div id="sch-body">${loader('Loading Cal.com bookings…')}</div>`;

        const step = sch.mode === 'list' && sch.span === 'month' ? 28 : 7;
        document.getElementById('sch-prev').onclick = () => { sch.anchor = addDays(sch.anchor, -step); schedule(); };
        document.getElementById('sch-next').onclick = () => { sch.anchor = addDays(sch.anchor, step); schedule(); };
        document.getElementById('sch-today').onclick = () => { sch.anchor = new Date(); schedule(); };
        document.getElementById('sch-refresh').onclick = () => schedule(true);
        document.getElementById('sch-block').onclick = () => editBlock(null);
        document.getElementById('sch-new').onclick = () => editAdhocSession();
        document.getElementById('sch-prog').onchange = (e) => { sch.program = e.target.value; schedule(); };
        view.querySelectorAll('#sch-mode button').forEach(b => b.onclick = () => { sch.mode = b.dataset.m; schedule(); });
        view.querySelectorAll('#sch-span button').forEach(b => b.onclick = () => { sch.span = b.dataset.s; schedule(); });

        let events;
        try {
            await Promise.all([loadCore(), loadCal()]);
            const from = new Date(first + 'T00:00:00Z'); from.setUTCDate(from.getUTCDate() - 1);
            const to = new Date(last + 'T00:00:00Z'); to.setUTCDate(to.getUTCDate() + 2);
            if (force) clearCalCache();
            events = (await calRange(from.toISOString(), to.toISOString(), force))
                .filter(s => days.includes(dayKey(s.start)) && !isCancelled(s))
                .filter(s => sch.program === 'all' || s.program === sch.program);
        } catch (e) {
            document.getElementById('sch-body').innerHTML = errorCard(e);
            return;
        }

        // Merge bookings that share the same slot (group sessions) into one block
        const blocks = {};
        events.forEach(s => {
            const k = `${s.start}|${s.end}|${s.eventTypeId || s.title}`;
            (blocks[k] ||= { start: s.start, end: s.end, program: s.program, title: s.title, capacity: s.capacity, items: [] }).items.push(s);
        });
        const blockList = Object.values(blocks).sort((a, b) => a.start.localeCompare(b.start));
        const body = document.getElementById('sch-body');

        const blockPeople = (b) => b.items.flatMap(s => s.attendees || []);
        const planFor = (b) => D.plans.find(p => b.items.some(s => s.sessionId === p.cal_booking_uid || s.uid === p.cal_booking_uid));
        const fbDone = (b) => b.items.every(s => (s.attendees || []).every(a => noteOf(noteKey(s, a.email))?.coach_feedback));
        // Open availability (weekly rules) and blocked time, for shading the grid
        const ruleWindows = (k) => D.rules.filter(r => r.active && keyToNoon(k).getDay() === r.weekday
            && (!r.valid_from || k >= r.valid_from) && (!r.valid_until || k <= r.valid_until)
            && (sch.program === 'all' || programOfKey(r.prefixes[0] + '-0') === sch.program));
        const blocksOn = (k) => D.blocks.filter(b => dayKey(b.starts_at) <= k && dayKey(b.ends_at) >= k);
        const hhmm = (t) => { const [h, m] = t.split(':').map(Number); return h + m / 60; };

        if (sch.mode === 'list') {
            body.innerHTML = days.map(k => {
                const list = blockList.filter(b => dayKey(b.start) === k);
                if (!list.length && sch.span === 'month') return '';
                return `<div class="card" style="margin-bottom:.75rem">
                    <h2 style="margin-bottom:.3rem">${fmt.longDay(k + 'T12:00:00')} ${k === todayKey() ? '<span class="pill green">Today</span>' : ''} <span class="small muted" style="font-weight:500">${list.length ? list.length + ' session' + (list.length > 1 ? 's' : '') : ''}</span></h2>
                    ${list.length ? list.map((b, i) => {
                        const people = blockPeople(b);
                        const past = new Date(b.end) < new Date();
                        return `<div class="list-item" style="cursor:pointer" data-block="${blockList.indexOf(b)}">
                            <div style="width:84px;flex-shrink:0"><b>${fmt.time(b.start)}</b><div class="small muted">${fmt.time(b.end)}</div></div>
                            <span class="dot" style="background:${PROGRAM_COLOR[b.program]}"></span>
                            <div style="flex:1;min-width:0"><b>${esc(people.map(a => a.name || a.email).join(', ') || 'Open — no players yet')}</b>
                                <div class="small muted">${esc(b.title || PROGRAM_NAME[b.program])}${b.capacity > 1 ? ` · ${people.length}/${b.capacity} players` : ''}${b.items[0].location ? ' · ' + esc(b.items[0].location) : ''}</div></div>
                            <div class="row">${planFor(b) ? '<span class="pill"><i class="fas fa-clipboard-list"></i>Plan</span>' : ''}${past ? (fbDone(b) ? '<span class="pill green"><i class="fas fa-check"></i>Feedback</span>' : '<span class="pill yellow">Feedback due</span>') : ''}${statusPill(b.items[0].status)}</div>
                        </div>`;
                    }).join('') : '<p class="small muted" style="margin:.2rem 0 0">No sessions</p>'}
                    ${blocksOn(k).map(x => `<div class="list-item" style="cursor:pointer;opacity:.75" data-blockid="${x.id}"><div style="width:84px;flex-shrink:0"><b>${fmt.time(x.starts_at)}</b><div class="small muted">${fmt.time(x.ends_at)}</div></div><i class="fas fa-ban muted"></i><div style="flex:1"><b>Blocked</b><div class="small muted">${esc(x.reason || '')}</div></div></div>`).join('')}
                </div>`;
            }).join('') || '<div class="card empty">No sessions in this range.</div>';
        } else {
            const H0 = 6, H1 = 22, PX = 52;
            let minH = H0, maxH = H1;
            blockList.forEach(b => { minH = Math.min(minH, Math.floor(tzHours(b.start))); maxH = Math.max(maxH, Math.ceil(tzHours(b.end) || 24)); });
            const height = (maxH - minH) * PX;
            const times = Array.from({ length: maxH - minH + 1 }, (_, i) => minH + i);
            const hourLabel = (h) => (h % 12 || 12) + (h < 12 || h === 24 ? 'a' : 'p');
            body.innerHTML = `<div class="tbl-wrap"><div class="wk">
                <div class="wk-h"></div>
                ${days.map(k => `<div class="wk-h ${k === todayKey() ? 'today' : ''}">${keyToNoon(k).toLocaleDateString('en-US', { weekday: 'short' })}<span>${keyToNoon(k).getDate()}</span></div>`).join('')}
                <div class="wk-times" style="height:${height}px">${times.map((h, i) => i ? `<div style="top:${i * PX}px">${hourLabel(h)}</div>` : '').join('')}</div>
                ${days.map(k => `<div class="wk-col" style="height:${height}px">
                    ${times.map((_, i) => `<div class="wk-line" style="top:${i * PX}px"></div>`).join('')}
                    ${ruleWindows(k).map(r => `<div class="wk-open" style="top:${(hhmm(r.start_time) - minH) * PX}px;height:${(hhmm(r.end_time) - hhmm(r.start_time)) * PX}px" title="Open: ${esc(r.name)} ${r.start_time.slice(0, 5)}–${r.end_time.slice(0, 5)}"></div>`).join('')}
                    ${blocksOn(k).map(x => { const a = dayKey(x.starts_at) < k ? minH : tzHours(x.starts_at); const z = dayKey(x.ends_at) > k ? maxH : tzHours(x.ends_at);
                        return `<div class="wk-block" data-blockid="${x.id}" style="top:${(Math.max(a, minH) - minH) * PX}px;height:${Math.max(18, (Math.min(z, maxH) - Math.max(a, minH)) * PX)}px" title="Blocked: ${esc(x.reason || '')}"><i class="fas fa-ban"></i> ${esc(x.reason || 'Blocked')}</div>`; }).join('')}
                    ${blockList.filter(b => dayKey(b.start) === k).map(b => {
                        const top = (tzHours(b.start) - minH) * PX;
                        const h = Math.max(22, (new Date(b.end) - new Date(b.start)) / 36e5 * PX - 2);
                        const people = blockPeople(b);
                        return `<div class="wk-ev prog-${b.program}" style="top:${top}px;height:${h}px" data-block="${blockList.indexOf(b)}" title="${esc(people.map(a => a.name).join(', '))}">
                            <b>${b.capacity > 1 ? `${people.length}/${b.capacity} players` : esc(people[0]?.name || 'Open')}</b>${fmt.time(b.start)}${h > 44 ? `<br>${esc(b.title || PROGRAM_NAME[b.program] || '')}` : ''}</div>`;
                    }).join('')}
                    ${k === todayKey() ? `<div style="position:absolute;left:0;right:0;top:${(tzHours(new Date()) - minH) * PX}px;border-top:2px solid #ef4444;z-index:2"></div>` : ''}
                </div>`).join('')}
            </div></div>
            <div class="row small muted" style="margin-top:.75rem">${PROGRAMS.filter(p => p !== 'other').map(p => `<span class="row" style="gap:.35rem">${progDot(p)}${PROGRAM_NAME[p]}</span>`).join('')}
                <span class="row" style="gap:.35rem"><span class="dot" style="background:#f3f4f6;border:1px dashed #9ca3af"></span>Working hours</span>
                <span class="row" style="gap:.35rem"><span class="dot" style="background:repeating-linear-gradient(135deg,#e5e7eb,#e5e7eb 2px,#9ca3af 2px,#9ca3af 4px)"></span>Blocked</span></div>`;
        }
        body.querySelectorAll('[data-block]').forEach(el => el.addEventListener('click', () => openSession(blockList[+el.dataset.block].items)));
        body.querySelectorAll('[data-blockid]').forEach(el => el.addEventListener('click', () => editBlock(D.blocks.find(x => x.id === el.dataset.blockid))));
    }

    // Session drawer: attendees, plan, feedback per player
    function openSession(items) {
        items = items.filter(Boolean);
        if (!items.length) return;
        const s0 = items[0];
        const people = items.flatMap(s => (s.attendees || []).map(a => ({ s, a, k: noteKey(s, a.email) })));
        const plan = D.plans.find(p => items.some(s => s.sessionId === p.cal_booking_uid || s.uid === p.cal_booking_uid));
        const past = new Date(s0.end) < new Date();
        const planHref = plan ? `#planner?id=${plan.id}`
            : `#planner?new=1&uid=${encodeURIComponent(s0.sessionId || s0.uid)}&date=${dayKey(s0.start)}&time=${encodeURIComponent(fmtHM(s0.start))}&program=${s0.program}`;

        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><span class="pill" style="background:${PROGRAM_COLOR[s0.program]};color:#fff">${PROGRAM_NAME[s0.program] || 'Session'}</span>
                <h2 style="margin-top:.5rem">${fmt.longDay(s0.start)}</h2><p class="muted small" style="margin:.2rem 0 0">${fmt.time(s0.start)} – ${fmt.time(s0.end)}${s0.location ? ' · ' + esc(s0.location) : ''}</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            <div class="row" style="margin-top:1rem"><a class="btn ${plan ? 'btn-dark' : 'btn-ghost'} btn-sm" href="${planHref}" data-close><i class="fas fa-clipboard-list"></i>${plan ? 'Open plan: ' + esc(plan.title) : 'Create session plan'}</a>
                ${!past && people.length < (s0.capacity || 1) ? `<button class="btn btn-ghost btn-sm" id="ss-add"><i class="fas fa-user-plus"></i>Add player</button>` : ''}
                ${!past ? `<button class="btn btn-ghost btn-sm" id="ss-cancel" style="color:#b91c1c"><i class="fas fa-ban"></i>Cancel session</button>` : ''}</div>
            ${s0.capacity > 1 ? `<p class="small muted" style="margin:.6rem 0 0">${people.length} of ${s0.capacity} spots taken</p>` : ''}
            ${people.map(({ s, a, k }, i) => {
                const n = noteOf(k) || {};
                return `<section style="border-top:1px solid var(--line);padding-top:1.1rem">
                    <div class="row" style="justify-content:space-between">
                        <div><b style="font-size:1.05rem">${esc(a.name || a.email)}</b><div class="small muted">${esc(a.email)}</div></div>
                        <div class="row">
                            ${past ? `<div class="seg" data-att="${i}"><button type="button" data-v="attended" class="${s.attendance === 'attended' ? 'on' : ''}">Attended</button><button type="button" data-v="no_show" class="${s.attendance === 'no_show' ? 'on' : ''}">No-show</button></div>`
                                   : `<button class="btn btn-ghost btn-sm" data-pcancel="${i}" style="color:#b91c1c">Cancel spot</button>`}
                            <button class="btn btn-ghost btn-sm" data-crm="${esc(String(a.email).toLowerCase())}"><i class="fas fa-address-card"></i>Profile</button>
                        </div>
                    </div>
                    ${n.player_comment ? `<div class="comment-box" style="margin-top:.75rem"><b class="small">Player comment${n.comment_at ? ' · ' + fmt.date(n.comment_at) : ''}:</b><br>${esc(n.player_comment)}</div>` : ''}
                    <form data-fb="${i}" style="margin-top:.85rem;display:grid;gap:.7rem">
                        <div class="field"><label>Rating</label><div class="stars-input" data-rating="${n.rating || 0}">${[1, 2, 3, 4, 5].map(r => `<button type="button" data-r="${r}" class="${r <= (n.rating || 0) ? 'on' : ''}">★</button>`).join('')}</div></div>
                        <div class="field"><label>Focus areas (comma-separated)</label><input class="inp" name="focus" value="${esc(n.focus_areas || '')}" placeholder="First touch, scanning, weak foot"></div>
                        <div class="field"><label>Feedback for the player</label><textarea class="inp" name="fb" rows="4" placeholder="${past ? 'What went well, what to work on…' : 'You can write this after the session'}">${esc(n.coach_feedback || '')}</textarea></div>
                        <div class="row" style="justify-content:space-between"><span class="small muted">${n.feedback_at ? 'Sent ' + fmt.date(n.feedback_at) : 'Player sees this in their portal'}</span><button class="btn btn-primary btn-sm" type="submit"><i class="fas fa-paper-plane"></i>Save feedback</button></div>
                    </form>
                </section>`;
            }).join('') || '<section><p class="muted">No players booked yet.</p></section>'}
        `);
        const reopen = async () => { clearCalCache(); closeDrawer(); if ((location.hash || '#').startsWith('#schedule')) schedule(true); };
        // Attendance (past sessions)
        d.querySelectorAll('[data-att]').forEach(seg => seg.querySelectorAll('button').forEach(btn => btn.addEventListener('click', async () => {
            const { s } = people[+seg.dataset.att];
            const v = btn.classList.contains('on') ? 'booked' : btn.dataset.v;
            const { error } = await sb.from('session_bookings').update({ status: v }).eq('id', s.uid);
            if (error) return toast(error.message, true);
            s.attendance = v; seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.v === v));
            clearCalCache(); toast(v === 'booked' ? 'Attendance cleared' : v === 'attended' ? 'Marked attended' : 'Marked no-show');
        })));
        // Cancel one player's spot
        d.querySelectorAll('[data-pcancel]').forEach(btn => btn.addEventListener('click', () => {
            const { s, a } = people[+btn.dataset.pcancel];
            confirmDialog(`Cancel ${a.name || a.email}'s spot?`, `${fmt.longDay(s.start)} at ${fmt.time(s.start)}`, async (credit, notify) => {
                await calFn({ action: 'owner-cancel', session_booking_id: s.uid, credit, notify });
                toast('Spot cancelled'); reopen();
            });
        }));
        d.querySelector('#ss-cancel')?.addEventListener('click', () => {
            confirmDialog('Cancel this whole session?', `${fmt.longDay(s0.start)} at ${fmt.time(s0.start)} · ${people.length} player(s) will be notified`, async (credit, notify) => {
                await calFn({ action: 'owner-cancel-session', session_id: s0.sessionId, credit, notify });
                toast('Session cancelled'); reopen();
            });
        });
        d.querySelector('#ss-add')?.addEventListener('click', () => addPlayerDialog(s0, reopen));
        d.querySelectorAll('.stars-input').forEach(w => w.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
            w.dataset.rating = w.dataset.rating === b.dataset.r ? 0 : b.dataset.r;
            w.querySelectorAll('button').forEach(x => x.classList.toggle('on', +x.dataset.r <= +w.dataset.rating));
        })));
        d.querySelectorAll('[data-crm]').forEach(b => b.addEventListener('click', () => openContact(b.dataset.crm)));
        d.querySelectorAll('form[data-fb]').forEach(f => f.addEventListener('submit', async (e) => {
            e.preventDefault();
            const { s, a, k } = people[+f.dataset.fb];
            const rating = +f.querySelector('.stars-input').dataset.rating || null;
            const row = {
                cal_booking_uid: k, player_email: String(a.email).toLowerCase(), player_name: a.name || null,
                session_start: s.start, program: s.program,
                coach_feedback: f.fb.value.trim() || null, focus_areas: f.focus.value.trim() || null, rating,
            };
            const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
            const { data, error } = await sb.from('session_notes').upsert(row, { onConflict: 'cal_booking_uid' }).select().single();
            btn.disabled = false;
            if (error) return toast(error.message, true);
            const i = D.notes.findIndex(n => n.cal_booking_uid === k);
            if (i >= 0) D.notes[i] = data; else D.notes.push(data);
            toast(`Feedback saved for ${a.name || a.email}`);
            f.querySelector('.small.muted').textContent = 'Sent ' + fmt.date(data.feedback_at || new Date());
        }));
    }
    const fmtHM = (d) => { const h = tzHours(d); return `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`; };

    // ════════════════════════════════════════════════════════════════════════
    //  SESSION PLANNER
    // ════════════════════════════════════════════════════════════════════════
    const PLAN_FIELDS = [
        ['objectives', 'Objectives', 'What should players get out of this session?'],
        ['warmup', 'Warm-up', 'Activation, rondos, ball mastery… (10–15 min)'],
        ['main_activity', 'Main activity', 'Drills / exercises, organisation, coaching points'],
        ['game', 'Game', 'Small-sided game / conditioned game'],
        ['cooldown', 'Cool-down & reflection', 'Stretching, questions for the players'],
        ['equipment', 'Equipment', 'Cones, bibs, balls, goals…'],
        ['notes', 'Notes', 'Anything else'],
    ];
    let plannerFilter = 'upcoming';

    async function planner() {
        view.innerHTML = loader();
        try { await loadCore(); } catch (e) { view.innerHTML = errorCard(e); return; }
        const qs = new URLSearchParams((location.hash.split('?')[1]) || '');
        const today = todayKey();
        const list = D.plans
            .filter(p => plannerFilter === 'all' || (plannerFilter === 'upcoming' ? p.plan_date >= today : p.plan_date < today))
            .sort((a, b) => plannerFilter === 'upcoming' ? a.plan_date.localeCompare(b.plan_date) : b.plan_date.localeCompare(a.plan_date));

        view.innerHTML = header('Session planner', 'Plan each session — link it to a Cal.com booking from the Schedule.',
                `<button class="btn btn-primary" id="pl-new"><i class="fas fa-plus"></i>New plan</button>`) + `
            <div class="grid" style="grid-template-columns:minmax(260px,340px) 1fr;align-items:start" id="pl-grid">
                <div class="card no-print">
                    <div class="seg" id="pl-seg" style="margin-bottom:.75rem">${[['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']].map(([v, l]) => `<button data-f="${v}" class="${plannerFilter === v ? 'on' : ''}">${l}</button>`).join('')}</div>
                    ${list.length ? list.map(p => `<div class="list-item" style="cursor:pointer" data-plan="${p.id}">
                        <div class="date-chip ${p.plan_date === today ? 'green' : ''}"><span>${fmt.mon(p.plan_date + 'T12:00:00')}</span><b>${fmt.dayNum(p.plan_date + 'T12:00:00')}</b></div>
                        <div style="flex:1;min-width:0"><b>${esc(p.title)}</b><div class="small muted">${p.start_time ? p.start_time.slice(0, 5) + ' · ' : ''}${esc(PROGRAM_NAME[p.program] || p.program || '')}</div></div>
                        ${p.cal_booking_uid ? '<i class="fas fa-link muted" title="Linked to a booking"></i>' : ''}</div>`).join('')
                    : '<div class="empty">No plans here yet.</div>'}
                </div>
                <div id="pl-editor"></div>
            </div>`;
        if (window.innerWidth < 900) document.getElementById('pl-grid').style.gridTemplateColumns = '1fr';

        view.querySelectorAll('#pl-seg button').forEach(b => b.onclick = () => { plannerFilter = b.dataset.f; location.hash = '#planner'; planner(); });
        view.querySelectorAll('[data-plan]').forEach(el => el.onclick = () => editPlan(D.plans.find(p => p.id === el.dataset.plan)));
        document.getElementById('pl-new').onclick = () => editPlan(null);

        if (qs.get('id')) editPlan(D.plans.find(p => p.id === qs.get('id')));
        else if (qs.get('new')) editPlan(null, {
            cal_booking_uid: qs.get('uid') || null, plan_date: qs.get('date') || today,
            start_time: qs.get('time') || '', program: qs.get('program') || '',
        });
        else if (list[0]) editPlan(list[0]);
        else editPlan(null);
    }

    function editPlan(p, preset = {}) {
        const v = p || { plan_date: todayKey(), title: '', ...preset };
        document.querySelectorAll('[data-plan]').forEach(el => el.style.background = el.dataset.plan === p?.id ? '#f9fafb' : '');
        const box = document.getElementById('pl-editor');
        box.innerHTML = `<form class="card" id="pl-form">
            <h2>${p ? 'Edit plan' : 'New plan'}
                <span class="row no-print">${p ? `<button type="button" class="btn btn-ghost btn-sm" id="pl-print"><i class="fas fa-print"></i>Print</button><button type="button" class="btn btn-ghost btn-sm" id="pl-dup"><i class="fas fa-copy"></i>Duplicate</button><button type="button" class="btn btn-ghost btn-sm" id="pl-del" style="color:#b91c1c"><i class="fas fa-trash"></i></button>` : ''}</span></h2>
            <div class="grid g-4" style="margin-bottom:.9rem">
                <div class="field" style="grid-column:span 2"><label>Title</label><input class="inp" name="title" required value="${esc(v.title || '')}" placeholder="e.g. U10 — Receiving on the half-turn"></div>
                <div class="field"><label>Date</label><input class="inp" type="date" name="plan_date" required value="${esc(v.plan_date || '')}"></div>
                <div class="field"><label>Start time</label><input class="inp" type="time" name="start_time" value="${esc((v.start_time || '').slice(0, 5))}"></div>
                <div class="field"><label>Program</label><select class="inp" name="program"><option value="">—</option>${PROGRAMS.map(x => `<option value="${x}" ${v.program === x ? 'selected' : ''}>${PROGRAM_NAME[x]}</option>`).join('')}</select></div>
                <div class="field" style="grid-column:span 3"><label>Location</label><input class="inp" name="location" value="${esc(v.location || '')}" placeholder="Hocker Grove MS, APC, Soccer City KC…"></div>
            </div>
            <div style="display:grid;gap:.9rem">${PLAN_FIELDS.map(([k, l, ph]) => `<div class="field"><label>${l}</label><textarea class="inp" name="${k}" rows="${k === 'main_activity' ? 6 : 3}" placeholder="${ph}">${esc(v[k] || '')}</textarea></div>`).join('')}</div>
            ${v.cal_booking_uid ? `<p class="small muted" style="margin:.9rem 0 0"><i class="fas fa-link"></i> Linked to Cal.com booking <code>${esc(v.cal_booking_uid)}</code></p>` : ''}
            <div class="row no-print" style="margin-top:1rem"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save plan</button></div>
        </form>`;
        const form = document.getElementById('pl-form');
        form.onsubmit = async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(form));
            const row = { ...f, start_time: f.start_time || null, program: f.program || null, cal_booking_uid: v.cal_booking_uid || null };
            const q = p ? sb.from('session_plans').update(row).eq('id', p.id) : sb.from('session_plans').insert(row);
            const { data, error } = await q.select().single();
            if (error) return toast(error.message, true);
            const i = D.plans.findIndex(x => x.id === data.id);
            if (i >= 0) D.plans[i] = data; else D.plans.push(data);
            toast('Plan saved');
            location.hash = '#planner?id=' + data.id;
        };
        if (p) {
            document.getElementById('pl-print').onclick = () => window.print();
            document.getElementById('pl-dup').onclick = () => { const { id, created_at, updated_at, cal_booking_uid, ...rest } = p; editPlan(null, { ...rest, title: p.title + ' (copy)', plan_date: todayKey() }); };
            document.getElementById('pl-del').onclick = async () => {
                if (!confirm(`Delete the plan "${p.title}"? This can't be undone.`)) return;
                const { error } = await sb.from('session_plans').delete().eq('id', p.id);
                if (error) return toast(error.message, true);
                D.plans = D.plans.filter(x => x.id !== p.id);
                toast('Plan deleted');
                location.hash = '#planner'; planner();
            };
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  BOOKING TYPES
    // ════════════════════════════════════════════════════════════════════════
    let showInactive = false;
    async function types() {
        view.innerHTML = loader();
        try { await loadCore(); } catch (e) { view.innerHTML = errorCard(e); return; }
        const sold = {}; D.bookings.forEach(b => { (sold[b.package_key] ||= { n: 0, v: 0 }); sold[b.package_key].n++; sold[b.package_key].v += amount(b); });
        const list = D.types.filter(t => showInactive || t.active);
        const groups = PROGRAMS.map(p => [p, list.filter(t => t.program === p)]).filter(g => g[1].length);

        view.innerHTML = header('Booking types', 'Packages you sell. The key must match the <code>package</code> in the Stripe success URL.',
                `<label class="row small" style="gap:.4rem;cursor:pointer"><input type="checkbox" id="ty-inact" ${showInactive ? 'checked' : ''}>Show retired</label><button class="btn btn-primary" id="ty-new"><i class="fas fa-plus"></i>New type</button>`)
            + groups.map(([p, ts]) => `<div class="card" style="margin-bottom:1rem">
                <h2><span class="row" style="gap:.5rem">${progDot(p)}${PROGRAM_NAME[p]}</span><span class="pill">${ts.length}</span></h2>
                <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Key</th><th class="num">Sessions</th><th class="num">Price</th><th class="num">Per session</th><th>Location</th><th class="num">Sold</th><th>Stripe</th><th>Status</th></tr></thead>
                <tbody>${ts.map(t => `<tr class="click" data-type="${esc(t.key)}">
                    <td><b>${esc(t.name)}</b></td><td class="small muted"><code>${esc(t.key)}</code></td>
                    <td class="num">${t.sessions ?? '∞'}</td><td class="num"><b>${fmt.money(t.price_cents / 100)}</b></td>
                    <td class="num small">${t.sessions ? fmt.money2(t.price_cents / 100 / t.sessions) : '—'}</td>
                    <td class="small">${esc(t.location || '—')}</td>
                    <td class="num">${sold[t.key]?.n || 0}</td>
                    <td>${t.stripe_link ? `<a href="${esc(t.stripe_link)}" target="_blank" rel="noopener" class="text-primary small" onclick="event.stopPropagation()"><i class="fas fa-up-right-from-square"></i></a>` : '<span class="small muted">—</span>'}</td>
                    <td>${t.active ? '<span class="pill green">Active</span>' : '<span class="pill">Retired</span>'}</td>
                </tr>`).join('')}</tbody></table></div></div>`).join('');

        document.getElementById('ty-inact').onchange = (e) => { showInactive = e.target.checked; types(); };
        document.getElementById('ty-new').onclick = () => editType(null);
        view.querySelectorAll('[data-type]').forEach(el => el.onclick = () => editType(D.types.find(t => t.key === el.dataset.type)));
    }

    function editType(t) {
        const v = t || { active: true, program: 'individual', sort_order: 100 };
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${t ? esc(t.name) : 'New booking type'}</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <form id="ty-form" class="grid g-2" style="margin-top:1.2rem">
                <div class="field"><label>Key</label><input class="inp" name="key" required pattern="[a-z0-9]+-[a-z0-9]+" value="${esc(v.key || '')}" ${t ? 'readonly' : ''} placeholder="indhg-4"></div>
                <div class="field"><label>Program</label><select class="inp" name="program">${PROGRAMS.map(p => `<option value="${p}" ${v.program === p ? 'selected' : ''}>${PROGRAM_NAME[p]}</option>`).join('')}</select></div>
                <div class="field" style="grid-column:1/-1"><label>Name</label><input class="inp" name="name" required value="${esc(v.name || '')}" placeholder="Individual · Hocker Grove"></div>
                <div class="field"><label>Sessions (empty = unlimited)</label><input class="inp" name="sessions" type="number" min="1" value="${v.sessions ?? ''}"></div>
                <div class="field"><label>Price (USD)</label><input class="inp" name="price" type="number" min="0" step="0.01" required value="${v.price_cents != null ? v.price_cents / 100 : ''}"></div>
                <div class="field"><label>Duration (min)</label><input class="inp" name="duration_min" type="number" min="0" value="${v.duration_min ?? ''}"></div>
                <div class="field"><label>Cal.com event type ID</label><input class="inp" name="cal_event_type_id" type="number" value="${v.cal_event_type_id ?? ''}"></div>
                <div class="field" style="grid-column:1/-1"><label>Location</label><input class="inp" name="location" value="${esc(v.location || '')}"></div>
                <div class="field" style="grid-column:1/-1"><label>Stripe payment link</label><input class="inp" name="stripe_link" type="url" value="${esc(v.stripe_link || '')}" placeholder="https://buy.stripe.com/…"></div>
                <div class="field"><label>Sort order</label><input class="inp" name="sort_order" type="number" value="${v.sort_order ?? 100}"></div>
                <div class="field"><label>Status</label><select class="inp" name="active"><option value="true" ${v.active ? 'selected' : ''}>Active</option><option value="false" ${!v.active ? 'selected' : ''}>Retired</option></select></div>
                <p class="small muted" style="grid-column:1/-1;margin:0">Changing the price here updates the catalogue and finance reports only — update the Stripe payment link's price in Stripe too.</p>
                <div style="grid-column:1/-1"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save</button></div>
            </form>`);
        d.querySelector('#ty-form').onsubmit = async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            const num = (x) => x === '' ? null : Number(x);
            const row = {
                key: f.key.trim(), program: f.program, name: f.name.trim(), sessions: num(f.sessions),
                price_cents: Math.round(Number(f.price) * 100), duration_min: num(f.duration_min),
                cal_event_type_id: num(f.cal_event_type_id), location: f.location || null, stripe_link: f.stripe_link || null,
                sort_order: num(f.sort_order) ?? 100, active: f.active === 'true',
            };
            const { data, error } = await sb.from('booking_types').upsert(row).select().single();
            if (error) return toast(error.message, true);
            const i = D.types.findIndex(x => x.key === data.key);
            if (i >= 0) D.types[i] = data; else D.types.push(data);
            D.types.sort((a, b) => a.sort_order - b.sort_order);
            toast('Saved');
            closeDrawer(); types();
        };
    }


    // ════════════════════════════════════════════════════════════════════════
    //  DISCOUNT CODES
    // ════════════════════════════════════════════════════════════════════════
    const codeLabel = (c) => c.percent_off ? `${Number(c.percent_off)}% off` : `${fmt.money2(c.amount_off_cents / 100)} off`;
    function codeStatus(c) {
        const now = new Date();
        if (!c.active) return '<span class="pill">Off</span>';
        if (c.expires_at && new Date(c.expires_at) < now) return '<span class="pill">Expired</span>';
        if (c.starts_at && new Date(c.starts_at) > now) return '<span class="pill yellow">Scheduled</span>';
        if (c.max_uses && c.uses >= c.max_uses) return '<span class="pill">Used up</span>';
        return '<span class="pill green">Active</span>';
    }
    async function codes() {
        view.innerHTML = loader();
        try { await loadCore(true); } catch (e) { view.innerHTML = errorCard(e); return; }
        const saved = D.redemptions.reduce((a, r) => a + r.discount_cents, 0);
        view.innerHTML = header('Discount codes', 'Players enter these at checkout. Share a link like <code>checkout.html?package=group-8&amp;code=WELCOME10</code> to pre-apply one.',
                `<button class="btn btn-primary" id="dc-new"><i class="fas fa-plus"></i>New code</button>`) + `
            <div class="grid g-3" style="margin-bottom:1rem">
                <div class="kpi"><div class="lbl">Active codes</div><div class="val">${D.codes.filter(c => codeStatus(c).includes('Active')).length}</div></div>
                <div class="kpi"><div class="lbl">Redemptions</div><div class="val">${D.redemptions.length}</div></div>
                <div class="kpi"><div class="lbl">Total discounted</div><div class="val">${fmt.money(saved / 100)}</div></div>
            </div>
            <div class="card"><div class="tbl-wrap"><table class="tbl">
                <thead><tr><th>Code</th><th>Discount</th><th>Applies to</th><th>Valid</th><th class="num">Uses</th><th>Status</th></tr></thead>
                <tbody>${D.codes.map(c => `<tr class="click" data-code="${esc(c.code)}">
                    <td><b style="letter-spacing:.03em">${esc(c.code)}</b>${c.description ? `<div class="small muted">${esc(c.description)}</div>` : ''}</td>
                    <td><b>${codeLabel(c)}</b></td>
                    <td class="small">${c.package_keys?.length ? c.package_keys.map(esc).join(', ') : c.programs?.length ? c.programs.map(p => PROGRAM_NAME[p] || p).join(', ') : 'Everything'}</td>
                    <td class="small">${c.starts_at ? fmt.date(c.starts_at) : 'Now'} → ${c.expires_at ? fmt.date(c.expires_at) : 'no end'}</td>
                    <td class="num">${c.uses}${c.max_uses ? ' / ' + c.max_uses : ''}</td>
                    <td>${codeStatus(c)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No codes yet. Create your first one.</td></tr>'}</tbody>
            </table></div></div>`;
        document.getElementById('dc-new').onclick = () => editCode(null);
        view.querySelectorAll('[data-code]').forEach(el => el.onclick = () => editCode(D.codes.find(c => c.code === el.dataset.code)));
    }

    function editCode(c) {
        const v = c || { active: true };
        const reds = c ? D.redemptions.filter(r => r.code === c.code) : [];
        const dateVal = (ts) => ts ? dayKey(ts) : '';
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${c ? esc(c.code) : 'New discount code'}</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <form id="dc-form" class="grid g-2" style="margin-top:1.2rem">
                <div class="field"><label>Code</label><input class="inp" name="code" required pattern="[A-Za-z0-9_\\-]{3,30}" value="${esc(v.code || '')}" ${c ? 'readonly' : ''} placeholder="WELCOME10" style="text-transform:uppercase"></div>
                <div class="field"><label>Status</label><select class="inp" name="active"><option value="true" ${v.active ? 'selected' : ''}>Active</option><option value="false" ${!v.active ? 'selected' : ''}>Off</option></select></div>
                <div class="field"><label>Type</label><select class="inp" name="type"><option value="percent" ${!v.amount_off_cents ? 'selected' : ''}>Percent off</option><option value="amount" ${v.amount_off_cents ? 'selected' : ''}>Dollar amount off</option></select></div>
                <div class="field"><label>Value</label><input class="inp" name="value" type="number" min="0.01" step="0.01" required value="${v.percent_off ? Number(v.percent_off) : v.amount_off_cents ? v.amount_off_cents / 100 : ''}" placeholder="10"></div>
                <div class="field" style="grid-column:1/-1"><label>Internal note</label><input class="inp" name="description" value="${esc(v.description || '')}" placeholder="Rockhurst partnership, sibling discount…"></div>
                <div class="field" style="grid-column:1/-1"><label>Programs (leave all unticked = every program)</label>
                    <div class="row">${PROGRAMS.filter(p => p !== 'other').map(p => `<label class="row small" style="gap:.3rem"><input type="checkbox" name="programs" value="${p}" ${v.programs?.includes(p) ? 'checked' : ''}>${PROGRAM_NAME[p]}</label>`).join('')}</div></div>
                <div class="field" style="grid-column:1/-1"><label>Only these packages (optional, comma-separated keys)</label><input class="inp" name="package_keys" value="${esc((v.package_keys || []).join(', '))}" placeholder="group-8, group-12"></div>
                <div class="field"><label>Starts</label><input class="inp" name="starts_at" type="date" value="${dateVal(v.starts_at)}"></div>
                <div class="field"><label>Expires (end of day)</label><input class="inp" name="expires_at" type="date" value="${dateVal(v.expires_at)}"></div>
                <div class="field"><label>Max total uses</label><input class="inp" name="max_uses" type="number" min="1" value="${v.max_uses ?? ''}" placeholder="Unlimited"></div>
                <div class="field"><label>Max uses per email</label><input class="inp" name="max_uses_per_email" type="number" min="1" value="${v.max_uses_per_email ?? ''}" placeholder="Unlimited"></div>
                <div style="grid-column:1/-1" class="row"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save code</button>
                ${c ? `<button type="button" class="btn btn-ghost" id="dc-copy"><i class="fas fa-link"></i>Copy checkout link</button>` : ''}</div>
            </form>
            ${c ? `<section><h3>Redemptions (${reds.length})</h3>${reds.length ? reds.map(r => `<div class="list-item">
                <div style="flex:1"><b>${esc(r.email)}</b><div class="small muted">${fmt.date(r.created_at)} · ${esc(pkgName(r.package_key))}</div></div>
                <b class="text-primary">−${fmt.money2(r.discount_cents / 100)}</b></div>`).join('') : '<p class="small muted">Not used yet.</p>'}</section>` : ''}`);

        d.querySelector('#dc-copy')?.addEventListener('click', async () => {
            const pk = c.package_keys?.[0] || D.types.find(t => t.active && (!c.programs?.length || c.programs.includes(t.program)))?.key || 'group-8';
            const url = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}checkout.html?package=${pk}&code=${c.code}`;
            try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Checkout link:', url); }
        });
        d.querySelector('#dc-form').onsubmit = async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            const f = Object.fromEntries(fd);
            const val = Number(f.value);
            if (f.type === 'percent' && (val <= 0 || val > 100)) return toast('Percent must be between 1 and 100', true);
            const num = (x) => x === '' ? null : Number(x);
            const row = {
                code: f.code.trim().toUpperCase(),
                description: f.description || null,
                percent_off: f.type === 'percent' ? val : null,
                amount_off_cents: f.type === 'amount' ? Math.round(val * 100) : null,
                programs: fd.getAll('programs').length ? fd.getAll('programs') : null,
                package_keys: f.package_keys.trim() ? f.package_keys.split(',').map(x => x.trim()).filter(Boolean) : null,
                starts_at: f.starts_at ? new Date(f.starts_at + 'T00:00:00').toISOString() : null,
                expires_at: f.expires_at ? new Date(f.expires_at + 'T23:59:59').toISOString() : null,
                max_uses: num(f.max_uses), max_uses_per_email: num(f.max_uses_per_email),
                active: f.active === 'true',
            };
            const unknown = (row.package_keys || []).filter(k => !D.types.some(t => t.key === k));
            if (unknown.length) return toast('Unknown package key: ' + unknown.join(', '), true);
            const { error } = await sb.from('discount_codes').upsert(row);
            if (error) return toast(/duplicate|check/i.test(error.message) ? 'Code must be 3–30 letters/numbers and unique' : error.message, true);
            toast('Code saved');
            closeDrawer(); codes();
        };
    }


    // ════════════════════════════════════════════════════════════════════════
    //  CALENDAR HELPERS (dialogs used by Schedule)
    // ════════════════════════════════════════════════════════════════════════
    const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    // Package prefixes (the part of the key before "-") with a friendly label, e.g. indhg → Individual · Hocker Grove
    function prefixOptions() {
        const map = {};
        D.types.forEach(t => { const pfx = t.key.split('-')[0]; if (!map[pfx] || t.active) map[pfx] = { pfx, label: t.name.replace(/\s*\(retired\)/i, ''), program: t.program, active: t.active || map[pfx]?.active }; });
        D.rules.forEach(r => r.prefixes.forEach(pfx => { map[pfx] ||= { pfx, label: pfx, program: programOfKey(pfx + '-0'), active: true }; }));
        return Object.values(map).sort((a, b) => (b.active - a.active) || a.label.localeCompare(b.label));
    }
    const prefixLabel = (pfx) => prefixOptions().find(o => o.pfx === pfx)?.label || pfx;
    const prefixChecks = (name, selected = [], activeOnly = true) => prefixOptions().filter(o => o.active || !activeOnly || selected.includes(o.pfx))
        .map(o => `<label class="row small" style="gap:.35rem;min-width:46%"><input type="checkbox" name="${name}" value="${o.pfx}" ${selected.includes(o.pfx) ? 'checked' : ''}>${esc(o.label)} <span class="muted">(${o.pfx})</span></label>`).join('');
    const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };

    function confirmDialog(title, sub, onConfirm) {
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${esc(title)}</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <p class="muted small" style="margin:.4rem 0 0">${esc(sub)}</p>
            <section style="display:grid;gap:.6rem">
                <label class="row small" style="gap:.5rem"><input type="checkbox" id="cd-credit" checked>Give the session back to the player's package</label>
                <label class="row small" style="gap:.5rem"><input type="checkbox" id="cd-notify" checked>Email the player(s) a cancellation notice</label>
            </section>
            <section class="row"><button class="btn btn-dark" id="cd-go" style="background:#b91c1c"><i class="fas fa-ban"></i>Yes, cancel</button><button class="btn btn-ghost" data-close>Keep it</button></section>`);
        d.querySelector('#cd-go').onclick = async (e) => {
            e.target.disabled = true;
            try { await onConfirm(d.querySelector('#cd-credit').checked, d.querySelector('#cd-notify').checked); }
            catch (err) { toast(err.message, true); e.target.disabled = false; }
        };
    }

    function addPlayerDialog(s0, done) {
        const pfx = s0.prefixes || [];
        const candidates = D.bookings.filter(b => pfx.includes((b.package_key || '').split('-')[0])
            && (b.sessions_remaining === null || b.sessions_remaining > 0) && !(b.refunded_cents > 0 && b.sessions_remaining === 0));
        const slotId = s0.ruleId ? `r:${s0.ruleId}:${Math.round(new Date(s0.start).getTime() / 1000)}` : `s:${s0.sessionId}`;
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>Add a player</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <p class="muted small" style="margin:.4rem 0 0">${fmt.longDay(s0.start)} at ${fmt.time(s0.start)} · uses one session from the player's package</p>
            <section><input class="inp" id="ap-q" placeholder="Search name or email…"></section>
            <section id="ap-list"></section>
            <label class="row small" style="gap:.5rem"><input type="checkbox" id="ap-notify" checked>Email the player a confirmation</label>`);
        const paint = () => {
            const q = d.querySelector('#ap-q').value.toLowerCase();
            const list = candidates.filter(b => !q || `${b.player_name} ${b.email}`.toLowerCase().includes(q));
            d.querySelector('#ap-list').innerHTML = list.map(b => `<div class="list-item"><div style="flex:1"><b>${esc(b.player_name || b.email)}</b>
                <div class="small muted">${esc(b.email)} · ${esc(pkgName(b.package_key))} · ${b.sessions_remaining ?? '∞'} left</div></div>
                <button class="btn btn-primary btn-sm" data-bk="${b.id}">Add</button></div>`).join('')
                || `<p class="muted small">No packages with sessions left for this program.${pfx.length ? '' : ' (This session has no program set.)'}</p>`;
            d.querySelectorAll('[data-bk]').forEach(btn => btn.onclick = async () => {
                btn.disabled = true;
                try { await calFn({ action: 'owner-add', booking_id: btn.dataset.bk, slot_id: slotId, notify: d.querySelector('#ap-notify').checked });
                      D.bookings = null; toast('Player added'); done(); }
                catch (err) { toast(err.message, true); btn.disabled = false; }
            });
        };
        d.querySelector('#ap-q').oninput = paint; paint();
    }

    function editBlock(b) {
        const v = b || {};
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${b ? 'Blocked time' : 'Block time'}</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <p class="muted small" style="margin:.4rem 0 0">Nobody can book during this time. Existing bookings are not cancelled automatically — cancel them from the schedule if needed.</p>
            <form id="bk-form" class="grid g-2" style="margin-top:1.2rem">
                <div class="field"><label>From</label><input class="inp" type="datetime-local" name="from" required value="${toLocalInput(v.starts_at)}"></div>
                <div class="field"><label>To</label><input class="inp" type="datetime-local" name="to" required value="${toLocalInput(v.ends_at)}"></div>
                <div class="field" style="grid-column:1/-1"><label>Reason (only you see this)</label><input class="inp" name="reason" value="${esc(v.reason || '')}" placeholder="Holiday, field closed, tournament…"></div>
                <div class="field" style="grid-column:1/-1"><label>Applies to (leave all unticked = everything)</label><div class="row">${prefixChecks('pfx', v.prefixes || [])}</div></div>
                <div style="grid-column:1/-1" class="row"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save</button>
                ${b ? `<button type="button" class="btn btn-ghost" id="bk-del" style="color:#b91c1c"><i class="fas fa-trash"></i>Remove block</button>` : ''}</div>
            </form>`);
        d.querySelector('#bk-form').onsubmit = async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            const row = { starts_at: new Date(fd.get('from')).toISOString(), ends_at: new Date(fd.get('to')).toISOString(),
                          reason: fd.get('reason') || null, prefixes: fd.getAll('pfx').length ? fd.getAll('pfx') : null };
            if (row.ends_at <= row.starts_at) return toast('"To" must be after "From"', true);
            const q = b ? sb.from('calendar_blocks').update(row).eq('id', b.id) : sb.from('calendar_blocks').insert(row);
            const { error } = await q; if (error) return toast(error.message, true);
            await loadCal(true); toast('Saved'); closeDrawer(); rerenderCal();
        };
        d.querySelector('#bk-del')?.addEventListener('click', async () => {
            if (!confirm('Remove this block? Those times become bookable again.')) return;
            const { error } = await sb.from('calendar_blocks').delete().eq('id', b.id); if (error) return toast(error.message, true);
            await loadCal(true); toast('Block removed'); closeDrawer(); rerenderCal();
        });
    }

    function editAdhocSession() {
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>New one-off session</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <p class="muted small" style="margin:.4rem 0 0">For an extra session outside the weekly availability. Players with a matching package can book it online.</p>
            <form id="as-form" class="grid g-2" style="margin-top:1.2rem">
                <div class="field" style="grid-column:1/-1"><label>Title (players see this)</label><input class="inp" name="title" required placeholder="Group Session"></div>
                <div class="field"><label>Date</label><input class="inp" type="date" name="date" required value="${todayKey()}"></div>
                <div class="field"><label>Start time</label><input class="inp" type="time" name="time" required value="17:00"></div>
                <div class="field"><label>Duration (min)</label><input class="inp" type="number" name="dur" min="15" step="5" required value="60"></div>
                <div class="field"><label>Spots</label><input class="inp" type="number" name="cap" min="1" required value="1"></div>
                <div class="field" style="grid-column:1/-1"><label>Location</label><input class="inp" name="location"></div>
                <div class="field" style="grid-column:1/-1"><label>Who can book it</label><div class="row">${prefixChecks('pfx', [])}</div></div>
                <div style="grid-column:1/-1"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Create session</button></div>
            </form>`);
        d.querySelector('#as-form').onsubmit = async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            const pf = fd.getAll('pfx'); if (!pf.length) return toast('Tick at least one package type', true);
            const start = new Date(`${fd.get('date')}T${fd.get('time')}:00`);
            const end = new Date(start.getTime() + Number(fd.get('dur')) * 60000);
            const { error } = await sb.from('cal_sessions').insert({ title: fd.get('title'), prefixes: pf, location: fd.get('location') || null,
                starts_at: start.toISOString(), ends_at: end.toISOString(), capacity: Number(fd.get('cap')) });
            if (error) return toast(error.message, true);
            clearCalCache(); toast('Session created'); closeDrawer(); rerenderCal();
        };
    }
    const rerenderCal = () => { clearCalCache(); const h = (location.hash || '').slice(1).split('?')[0]; if (h === 'availability') availability(); else schedule(true); };

    // ════════════════════════════════════════════════════════════════════════
    //  AVAILABILITY (weekly hours, blocked time, booking rules)
    // ════════════════════════════════════════════════════════════════════════
    async function availability() {
        view.innerHTML = loader();
        try { await Promise.all([loadCore(), loadCal(true)]); } catch (e) { view.innerHTML = errorCard(e); return; }
        const st = D.settings || {};
        const upcomingBlocks = D.blocks.filter(b => new Date(b.ends_at) > new Date());
        view.innerHTML = header('Availability', 'When players can book. Times are Central. Changes apply to the website immediately.',
                `<button class="btn btn-ghost" id="av-block"><i class="fas fa-ban"></i>Block time</button><button class="btn btn-primary" id="av-new"><i class="fas fa-plus"></i>Add hours</button>`) + `
            <div class="card" style="margin-bottom:1rem"><h2>Weekly hours</h2>
                ${D.rules.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Hours</th><th>Session</th><th>For packages</th><th>Location</th><th class="num">Spots</th><th>Dates</th><th></th></tr></thead>
                <tbody>${[1, 2, 3, 4, 5, 6, 0].map(wd => {
                    // Grouped by day, Monday first; within a day, earliest start first
                    const rows = D.rules.filter(r => r.weekday === wd).sort((a, b) => a.start_time.localeCompare(b.start_time) || a.name.localeCompare(b.name));
                    return `<tr><td colspan="7" style="background:#f9fafb;padding:.55rem .75rem;border-top:2px solid var(--line)"><b>${WEEKDAYS[wd]}</b>${rows.length ? '' : ' <span class="small muted">· no hours</span>'}</td></tr>`
                        + rows.map(r => `<tr class="click" data-rule="${r.id}" style="${r.active ? '' : 'opacity:.5'}">
                    <td style="white-space:nowrap"><b>${r.start_time.slice(0, 5)}–${r.end_time.slice(0, 5)}</b></td>
                    <td>${esc(r.name)}<div class="small muted">${r.duration_min} min${r.step_min && r.step_min !== r.duration_min ? ` · every ${r.step_min} min` : ''}</div></td>
                    <td class="small">${r.prefixes.map(x => esc(prefixLabel(x))).join(', ')}</td>
                    <td class="small">${esc(r.location || '—')}</td>
                    <td class="num">${r.capacity}</td>
                    <td class="small">${r.valid_from || r.valid_until ? `${r.valid_from ? fmt.date(r.valid_from + 'T12:00:00') : '…'} → ${r.valid_until ? fmt.date(r.valid_until + 'T12:00:00') : '…'}` : 'Always'}</td>
                    <td>${r.active ? '<span class="pill green">On</span>' : '<span class="pill">Off</span>'}</td></tr>`).join('');
                }).join('')}</tbody></table></div>`
                : `<div class="empty">No weekly hours yet — nobody can book online until you add some.<br><button class="btn btn-primary btn-sm" id="av-new2" style="margin-top:.75rem"><i class="fas fa-plus"></i>Add your first hours</button></div>`}
            </div>
            <div class="grid g-2">
                <div class="card"><h2>Blocked time <button class="btn btn-ghost btn-sm" id="av-block2"><i class="fas fa-plus"></i>Block</button></h2>
                    ${upcomingBlocks.length ? upcomingBlocks.map(b => `<div class="list-item" style="cursor:pointer" data-blockid="${b.id}"><i class="fas fa-ban muted"></i>
                        <div style="flex:1"><b>${fmt.day(b.starts_at)} ${fmt.time(b.starts_at)} → ${dayKey(b.ends_at) !== dayKey(b.starts_at) ? fmt.day(b.ends_at) + ' ' : ''}${fmt.time(b.ends_at)}</b>
                        <div class="small muted">${esc(b.reason || '')}${b.prefixes ? ' · ' + b.prefixes.map(prefixLabel).map(esc).join(', ') : ' · everything'}</div></div></div>`).join('')
                    : '<div class="empty">Nothing blocked. Use this for holidays, closed fields or days you\'re away.</div>'}
                </div>
                <div class="card"><h2>Booking rules</h2>
                    <form id="st-form" style="display:grid;gap:.8rem">
                        <div class="grid g-2">
                            <div class="field"><label>Players can change/cancel until (hours before)</label><input class="inp" type="number" min="0" name="cancel_hours" value="${st.cancel_hours ?? 24}"></div>
                            <div class="field"><label>Minimum notice to book (hours)</label><input class="inp" type="number" min="0" name="min_notice_hours" value="${st.min_notice_hours ?? 12}"></div>
                            <div class="field"><label>Book up to (days ahead)</label><input class="inp" type="number" min="1" name="horizon_days" value="${st.horizon_days ?? 60}"></div>
                            <div class="field"><label>Coach email (copy of bookings)</label><input class="inp" type="email" name="coach_email" value="${esc(st.coach_email || '')}"></div>
                        </div>
                        <label class="row small" style="gap:.5rem"><input type="checkbox" name="coach_notify" ${st.coach_notify !== false ? 'checked' : ''}>Send the coach a copy of every confirmation and cancellation</label>
                        <label class="row small" style="gap:.5rem"><input type="checkbox" name="allow_siblings_same_slot" ${st.allow_siblings_same_slot !== false ? 'checked' : ''}>Siblings can book the same time slot <span class="muted">(same family email, each with their own package)</span></label>
                        <div><button class="btn btn-primary btn-sm" type="submit"><i class="fas fa-check"></i>Save rules</button></div>
                    </form>
                </div>
            </div>
            <div class="card" style="margin-top:1rem"><h2>Move over from Cal.com</h2>
                <p class="small muted" style="margin:0 0 .8rem">One-time step: copies every upcoming Cal.com booking into this calendar (players keep their spots, coach feedback moves with them). Safe to run twice — already-imported bookings are skipped. Set up your weekly hours first so imported sessions line up with them.</p>
                <button class="btn btn-dark btn-sm" id="av-import"><i class="fas fa-file-import"></i>Import upcoming Cal.com bookings</button>
                <div id="av-import-out" class="small" style="margin-top:.8rem"></div>
            </div>`;
        const newRule = () => editRule(null);
        document.getElementById('av-new').onclick = newRule;
        document.getElementById('av-new2')?.addEventListener('click', newRule);
        document.getElementById('av-block').onclick = () => editBlock(null);
        document.getElementById('av-block2').onclick = () => editBlock(null);
        view.querySelectorAll('[data-rule]').forEach(el => el.onclick = () => editRule(D.rules.find(r => r.id === el.dataset.rule)));
        view.querySelectorAll('[data-blockid]').forEach(el => el.onclick = () => editBlock(D.blocks.find(b => b.id === el.dataset.blockid)));
        document.getElementById('st-form').onsubmit = async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            const row = { id: 1, cancel_hours: +f.cancel_hours, min_notice_hours: +f.min_notice_hours, horizon_days: +f.horizon_days,
                          coach_email: f.coach_email || null, coach_notify: !!f.coach_notify, allow_siblings_same_slot: !!f.allow_siblings_same_slot };
            const { error } = await sb.from('calendar_settings').upsert(row); if (error) return toast(error.message, true);
            await loadCal(true); toast('Booking rules saved');
        };
        document.getElementById('av-import').onclick = async (e) => {
            if (!confirm('Import all upcoming Cal.com bookings into the new calendar now?')) return;
            e.target.disabled = true; const out = document.getElementById('av-import-out'); out.innerHTML = loader('Importing…');
            try {
                const r = await calFn({ action: 'import-cal' });
                out.innerHTML = `<b>Done.</b> Found ${r.cal_bookings} Cal.com bookings · imported ${r.imported} player spots (${r.linked_to_package} linked to a package) · ${r.already} already imported · ${r.notes_moved} notes moved.
                    ${r.problems?.length ? `<div class="muted" style="margin-top:.4rem">Problems:<br>${r.problems.map(esc).join('<br>')}</div>` : ''}`;
                clearCalCache();
            } catch (err) { out.innerHTML = `<span style="color:#b91c1c">${esc(err.message)}</span>`; }
            e.target.disabled = false;
        };
    }

    function editRule(r) {
        const v = r || { active: true, duration_min: 60, capacity: 1, start_time: '17:00', end_time: '20:00', prefixes: [] };
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${r ? 'Edit hours' : 'Add weekly hours'}</h2><button class="close" data-close><i class="fas fa-xmark"></i></button></div>
            <form id="rl-form" class="grid g-2" style="margin-top:1.2rem">
                <div class="field" style="grid-column:1/-1"><label>${r ? 'Day' : 'Days (tick every day with these hours)'}</label>
                    <div class="row">${WEEKDAYS.map((w, i) => r
                        ? `<label class="row small" style="gap:.3rem"><input type="radio" name="wd" value="${i}" ${v.weekday === i ? 'checked' : ''}>${w.slice(0, 3)}</label>`
                        : `<label class="row small" style="gap:.3rem"><input type="checkbox" name="wd" value="${i}">${w.slice(0, 3)}</label>`).join('')}</div></div>
                <div class="field"><label>From</label><input class="inp" type="time" name="start_time" required value="${v.start_time.slice(0, 5)}"></div>
                <div class="field"><label>Until</label><input class="inp" type="time" name="end_time" required value="${v.end_time.slice(0, 5)}"></div>
                <div class="field"><label>Session length (min)</label><input class="inp" type="number" min="15" step="5" name="duration_min" required value="${v.duration_min}"></div>
                <div class="field"><label>New session every (min, optional)</label><input class="inp" type="number" min="5" step="5" name="step_min" value="${v.step_min ?? ''}" placeholder="= session length"></div>
                <div class="field"><label>Spots per session</label><input class="inp" type="number" min="1" name="capacity" required value="${v.capacity}"></div>
                <div class="field"><label>Name players see</label><input class="inp" name="name" required value="${esc(v.name || '')}" placeholder="Individual Session"></div>
                <div class="field" style="grid-column:1/-1"><label>Location</label><input class="inp" name="location" value="${esc(v.location || '')}" placeholder="Hocker Grove MS"></div>
                <div class="field" style="grid-column:1/-1"><label>Which packages can book these hours</label><div class="row">${prefixChecks('pfx', v.prefixes)}</div></div>
                <div class="field"><label>Starting (optional)</label><input class="inp" type="date" name="valid_from" value="${v.valid_from || ''}"></div>
                <div class="field"><label>Ending (optional)</label><input class="inp" type="date" name="valid_until" value="${v.valid_until || ''}"></div>
                <div class="field"><label>Min. notice override (hours)</label><input class="inp" type="number" min="0" name="min_notice_hours" value="${v.min_notice_hours ?? ''}" placeholder="Use default"></div>
                <div class="field"><label>Status</label><select class="inp" name="active"><option value="true" ${v.active ? 'selected' : ''}>On</option><option value="false" ${!v.active ? 'selected' : ''}>Off</option></select></div>
                <p class="small muted" style="grid-column:1/-1;margin:0">Example: 17:00–19:00 with 60-min sessions gives 17:00 and 18:00. Group sessions: set spots to the group size.</p>
                <div style="grid-column:1/-1" class="row"><button class="btn btn-primary" type="submit"><i class="fas fa-check"></i>Save</button>
                ${r ? `<button type="button" class="btn btn-ghost" id="rl-del" style="color:#b91c1c"><i class="fas fa-trash"></i>Delete</button>` : ''}</div>
            </form>`);
        d.querySelector('#rl-form').onsubmit = async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            const days = fd.getAll('wd').map(Number); const pf = fd.getAll('pfx');
            if (!days.length) return toast('Pick at least one day', true);
            if (!pf.length) return toast('Pick at least one package type', true);
            if (fd.get('end_time') <= fd.get('start_time')) return toast('"Until" must be after "From"', true);
            const num = (x) => x === '' || x === null ? null : Number(x);
            const base = { name: fd.get('name'), prefixes: pf, location: fd.get('location') || null, start_time: fd.get('start_time'), end_time: fd.get('end_time'),
                duration_min: +fd.get('duration_min'), step_min: num(fd.get('step_min')), capacity: +fd.get('capacity'),
                valid_from: fd.get('valid_from') || null, valid_until: fd.get('valid_until') || null,
                min_notice_hours: num(fd.get('min_notice_hours')), active: fd.get('active') === 'true' };
            const q = r ? sb.from('calendar_rules').update({ ...base, weekday: days[0] }).eq('id', r.id)
                        : sb.from('calendar_rules').insert(days.map(wd => ({ ...base, weekday: wd })));
            const { error } = await q; if (error) return toast(error.message, true);
            toast('Hours saved'); closeDrawer(); availability();
        };
        d.querySelector('#rl-del')?.addEventListener('click', async () => {
            if (!confirm('Delete these hours? Sessions already booked stay on the calendar.')) return;
            const { error } = await sb.from('calendar_rules').delete().eq('id', r.id); if (error) return toast(error.message, true);
            toast('Deleted'); closeDrawer(); availability();
        });
    }

    // ── Draw: a soccer pitch to sketch plays on, 5 colours ──────────────
    function draw() {
        const COLORS = [['#ffffff', 'White'], ['#facc15', 'Yellow'], ['#ef4444', 'Red'], ['#2563eb', 'Blue'], ['#111827', 'Black']];
        const SIZES = [['3', 'Thin'], ['6', 'Medium'], ['11', 'Thick']];
        const KEY = 'bcn.drawing';
        let strokes = [];
        try { strokes = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { strokes = []; }
        let color = COLORS[1][0], size = 6, live = null;
        const swatch = ([c, n]) => `<button class="draw-sw" data-color="${c}" title="${n}" aria-label="${n}" style="width:30px;height:30px;border-radius:999px;background:${c};border:3px solid ${c === color ? '#449b18' : '#d1d5db'};cursor:pointer;box-shadow:inset 0 0 0 2px #fff"></button>`;
        view.innerHTML = header('Draw', 'Sketch a play or a drill on the pitch. The drawing stays on this device until you clear it.')
            + `<div class="card" style="padding:1rem">
                <div class="row" style="justify-content:space-between;margin-bottom:.8rem;gap:.75rem">
                    <div class="row" style="gap:.5rem" id="draw-colors">${COLORS.map(swatch).join('')}</div>
                    <div class="row" style="gap:.4rem">
                        <select class="inp" id="draw-size" style="width:auto;padding:.35rem .6rem">${SIZES.map(([v, n]) => `<option value="${v}" ${+v === size ? 'selected' : ''}>${n}</option>`).join('')}</select>
                        <button class="btn btn-ghost btn-sm" id="draw-undo"><i class="fas fa-rotate-left"></i>Undo</button>
                        <button class="btn btn-ghost btn-sm" id="draw-clear"><i class="fas fa-trash"></i>Clear</button>
                        <button class="btn btn-dark btn-sm" id="draw-save"><i class="fas fa-download"></i>Save image</button>
                    </div>
                </div>
                <canvas id="pitch" style="display:block;width:100%;border-radius:.75rem;touch-action:none;cursor:crosshair"></canvas>
            </div>`;
        const cv = view.querySelector('#pitch'), ctx = cv.getContext('2d');
        const ASPECT = 68 / 105;

        function field(w, h) {
            // grass stripes
            const n = 12;
            for (let i = 0; i < n; i++) { ctx.fillStyle = i % 2 ? '#3f8f2a' : '#47a030'; ctx.fillRect(i * w / n, 0, w / n + 1, h); }
            const m = w * 0.04, W = w - 2 * m, H = h - 2 * m, sx = W / 105, sy = H / 68;
            const X = (x) => m + x * sx, Y = (y) => m + y * sy;
            ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = Math.max(1.5, w / 450); ctx.lineCap = 'butt';
            const rect = (x, y, rw, rh) => ctx.strokeRect(X(x), Y(y), rw * sx, rh * sy);
            rect(0, 0, 105, 68);
            ctx.beginPath(); ctx.moveTo(X(52.5), Y(0)); ctx.lineTo(X(52.5), Y(68)); ctx.stroke();
            ctx.beginPath(); ctx.ellipse(X(52.5), Y(34), 9.15 * sx, 9.15 * sy, 0, 0, Math.PI * 2); ctx.stroke();
            rect(0, 13.84, 16.5, 40.32); rect(105 - 16.5, 13.84, 16.5, 40.32);
            rect(0, 24.84, 5.5, 18.32); rect(105 - 5.5, 24.84, 5.5, 18.32);
            // goals
            ctx.strokeRect(X(-2), Y(30.34), 2 * sx, 7.32 * sy); ctx.strokeRect(X(105), Y(30.34), 2 * sx, 7.32 * sy);
            // penalty arcs
            const arc = (cx, a0, a1) => { ctx.beginPath(); ctx.ellipse(X(cx), Y(34), 9.15 * sx, 9.15 * sy, 0, a0, a1); ctx.stroke(); };
            arc(11, -0.93, 0.93); arc(94, Math.PI - 0.93, Math.PI + 0.93);
            // spots
            ctx.fillStyle = '#fff';
            [[52.5, 34], [11, 34], [94, 34]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(X(x), Y(y), Math.max(2, w / 300), 0, Math.PI * 2); ctx.fill(); });
        }
        function paintStroke(s, w, h) {
            ctx.strokeStyle = s.c; ctx.lineWidth = s.w * (w / 900); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
            ctx.beginPath();
            s.p.forEach(([x, y], i) => i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h));
            if (s.p.length === 1) ctx.lineTo(s.p[0][0] * w + 0.01, s.p[0][1] * h);
            ctx.stroke();
        }
        function redraw() {
            const w = cv.width, h = cv.height;
            ctx.clearRect(0, 0, w, h); field(w, h);
            strokes.forEach(s => paintStroke(s, w, h));
            if (live) paintStroke(live, w, h);
        }
        function fit() {
            const dpr = window.devicePixelRatio || 1, cw = cv.clientWidth;
            cv.style.height = (cw * ASPECT) + 'px';
            cv.width = Math.round(cw * dpr); cv.height = Math.round(cw * ASPECT * dpr);
            redraw();
        }
        const store = () => { try { localStorage.setItem(KEY, JSON.stringify(strokes)); } catch (e) {} };
        const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
        cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); live = { c: color, w: size, p: [pos(e)] }; redraw(); });
        cv.addEventListener('pointermove', (e) => { if (!live) return; live.p.push(pos(e)); redraw(); });
        const end = () => { if (!live) return; strokes.push(live); live = null; store(); redraw(); };
        cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
        view.querySelectorAll('.draw-sw').forEach(b => b.addEventListener('click', () => {
            color = b.dataset.color;
            view.querySelectorAll('.draw-sw').forEach(x => x.style.borderColor = x.dataset.color === color ? '#449b18' : '#d1d5db');
        }));
        view.querySelector('#draw-size').addEventListener('change', (e) => { size = +e.target.value; });
        // Clear can be undone: Undo on an empty pitch brings the last cleared drawing back
        let cleared = null;
        view.querySelector('#draw-undo').addEventListener('click', () => {
            if (strokes.length) strokes.pop(); else if (cleared) { strokes = cleared; cleared = null; }
            store(); redraw();
        });
        view.querySelector('#draw-clear').addEventListener('click', () => { if (strokes.length) { cleared = strokes; strokes = []; store(); redraw(); } });
        view.querySelector('#draw-save').addEventListener('click', () => {
            const a = document.createElement('a'); a.download = 'bcn-pitch.png'; a.href = cv.toDataURL('image/png'); a.click();
        });
        const onResize = () => { if (document.body.contains(cv)) fit(); else window.removeEventListener('resize', onResize); };
        window.addEventListener('resize', onResize);
        fit();
    }

    // ── Boot ────────────────────────────────────────────────────────────────
    router({ dashboard, finance, crm, schedule: () => schedule(), availability, planner, draw, types, codes }, 'dashboard');
})();
