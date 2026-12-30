const $ = id => document.getElementById(id);
const usd = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
let sb, token, me, market, timer, page = 0, lastEvent;

function say(t) { $('msg').textContent = t; clearTimeout(say.t); say.t = setTimeout(() => $('msg').textContent = '', 4000); }
async function api(path, body) {
  const r = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed. Try again.');
  return d;
}
const run = f => async e => { e?.preventDefault?.(); try { await f(e); } catch (x) { say(x.message); } };

function chart(h) {
  if (h.length < 2) return '<svg></svg>';
  const lo = Math.min(...h), range = Math.max(...h) - lo || 1;
  const pts = h.map((v,i) => `${i/(h.length-1)*120},${30-(v-lo)/range*28}`).join(' ');
  return `<svg viewBox="0 0 120 32" class="${h.at(-1) >= h[0] ? 'up' : 'down'}"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
}
const pct = (now, then) => { const p = (now/then-1)*100 || 0; return `<span class="${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '+' : ''}${p.toFixed(2)}%</span>`; };
const trade = t => `<input type="number" min="1" value="1" aria-label="Shares" data-q="${t}" style="width:80px"><button class="btn" data-t="${t}" data-s="buy">Buy</button><button class="btn" data-t="${t}" data-s="sell">Sell</button>`;

function render() {
  if (!me || !market) return;
  const price = Object.fromEntries(market.companies.map(c => [c.ticker, c.price]));
  const cash = me.cash/100, value = me.holdings.reduce((a,h) => a + h.qty*price[h.ticker], 0), worth = cash + value;
  const profit = value - me.holdings.reduce((a,h) => a + h.cost/100, 0);
  const ranks = [[1e7,'Billionaire Challenger'],[1e6,'Millionaire'],[5e5,'Company Mogul'],[1e5,'Premium Investor'],[25000,'Advanced Investor'],[0,'Beginner Investor']];
  const i = ranks.findIndex(r => worth >= r[0]), goal = ranks[i-1]?.[0];
  $('summary').innerHTML = `${esc(me.username)}, ${ranks[i][1]}<br>Cash ${usd(cash)} | Portfolio ${usd(value)} | Net worth ${usd(worth)}<br>Open profit/loss <span class="${profit >= 0 ? 'up':'down'}">${usd(profit)}</span>${goal ? `<br><progress value="${worth}" max="${goal}"></progress> Next rank at ${usd(goal)}` : ''}`;
  const e = market.event;
  $('news').innerHTML = e ? `<b>${esc(e.name)}</b> (${e.target === '*' ? 'all stocks' : esc(e.target)}): ${esc((e.target !== '*' && /Break|Scan/.test(e.name) ? e.target + ' ' : '') + e.news)}` : 'No major news right now.';
  if (e && e.name !== lastEvent && $('notify').checked) say('News: ' + e.name);
  lastEvent = e?.name;
  if (document.activeElement?.dataset.q) return; // don't wipe a quantity being typed
  const q = $('search').value.toLowerCase(), key = $('sort').value;
  $('stocks').innerHTML = market.companies.filter(c => (c.ticker+c.name).toLowerCase().includes(q))
    .sort((a,b) => key === 'price' ? b.price-a.price : a.ticker.localeCompare(b.ticker))
    .map(c => `<div class="stock"><div class="row"><b>${c.ticker}</b> ${esc(c.name)} ${usd(c.price)} ${pct(c.price, c.history[0] || c.price)}${chart(c.history)}</div>
      <small>${esc(c.sector)}. ${esc(c.description)}${c.creator_name ? ' Founded by ' + esc(c.creator_name) : ''}</small><div class="row">${trade(c.ticker)}</div></div>`).join('');
  $('portfolio').innerHTML = me.holdings.map(h => {
    const c = market.companies.find(c => c.ticker === h.ticker), avg = h.cost/100/h.qty, val = h.qty*c.price;
    return `<div class="stock"><b>${h.ticker}</b> ${esc(c.name)}<br>${h.qty} shares, average ${usd(avg)}, now ${usd(c.price)}<br>Value ${usd(val)}, profit ${usd(val-h.cost/100)} ${pct(c.price, avg)}<div class="row">${trade(h.ticker)}</div></div>`;
  }).join('') || 'You have no investments yet. Buy a stock on the Invest tab.';
}
async function refresh() { market = await api('market'); render(); }
function poll() { clearInterval(timer); timer = setInterval(run(async () => { if (token && !document.hidden) await refresh(); }), $('speed').value*1000); }
async function board() {
  const rows = await api('leaderboard?page=' + page);
  $('board').start = page*10 + 1;
  $('board').innerHTML = rows.map(r => `<li>${esc(r.username)}: ${usd(r.worth/100)}</li>`).join('');
  $('prev').disabled = !page; $('next').disabled = rows.length < 10;
}
async function session(s) {
  const fresh = !token && s;
  token = s?.access_token;
  $('auth').hidden = !!s; $('game').hidden = !s;
  if (!s) { me = null; clearInterval(timer); return; }
  if (!fresh) return;
  const set = s.user.user_metadata.settings || {};
  for (const k of ['darkMode','sound','notify']) if (k in set) $(k).checked = set[k];
  if (set.speed) $('speed').value = set.speed;
  document.body.classList.toggle('dark', $('darkMode').checked);
  me = await api('me'); await refresh(); poll();
}

document.querySelectorAll('.tab').forEach(tab => tab.onclick = run(async () => {
  document.querySelectorAll('.tab,.tab-content').forEach(x => x.classList.remove('active'));
  tab.classList.add('active'); $(tab.dataset.tab).classList.add('active');
  if (tab.dataset.tab === 'settings') await board();
}));
document.addEventListener('click', run(async e => {
  const b = e.target.closest?.('[data-s]'); if (!b) return;
  const qty = Number(b.parentElement.querySelector('input').value);
  b.disabled = true;
  try {
    me = await api('trade', { ticker: b.dataset.t, side: b.dataset.s, qty, id: crypto.randomUUID() });
    b.blur(); render(); say(b.dataset.s === 'buy' ? 'Bought.' : 'Sold.');
    if ($('sound').checked) { const a = new AudioContext(), o = a.createOscillator(); o.connect(a.destination); o.frequency.value = 660; o.start(); o.stop(a.currentTime+.08); o.onended = () => a.close(); }
  } finally { b.disabled = false; }
}));
$('search').oninput = $('sort').onchange = render;
for (const k of ['darkMode','sound','notify','speed']) $(k).onchange = run(async () => {
  document.body.classList.toggle('dark', $('darkMode').checked); poll();
  await sb.auth.updateUser({ data: { settings: { darkMode: $('darkMode').checked, sound: $('sound').checked, notify: $('notify').checked, speed: $('speed').value } } });
});
$('auth').onsubmit = run(async e => {
  const email = $('email').value, password = $('password').value, username = $('username').value;
  const signup = e.submitter.value === 'signup';
  if (signup && !username) throw new Error('Choose a username.');
  const { data, error } = signup ? await sb.auth.signUp({ email, password, options: { data: { username } } }) : await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(signup && /database/i.test(error.message) ? 'That username is taken.' : error.message);
  if (!data.session) say('Check your email to confirm your account.');
});
$('company').onsubmit = run(async () => { await api('companies', Object.fromEntries(new FormData($('company')))); $('company').reset(); await refresh(); say('Company listed.'); });
$('daily').onclick = run(async () => { me = await api('daily', {}); render(); say('$500 added.'); });
$('rename').onclick = run(async () => { const username = prompt('New username'); if (username) { me = await api('username', { username }); render(); } });
$('reset').onclick = run(async () => { if (confirm('Reset your cash and holdings?')) { me = await api('reset', {}); render(); } });
$('logout').onclick = () => sb.auth.signOut();
$('prev').onclick = run(() => { page--; return board(); });
$('next').onclick = run(() => { page++; return board(); });

run(async () => {
  const c = await (await fetch('/config')).json();
  sb = supabase.createClient(c.url, c.key);
  sb.auth.onAuthStateChange((_, s) => setTimeout(run(() => session(s))));
})();
