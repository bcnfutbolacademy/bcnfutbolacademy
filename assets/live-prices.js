// BCN Fútbol Academy — keep public prices in sync with Owner portal → Booking types.
// Any element with data-price="<package key>" shows that package's total;
// data-per="<package key>" shows its price per session. The prices typed in the
// HTML stay as a fallback (and for search engines) if this lookup fails.
(function () {
    const els = document.querySelectorAll('[data-price], [data-per]');
    if (!els.length) return;
    const URL = 'https://zixwfpkisslcejlehmpm.supabase.co/rest/v1/booking_types?select=key,price_cents,sessions&active=eq.true';
    const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InppeHdmcGtpc3NsY2VqbGVobXBtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxMjg1MDUsImV4cCI6MjA5MTcwNDUwNX0.md_A1PKKY6Vmai7gzcPa_QxwbZJolg9iwpeBUAOcuxk';
    const usd = (c) => '$' + (c % 100 ? (c / 100).toFixed(2) : (c / 100).toLocaleString('en-US'));
    fetch(URL, { headers: { apikey: ANON, Authorization: 'Bearer ' + ANON } })
        .then(r => r.ok ? r.json() : [])
        .then(rows => {
            const byKey = {};
            (rows || []).forEach(r => { byKey[r.key] = r; });
            els.forEach(el => {
                const t = byKey[el.dataset.price || el.dataset.per];
                if (!t) return;                                   // retired / unknown → keep the HTML price
                if (el.dataset.price) el.textContent = usd(t.price_cents);
                else if (t.sessions) el.textContent = usd(Math.round(t.price_cents / t.sessions));
            });
        })
        .catch(() => { /* keep fallback prices */ });
})();
