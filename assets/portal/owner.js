// BCN Fútbol Academy — Owner portal
(async function () {
    const { sb, cal, esc, fmt, parseMoney, dayKey, tzHours, toast, drawer, closeDrawer, loader, stars, statusPill,
            downloadCSV, router, programOfKey } = BCN;
    const view = document.getElementById('view');

    const me = await BCN.requireAuth('owner');
    if (!me) return;
    document.getElementById('shell').style.visibility = 'visible';
    document.getElementById('me-email').textContent = me.email;

    const PROGRAMS = ['individual', 'group', 'winter', 'summer', 'preseason', 'other'];
    const PROGRAM_NAME = { individual: 'Individual', group: 'Group', winter: 'Winter Training', summer: 'Summer Development', preseason: 'Preseason Lab', other: 'Other' };
    const PROGRAM_COLOR = { individual: '#449b18', group: '#111827', winter: '#2563eb', summer: '#f59e0b', preseason: '#7c3aed', other: '#6b7280' };

    // ── Data cache ──────────────────────────────────────────────────────────
    const D = { bookings: null, types: [], crm: [], notes: [], plans: [], codes: [], redemptions: [], calCache: {} };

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

    async function calRange(fromISO, toISO, force) {
        const k = fromISO + '|' + toISO;
        if (!D.calCache[k] || force) D.calCache[k] = await cal('schedule', { from: fromISO, to: toISO });
        return D.calCache[k];
    }

    const typeOf = (key) => D.types.find(t => t.key === key);
    const pkgName = (key) => typeOf(key)?.name || key || '—';
    const progOf = (key) => typeOf(key)?.program || programOfKey(key);
    const amount = (b) => parseMoney(b.price_paid);
    const todayKey = () => dayKey(new Date());
    const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const keyToNoon = (k) => new Date(k + 'T12:00:00');
    const localKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const isCancelled = (s) => /cancel|reject/i.test(s.status || '');
    const noteKey = (s, email) => (s.attendees || []).length > 1 ? `${s.uid}::${String(email).toLowerCase()}` : s.uid;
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

        // Cal.com: past 14 days → next 8 days
        try {
            const from = addDays(now, -14).toISOString(), to = addDays(now, 8).toISOString();
            const all = (await calRange(from, to)).filter(s => !isCancelled(s));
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
                : '<div class="empty">All caught up 🎉</div>';
            const byUid = Object.fromEntries(all.map(s => [s.uid, s]));
            view.querySelectorAll('[data-sess]').forEach(el => el.addEventListener('click', () => openSession([byUid[el.dataset.sess]])));
        } catch (e) {
            ['d-upcoming', 'd-feedback'].forEach(id => document.getElementById(id).innerHTML = `<div class="empty">Couldn't reach Cal.com: ${esc(e.message)}</div>`);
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
                <div class="kpi dark"><div class="lbl">Revenue</div><div class="val">${fmt.money(rev)}</div><div class="sub">${dRev === null ? '&nbsp;' : `<span style="color:${dRev >= 0 ? '#86efac' : '#fca5a5'}">${dRev >= 0 ? '▲' : '▼'} ${Math.abs(dRev)}%</span> vs previous period`}</div></div>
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
                    <tbody>${rows.map(b => `<tr class="click" data-contact="${esc((b.email || '').toLowerCase())}"><td class="small">${fmt.date(b.created_at)}</td><td><b>${esc(b.player_name || '—')}</b><div class="small muted">${esc(b.email || '')}</div></td><td class="small">${esc(pkgName(b.package_key))}${b.discount_code ? ` <span class="pill yellow">${esc(b.discount_code)}</span>` : ''}</td><td class="num"><b>${esc(b.price_paid || '')}</b></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No transactions.</td></tr>'}</tbody></table></div></div>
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
                <b>${esc(b.price_paid || '')}</b></div>`).join('')}</section>` : ''}
            ${notes.length ? `<section><h3>Session history</h3>${notes.slice(0, 10).map(n => `<div style="margin-bottom:.8rem">
                <div class="small"><b>${n.session_start ? fmt.day(n.session_start) : ''}</b> ${stars(n.rating)}</div>
                ${n.coach_feedback ? `<div class="feedback-box small" style="margin-top:.3rem">${esc(n.coach_feedback)}</div>` : ''}
                ${n.player_comment ? `<div class="comment-box small" style="margin-top:.3rem"><b>Player:</b> ${esc(n.player_comment)}</div>` : ''}</div>`).join('')}</section>` : ''}
        `);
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

        view.innerHTML = header('Schedule', 'Live from Cal.com · times in Central Time',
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
        document.getElementById('sch-prog').onchange = (e) => { sch.program = e.target.value; schedule(); };
        view.querySelectorAll('#sch-mode button').forEach(b => b.onclick = () => { sch.mode = b.dataset.m; schedule(); });
        view.querySelectorAll('#sch-span button').forEach(b => b.onclick = () => { sch.span = b.dataset.s; schedule(); });

        let events;
        try {
            await loadCore();
            const from = new Date(first + 'T00:00:00Z'); from.setUTCDate(from.getUTCDate() - 1);
            const to = new Date(last + 'T00:00:00Z'); to.setUTCDate(to.getUTCDate() + 2);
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
            (blocks[k] ||= { start: s.start, end: s.end, program: s.program, title: s.title, items: [] }).items.push(s);
        });
        const blockList = Object.values(blocks).sort((a, b) => a.start.localeCompare(b.start));
        const body = document.getElementById('sch-body');

        const blockPeople = (b) => b.items.flatMap(s => s.attendees || []);
        const planFor = (b) => D.plans.find(p => b.items.some(s => s.uid === p.cal_booking_uid));
        const fbDone = (b) => b.items.every(s => (s.attendees || []).every(a => noteOf(noteKey(s, a.email))?.coach_feedback));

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
                            <div style="flex:1;min-width:0"><b>${esc(people.map(a => a.name || a.email).join(', ') || b.title)}</b>
                                <div class="small muted">${esc(PROGRAM_NAME[b.program] || b.title)}${people.length > 1 ? ` · ${people.length} players` : ''}${b.items[0].location ? ' · ' + esc(b.items[0].location) : ''}</div></div>
                            <div class="row">${planFor(b) ? '<span class="pill"><i class="fas fa-clipboard-list"></i>Plan</span>' : ''}${past ? (fbDone(b) ? '<span class="pill green"><i class="fas fa-check"></i>Feedback</span>' : '<span class="pill yellow">Feedback due</span>') : ''}${statusPill(b.items[0].status)}</div>
                        </div>`;
                    }).join('') : '<p class="small muted" style="margin:.2rem 0 0">No sessions</p>'}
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
                    ${blockList.filter(b => dayKey(b.start) === k).map(b => {
                        const top = (tzHours(b.start) - minH) * PX;
                        const h = Math.max(22, (new Date(b.end) - new Date(b.start)) / 36e5 * PX - 2);
                        const people = blockPeople(b);
                        return `<div class="wk-ev prog-${b.program}" style="top:${top}px;height:${h}px" data-block="${blockList.indexOf(b)}" title="${esc(people.map(a => a.name).join(', '))}">
                            <b>${people.length > 1 ? people.length + ' players' : esc(people[0]?.name || b.title)}</b>${fmt.time(b.start)}${h > 44 ? `<br>${esc(PROGRAM_NAME[b.program] || '')}` : ''}</div>`;
                    }).join('')}
                    ${k === todayKey() ? `<div style="position:absolute;left:0;right:0;top:${(tzHours(new Date()) - minH) * PX}px;border-top:2px solid #ef4444;z-index:2"></div>` : ''}
                </div>`).join('')}
            </div></div>
            <div class="row small muted" style="margin-top:.75rem">${PROGRAMS.filter(p => p !== 'other').map(p => `<span class="row" style="gap:.35rem">${progDot(p)}${PROGRAM_NAME[p]}</span>`).join('')}</div>`;
        }
        body.querySelectorAll('[data-block]').forEach(el => el.addEventListener('click', () => openSession(blockList[+el.dataset.block].items)));
    }

    // Session drawer: attendees, plan, feedback per player
    function openSession(items) {
        items = items.filter(Boolean);
        if (!items.length) return;
        const s0 = items[0];
        const people = items.flatMap(s => (s.attendees || []).map(a => ({ s, a, k: noteKey(s, a.email) })));
        const plan = D.plans.find(p => items.some(s => s.uid === p.cal_booking_uid));
        const past = new Date(s0.end) < new Date();
        const planHref = plan ? `#planner?id=${plan.id}`
            : `#planner?new=1&uid=${encodeURIComponent(s0.uid)}&date=${dayKey(s0.start)}&time=${encodeURIComponent(fmtHM(s0.start))}&program=${s0.program}`;

        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><span class="pill" style="background:${PROGRAM_COLOR[s0.program]};color:#fff">${PROGRAM_NAME[s0.program] || 'Session'}</span>
                <h2 style="margin-top:.5rem">${fmt.longDay(s0.start)}</h2><p class="muted small" style="margin:.2rem 0 0">${fmt.time(s0.start)} – ${fmt.time(s0.end)}${s0.location ? ' · ' + esc(s0.location) : ''}</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            <div class="row" style="margin-top:1rem"><a class="btn ${plan ? 'btn-dark' : 'btn-ghost'} btn-sm" href="${planHref}" data-close><i class="fas fa-clipboard-list"></i>${plan ? 'Open plan: ' + esc(plan.title) : 'Create session plan'}</a>${statusPill(s0.status)}</div>
            ${people.map(({ s, a, k }, i) => {
                const n = noteOf(k) || {};
                return `<section style="border-top:1px solid var(--line);padding-top:1.1rem">
                    <div class="row" style="justify-content:space-between">
                        <div><b style="font-size:1.05rem">${esc(a.name || a.email)}</b><div class="small muted">${esc(a.email)}</div></div>
                        <button class="btn btn-ghost btn-sm" data-crm="${esc(String(a.email).toLowerCase())}"><i class="fas fa-address-card"></i>Profile</button>
                    </div>
                    ${n.player_comment ? `<div class="comment-box" style="margin-top:.75rem"><b class="small">Player comment${n.comment_at ? ' · ' + fmt.date(n.comment_at) : ''}:</b><br>${esc(n.player_comment)}</div>` : ''}
                    <form data-fb="${i}" style="margin-top:.85rem;display:grid;gap:.7rem">
                        <div class="field"><label>Rating</label><div class="stars-input" data-rating="${n.rating || 0}">${[1, 2, 3, 4, 5].map(r => `<button type="button" data-r="${r}" class="${r <= (n.rating || 0) ? 'on' : ''}">★</button>`).join('')}</div></div>
                        <div class="field"><label>Focus areas (comma-separated)</label><input class="inp" name="focus" value="${esc(n.focus_areas || '')}" placeholder="First touch, scanning, weak foot"></div>
                        <div class="field"><label>Feedback for the player</label><textarea class="inp" name="fb" rows="4" placeholder="${past ? 'What went well, what to work on…' : 'You can write this after the session'}">${esc(n.coach_feedback || '')}</textarea></div>
                        <div class="row" style="justify-content:space-between"><span class="small muted">${n.feedback_at ? 'Sent ' + fmt.date(n.feedback_at) : 'Player sees this in their portal'}</span><button class="btn btn-primary btn-sm" type="submit"><i class="fas fa-paper-plane"></i>Save feedback</button></div>
                    </form>
                </section>`;
            }).join('') || '<section><p class="muted">No attendees on this booking.</p></section>'}
        `);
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

    // ── Boot ────────────────────────────────────────────────────────────────
    router({ dashboard, finance, crm, schedule: () => schedule(), planner, types, codes }, 'dashboard');
})();
