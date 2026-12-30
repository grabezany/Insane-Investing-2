const express = require('express'), rateLimit = require('express-rate-limit');
const { Pool, types } = require('pg');
const { createClient } = require('@supabase/supabase-js');
types.setTypeParser(20, Number);
const { SUPABASE_URL, SUPABASE_ANON_KEY, DATABASE_URL } = process.env;
const db = new Pool({ connectionString: DATABASE_URL, max: 5, ssl: { rejectUnauthorized: false } });
db.on('error', e => console.error(e.message));
const auth = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } }).auth;

// ---- market: lives in memory, advances only when someone asks ----
const STEP = 5000, SAVE = 60000;
const EVENTS = [ // name, sector, drift per step, weight, news
  ['Tech Boom','Tech',.002,5,'Tech stocks surge on record demand.'],
  ['Energy Crisis','Energy',-.002,5,'Supply shortages hit energy firms.'],
  ['Space Discovery','Space',.003,3,'A new discovery lifts space companies.'],
  ['Bull Market','*',.001,4,'Buyers are everywhere.'],
  ['Recession','*',-.001,3,'Spending slows across the economy.'],
  ['Market Crash','*',-.006,1,'Panic selling across the board.'],
  ['Breakthrough','1',.004,4,'announces a breakthrough.'],
  ['Scandal','1',-.004,4,'is caught in a scandal.']];
let M = null, savedAt = 0, queue = Promise.resolve();
const history = {};

async function load() {
  const [m, c] = await Promise.all([db.query('select * from market'),
    db.query('select c.*, p.username creator_name from companies c left join profiles p on p.id=c.creator')]);
  M = { ...m.rows[0], t: +m.rows[0].ticked_at, list: new Map(c.rows.map(r => [r.ticker, r])) };
}
const gauss = () => Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(2*Math.PI*Math.random());
function newEvent(now) {
  let r = Math.random() * EVENTS.reduce((a,e) => a+e[3], 0);
  const e = EVENTS.find(e => (r -= e[3]) < 0);
  const all = [...M.list.keys()];
  M.sector = e[1] === '1' ? all[Math.floor(Math.random()*all.length)] : e[1];
  Object.assign(M, { event: e[0], drift: e[2], ends_at: new Date(now + 180000) });
}
async function advance() {
  if (!M) await load();
  const now = Date.now(), n = Math.floor((now - M.t) / STEP);
  if (n < 1) return;
  const active = Math.max(0, Math.min(n, ((+M.ends_at || 0) - M.t) / STEP));
  for (const c of M.list.values()) {
    const hit = M.sector === '*' || M.sector === c.sector || M.sector === c.ticker;
    const p = c.price * Math.exp(c.vol*Math.sqrt(Math.min(n,720))*gauss() + (hit ? (M.drift||0)*active : 0));
    c.price = Math.min(c.base*10, Math.max(c.base/10, p));
    const h = history[c.ticker] ||= []; h.push(+c.price.toFixed(2)); if (h.length > 40) h.shift();
  }
  M.t += n * STEP;
  let changed = false;
  if (!(+M.ends_at > now) && Math.random() < 1 - Math.pow(.99, Math.min(n,720))) { newEvent(now); changed = true; }
  if (changed || now - savedAt > SAVE) {
    const l = [...M.list.values()];
    await db.query(`with p as (update companies c set price=v.p from unnest($1::text[],$2::float8[]) v(t,p) where c.ticker=v.t)
      update market set ticked_at=$3,event=$4,sector=$5,drift=$6,ends_at=$7 where id=1`,
      [l.map(c=>c.ticker), l.map(c=>c.price), new Date(M.t), M.event, M.sector, M.drift, M.ends_at]);
    savedAt = now;
  }
}
const tick = () => (queue = queue.catch(() => {}).then(advance));
const cents = t => Math.round(M.list.get(t).price * 100);

// ---- helpers ----
const bad = (msg, code = 400) => Object.assign(new Error(msg), { code, user: true });
const wrap = f => (req, res) => f(req, res).then(d => res.json(d)).catch(e => {
  if (!e.user) console.error(e.message);
  res.status(e.user ? e.code : 500).json({ error: e.user ? e.message : 'Server problem. Try again.' });
});
const seen = new Map(); // token cache, 60s
async function user(req, res, next) {
  const token = (req.headers.authorization || '').slice(7);
  let s = seen.get(token);
  if (!s || s.until < Date.now()) {
    const { data } = await auth.getUser(token).catch(() => ({ data: {} }));
    if (!data.user) return res.status(401).json({ error: 'Please log in again.' });
    if (seen.size > 1000) seen.clear();
    seen.set(token, s = { id: data.user.id, until: Date.now() + 60000 });
  }
  req.uid = s.id; next();
}
async function tx(f) {
  const c = await db.connect();
  try { await c.query('begin'); const r = await f(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback'); throw e; }
  finally { c.release(); }
}
async function me(uid) {
  const [p, h] = await Promise.all([db.query('select username,cash,last_daily from profiles where id=$1',[uid]),
    db.query('select ticker,qty,cost from holdings where user_id=$1',[uid])]);
  return { ...p.rows[0], holdings: h.rows };
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '5kb' }), express.static('public'));
app.use('/api', rateLimit({ windowMs: 60000, limit: 120 }));
app.get('/config', (q, res) => res.json({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY }));
app.get('/api/market', user, wrap(async () => {
  await tick();
  return { event: +M.ends_at > Date.now() ? { name: M.event, target: M.sector, news: EVENTS.find(e=>e[0]===M.event)?.[4] } : null,
    companies: [...M.list.values()].map(({creator, base, vol, ...c}) => ({ ...c, history: history[c.ticker] || [] })) };
}));
app.get('/api/me', user, wrap(r => me(r.uid)));

app.post('/api/trade', user, wrap(async r => {
  const { ticker, side, qty, id } = r.body;
  if (!['buy','sell'].includes(side) || !Number.isInteger(qty) || qty < 1 || qty > 1e6 || !/^[0-9a-f-]{36}$/i.test(id)) throw bad('Enter a whole number of shares.');
  await tick();
  if (!M.list.has(ticker)) throw bad('Unknown company.');
  await tx(async c => {
    const { cash } = (await c.query('select cash from profiles where id=$1 for update',[r.uid])).rows[0];
    const dup = await c.query('insert into requests(user_id,id) values($1,$2) on conflict do nothing',[r.uid,id]);
    if (!dup.rowCount) return;
    await c.query("delete from requests where user_id=$1 and at < now() - interval '1 day'",[r.uid]);
    const co = (await c.query('select shares from companies where ticker=$1 for update',[ticker])).rows[0];
    const h = (await c.query('select qty,cost from holdings where user_id=$1 and ticker=$2',[r.uid,ticker])).rows[0] || { qty: 0, cost: 0 };
    const total = cents(ticker) * qty;
    let q, cost;
    if (side === 'buy') {
      if (total > cash) throw bad('Not enough cash.');
      const { n } = (await c.query('select coalesce(sum(qty),0)::int n from holdings where ticker=$1',[ticker])).rows[0];
      if (n + qty > co.shares) throw bad('Not enough shares available.');
      q = h.qty + qty; cost = h.cost + total;
    } else {
      if (qty > h.qty) throw bad('You do not own that many shares.');
      q = h.qty - qty; cost = Math.round(h.cost * q / h.qty);
    }
    await c.query('update profiles set cash=cash+$2 where id=$1',[r.uid, side === 'buy' ? -total : total]);
    if (q) await c.query('insert into holdings values($1,$2,$3,$4) on conflict(user_id,ticker) do update set qty=$3,cost=$4',[r.uid,ticker,q,cost]);
    else await c.query('delete from holdings where user_id=$1 and ticker=$2',[r.uid,ticker]);
  });
  return me(r.uid);
}));

app.post('/api/companies', user, wrap(async r => {
  const clean = (v, n) => String(v || '').replace(/[<>]/g,'').trim().slice(0, n);
  const b = r.body, name = clean(b.name,30), ticker = clean(b.ticker,6).toUpperCase(), description = clean(b.description,200);
  const price = +b.price, shares = +b.shares, vol = { low:.003, medium:.006, high:.012 }[b.risk];
  if (name.length < 3 || !/^[A-Z]{2,6}$/.test(ticker) || !description || !['Tech','Space','Energy','Media','Food'].includes(b.sector)
    || !(price >= 1 && price <= 1000) || !Number.isInteger(shares) || shares < 100 || shares > 1e6 || !vol) throw bad('Check every field: price $1-1000, shares 100-1,000,000.');
  await tick();
  const co = await tx(async c => {
    const p = (await c.query('select cash,username from profiles where id=$1 for update',[r.uid])).rows[0];
    const own = await c.query('select ticker,qty from holdings where user_id=$1',[r.uid]);
    const worth = own.rows.reduce((a,h) => a + h.qty*cents(h.ticker), p.cash);
    const limit = worth >= 5e7 ? 5 : worth >= 1e7 ? 2 : 1;
    const { n } = (await c.query('select count(*)::int n from companies where creator=$1',[r.uid])).rows[0];
    if (n >= limit) throw bad(`Your rank allows ${limit} company(ies).`);
    const res = await c.query('insert into companies values($1,$2,$3,$4,$5,$5,$6,$7,$8) on conflict do nothing returning *',[ticker,name,description,b.sector,price,vol,shares,r.uid]);
    if (!res.rowCount) throw bad('That name or ticker is taken.');
    return { ...res.rows[0], creator_name: p.username };
  });
  M.list.set(ticker, co);
  return { ok: true };
}));

app.get('/api/leaderboard', user, wrap(async r => {
  await tick();
  const l = [...M.list.values()], page = Math.max(0, parseInt(r.query.page) || 0);
  const { rows } = await db.query(`select p.username, p.cash + coalesce(sum(h.qty*round(v.p*100)),0)::bigint worth
    from profiles p left join holdings h on h.user_id=p.id
    left join unnest($1::text[],$2::float8[]) v(t,p) on v.t=h.ticker
    group by p.id order by worth desc limit 10 offset $3`, [l.map(c=>c.ticker), l.map(c=>c.price), page*10]);
  return rows;
}));

app.post('/api/daily', user, wrap(async r => {
  const x = await db.query('update profiles set cash=cash+50000, last_daily=current_date where id=$1 and last_daily is distinct from current_date',[r.uid]);
  if (!x.rowCount) throw bad('Already claimed. Come back tomorrow (UTC).');
  return me(r.uid);
}));
app.post('/api/username', user, wrap(async r => {
  const n = String(r.body.username);
  if (!/^[A-Za-z0-9_]{3,20}$/.test(n)) throw bad('Use 3-20 letters, numbers or _.');
  await db.query('update profiles set username=$2 where id=$1',[r.uid,n]).catch(e => { throw e.code === '23505' ? bad('Username taken.') : e; });
  for (const c of M?.list.values() || []) if (c.creator === r.uid) c.creator_name = n;
  return me(r.uid);
}));
app.post('/api/reset', user, wrap(async r => {
  await tx(async c => {
    await c.query('update profiles set cash=1000000 where id=$1',[r.uid]);
    await c.query('delete from holdings where user_id=$1',[r.uid]);
  });
  return me(r.uid);
}));
app.listen(process.env.PORT || 3000);
