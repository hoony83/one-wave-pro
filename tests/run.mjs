// ONE WAVE PRO browser test: a real headless Edge / Chrome, no packages (Node 22+).
//   node tests/run.mjs                      tests ../index.html through a temporary local server
//   node tests/run.mjs --file other.html    tests another file
//   node tests/run.mjs --url https://...    tests a published page
//   add --shots DIR to keep screenshots. Every expected value is worked out here, not with the page's own code.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const here = path.dirname(fileURLToPath(import.meta.url));
const file = arg('file') || path.join(here, '..', 'index.html');
const shots = arg('shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = [process.env.BROWSER_EXE, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
if (!browser) throw new Error('no Edge or Chrome found (set BROWSER_EXE)');

let server = null, url = arg('url');
if (!url) {
  server = createServer((q, s) => {
    if (q.url.split('?')[0] !== '/') { s.writeHead(404).end(); return; }
    s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/`;
}
const origin = new URL(url).origin;

// ---------------------------------------------------------------- browser (Chrome DevTools Protocol)
const profile = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'owp-'));
const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
let port = null;
for (let k = 0; k < 100 && !port; k++) { try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); } }
const requests = [], errors = [];
async function tab() {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(); let id = 0;
  const T = { dialogs: [], accept: true };
  await new Promise((r) => { ws.onopen = r; });
  T.call = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, { ok, no, method }); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w.no(new Error(w.method + ': ' + d.error.message)) : w.ok(d.result); return; }
    if (d.method === 'Page.javascriptDialogOpening') { T.dialogs.push(d.params.type + ':' + d.params.message); T.call('Page.handleJavaScriptDialog', { accept: T.accept }).catch(() => {}); }
    if (d.method === 'Network.requestWillBeSent') requests.push(d.params.request.url);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable']) await T.call(m);
  T.js = async (expression) => {
    const r = await T.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  T.ready = async () => { for (let k = 0; k < 100; k++) { await sleep(100); if (await T.js("document.readyState === 'complete' && location.href !== 'about:blank'").catch(() => false)) return; } throw new Error('page did not load'); };
  T.open = async (u = url) => { await T.call('Page.navigate', { url: u }); await T.ready(); };
  T.reload = async () => { await T.js('window.__old = 1'); await T.call('Page.reload', { ignoreCache: true }); for (let k = 0; k < 100; k++) { await sleep(100); if (await T.js("!window.__old && document.readyState === 'complete'").catch(() => false)) return; } };
  T.set = (sec, v) => T.js(`(() => { for (const [k, x] of Object.entries(${JSON.stringify(v)})) { const e = document.getElementById('${sec}_' + k); e.value = x; e.dispatchEvent(new Event('input')); } })()`);
  T.out = (sec) => T.js(`(() => { const o = document.getElementById('${sec}_out'); return { text: o.textContent, rows: [...o.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.textContent)) }; })()`);
  T.calc = async (sec, v) => { await T.set(sec, v); return T.out(sec); };
  T.value = (i) => T.js(`document.getElementById('${i}').value`);
  T.size = (w, h, mobile) => T.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  T.shot = async (name, sel) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await T.js(sel ? `document.querySelector('${sel}').scrollIntoView(); true` : 'scrollTo(0, 0); true');
    await sleep(150);
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from((await T.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  };
  return T;
}

// ---------------------------------------------------------------- expected values
const R = [0.618, 0.786, 1, 1.272, 1.618, 2, 2.618], RL = ['61.8%', '78.6%', '100%', '127.2%', '161.8%', '200%', '261.8%'];
const F = [0.236, 0.382, 0.5, 0.618, 0.786], FL = ['23.6%', '38.2%', '50%', '61.8%', '78.6%'];
const comma = (n) => { const r = Math.floor(n + 0.5); return (r < 0 ? '-' : '') + String(Math.abs(r)).replace(/\B(?=(\d{3})+$)/g, ','); };
const won = (n) => (Math.floor(n + 0.5) > 0 ? comma(n) + '원' : '유효 범위 밖');
const pct = (n) => n.toFixed(2) + '%';
const days = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
function plusDays(s, n) { let [y, m, d] = s.split('-').map(Number); d += n; while (d > days(y, m)) { d -= days(y, m); if (++m > 12) { m = 1; y++; } } return ymd(y, m, d); }
function weekday(s) { let [y, m, d] = s.split('-').map(Number); if (m < 3) { m += 12; y--; } return (d + Math.floor(13 * (m + 1) / 5) + y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400)) % 7; }   // Zeller: 0 = Saturday, 1 = Sunday
function plusBusiness(s, n) { while (n > 0) { s = plusDays(s, 1); if (weekday(s) > 1) n--; } return s; }
function plusMonths(s, n) { const [y, m, d] = s.split('-').map(Number), t = y * 12 + m - 1 + n, yy = Math.floor(t / 12), mm = t % 12 + 1; return ymd(yy, mm, Math.min(d, days(yy, mm))); }
const expected = {
  abc: (v) => R.map((r, i) => [RL[i], won(v.c - (v.a - v.b) * r)]),
  up: (v) => R.map((r, i) => [RL[i], won(v.c + (v.b - v.a) * r), pct((v.b - v.a) * r / v.c * 100)]),
  five: (v) => [0, 2, 3, 4].map((i) => [RL[i], won(v.c + (v.b - v.a) * R[i])]),
  fib: (v) => F.map((r, i) => [FL[i], won(v.b - (v.b - v.a) * r), won(v.a + (v.b - v.a) * r)]),
  log: (v) => R.map((r, i) => [RL[i], won(Math.exp(Math.log(v.c) + r * Math.log(v.b / v.a))), won(Math.exp(Math.log(v.b) - r * Math.log(v.b / v.a)))]),
  down: (v) => R.map((r, i) => [RL[i], won(v.c - (v.a - v.b) * r)]),
  risk: (v) => { let q = 0; { const byCash = Math.floor(v.cash / v.a), byLoss = Math.floor(v.loss / (v.a - v.b)); q = byCash < byLoss ? byCash : byLoss; }
    return [['손절률', pct(-(v.a - v.b) / v.a * 100)], ['목표 수익률', pct((v.c - v.a) / v.a * 100)], ['손익비', '1 : ' + ((v.c - v.a) / (v.a - v.b)).toFixed(2)], ['최대 매수 수량', comma(q) + '주'],
      ['매수 금액', comma(q * v.a) + '원'], ['예상 손실', comma(q * (v.a - v.b)) + '원'], ['예상 수익', comma(q * (v.c - v.a)) + '원']]; },
  sell: (v) => { const n = v.q1 + v.q2 + v.q3, got = v.p1 * v.q1 + v.p2 * v.q2 + v.p3 * v.q3, cost = v.a * n;
    return [['매도금액', won(got)], ['실현 손익', comma(got - cost) + '원'], ['실현 수익률', pct((got - cost) / cost * 100)], ['잔여 수량', comma(v.q - n) + '주']]; },
  avg: (v) => { const n = v.q1 + v.q2 + v.q3, cost = v.p1 * v.q1 + v.p2 * v.q2 + v.p3 * v.q3; return [['평균단가', won(cost / n)], ['총 수량', comma(n) + '주'], ['총 매수금', won(cost)]]; },
  cluster: (v) => { const out = []; F.forEach((r, i) => F.forEach((s, j) => { const x = v.b - (v.b - v.a) * r, y = v.d - (v.d - v.c) * s, gap = Math.abs(x - y) * 200 / (x + y);
    if (gap <= v.tol) out.push([FL[i] + ' / ' + FL[j], won(Math.min(x, y)) + ' ~ ' + won(Math.max(x, y)), pct(gap)]); })); return out; },
  time: (v) => { let n = 0, s = v.a; while (s !== v.b) { s = plusDays(s, 1); n++; } return R.map((r, i) => [RL[i], Math.round(n * r) + '일', plusDays(v.c, Math.round(n * r))]); },
  period: (v) => R.map((r, i) => { const n = Math.round(v.a * r); return [RL[i], String(n), v.unit === 1 ? plusBusiness(v.c, n) : v.unit === 2 ? plusDays(v.c, 7 * n) : plusMonths(v.c, n)]; }),
};
let seed = 20261201;
const rnd = (lo, hi) => { seed = (seed * 1103515245 + 12345) % 2147483648; return lo + Math.floor(seed / 2147483648 * (hi - lo + 1)); };
const date = () => ymd(rnd(2000, 2035), rnd(1, 12), rnd(1, 28));
const random = {
  abc: () => { const b = rnd(500, 400000), a = b + rnd(1, 300000), c = b + rnd(1, 300000); return { a, b, c, now: rnd(1, c) }; },
  up: () => { const a = rnd(500, 400000), c = a + rnd(1, 100000); return { a, b: c + rnd(1, 300000), c }; },
  five: () => { const a = rnd(500, 400000), b = a + rnd(1, 300000); return { a, b, c: b + rnd(1, 300000) }; },
  fib: () => { const a = rnd(500, 400000); return { a, b: a + rnd(1, 500000) }; },
  log: () => { const a = rnd(500, 400000); return { a, b: rnd(0, 1) ? a + rnd(1, 300000) : rnd(1, a - 1), c: rnd(500, 400000) }; },
  down: () => { const b = rnd(500, 400000), a = b + rnd(2, 300000); return { a, b, c: rnd(b + 1, a - 1) }; },
  risk: () => { const b = rnd(500, 400000), a = b + rnd(1, 90000); return { a, b, c: a + rnd(1, 200000), cash: rnd(0, 90000000), loss: rnd(0, 5000000) }; },
  sell: () => { const q1 = rnd(1, 500), q2 = rnd(0, 500), q3 = rnd(0, 500); return { a: rnd(500, 400000), q: q1 + q2 + q3 + rnd(0, 300), p1: rnd(500, 400000), q1, p2: rnd(500, 400000), q2, p3: rnd(500, 400000), q3 }; },
  avg: () => ({ p1: rnd(500, 400000), q1: rnd(1, 900), p2: rnd(500, 400000), q2: rnd(0, 900), p3: rnd(500, 400000), q3: rnd(0, 900) }),
  cluster: () => { const a = rnd(500, 90000), c = rnd(500, 90000); return { a, b: a + rnd(1, 90000), c, d: c + rnd(1, 90000), tol: rnd(0, 10) }; },
  time: () => { const a = date(), b = plusDays(a, rnd(1, 900)); return { a, b, c: plusDays(b, rnd(0, 700)) }; },
  period: () => ({ a: rnd(1, 120), unit: rnd(1, 3), c: ymd(rnd(2000, 2035), rnd(1, 12), rnd(1, 28)) }),
};
const ids = Object.keys(expected), ERR = '입력값과 고점·저점 순서를 확인해 줘.';

// ---------------------------------------------------------------- tests
let bad = 0, good = 0;
const problems = [];
function ok(cond, name, detail = '') { if (cond) good++; else { bad++; problems.push(name + (detail ? ' -> ' + detail : '')); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function group(name, f) {
  const b0 = bad, g0 = good;
  try { await f(); } catch (e) { bad++; problems.push(name + ': ' + String(e.message).split('\n')[0]); }
  console.log(`${bad === b0 ? 'PASS' : 'FAIL'}  ${name}  (${good - g0} ok${bad > b0 ? ', ' + (bad - b0) + ' failed' : ''})`);
}
let T = await tab();
await T.open();
const fresh = async () => { await T.js('localStorage.clear()'); await T.reload(); };

await group('title, 12 calculators, 12 guides', async () => {
  ok(await T.js('document.title') === 'ONE WAVE PRO V2.1', 'title');
  ok(await T.js("document.querySelector('h1').textContent") === 'ONE WAVE PRO V2.1', 'h1');
  ok(same((await T.js("[...document.querySelectorAll('#root section')].map((s) => s.id)")).sort(), [...ids].sort()), 'calculators');
  for (const i of ids) {
    const g = await T.js(`[...document.querySelectorAll('#${i} details.help p')].map((p) => p.textContent.trim())`);
    ok(g.length === 4 && ['언제 사용?', '입력 방법', '계산 예시', '주의'].every((h, k) => g[k].startsWith(h) && g[k].length > h.length + 5), i + ' guide');
    ok(await T.js(`document.querySelector('#nav a[href="#${i}"]').textContent === document.querySelector('#${i} h2').textContent`), i + ' menu link');
  }
});

await group('worked examples in the guides', async () => {
  const has = async (sec, v, ...texts) => { const t = (await T.calc(sec, v)).text; for (const x of texts) ok(t.includes(x), sec + ' example ' + x, t.slice(0, 120)); };
  await has('abc', { a: 100000, b: 60000, c: 80000, now: 40000 }, '100%40,000원', '현재 C/A 100.00%');
  await has('up', { a: 50000, b: 70000, c: 58000 }, '2파 되돌림 60.00%', '161.8%90,360원');
  await has('five', { a: 50000, b: 70000, c: 85000 }, '100%105,000원');
  await has('fib', { a: 50000, b: 100000 }, '38.2%80,900원69,100원');
  await has('time', { a: '2023-01-30', b: '2023-07-24', c: '2025-05-19' }, '기준 기간 175일 (25.0주)', '100%175일2025-11-10');
  await has('risk', { a: 50000, b: 47000, c: 60000, cash: 10000000, loss: 100000 }, '33주', '1 : 3.33');
  await has('log', { a: 100000, b: 60000, c: 80000 }, '100%48,000원');
  await has('down', { a: 100000, b: 60000, c: 80000 }, '100%40,000원');
  await has('down', { a: 100000, b: 60000, c: 45000 }, '100%5,000원');
  await has('period', { a: 16, unit: 2, c: '2026-12-01' }, '100%162027-03-23');
  await has('sell', { a: 50000, q: 100, p1: 60000, q1: 30, p2: 70000, q2: 40, p3: 80000, q3: 30 }, '실현 손익2,000,000원');
  await has('avg', { p1: 50000, q1: 10, p2: 48000, q2: 10, p3: 46000, q3: 0 }, '평균단가49,000원', '총 수량20주');
  await has('cluster', { a: 50000, b: 100000, c: 60000, d: 90000, tol: 2 }, '~');
});

await group('every formula against separate calculations (12 x 60 random inputs)', async () => {
  for (const i of ids) for (let k = 0; k < 60; k++) {
    const v = random[i](), o = await T.calc(i, v), e = expected[i](v);
    if (i === 'cluster' && !e.length) ok(o.text === '허용 범위 내 중첩 없음', i + ' none', o.text);
    else ok(same(o.rows, e), i + ' ' + JSON.stringify(v), JSON.stringify(o.rows.find((r, n) => !same(r, e[n])) || o.text.slice(0, 80)));
  }
});

await group('downward waves 3 and 5', async () => {
  const v = { a: 100000, b: 60000, c: 45000 }, o = await T.calc('down', v);          // wave 4 stays below the wave 1 low
  ok(same(o.rows, expected.down(v)), 'a normal wave 4 high is accepted', o.text.slice(0, 60));
  ok(o.rows[2]?.[1] === '5,000원' && o.rows[4]?.[1] === '유효 범위 밖', 'wave 5 targets', JSON.stringify(o.rows));
  for (const c of [100000, 120000]) ok((await T.calc('down', { a: 100000, b: 60000, c })).text === ERR, 'a rebound to or above the start is refused', String(c));
});

await group('wrong, empty and odd inputs', async () => {
  const wrong = [['abc', { a: 60000, b: 60000, c: 80000 }], ['abc', { a: 100000, b: 60000, c: 60000 }], ['abc', { a: 100000, b: 0, c: 80000 }], ['abc', { a: '', b: 60000, c: 80000 }],
    ['up', { a: 50000, b: 70000, c: 50000 }], ['up', { a: 50000, b: 70000, c: 70000 }], ['up', { a: 0, b: 70000, c: 58000 }], ['five', { a: 70000, b: 70000, c: 85000 }],
    ['five', { a: 50000, b: 70000, c: 40000 }], ['five', { a: 50000, b: 70000, c: '' }], ['fib', { a: 100000, b: 100000 }], ['fib', { a: -5, b: 100 }], ['log', { a: 100, b: 100, c: 100 }],
    ['log', { a: 100, b: 0, c: 100 }], ['risk', { a: 50000, b: 50000, c: 60000 }], ['risk', { a: 50000, b: 47000, c: 50000 }], ['risk', { a: 50000, b: 47000, c: 60000, cash: -1 }],
    ['cluster', { a: 50000, b: 40000, c: 60000, d: 90000, tol: 2 }], ['cluster', { a: 50000, b: 100000, c: 60000, d: 90000, tol: 101 }], ['cluster', { a: 50000, b: 100000, c: 60000, d: 90000, tol: -1 }],
    ['sell', { a: 50000, q: 99, p1: 1, q1: 30, p2: 1, q2: 40, p3: 1, q3: 30 }], ['sell', { a: 50000, q: 100, q1: 1.5 }], ['sell', { a: 50000, q: 100, q1: 0, q2: 0, q3: 0 }],
    ['avg', { p1: 1, q1: 0, p2: 1, q2: 0, p3: 1, q3: 0 }], ['avg', { p1: 1, q1: -1, p2: 1, q2: 5, p3: 1, q3: 0 }], ['avg', { p1: 1, q1: 1.5 }],
    ['time', { a: '2026-10-01', b: '2026-10-01', c: '2026-10-15' }], ['time', { a: '2026-10-02', b: '2026-10-01', c: '2026-10-15' }], ['time', { a: '', b: '2026-10-01', c: '2026-10-15' }],
    ['time', { a: '2026-08-01', b: '2026-10-01', c: '2026-09-30' }], ['period', { a: 0, unit: 2, c: '2026-12-01' }], ['period', { a: 1.5, unit: 2, c: '2026-12-01' }],
    ['period', { a: 10001, unit: 2, c: '2026-12-01' }], ['period', { a: 16, unit: 4, c: '2026-12-01' }], ['period', { a: 16, unit: 2, c: '' }]];
  for (const [s, v] of wrong) { const o = await T.calc(s, v); ok(o.text === ERR, `${s} ${JSON.stringify(v)} is refused`, o.text.slice(0, 70)); }
  await fresh();
  ok((await T.calc('five', { a: 50000, b: 70000, c: 65000 })).text.includes('겹'), 'upward wave 4 inside wave 1 gets a warning');
  ok(!(await T.calc('five', { a: 50000, b: 70000, c: 85000 })).text.includes('겹'), 'no warning for a normal wave 4');
  ok(!/C\/A -/.test((await T.calc('abc', { a: 100000, b: 60000, c: 80000, now: 90000 })).text), 'no negative C/A when the price is above the B high');
  ok((await T.calc('abc', { now: '' })).text.includes('현재 C/A —'), 'the current price is optional');
  ok((await T.calc('abc', { a: 100000, b: 60000, c: 60100.4, now: '' })).rows.every((r) => r[1] !== '0원'), 'no 0 won target');
  const tiny = await T.calc('abc', { a: 100000, b: 60000, c: 40000.3 }); ok(tiny.text === ERR, 'B high below the A low is refused');
  ok((await T.calc('down', { a: 1000, b: 500, c: 500.4 })).rows[2]?.[1] === '유효 범위 밖', 'a target that rounds to 0 is out of range');
  ok((await T.calc('risk', { a: 0.3, b: 0.2, c: 0.5, cash: 1000, loss: 0.3 })).text.includes('최대 매수 수량3주'), 'decimals do not lose one share');
  ok(!(await T.calc('sell', { a: 10000.4, q: 1, p1: 10000, q1: 1, p2: 1, q2: 0, p3: 1, q3: 0 })).text.includes('-0원'), 'no "-0"');
});

await group('dates: month ends, leap years, years out of range', async () => {
  await fresh();
  for (const v of [{ a: 1, unit: 3, c: '2027-01-31' }, { a: 1, unit: 3, c: '2028-01-31' }, { a: 12, unit: 3, c: '2028-02-29' }, { a: 5, unit: 1, c: '2026-12-04' }, { a: 5, unit: 1, c: '2026-12-05' }])
    ok(same((await T.calc('period', v)).rows, expected.period(v)), 'period ' + JSON.stringify(v));
  ok((await T.calc('time', { a: '2028-02-01', b: '2028-03-01', c: '2028-03-01' })).text.includes('기준 기간 29일'), 'leap February');
  for (const [s, v] of [['period', { a: 10000, unit: 3, c: '202612-01-01' }], ['time', { a: '2026-08-01', b: '2026-10-01', c: '202612-01-01' }], ['period', { a: 16, unit: 2, c: '0002-12-01' }]]) {
    await fresh();
    const e0 = errors.length, o = await T.calc(s, v).catch(() => ({ text: 'THROWN' }));
    ok(o.text === ERR && errors.length === e0, `${s}: year typed wrong (${v.c}) is refused without a script error`, o.text.slice(0, 60) + (errors.length > e0 ? ' | ' + errors[errors.length - 1].slice(0, 60) : ''));
    await T.reload();
    ok(await T.js("document.querySelectorAll('#root section').length === 12 && typeof document.getElementById('save').onclick === 'function'"), `${s}: the page still works after a reload (${v.c})`);
  }
  await fresh();
  const far = await T.calc('time', { a: '1990-01-01', b: '2026-01-01', c: '9990-01-01' });
  ok(far.rows.length === 7 && far.rows.every((r) => /^\d{4}-\d\d-\d\d$/.test(r[2]) || r[2] === '유효 범위 밖'), 'a result past the year 9999 is out of range', JSON.stringify(far.rows[6]));
});

await group('stocks: save, load, edit, delete, reload, no mixing', async () => {
  await fresh();
  const list = () => T.js("[...document.getElementById('records').options].map((o) => o.value)");
  const save = async (name, accept = true) => { T.accept = accept; T.dialogs.length = 0; await T.js(`document.getElementById('stock').value = ${JSON.stringify(name)}; document.getElementById('save').click()`); T.accept = true; return [...T.dialogs]; };
  const load = (name) => T.js(`document.getElementById('records').value = ${JSON.stringify(name)}; document.getElementById('load').click()`);
  const del = async (name, accept = true) => { T.accept = accept; await T.js(`document.getElementById('records').value = ${JSON.stringify(name)}; document.getElementById('del').click()`); T.accept = true; };
  ok((await save('  '))[0]?.includes('종목명') && !(await list()).length, 'a name is needed');
  const all = {}, names = ['삼성전자', '000660'];
  for (const n of names) {
    all[n] = {};
    for (const i of ids) { const v = random[i](); all[n][i] = { v, rows: (await T.calc(i, v)).rows }; }
    ok((await save(n)).some((d) => d.includes('저장 완료')), n + ' saved');
  }
  ok(same((await list()).sort(), [...names].sort()), 'both are in the list');
  for (const round of ['before', 'after']) {
    for (const n of [...names, names[0]]) {
      await load(n);
      ok(await T.value('stock') === n, n + ' name loaded');
      for (const i of ids) {
        ok(same((await T.out(i)).rows, all[n][i].rows), `${n} ${i} results (${round} reload)`);
        for (const [k, x] of Object.entries(all[n][i].v)) ok(await T.value(`${i}_${k}`) === String(x), `${n} ${i}_${k} value`);
      }
    }
    if (round === 'before') await T.reload();
  }
  await load('삼성전자');
  await T.set('abc', { now: 777 });
  let d = await save('삼성전자', false);
  ok(d.length === 1 && d[0].startsWith('confirm'), 'editing asks before overwriting', d.join());
  await load('삼성전자');
  ok(await T.value('abc_now') === String(all['삼성전자'].abc.v.now), 'cancel keeps the old record');
  await T.set('abc', { now: 777 });
  d = await save('삼성전자');
  await load('000660'); await load('삼성전자');
  ok(d.some((x) => x.includes('저장 완료')) && await T.value('abc_now') === '777', 'the edit is saved');
  await load('000660');
  ok(await T.value('abc_now') === String(all['000660'].abc.v.now), 'the other stock did not change');
  for (const n of ['<img src=x onerror=window.__x=1>', '__proto__', 'constructor', '"; alert(1)//']) { await save(n); ok((await list()).includes(n), 'odd name ' + n); }
  await T.reload();
  ok((await list()).length === 6 && !(await T.js('!!window.__x')), 'odd names survive a reload as plain text');
  await load('__proto__'); ok(await T.value('stock') === '__proto__', 'odd name loads');
  for (const n of ['<img src=x onerror=window.__x=1>', '__proto__', 'constructor', '"; alert(1)//']) await del(n);
  await del('000660', false); ok((await list()).includes('000660'), 'cancelled delete keeps it');
  await del('000660'); await T.reload();
  ok(same(await list(), ['삼성전자']), 'deleted for good, the other stays', (await list()).join());
  await T.js("[...document.querySelectorAll('button')].find((b) => b.textContent === '전체 초기화').click()"); await sleep(800); await T.ready();
  ok(await T.value('abc_a') === '100000' && same(await list(), ['삼성전자']), 'reset clears the inputs, not the records');
  await T.js("localStorage.setItem('waveRecords2', JSON.stringify({ 일부: { abc_a: '123456' } }))"); await T.reload();
  await T.set('fib', { a: 11111 }); await load('일부');
  ok(await T.value('abc_a') === '123456' && await T.value('fib_a') === '50000', 'an incomplete record never keeps the previous stock\'s values', await T.value('fib_a'));
});

await group('two tabs, a full browser store, damaged saved data', async () => {
  await fresh();
  const B = await tab(); await B.open();
  const save = (P, n) => P.js(`document.getElementById('stock').value = '${n}'; document.getElementById('save').click()`);
  await save(T, '가'); await save(B, '나');
  const keys = async () => Object.keys(JSON.parse(await T.js("localStorage.getItem('waveRecords2')")));
  ok(same((await keys()).sort(), ['가', '나']), 'saving in a second tab keeps the first tab\'s stock', (await keys()).join());
  await sleep(300);
  ok(await T.js("[...document.getElementById('records').options].some((o) => o.value === '나')"), 'the first tab shows the second tab\'s stock');
  await T.js("document.getElementById('records').value = '가'; document.getElementById('del').click()");
  ok(same(await keys(), ['나']), 'deleting in one tab keeps the other tab\'s stock', (await keys()).join());
  await T.call('Page.bringToFront');
  await fetch(`http://127.0.0.1:${port}/json`);
  T.dialogs.length = 0;
  await T.js("window.__set = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('full'); }; true");
  await save(T, '다');
  ok(T.dialogs.some((x) => x.includes('실패')) && !(await T.js("[...document.getElementById('records').options].some((o) => o.value === '다')")), 'a failed save is reported and not shown as saved', T.dialogs.join());
  await T.js("Storage.prototype.setItem = window.__set; document.getElementById('stock').value = '라'; document.getElementById('save').click()");
  ok(!(await keys()).includes('다'), 'a failed save is not written later by another save', (await keys()).join());
  for (const raw of ['null', '[]', '5', '{broken', '{"wave":null}']) {
    await T.js(`localStorage.setItem('wavePro2', ${JSON.stringify(raw)}); localStorage.setItem('waveRecords2', ${JSON.stringify(raw === '{"wave":null}' ? '{"x":null,"y":5}' : raw)})`);
    await T.reload();
    const e0 = errors.length;
    await T.js("document.getElementById('load').click()").catch(() => {});
    ok(await T.js("document.querySelectorAll('#root section').length === 12 && !!document.getElementById('avg_out').textContent && typeof document.getElementById('save').onclick === 'function'") && errors.length === e0, 'damaged saved data: ' + raw);
  }
});

await group('screens, pictures, theme', async () => {
  await fresh();
  await T.js("document.querySelectorAll('details').forEach((d) => { d.open = true; }); true");
  const pics = await T.js("[...document.querySelectorAll('#root section')].filter((s) => s.querySelector('svg')).map((s) => s.id)");
  console.log('      wave pictures:', pics.join(', '));
  ok(same(pics.slice(0, 2), ['abc', 'up']) && pics.includes('time'), 'the pictures of V2.1 are there');
  ok(await T.js(`[...document.querySelectorAll('svg')].every((s) => { const v = s.viewBox.baseVal; return s.querySelector('path').getTotalLength() > 100 && [...s.querySelectorAll('text')].length === 4 &&
    [...s.querySelectorAll('text, path')].every((t) => { const b = t.getBBox(); return b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height; }); })`), 'every label and line is inside its picture');
  ok(await T.js(`[...document.querySelectorAll('svg')].every((s) => { const p = s.querySelector('path'), n = p.getTotalLength(), boxes = [...s.querySelectorAll('text')].map((t) => t.getBBox());
    for (let k = 0; k <= n; k++) { const q = p.getPointAtLength(k); if (boxes.some((b) => q.x > b.x - 1 && q.x < b.x + b.width + 1 && q.y > b.y - 1 && q.y < b.y + b.height + 1)) return false; } return true; })`), 'no label touches its wave line');
  ok(await T.js("getComputedStyle(document.getElementById('time_a')).colorScheme") === 'dark', 'dark theme: a light calendar icon in the date fields');
  await T.set('cluster', { a: 1500000, b: 2900000, c: 1600000, d: 2800000, tol: 3 }); await T.set('sell', { a: 1500000, q: 100000, p1: 1900000, q1: 100000, p2: 1, q2: 0, p3: 1, q3: 0 });
  await T.set('up', { a: 1500000, b: 2900000, c: 1600000 });
  for (const [name, w, h, mobile] of [['phone320', 320, 640, true], ['phone360', 360, 780, true], ['phone390', 390, 844, true], ['phone-wide', 844, 390, true], ['tablet', 768, 1024, true], ['pc', 1440, 900, false]]) {
    await T.size(w, h, mobile); await sleep(200);
    ok(await T.js('document.documentElement.scrollWidth <= innerWidth'), name + ': no sideways scrolling', await T.js("document.documentElement.scrollWidth + ' > ' + innerWidth"));
    const wide = await T.js("[...document.querySelectorAll('section, table, input, svg, nav a, details')].filter((e) => { const r = e.getBoundingClientRect(), p = (e.closest('section') || document.body).getBoundingClientRect(); return r.right > p.right + 1 || r.left < p.left - 1; }).map((e) => e.tagName + ' ' + (e.closest('section')?.id || ''))");
    ok(!wide.length, name + ': nothing sticks out', wide.slice(0, 4).join());
    if (name === 'phone390' || name === 'pc') { await T.shot(name + '-top'); for (const i of ['abc', 'up', 'time', 'down', 'cluster']) await T.shot(name + '-' + i, '#' + i); }
  }
  await T.size(390, 844, true);
  await T.js("document.querySelector('#nav a[href=\"#avg\"]').click()"); await sleep(300);
  ok(await T.js("Math.abs(document.getElementById('avg').getBoundingClientRect().top) < innerHeight"), 'a menu link jumps to its calculator');
  await T.js("document.getElementById('theme').click()"); await T.reload();
  ok(await T.js("document.body.classList.contains('light')"), 'the theme is remembered');
  ok(await T.js("getComputedStyle(document.getElementById('time_a')).colorScheme") === 'light', 'light theme: a dark calendar icon');
  await T.js("document.querySelectorAll('details').forEach((d) => { d.open = true; }); true");
  await T.shot('phone390-light', '#abc');
});

await group('no data leaves the page', async () => {
  const other = [...new Set(requests.filter((u) => !u.startsWith(origin + '/') && !u.startsWith('data:') && u !== 'about:blank'))];
  ok(!other.length, 'requests go only to the page itself', other.join());
  const own = [...new Set(requests.filter((u) => u.startsWith(origin)).map((u) => new URL(u).pathname))];
  console.log('      requested:', own.join(' '), '| total', requests.length);
  ok(!requests.some((u) => u.includes('?')), 'nothing is put into an address');
  ok(!errors.length, 'no script errors', errors.slice(0, 2).map((e) => e.split('\n')[0]).join(' | '));
});

proc.kill();
server?.close();
await sleep(800);
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the browser may still be closing */ }
if (problems.length) console.log('\nProblems:\n' + problems.slice(0, 45).map((p) => ' - ' + p).join('\n') + (problems.length > 45 ? `\n   ... and ${problems.length - 45} more` : ''));
console.log(`\n${bad ? 'FAILED' : 'ALL PASSED'}: ${good} checks ok, ${bad} failed (${url.startsWith('http://127') ? path.basename(file) : url})`);
process.exit(bad ? 1 : 0);
