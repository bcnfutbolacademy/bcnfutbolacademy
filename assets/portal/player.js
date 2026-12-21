// BCN Fútbol Academy — Player portal
(async function () {
    const { sb, esc, fmt, parseMoney, toast, drawer, closeDrawer, loader, stars, statusPill, router, flattenSessions, SESSION_SELECT } = BCN;
    const view = document.getElementById('view');

    const me = await BCN.requireAuth(null);
    if (!me) return;
    const isOwner = me.role === 'owner';
    window.__me = me;
    if (isOwner) {
        // Owners can still look at the player view (all players), with a way back
        document.getElementById('side-extra').innerHTML =
            '<a href="owner.html" style="display:block;color:#fff;font-weight:600;text-decoration:none;margin-top:.35rem"><i class="fas fa-gauge" style="margin-right:.4rem"></i>Owner dashboard</a>';
        document.querySelector('.p-mobilebar').insertAdjacentHTML('afterbegin',
            '<a href="owner.html" style="color:#fff;font-weight:600;font-size:.8rem;margin-right:.6rem;text-decoration:none">Owner dashboard</a>');
    }
    BCN.offerPassword(me);

    // ── State ───────────────────────────────────────────────────────────────
    const S = { bookings: null, sessions: null, notes: null, types: {}, calError: null };

    async function loadAll(force) {
        if (S.bookings && !force) return;
        const [b, n, t] = await Promise.all([
            sb.from('bookings').select('*').order('created_at', { ascending: false }),
            sb.from('session_notes').select('*').order('session_start', { ascending: false }),
            sb.from('booking_types').select('key,name,program,sessions,location,valid_days'),
        ]);
        S.bookings = b.data || [];
        S.notes = n.data || [];
        (t.data || []).forEach(x => (S.types[x.key] = x));
        // My sessions: RLS returns only sessions I'm booked into, and only my own rows inside them
        const { data: rows, error } = await sb.from('cal_sessions').select(SESSION_SELECT).order('starts_at');
        if (error) { S.sessions = []; S.calError = error.message; console.error(error); }
        else {
            S.calError = null;
            S.sessions = flattenSessions(rows);
            // A session I cancelled myself still shows (as cancelled) so the history is complete
            (rows || []).forEach(cs => (cs.session_bookings || []).filter(b => b.status === 'cancelled').forEach(b => S.sessions.push({
                uid: b.id, sessionId: cs.id, title: cs.title, start: cs.starts_at, end: cs.ends_at, location: cs.location,
                program: BCN.programOfPrefixes(cs.prefixes), status: 'cancelled', attendance: 'cancelled',
                attendees: [{ name: b.player_name, email: b.email }],
            })));
        }
    }

    // Multi-attendee (group) bookings store one note per player: "<uid>::<email>"
    const keyFor = (s) => (s?.attendees || []).length > 1 ? `${s.uid}::${me.email}` : s.uid;
    const noteFor = (uid) => S.notes.find(n => n.cal_booking_uid === uid || n.cal_booking_uid === `${uid}::${me.email}`);
    const pkgName = (key) => S.types[key]?.name || key || 'Package';
    const playerName = () => S.bookings.find(b => b.player_name)?.player_name || me.full_name || me.email.split('@')[0];
    // Greeting: the owner sees everyone's bookings here, so greet them by their own name
    const greetName = () => isOwner ? ((me.full_name || '').split(' ')[0] || 'Coach') : playerName().split(' ')[0];
    const now = () => new Date();
    const isCancelled = (s) => /cancel|reject/i.test(s.status || '');
    const upcoming = () => S.sessions.filter(s => new Date(s.end) >= now() && !isCancelled(s));
    const past = () => S.sessions.filter(s => new Date(s.end) < now() && !isCancelled(s)).reverse();

    function header(title, sub, right = '') {
        return `<div class="p-top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${right}</div>`;
    }

    function summaryKpis() {
        const remaining = S.bookings.reduce((a, b) => a + (b.sessions_remaining ?? 0), 0);
        const unlimited = S.bookings.some(b => b.sessions_remaining === null && b.sessions_total === null);
        const next = upcoming()[0];
        const fb = S.notes.filter(n => n.coach_feedback).length;
        return `<div class="grid g-4" style="margin-bottom:1.25rem">
            <div class="kpi dark"><div class="lbl">Next session</div><div class="val" style="font-size:1.2rem">${next ? fmt.day(next.start) : '—'}</div><div class="sub">${next ? fmt.time(next.start) + ' · ' + esc(next.title || '') : 'Nothing scheduled'}</div></div>
            <div class="kpi green"><div class="lbl">Sessions remaining</div><div class="val">${unlimited ? '∞' : remaining}</div><div class="sub">across ${S.bookings.length} package${S.bookings.length === 1 ? '' : 's'}</div></div>
            <div class="kpi"><div class="lbl">Sessions attended</div><div class="val">${past().length}</div><div class="sub">${upcoming().length} upcoming</div></div>
            <div class="kpi"><div class="lbl">Coach feedback</div><div class="val">${fb}</div><div class="sub">session reports</div></div>
        </div>`;
    }

    function calWarning() {
        return S.calError ? `<div class="card" style="border-color:#fde68a;background:#fffbeb;margin-bottom:1rem"><b>Couldn't load your schedule right now.</b> <span class="small muted">Please refresh in a minute. (${esc(S.calError)})</span></div>` : '';
    }

    function sessionRow(s, opts = {}) {
        const n = noteFor(s.uid);
        const icons = [
            n?.coach_feedback ? '<span class="pill green"><i class="fas fa-clipboard-check"></i>Feedback</span>' : '',
            n?.player_comment ? '<span class="pill"><i class="fas fa-comment"></i>Commented</span>' : '',
            statusPill(s.status),
        ].join(' ');
        return `<div class="list-item">
            <div class="date-chip ${opts.green ? 'green' : ''}"><span>${fmt.mon(s.start)}</span><b>${fmt.dayNum(s.start)}</b></div>
            <div style="flex:1;min-width:0">
                <div style="font-weight:700">${esc(s.title || 'Session')}</div>
                <div class="small muted">${fmt.day(s.start)} · ${fmt.time(s.start)}–${fmt.time(s.end)}${s.location ? ' · ' + esc(s.location) : ''}</div>
                <div class="row" style="margin-top:.3rem">${icons}</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-open="${esc(s.uid)}">${opts.cta || 'Details'}</button>
        </div>`;
    }

    function bindOpen(root) {
        root.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openSession(b.dataset.open)));
    }

    // ── Session drawer: details + feedback + comment ────────────────────────
    function openSession(uid) {
        const s = S.sessions.find(x => x.uid === uid);
        if (!s) return;
        const n = noteFor(uid) || {};
        const d = drawer(`
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <div><h2>${esc(s.title || 'Session')}</h2><p class="muted small" style="margin:.25rem 0 0">${fmt.longDay(s.start)} · ${fmt.time(s.start)}–${fmt.time(s.end)}</p></div>
                <button class="close" data-close aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
            ${s.token && s.status !== 'cancelled' && s.attendance === 'booked' && new Date(s.start) > now()
                ? `<div class="row" style="margin-top:1rem"><a class="btn btn-ghost btn-sm" href="manage.html?t=${encodeURIComponent(s.token)}"><i class="fas fa-calendar-days"></i>Reschedule or cancel</a></div>` : ''}
            <section><dl class="kv">
                <dt>Status</dt><dd>${statusPill(s.status) || (s.attendance === 'attended' ? '<span class="pill green">Attended</span>' : s.attendance === 'no_show' ? '<span class="pill">Missed</span>' : '<span class="pill green">Confirmed</span>')}</dd>
                ${s.location ? `<dt>Location</dt><dd>${esc(s.location)}</dd>` : ''}
                <dt>Program</dt><dd style="text-transform:capitalize">${esc(s.program)}</dd>
            </dl></section>
            <section><h3>Coach feedback</h3>
                ${n.coach_feedback
                    ? `${n.rating ? `<div style="margin-bottom:.4rem">${stars(n.rating)}</div>` : ''}
                       ${n.focus_areas ? `<p class="small" style="margin:0 0 .5rem"><b>Focus:</b> ${esc(n.focus_areas)}</p>` : ''}
                       <div class="feedback-box">${esc(n.coach_feedback)}</div>`
                    : `<p class="muted small">${new Date(s.end) > now() ? 'Feedback appears here after the session.' : 'No feedback yet — David usually posts it within a couple of days.'}</p>`}
            </section>
            <section><h3>Your comment</h3>
                <p class="small muted" style="margin-top:-.2rem">Questions, how you felt, anything for the coach before or after this session.</p>
                <textarea class="inp" id="cmt" placeholder="Write a comment…">${esc(n.player_comment || '')}</textarea>
                <div class="row" style="justify-content:space-between;margin-top:.6rem">
                    <span class="small muted">${n.comment_at ? 'Last saved ' + fmt.date(n.comment_at) : ''}</span>
                    <button class="btn btn-primary btn-sm" id="save-cmt"><i class="fas fa-paper-plane"></i>Save comment</button>
                </div>
            </section>`);
        d.querySelector('#save-cmt').addEventListener('click', async (e) => {
            e.target.disabled = true;
            const ok = await saveComment(s, d.querySelector('#cmt').value.trim());
            e.target.disabled = false;
            if (ok) { closeDrawer(); rerender(); }
        });
    }

    async function saveComment(s, text) {
        const row = {
            cal_booking_uid: keyFor(s),
            player_email: me.email,
            player_name: playerName(),
            session_start: s.start,
            program: s.program,
            player_comment: text || null,
        };
        const { data, error } = await sb.from('session_notes')
            .upsert(row, { onConflict: 'cal_booking_uid' }).select().single();
        if (error) { toast('Could not save: ' + error.message, true); return false; }
        const i = S.notes.findIndex(n => n.cal_booking_uid === data.cal_booking_uid);
        if (i >= 0) S.notes[i] = data; else S.notes.unshift(data);
        toast('Comment saved');
        return true;
    }

    // ── Views ───────────────────────────────────────────────────────────────
    let current = null;
    const rerender = () => current && current();

    const views = {
        async bookings() {
            current = views.bookings;
            view.innerHTML = loader('Loading your sessions…');
            await loadAll();
            const up = upcoming(), pa = past();
            const cancelled = S.sessions.filter(isCancelled);
            view.innerHTML = header(`Hi, ${esc(greetName())}`, 'Your bookings at BCN Fútbol Academy',
                    `<div class="row" style="gap:.5rem"><a class="btn btn-ghost" href="book-now.html"><i class="fas fa-plus"></i>Buy a package</a><a class="btn btn-primary" href="#remaining"><i class="fas fa-calendar-plus"></i>Schedule sessions</a></div>`)
                + calWarning() + summaryKpis() + `
                <div class="grid g-2">
                    <div class="card"><h2>Upcoming <span class="pill dark">${up.length}</span></h2>
                        ${up.length ? up.map(s => sessionRow(s, { green: true })).join('') : '<div class="empty">No upcoming sessions.<br><a class="text-primary" href="#remaining" style="font-weight:600">Schedule one from your package →</a></div>'}
                    </div>
                    <div class="card"><h2>Past <span class="pill">${pa.length}</span></h2>
                        ${pa.length ? pa.slice(0, 15).map(s => sessionRow(s)).join('') : '<div class="empty">No past sessions yet.</div>'}
                        ${pa.length > 15 ? `<p class="small muted" style="text-align:center">Showing latest 15 of ${pa.length}</p>` : ''}
                    </div>
                </div>
                ${cancelled.length ? `<div class="card" style="margin-top:1rem"><h2>Cancelled</h2>${cancelled.map(s => sessionRow(s)).join('')}</div>` : ''}`;
            bindOpen(view);
        },

        async remaining() {
            current = views.remaining;
            view.innerHTML = loader();
            await loadAll();
            // Owner (all packages): list by default, with a switch. Players: always cards.
            let mode = 'cards';
            if (isOwner) { mode = 'list'; try { mode = localStorage.getItem('bcn.remainingView') || 'list'; } catch (e) {} }
            const info = S.bookings.map(b => {
                const total = b.sessions_total, left = b.sessions_remaining;
                const unlimited = left === null || total === null;
                const used = unlimited ? null : Math.max(0, total - left);
                const pct = unlimited ? 100 : total ? Math.round((left / total) * 100) : 0;
                // Individual packages can be used for valid_days after purchase (older packages are exempt)
                const days = S.types[b.package_key]?.valid_days;
                const useBy = days && !b.expiry_exempt ? new Date(new Date(b.created_at).getTime() + days * 864e5) : null;
                const expired = !!(useBy && useBy < new Date() && !unlimited && left > 0);
                const canBook = (unlimited || left > 0) && b.stripe_session_id && !expired;
                const href = `booking-success.html?package=${encodeURIComponent(b.package_key)}&session_id=${encodeURIComponent(b.stripe_session_id || '')}`;
                const status = unlimited ? '<span class="pill green">Unlimited</span>' : expired ? '<span class="pill">Expired</span>'
                    : left > 0 ? '<span class="pill green">Active</span>' : '<span class="pill">Completed</span>';
                const action = canBook
                    ? `<a class="btn btn-primary btn-sm" href="${href}"><i class="fas fa-calendar-plus"></i>Schedule</a>`
                    : `<a class="btn btn-ghost btn-sm" href="book-now.html"><i class="fas fa-rotate-right"></i>Renew</a>`;
                const edit = isOwner ? `<button class="btn btn-ghost btn-sm" data-edit="${esc(b.id)}" title="Edit sessions"><i class="fas fa-pen"></i>Edit</button>` : '';
                return { b, total, left, unlimited, used, pct, days, useBy, expired, status, action, edit };
            });
            const list = () => `<div class="card"><div class="tbl-wrap"><table class="tbl">
                <thead><tr><th>Package</th><th>Player</th>${isOwner ? '<th>Email</th>' : ''}<th>Purchased</th><th class="num">Left</th><th>Use by</th><th>Status</th><th></th></tr></thead>
                <tbody>${info.map(x => `<tr>
                    <td><b>${esc(pkgName(x.b.package_key))}</b></td>
                    <td>${esc(x.b.player_name || '—')}</td>
                    ${isOwner ? `<td class="small">${esc(x.b.email || '')}</td>` : ''}
                    <td style="white-space:nowrap">${fmt.date(x.b.created_at)}</td>
                    <td class="num" style="white-space:nowrap"><b>${x.unlimited ? '∞' : x.left}</b>${x.unlimited ? '' : `<span class="muted small"> / ${x.total}</span>`}</td>
                    <td class="small" style="white-space:nowrap">${x.useBy && x.left > 0 ? fmt.date(x.useBy.toISOString()) : '—'}</td>
                    <td>${x.status}</td>
                    <td><div class="row" style="justify-content:flex-end;flex-wrap:nowrap">${x.edit}${x.action}</div></td>
                </tr>`).join('')}</tbody></table></div></div>`;
            const cards = () => `<div class="grid g-3">${info.map(x => `<div class="card">
                    <div class="row" style="justify-content:space-between;align-items:flex-start;flex-wrap:nowrap">
                        <div><div style="font-weight:800;font-size:1.05rem">${esc(pkgName(x.b.package_key))}</div>
                        <div class="small muted">Purchased ${fmt.date(x.b.created_at)}${x.b.player_name ? ' · ' + esc(x.b.player_name) : ''}</div>
                        ${x.useBy && x.left > 0 ? `<div class="small muted">${x.expired ? 'Expired' : 'Use by'} ${fmt.date(x.useBy.toISOString())}</div>` : ''}</div>
                        ${x.status}
                    </div>
                    <div style="display:flex;align-items:baseline;gap:.4rem;margin:1rem 0 .5rem">
                        <span style="font-size:2.2rem;font-weight:800;letter-spacing:-.04em">${x.unlimited ? '∞' : x.left}</span>
                        <span class="muted small">${x.unlimited ? 'sessions' : `of ${x.total} sessions left · ${x.used} used`}</span>
                    </div>
                    <div class="hbar"><i style="width:${x.pct}%"></i></div>
                    <div class="row" style="margin-top:1rem">${x.action.replace('>Schedule<', '>Schedule sessions<').replace('>Renew<', '>Renew package<')}${x.edit}</div>
                </div>`).join('')}</div>`;
            const toggle = `<div class="row" style="flex-wrap:nowrap">
                ${isOwner ? `<div class="seg" role="group" aria-label="View" style="display:inline-flex;border:1px solid var(--line);border-radius:999px;overflow:hidden;background:#fff">
                    ${['list', 'cards'].map(m => `<button class="btn btn-sm" data-mode="${m}" aria-pressed="${mode === m}" style="border-radius:0;border:0;${mode === m ? 'background:#111827;color:#fff' : 'background:#fff;color:#111827'}"><i class="fas fa-${m === 'list' ? 'list' : 'grip'}"></i>${m === 'list' ? 'List' : 'Cards'}</button>`).join('')}
                </div>` : ''}
                <a class="btn btn-ghost" href="book-now.html"><i class="fas fa-plus"></i>Buy a package</a></div>`;
            view.innerHTML = header('Remaining sessions', isOwner ? 'Every package. Use Edit to change the sessions left.' : 'Each package shows how many sessions you still have to schedule.', toggle)
                + (S.bookings.length ? (mode === 'cards' ? cards() : list())
                    : `<div class="card empty">We couldn't find any packages for <b>${esc(me.email)}</b>.<br>If you paid with a different email, log in with that one or <a class="text-primary" href="contact.html">contact us</a>.</div>`);
            view.querySelectorAll('[data-mode]').forEach(btn => btn.addEventListener('click', () => {
                try { localStorage.setItem('bcn.remainingView', btn.dataset.mode); } catch (e) {}
                views.remaining();
            }));
            view.querySelectorAll('[data-edit]').forEach(btn => btn.addEventListener('click', () => {
                const b = S.bookings.find(x => String(x.id) === btn.dataset.edit);
                if (b) BCN.editPackage(b, { name: pkgName(b.package_key), hasExpiry: !!S.types[b.package_key]?.valid_days, onSaved: () => views.remaining() });
            }));
        },

        async feedback() {
            current = views.feedback;
            view.innerHTML = loader();
            await loadAll();
            const items = S.notes.filter(n => n.coach_feedback);
            const avg = items.filter(n => n.rating).reduce((a, n, _, arr) => a + n.rating / arr.length, 0);
            view.innerHTML = header('Coach feedback', 'Notes from David after your sessions.',
                    avg ? `<div class="kpi" style="padding:.7rem 1rem"><div class="lbl">Average rating</div><div>${stars(Math.round(avg))} <b>${avg.toFixed(1)}</b></div></div>` : '')
                + (items.length ? items.map(n => `<div class="card" style="margin-bottom:1rem">
                    <div class="row" style="justify-content:space-between">
                        <div><b>${n.session_start ? fmt.longDay(n.session_start) : 'Session'}</b>
                        <span class="small muted">${n.session_start ? ' · ' + fmt.time(n.session_start) : ''} · <span style="text-transform:capitalize">${esc(n.program || '')}</span></span></div>
                        ${stars(n.rating)}
                    </div>
                    ${n.focus_areas ? `<div class="row" style="margin:.6rem 0">${n.focus_areas.split(',').map(f => `<span class="pill green">${esc(f.trim())}</span>`).join('')}</div>` : ''}
                    <div class="feedback-box" style="margin-top:.6rem">${esc(n.coach_feedback)}</div>
                    ${n.player_comment ? `<div class="comment-box" style="margin-top:.75rem"><b class="small">Your comment:</b> ${esc(n.player_comment)}</div>` : ''}
                    ${S.sessions.find(s => s.uid === n.cal_booking_uid.split('::')[0]) ? `<div style="margin-top:.75rem"><button class="btn btn-ghost btn-sm" data-open="${esc(n.cal_booking_uid.split('::')[0])}"><i class="fas fa-reply"></i>Reply</button></div>` : ''}
                </div>`).join('') : '<div class="card empty"><i class="fas fa-clipboard" style="font-size:1.6rem;margin-bottom:.5rem;display:block"></i>No feedback yet. After your sessions, David\'s notes will show up here.</div>');
            bindOpen(view);
        },

        async comments() {
            current = views.comments;
            view.innerHTML = loader();
            await loadAll();
            const list = [...upcoming(), ...past()];
            view.innerHTML = header('Comments', 'Leave a note for the coach on any session — before or after.')
                + calWarning()
                + (list.length ? `<div class="card">${list.slice(0, 30).map(s => {
                    const n = noteFor(s.uid);
                    return `<div class="list-item" style="align-items:flex-start">
                        <div class="date-chip ${new Date(s.end) >= now() ? 'green' : ''}"><span>${fmt.mon(s.start)}</span><b>${fmt.dayNum(s.start)}</b></div>
                        <div style="flex:1;min-width:0">
                            <div style="font-weight:700">${esc(s.title || 'Session')} <span class="small muted" style="font-weight:500">· ${fmt.time(s.start)}</span></div>
                            <textarea class="inp" data-cmt="${esc(s.uid)}" rows="2" style="min-height:56px;margin-top:.4rem" placeholder="Add a comment…">${esc(n?.player_comment || '')}</textarea>
                            <div class="row" style="justify-content:space-between;margin-top:.35rem">
                                <span class="small muted">${n?.comment_at ? 'Saved ' + fmt.date(n.comment_at) : ''}</span>
                                <button class="btn btn-dark btn-sm" data-save="${esc(s.uid)}">Save</button>
                            </div>
                        </div></div>`;
                }).join('')}</div>` : '<div class="card empty">No sessions to comment on yet.</div>');
            view.querySelectorAll('[data-save]').forEach(b => b.addEventListener('click', async () => {
                const s = S.sessions.find(x => x.uid === b.dataset.save);
                const txt = view.querySelector(`[data-cmt="${CSS.escape(b.dataset.save)}"]`).value.trim();
                b.disabled = true;
                if (await saveComment(s, txt)) views.comments();
                b.disabled = false;
            }));
        },

        async payments() {
            current = views.payments;
            view.innerHTML = loader();
            await loadAll();
            const total = S.bookings.reduce((a, b) => a + parseMoney(b.price_paid), 0);
            // The running total is only for the owner's view (all players)
            view.innerHTML = header('Payments', 'Your package purchases. Receipts are emailed by Stripe at checkout.',
                    isOwner ? `<div class="kpi" style="padding:.7rem 1.1rem"><div class="lbl">Total paid</div><div class="val" style="font-size:1.35rem;margin:0">${fmt.money2(total)}</div></div>` : '')
                + `<div class="card">${S.bookings.length ? `<div class="tbl-wrap"><table class="tbl">
                    <thead><tr><th>Date</th><th>Package</th><th>Player</th><th class="num">Sessions</th><th class="num">Amount</th><th></th></tr></thead>
                    <tbody>${S.bookings.map(b => `<tr>
                        <td>${fmt.date(b.created_at)}</td>
                        <td><b>${esc(pkgName(b.package_key))}</b></td>
                        <td>${esc(b.player_name || '—')}</td>
                        <td class="num">${b.sessions_total ?? '∞'}</td>
                        <td class="num"><b>${esc(b.price_paid || '')}</b></td>
                        <td><span class="pill green"><i class="fas fa-check"></i>Paid</span></td>
                    </tr>`).join('')}</tbody></table></div>`
                    : '<div class="empty">No payments found for this email.</div>'}
                    <p class="small muted" style="margin:1rem 0 0">Need an invoice or a refund? <a class="text-primary" href="contact.html">Contact the academy</a>.</p>
                </div>`;
        },
    };

    router(views, 'bookings');
})();
