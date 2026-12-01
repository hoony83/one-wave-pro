// Tests of the public edition without PWA. The 2,346 checks of the last release with PWA are kept unchanged: node tests/preserved.mjs
// ONE WAVE PRO browser test: a real headless Edge / Chrome, no packages (Node 22+).
//   node tests/run.mjs                      tests ../index.html through a temporary local server
//   node tests/run.mjs --file other.html    tests another file
//   node tests/run.mjs --url https://...    tests a published page
//   add --only TEXT to run only the groups with that text in their name
//   add --shots DIR to keep screenshots. Every expected value is worked out here, not with the page's own code.
import { execFileSync, spawn } from 'node:child_process';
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

let server = null, url = arg('url'), old = null;                       // old: serves the last release that had the offline copy
const gone = new Set(['manifest.webmanifest']);
if (!url) {
  server = createServer((q, s) => {
    const name = q.url.split('?')[0].slice(1) || 'index.html';
    if (name === 'another-app/sw.js') { s.writeHead(200, { 'Content-Type': 'text/javascript' }).end('/* another app on the same address */'); return; }
    const type = { 'index.html': 'text/html; charset=utf-8', 'sw.js': 'text/javascript', 'manifest.webmanifest': 'application/manifest+json', 'icon-192.png': 'image/png', 'icon-512.png': 'image/png',
      'og-image.png': 'image/png', 'robots.txt': 'text/plain; charset=utf-8', 'sitemap.xml': 'application/xml', 'googleb5b79d93d2272940.html': 'text/html; charset=utf-8' }[name];
    if (!type || (gone.has(name) && !old)) { s.writeHead(404).end(); return; }
    if (old) { s.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(old(name)); return; }
    s.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(fs.readFileSync(name === 'index.html' ? file : path.join(path.dirname(file), name)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/`;
}
const origin = new URL(url).origin;

// ---------------------------------------------------------------- browser (Chrome DevTools Protocol)
const profile = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'owp-'));
const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=IntensiveWakeUpThrottling', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
let port = null;
for (let k = 0; k < 100 && !port; k++) { try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); } }
const requests = [], errors = [];
async function tab() {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(); let id = 0;
  const T = { dialogs: [], accept: true };
  await new Promise((r) => { ws.onopen = r; });
  T.call = (method, params = {}) => new Promise((ok, no) => { const n = ++id; wait.set(n, { ok, no, method }); ws.send(JSON.stringify({ id: n, method, params })); setTimeout(() => wait.delete(n) && no(new Error('no answer in 30 s: ' + method + ' ' + String(params.expression || '').slice(0, 60))), 30000).unref(); });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { const w = wait.get(d.id); wait.delete(d.id); if (!w) return; d.error ? w.no(new Error(w.method + ': ' + d.error.message)) : w.ok(d.result); return; }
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
function minusDays(s, n) { let [y, m, d] = s.split('-').map(Number); d -= n; while (d < 1) { if (--m < 1) { m = 12; y--; } d += days(y, m); } return ymd(y, m, d); }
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
const TITLE = '주식 파동 계산기 무료 | 엘리엇 파동·피보나치·기간대칭 | ONE WAVE PRO';
let bad = 0, good = 0;
const problems = [];
function ok(cond, name, detail = '') { if (cond) good++; else { bad++; problems.push(name + (detail ? ' -> ' + detail : '')); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const only = arg('only');
async function group(name, f) {
  if (only && !only.split(',').some((x) => name.includes(x))) return;
  const t0 = Date.now();
  const b0 = bad, g0 = good;
  try { await f(); } catch (e) { bad++; problems.push(name + ': ' + String(e.message).split('\n')[0]); }
  console.log(`${bad === b0 ? 'PASS' : 'FAIL'}  ${name}  (${good - g0} ok${bad > b0 ? ', ' + (bad - b0) + ' failed' : ''}, ${Math.round((Date.now() - t0) / 1000)} s)`);
}
let T = await tab();
await T.open();
const fresh = async () => { await T.js('localStorage.clear()'); await T.reload(); };

await group('title, 12 calculators, 12 guides', async () => {
  ok(await T.js('document.title') === TITLE, 'title');
  ok(await T.js("document.querySelector('h1').textContent") === 'ONE WAVE PRO V2.2', 'h1');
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

// ---------------------------------------------------------------- new in V2.2
const legacy = good + bad;
const ALLR = [23.6, 38.2, 50, 61.8, 78.6, 100, 127.2, 138.2, 161.8, 200, 261.8, 423.6];
const SHUT = new Set(`2021-02-11 2021-02-12 2021-03-01 2021-05-05 2021-05-19 2021-08-16 2021-09-20 2021-09-21 2021-09-22 2021-10-04 2021-10-11 2021-12-31
2022-01-31 2022-02-01 2022-02-02 2022-03-01 2022-03-09 2022-05-05 2022-06-01 2022-06-06 2022-08-15 2022-09-09 2022-09-12 2022-10-03 2022-10-10 2022-12-30
2023-01-23 2023-01-24 2023-03-01 2023-05-01 2023-05-05 2023-05-29 2023-06-06 2023-08-15 2023-09-28 2023-09-29 2023-10-02 2023-10-03 2023-10-09 2023-12-25 2023-12-29
2024-01-01 2024-02-09 2024-02-12 2024-03-01 2024-04-10 2024-05-01 2024-05-06 2024-05-15 2024-06-06 2024-08-15 2024-09-16 2024-09-17 2024-09-18 2024-10-01 2024-10-03 2024-10-09 2024-12-25 2024-12-31
2025-01-01 2025-01-27 2025-01-28 2025-01-29 2025-01-30 2025-03-03 2025-05-01 2025-05-05 2025-05-06 2025-06-03 2025-06-06 2025-08-15 2025-10-03 2025-10-06 2025-10-07 2025-10-08 2025-10-09 2025-12-25 2025-12-31
2026-01-01 2026-02-16 2026-02-17 2026-02-18 2026-03-02 2026-05-01 2026-05-05 2026-05-25 2026-06-03 2026-07-17 2026-08-17 2026-09-24 2026-09-25 2026-10-05 2026-10-09`.split(/\s+/));
const MAYBE = new Set(`2026-12-25 2026-12-31 2027-01-01 2027-02-08 2027-02-09 2027-03-01 2027-05-03 2027-05-05 2027-05-13 2027-07-19 2027-08-16 2027-09-14 2027-09-15 2027-09-16
2027-10-04 2027-10-11 2027-12-27 2027-12-31`.split(/\s+/));
const trading = (s) => weekday(s) > 1 && !SHUT.has(s) && !MAYBE.has(s);
const plusTrading = (s, n) => { while (n > 0) { s = plusDays(s, 1); if (trading(s)) n--; } return s; };
const betweenDays = (a, b) => { let n = 0; while (a < b) { a = plusDays(a, 1); n++; } return n; };
const betweenTrading = (a, b) => { let n = 0; while (a < b) { a = plusDays(a, 1); if (trading(a)) n++; } return n; };
const tagOf = (s) => (weekday(s) < 2 ? ' (주말)' : SHUT.has(s) ? ' (휴장)' : MAYBE.has(s) ? ' (휴장 예정·미확인)' : '');
const sign = (x) => { const r = Number(x.toFixed(2)); return (r > 0 ? '+' : '') + (r === 0 ? '0.00' : r.toFixed(2)) + '%'; };
const dd = (a, b) => (a === b ? 'D-day' : a > b ? 'D-' + betweenDays(b, a) : 'D+' + betweenDays(a, b));
const seoul = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const tables = (id) => T.js(`[...document.querySelectorAll('#${id} table')].map((t) => [...t.tBodies[0].rows].map((r) => [...r.cells].map((c) => c.textContent.trim())))`);
const textOf = (sel) => T.js(`document.querySelector(${JSON.stringify(sel)}).textContent`);
const base22 = { mode: 'abc', basis: 'cal', a: 100000, b: 60000, c: 80000, da: '2026-03-03', db: '2026-06-30', dc: '2026-08-31', now: 50000, today: '2026-12-01', tolp: 2, told: 5 };
const setUI = (o) => T.js(`(() => { for (const [k, x] of Object.entries(${JSON.stringify(o)})) { const e = document.getElementById(k); e.value = x; e.dispatchEvent(new Event('input')); } })()`);

await group('V2.2 integrated price and time symmetry', async () => {
  await fresh();
  ok(await T.value('sym_today') === seoul(), 'today (Korea) is filled in', await T.value('sym_today'));
  await T.set('sym', base22);
  let [info, rows, zones] = await tables('sym_out');
  ok(info[0][1] === '75.00%' && info[1][1] === pct(92 / 119 * 100), 'progress of price and time', JSON.stringify(info));
  ok(info[3][1] === `달력일 92일 · 거래일 ${betweenTrading('2026-08-31', '2026-12-01')}일`, 'elapsed days', info[3][1]);
  ok(info[4][1] === '40,000원 (-20.00%)' && info[5][1].startsWith('2026-12-28') && info[5][1].endsWith('D-27'), 'the guide example', JSON.stringify(info.slice(4)));
  ok(same(rows.map((r) => r[0]), ALLR.map((x) => x + '%')), 'all 12 ratios', rows.map((r) => r[0]).join());
  for (let k = 0; k < 120; k++) {
    const up = rnd(0, 1) === 1, trd = rnd(0, 1) === 1, lo = rnd(1000, 300000), hi = lo + rnd(500, 200000), c = rnd(lo + 1, up ? hi - 1 : hi + 50000);
    const da = date(), db = plusDays(da, rnd(5, 500)), dc = plusDays(db, rnd(0, 300)), today = plusDays(dc, rnd(0, 700)), now = rnd(500, 500000);
    const v = { mode: up ? 'up' : 'abc', basis: trd ? 'trd' : 'cal', a: up ? lo : hi, b: up ? hi : lo, c, da, db, dc, now, today, tolp: rnd(0, 10), told: rnd(0, 20) };
    const base = trd ? betweenTrading(da, db) : betweenDays(da, db);
    await T.set('sym', v);
    if (base < 1) { ok((await T.out('sym')).rows.length === 0, 'no trading day in the wave is refused'); continue; }
    const elapsed = trd ? betweenTrading(dc, today) : betweenDays(dc, today), moved = up ? now - c : c - now;
    const want = ALLR.map((x) => { const r = x / 100, p = up ? c + (hi - lo) * r : c - (hi - lo) * r, n = Math.round(base * r), d = trd ? plusTrading(dc, n) : plusDays(dc, n), fine = Math.floor(p + 0.5) > 0;
      return { p, d, fine, near: fine && Math.abs(now / p - 1) * 100 <= v.tolp + 1e-9, nearT: (d < today ? betweenDays(d, today) : betweenDays(today, d)) <= v.told,
        row: [x + '%', won(p), fine ? sign((p - now) / now * 100) + ((up ? now >= p : now <= p) ? ' (도달)' : '') : '—', d + tagOf(d) + ' ' + dd(d, today)] }; });
    [info, rows, zones] = await tables('sym_out');
    ok(same(rows, want.map((w) => w.row)), 'sym ' + JSON.stringify(v), JSON.stringify(rows?.find((r, n) => !same(r, want[n].row))) + ' / ' + JSON.stringify(want.find((w, n) => !same(rows?.[n], w.row))?.row));
    ok(info[0][1] === (moved >= 0 ? pct(moved / (hi - lo) * 100) : (up ? '3파' : 'C파') + ' 진행 전') && info[1][1] === pct(elapsed / base * 100), 'sym progress ' + JSON.stringify(v), JSON.stringify(info.slice(0, 2)));
    const zw = want.map((w, n) => [ALLR[n] + '%' + (w.near && w.nearT ? ' 현재' : ''), `${won(w.p * (1 - v.tolp / 100))} ~ ${won(w.p * (1 + v.tolp / 100))}`, `${minusDays(w.d, v.told)} ~ ${plusDays(w.d, v.told)}`]).filter((_, n) => want[n].fine);
    ok(same(zones || [], zw), 'sym zones ' + JSON.stringify(v), JSON.stringify((zones || []).find((z, n) => !same(z, zw[n]))) + ' / ' + JSON.stringify(zw.find((z, n) => !same(z, zones?.[n]))));
    const P = want.some((w) => w.near), D = want.some((w) => w.nearT), same1 = want.some((w) => w.near && w.nearT), state = await textOf('#sym_state');
    ok(state.includes(same1 ? '중첩됨' : P && D ? '서로 다른 비율' : P ? '가격대칭 구간' : D ? '기간대칭 구간' : '없음'), 'sym state ' + JSON.stringify(v), state);
  }
  const refused = [{ a: 60000 }, { c: 60000 }, { b: 0 }, { a: '' }, { db: '2026-03-03' }, { db: '2026-03-02' }, { dc: '2026-06-29' }, { da: '' }, { dc: '202612-01-01' }, { today: '' }, { tolp: 21 }, { tolp: -1 }, { told: 1.5 }, { told: 61 }, { mode: 'up' },
    { basis: 'trd', da: '2026-09-23', db: '2026-09-27', dc: '2026-10-01' }];
  for (const x of refused) { await T.set('sym', { ...base22, ...x }); ok(!(await T.out('sym')).rows.length && await T.js("document.getElementById('sym_chart').hidden"), 'refused: ' + JSON.stringify(x)); }
  await T.set('sym', { ...base22, now: '' });
  ok((await tables('sym_out'))[0][0][1] === '현재가 입력 필요' && (await tables('sym_out'))[1].every((r) => r[2] === '—'), 'the current price is optional');
  await T.set('sym', { ...base22, today: '2026-08-30' });
  ok((await tables('sym_out'))[0][1][1] === '예측 파동 시작 전', 'before the forecast wave starts');
  await T.set('sym', { ...base22, now: 100001 }); ok((await textOf('#sym_out')).includes('재검토'), 'a broken idea gets a warning');
  await T.set('sym', { ...base22, now: 40400, today: '2026-12-25' });
  ok((await textOf('#sym_state')).includes('중첩됨') && (await tables('sym_out'))[2].some((z) => z[0] === '100% 현재'), 'price and time inside the same 100% zone');
  await fresh();
  await T.js("document.getElementById('sym_mode').value = 'up'; document.getElementById('sym_mode').dispatchEvent(new Event('input')); document.getElementById('sym_mode').dispatchEvent(new Event('change'))");
  ok(await T.value('sym_a') === '50000' && (await tables('sym_out')).length === 3 && (await textOf('#sym_la')).includes('1파 시작 저점'), 'choosing wave 3 gives a valid example');
  await T.set('sym', { a: 50001 });
  await T.js("document.getElementById('sym_mode').value = 'abc'; document.getElementById('sym_mode').dispatchEvent(new Event('input')); document.getElementById('sym_mode').dispatchEvent(new Event('change'))");
  ok(await T.value('sym_a') === '50001', 'own values are never replaced by an example');
  await setUI({ sym_today: '2020-01-01' }); await T.js("document.getElementById('sym_reset').click()");
  ok(await T.value('sym_today') === seoul(), 'back to today');
  await setUI({ sym_today: '2020-01-01' }); await T.reload(); ok(await T.value('sym_today') === seoul(), 'the date is today again after a reload');
});

await group('V2.2 ratios, own ratios, price pictures', async () => {
  await fresh();
  const f = { abc: (v, r) => [v.c - (v.a - v.b) * r], up: (v, r) => [v.c + (v.b - v.a) * r], five: (v, r) => [v.c + (v.b - v.a) * r], down: (v, r) => [v.c - (v.a - v.b) * r],
    fib: (v, r) => [v.b - (v.b - v.a) * r, v.a + (v.b - v.a) * r], log: (v, r) => [Math.exp(Math.log(v.c) + r * Math.log(v.b / v.a)), Math.exp(Math.log(v.b) - r * Math.log(v.b / v.a))] };
  await setUI({ set_custom: '88.6, 113%  300,100' });
  const list = [...new Set([...ALLR, 88.6, 113, 300])].sort((x, y) => x - y);
  for (const i of Object.keys(f)) for (let k = 0; k < 12; k++) {
    const v = random[i](); await T.set(i, v);
    ok(same((await tables(i + '_ext'))[0], list.map((x) => [x + '%', ...f[i](v, x / 100).map(won)])), `${i} all ratios ${JSON.stringify(v)}`);
  }
  for (let k = 0; k < 12; k++) {
    const v = random.time(); await T.set('time', v); const n = betweenDays(v.a, v.b);
    ok(same((await tables('time_ext'))[0], list.map((x) => { const m = Math.round(n * x / 100), d = plusDays(v.c, m); return [x + '%', m + '일', d + tagOf(d)]; })), 'time all ratios ' + JSON.stringify(v));
    const p = random.period(); await T.set('period', p);
    const want = list.map((x) => { const m = Math.round(p.a * x / 100), d = p.unit === 1 ? plusTrading(p.c, m) : p.unit === 2 ? plusDays(p.c, 7 * m) : plusMonths(p.c, m); return [x + '%', comma(m), d + tagOf(d)]; });
    ok(same((await tables('period_ext'))[0], want), 'period all ratios ' + JSON.stringify(p));
  }
  ok((await tables('sym_out'))[1].length === list.length, 'own ratios are in the integrated calculator');
  await T.reload();
  ok(await T.value('set_custom') === '88.6, 113%  300,100' && (await tables('abc_ext'))[0].length === list.length, 'own ratios survive a reload');
  await setUI({ set_custom: '0, -5, abc, 1001, 70.75, 1e2, <img src=x onerror=window.__y=1>' });
  ok((await textOf('#set_out')).includes('70.75%') && (await textOf('#set_out')).includes('제외한 값') && !(await T.js('!!window.__y')) && (await tables('abc_ext'))[0].length === 13, 'wrong ratios are left out and named');
  await setUI({ set_custom: Array.from({ length: 12 }, (_, k) => 301 + k).join() });
  ok((await tables('abc_ext'))[0].length === 22, 'at most 10 own ratios');
  ok((await T.calc('abc', { a: 100000, b: 60000, c: 80000 })).rows.length === 7, 'the V2.1 table keeps its 7 rows');
  await T.js("document.querySelectorAll('details').forEach((d) => { d.open = true; }); true"); await sleep(250);
  for (const i of ['sym_chart', ...Object.keys(f).map((x) => x + '_ladder')]) ok(await T.js(`(() => { const c = document.getElementById('${i}'); if (c.hidden || !c.clientWidth) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set(); for (let k = 0; k < d.length; k += 4) s.add(d[k] * 65536 + d[k + 1] * 256 + d[k + 2]); return s.size > 20; })()`), i + ' is drawn');
  await T.set('abc', { a: 1 }); ok(await T.js("document.getElementById('abc_ladder').hidden") && (await textOf('#abc_ext')) === ERR, 'no picture or extra table for a wrong input');
  for (const raw of ['null', '[]', '{broken', '{"custom":5,"buy":null,"tax":{}}']) { await T.js(`localStorage.setItem('waveSettings2', ${JSON.stringify(raw)})`); const e0 = errors.length; await T.reload(); ok(errors.length === e0 && (await tables('sym_out')).length === 3, 'damaged settings: ' + raw); }
});

await group('V2.2 trading days and closures', async () => {
  await fresh();
  const bads = await T.js(`(() => { const a = ${JSON.stringify([...SHUT])}, b = ${JSON.stringify([...MAYBE])}; return [a.filter((d) => why(day(d)) !== '휴장'), b.filter((d) => why(day(d)) !== '휴장 예정·미확인'), closedT.size - a.length, planT.size - b.length]; })()`);
  ok(same(bads, [[], [], 0, 0]), 'both lists are exactly as checked', JSON.stringify(bads));
  for (let k = 0; k < 80; k++) {
    const a = plusDays('2021-01-04', rnd(0, 2500)), b = plusDays(a, rnd(0, 500)), n = rnd(1, 400);
    await T.set('trade', { a, b, n });
    const t = Object.fromEntries((await tables('trade_out'))[0]), end = plusTrading(a, n);
    ok(t[`시작일 다음 날부터 ${n}거래일째`] === end + tagOf(end) && t['달력일 차이'] === comma(betweenDays(a, b)) + '일' && t['거래일 수 (시작일 제외·종료일 포함)'] === comma(betweenTrading(a, b)) + '일', `trade ${a} ${b} ${n}`, JSON.stringify(t));
    const last = end > b ? end : b, text = await textOf('#trade_out');
    ok(text.includes('미확인 예정일이며') === (last > '2026-11-30') && text.includes('자료가 없어') === (last > '2027-12-31'), `trade notes ${a} ${last}`, text.slice(-160));
  }
  await T.set('trade', { a: '2026-09-01', n: 20, b: '2026-10-30' }); ok((await tables('trade_out'))[0][0][1] === '2026-10-01', 'the guide example');
  await T.set('trade', { a: '2020-12-01', n: 5, b: '2020-12-31' }); ok((await textOf('#trade_out')).includes('자료가 없어'), 'before 2021: no data is stated');
  await T.set('trade', { a: '2028-01-03', n: 5, b: '2028-02-01' }); ok((await textOf('#trade_out')).includes('자료가 없어') && !(await textOf('#trade_out')).includes('미확인 예정일이며'), 'from 2028: no data is stated');
  for (const v of [{ a: '', n: 5, b: '' }, { a: '2026-09-01', n: 0, b: '2026-08-01' }, { a: '2026-09-01', n: 1.5, b: '' }, { a: '2026-09-01', n: 10001, b: '9999-12-31' }]) { await T.set('trade', v); ok(/입력|뒤여야|너무 김/.test(await textOf('#trade_out')), 'trade refused ' + JSON.stringify(v), await textOf('#trade_out')); }
  ok((await textOf('#trade_list')).includes('미확인 예정일') && (await textOf('#trade_list')).includes('2027-05-13'), 'unconfirmed closures are listed apart');
});

await group('V2.2 fees and taxes', async () => {
  await fresh();
  ok(await T.value('set_buy') === '0' && await T.value('set_tax') === '0' && (await tables('risk_cost')).length === 0, 'no assumed fee or tax rates');
  for (let k = 0; k < 40; k++) {
    const fb = rnd(0, 50) / 100, fs1 = rnd(0, 50) / 100, tx = rnd(1, 30) / 100, B = 1 + fb / 100, S = 1 - (fs1 + tx) / 100;
    await setUI({ set_buy: fb, set_sell: fs1, set_tax: tx });
    let v = random.risk(); const before = (await T.calc('risk', v)).rows;
    ok(same(before, expected.risk(v)), 'the base result stays without costs');
    const perLoss = v.a * B - v.b * S, perGain = v.c * S - v.a * B, q = Math.floor(Math.min(v.cash / (v.a * B), v.loss / perLoss) + 1e-9);
    ok(same((await tables('risk_cost'))[0], [['최대 매수 수량', comma(q) + '주'], ['필요 금액', comma(q * v.a * B) + '원'], ['손절 시 순손실', comma(q * perLoss) + '원'], ['목표가 도달 시 순손익', comma(q * perGain) + '원'],
      ['손익비', perGain > 0 ? '1 : ' + (perGain / perLoss).toFixed(2) : '비용을 빼면 이익 없음'], ['손익분기 매도가', won(v.a * B / S)]]), `risk costs ${fb} ${fs1} ${tx} ${JSON.stringify(v)}`, JSON.stringify((await tables('risk_cost'))[0]));
    v = random.sell(); await T.set('sell', v); let n = v.q1 + v.q2 + v.q3; const got = v.p1 * v.q1 + v.p2 * v.q2 + v.p3 * v.q3, paid = v.a * n * B;
    ok(same((await tables('sell_cost'))[0], [['매수 수수료', comma(v.a * n * fb / 100) + '원'], ['매도 수수료·세금', comma(got * (fs1 + tx) / 100) + '원'], ['순손익', comma(got * S - paid) + '원'], ['순수익률', sign((got * S - paid) / paid * 100)]]), 'sell costs ' + JSON.stringify(v), JSON.stringify((await tables('sell_cost'))[0]));
    v = random.avg(); await T.set('avg', v); n = v.q1 + v.q2 + v.q3; const all = (v.p1 * v.q1 + v.p2 * v.q2 + v.p3 * v.q3) * B;
    ok(same((await tables('avg_cost'))[0], [['수수료 포함 매수금', won(all)], ['수수료 포함 평균단가', won(all / n)], ['손익분기 매도가', won(all / n / S)]]), 'avg costs ' + JSON.stringify(v));
  }
  for (const x of [{ set_buy: -1 }, { set_sell: 31 }, { set_tax: '' }]) { await setUI({ set_buy: 0.1, set_sell: 0.1, set_tax: 0.1, ...x }); ok((await tables('risk_cost')).length === 0 && (await textOf('#risk_cost')).includes('0~30%'), 'refused rate ' + JSON.stringify(x)); }
  await setUI({ set_buy: 0.1, set_sell: 0.2, set_tax: 0.3 }); await T.reload();
  ok(await T.value('set_tax') === '0.3' && (await tables('avg_cost')).length === 1, 'rates survive a reload');
});

await group('V2.2 records: V2.1 data, new inputs, calendar', async () => {
  await fresh();
  const old = { abc_a: '123456', abc_b: '60000', abc_c: '80000', abc_now: '40000', time_a: '2025-01-02', time_b: '2025-03-03', time_c: '2026-11-02', fib_a: '777' };
  await T.js(`localStorage.setItem('waveRecords2', ${JSON.stringify(JSON.stringify({ 옛종목: old }))}); localStorage.setItem('wavePro2', JSON.stringify({ up_a: '51111' }))`);
  await T.reload();
  ok(await T.value('up_a') === '51111' && await T.value('sym_a') === '100000', 'V2.1 inputs are kept and the new inputs get examples');
  ok(same(JSON.parse(await T.js("localStorage.getItem('waveRecords2')")), { 옛종목: old }), 'opening V2.2 does not change V2.1 records');
  await T.set('sym', { ...base22, mode: 'up', a: 5, b: 9, c: 7, da: '2024-01-02' });
  await T.js("document.getElementById('records').value = '옛종목'; document.getElementById('load').click()");
  ok(await T.value('abc_a') === '123456' && await T.value('time_c') === '2026-11-02' && await T.value('sym_mode') === 'abc' && await T.value('sym_da') === '2026-03-03' && await T.value('sym_today') === seoul(), 'a V2.1 record loads without values of another stock');
  const go = async (m) => { for (let k = 0; k < 400; k++) { const t = await textOf('#cal_title'), [y, mm] = t.match(/\d+/g).map(Number), d = (m[0] - y) * 12 + m[1] - mm; if (!d) return; await T.js(`document.getElementById('${d > 0 ? 'cal_next' : 'cal_prev'}').click()`); } };
  const rowsOf = async () => (await tables('cal_out'))[1] || [];
  await setUI({ stock: '' }); await T.js("document.getElementById('cal_stock').value = 's:옛종목'; document.getElementById('cal_stock').onchange()");
  const n = betweenDays(old.time_a, old.time_b), dates = [61.8, 100, 161.8].map((x) => [x, plusDays(old.time_c, Math.round(n * x / 100))]);
  for (const [x, d] of dates) { await go(d.split('-').map(Number)); const r = (await rowsOf()).find((q) => q[2] === `기간대칭 ${x}%`); ok(r && r[0] === d + tagOf(d) && r[1] === '옛종목' && r[3] === dd(d, seoul()), `calendar ${x}% on ${d}`, JSON.stringify(r)); }
  ok(!(await T.js("events('x', records['옛종목'], ratios()).some((e) => !e.what.startsWith('기간대칭'))")), 'example dates never enter the calendar');
  await T.set('sym', { ...base22, basis: 'trd', dc: '2026-09-01', told: 7, view: 'all' });
  await T.set('trade', { n: 33 });
  await T.js("document.getElementById('stock').value = '새<b>종목'; document.getElementById('save').click()");
  await T.set('sym', { ...base22, told: 1 }); await T.set('trade', { n: 44 });
  await T.js("document.getElementById('records').value = '옛종목'; document.getElementById('load').click(); document.getElementById('records').value = '새<b>종목'; document.getElementById('load').click()");
  ok(await T.value('sym_basis') === 'trd' && await T.value('sym_told') === '7' && await T.value('sym_view') === 'all' && await T.value('trade_n') === '33', 'the new inputs are part of a stock record');
  ok(!Object.keys(JSON.parse(await T.js("localStorage.getItem('waveRecords2')"))['새<b>종목']).some((k) => k === 'sym_today' || k.startsWith('set_')), 'the date of the day and the settings are not in a record');
  await T.js("document.getElementById('cal_stock').value = '*'; document.getElementById('cal_stock').onchange()");
  const base = betweenTrading(base22.da, base22.db), hit = plusTrading('2026-09-01', base); await go(hit.split('-').map(Number));
  const here = await rowsOf();
  ok(here.some((r) => r[0].startsWith(hit) && r[1] === '새<b>종목' && r[2] === '통합 100%') && here.some((r) => r[1].includes('(현재 입력)')), 'several stocks and the current input together', JSON.stringify(here));
  ok(await T.js(`document.querySelectorAll('#cal_out b').length > 0 && !document.querySelector('#cal_out .tight td b')`), 'a stock name is shown as plain text');
  const cells = await T.js("[...document.querySelectorAll('table.cal td.has')].reduce((s, c) => s + Number(c.querySelector('b').textContent), 0)");
  ok(cells === here.length, 'the numbers in the month equal the list', `${cells} / ${here.length}`);
  for (const m of [[2026, 11], [2028, 2], [2027, 2]]) {
    await go(m); const len = days(m[0], m[1]), got = await T.js("[...document.querySelectorAll('table.cal tbody tr')].flatMap((r) => [...r.cells].map((c, k) => [k, parseInt(c.firstChild?.textContent) || 0, c.classList.contains('off'), c.classList.contains('plan')])).filter((c) => c[1])");
    ok(same(got, Array.from({ length: len }, (_, k) => { const s = ymd(m[0], m[1], k + 1); return [(weekday(s) + 6) % 7, k + 1, !trading(s), MAYBE.has(s)]; })), 'month grid ' + m.join('-'), JSON.stringify(got.slice(0, 3)));
  }
  await T.js("document.getElementById('cal_today').click()"); ok((await textOf('#cal_title')) === `${seoul().slice(0, 4)}년 ${Number(seoul().slice(5, 7))}월`, 'back to this month');
  await setUI({ period_a: 10, period_unit: 1, period_c: '2026-09-18' });
  ok((await T.js("events('x', saved, [1]).filter((e) => e.what.startsWith('봉 수')).map((e) => iso(e.t))"))[0] === plusTrading('2026-09-18', 10), 'daily bars in the calendar use trading days');
  await T.js("[...document.querySelectorAll('button')].find((b) => b.textContent === '전체 초기화').click()"); await sleep(800); await T.ready();
  ok(await T.value('sym_basis') === 'cal' && await T.js("document.getElementById('records').options.length") === 2, 'reset puts the new inputs back and keeps the records');
});

await group('V2.2 JSON backup and restore', async () => {
  await fresh();
  const hook = () => T.js(`window.__files = []; if (!window.__make) { window.__make = URL.createObjectURL; URL.createObjectURL = (b) => { window.__files.push(b); return window.__make.call(URL, b); }; HTMLAnchorElement.prototype.click = function () { window.__name = this.download; }; } true`);
  const restore = async (text, accept = true, name = 'b.json') => { T.accept = accept; T.dialogs.length = 0;
    await T.js(`(async () => { document.getElementById('backup_out').textContent = ''; const d = new DataTransfer(); d.items.add(new File([${JSON.stringify(text)}], '${name}')); const f = document.getElementById('backup_file'); f.files = d.files; f.dispatchEvent(new Event('change')); for (let k = 0; k < 50 && !document.getElementById('backup_out').textContent; k++) await new Promise((r) => setTimeout(r, 40)); })()`);
    T.accept = true; return textOf('#backup_out'); };
  const kept = async () => JSON.parse(await T.js("localStorage.getItem('waveRecords2')") || '{}');
  const save = (n) => T.js(`document.getElementById('stock').value = ${JSON.stringify(n)}; document.getElementById('save').click()`);
  await hook(); await T.js("document.getElementById('backup_save').click()");
  ok((await textOf('#backup_out')).includes('없음') && !(await T.js('window.__files.length')), 'nothing to back up');
  for (const n of ['삼성전자', '000660', '__proto__', 'constructor']) { await T.set('abc', { now: rnd(1, 9999) }); await T.set('sym', { told: rnd(0, 60) }); await save(n); }
  const all = await T.js("localStorage.getItem('waveRecords2')");
  await T.js("document.getElementById('backup_save').click()");
  const file = await T.js('window.__files[0].text()'), doc = JSON.parse(file);
  ok(doc.app === 'ONE WAVE PRO' && doc.format === 1 && JSON.stringify(doc.records) === all && Object.keys(doc.records).length === 4, 'the file holds every record exactly');
  ok(await T.js('window.__name') === `one-wave-pro-backup-${seoul()}.json` && same(Object.keys(doc).sort(), ['app', 'exportedAt', 'format', 'records', 'version']), 'file name and contents: nothing else in it');
  await fresh(); let m = await restore(file);
  ok(m.includes('추가 4개') && !T.dialogs.length && same(Object.entries(await kept()).sort(), Object.entries(JSON.parse(all)).sort()), 'restored into an empty browser without a question', m);
  ok((await restore(file)).includes('기존 유지 4개') && !T.dialogs.length, 'the same file again changes nothing and asks nothing');
  await T.js("document.getElementById('records').value = '삼성전자'; document.getElementById('load').click()"); await T.set('abc', { now: 12345 }); await save('삼성전자');
  const changed = JSON.stringify(await kept()), plus = JSON.stringify({ ...doc, records: JSON.parse(JSON.stringify({ ...Object.fromEntries(Object.entries(doc.records).filter(([k]) => k !== '__proto__')), 새종목: { abc_a: '5' } })) });
  m = await restore(plus, false);
  ok(T.dialogs.length === 1 && T.dialogs[0].includes('중복 종목 1개: 삼성전자') && m.includes('추가 1개 · 덮어쓰기 0개') && (await kept())['삼성전자'].abc_now === '12345' && (await kept())['새종목'].abc_a === '5', 'refusing keeps the own record and adds new stocks', m + T.dialogs.join());
  m = await restore(plus, true);
  ok(T.dialogs.length === 1 && m.includes('덮어쓰기 1개') && (await kept())['삼성전자'].abc_now === doc.records['삼성전자'].abc_now, 'agreeing overwrites', m);
  const now = JSON.stringify(await kept());
  for (const [name, t] of [['not JSON', '{broken'], ['empty', ''], ['null', 'null'], ['a list', '[]'], ['another app', '{"app":"X","format":1,"records":{}}'], ['another format', JSON.stringify({ ...doc, format: 2 })], ['records is a list', '{"app":"ONE WAVE PRO","format":1,"records":[]}']])
    ok((await restore(t)).includes('기존 기록은 그대로') && JSON.stringify(await kept()) === now, 'refused: ' + name);
  m = await T.js(`(async () => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(5000001)], 'big.json')); const f = document.getElementById('backup_file'); f.files = d.files; f.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 300)); return document.getElementById('backup_out').textContent; })()`);
  ok(m.includes('너무 큼') && JSON.stringify(await kept()) === now, 'a file over 5 MB is refused', m);
  m = await restore(JSON.stringify({ app: 'ONE WAVE PRO', format: 1, records: { ' ': { abc_a: '1' }, 긴값: { abc_a: 'x'.repeat(41) }, 목록: [], 널: null, 섞임: { abc_a: 7, 'bad key': '1', __proto__x: '2', abc_b: { x: 1 } }, ['가'.repeat(101)]: { abc_a: '1' } } }));
  ok(m.includes('추가 1개') && m.includes('제외 5개') && same((await kept())['섞임'], { abc_a: '7' }), 'only clean values of clean records are taken', m);
  ok(!(await T.js('({}).abc_a')), 'object prototypes are untouched');
  const b4 = JSON.stringify(await kept());
  await T.js("window.__set = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('full'); }; true");
  m = await restore(JSON.stringify({ app: 'ONE WAVE PRO', format: 1, records: { 못넣음: { abc_a: '1' } } }));
  await T.js('Storage.prototype.setItem = window.__set; true');
  ok(m.includes('복원하지 못함') && JSON.stringify(await kept()) === b4 && !(await T.js("[...document.getElementById('records').options].some((o) => o.value === '못넣음')")), 'a full browser store: nothing changes', m);
});

await group('V2.2 PNG images', async () => {
  await fresh();
  const make = async (id) => { T.dialogs.length = 0; return T.js(`(async () => { window.__files = []; window.__name = ''; if (!window.__make) { window.__make = URL.createObjectURL; URL.createObjectURL = (b) => { window.__files.push(b); return window.__make.call(URL, b); }; HTMLAnchorElement.prototype.click = function () { window.__name = this.download; }; }
    document.querySelector('[data-png="${id}"]').click(); for (let k = 0; k < 60 && !window.__files.length; k++) await new Promise((r) => setTimeout(r, 40)); if (!window.__files[0]) return null;
    const u = new Uint8Array(await window.__files[0].arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); const v = new DataView(u.buffer); return { name: window.__name, w: v.getUint32(16), h: v.getUint32(20), sig: s.slice(1, 4), data: btoa(s) }; })()`); };
  await setUI({ stock: '테스트/종목:*?"<>|' , set_buy: 0.015, set_sell: 0.015, set_tax: 0.2 });
  await T.set('sym', base22);
  for (const i of ['sym', 'trade', ...ids]) {
    const p = await make(i);
    ok(p && p.sig === 'PNG' && p.w === 1080 && p.h > 600 && p.h < 8000 && p.data.length > 20000, i + ' image', p && `${p.w}x${p.h} ${p.data.length}`);
    if (i === 'sym') ok(p.name === `ONE-WAVE-PRO_테스트_종목________sym_${seoul()}.png`, 'a safe file name', p.name);
    if (p && shots && ['sym', 'risk', 'fib'].includes(i)) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `png-${i}.png`), Buffer.from(p.data, 'base64')); }
  }
  await T.set('abc', { a: 1 }); ok(await make('abc') === null && T.dialogs[0]?.includes('올바른 값'), 'no image of a wrong input');
});

await group('V2.2 pictures, guide, wording, screens', async () => {
  await fresh();
  ok(!(await T.js("document.getElementById('guide').open")), 'the long guide starts closed, the menu is near the top');
  await T.js("document.querySelectorAll('details').forEach((d) => { d.open = true; }); true");
  const wave = ['abc', 'up', 'five', 'fib', 'time', 'log', 'down', 'period', 'cluster'];
  ok(same((await T.js("[...document.querySelectorAll('#root section')].filter((s) => s.querySelector('svg')).map((s) => s.id)")).sort(), [...wave].sort()) && await T.js("!!document.querySelector('#sym svg')"), 'a picture in every wave calculator');
  for (const mode of ['abc', 'up']) { await setUI({ sym_mode: mode });
    ok(await T.js(`[...document.querySelectorAll('svg')].every((s) => { const p = s.querySelector('path'), n = p.getTotalLength(), boxes = [...s.querySelectorAll('text')].map((t) => t.getBBox()); if (boxes.length !== 4 || boxes.some((b) => b.x < 0 || b.y < 0 || b.x + b.width > 320 || b.y + b.height > 145)) return false;
      for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) if (boxes[a].x < boxes[b].x + boxes[b].width && boxes[b].x < boxes[a].x + boxes[a].width && boxes[a].y < boxes[b].y + boxes[b].height && boxes[b].y < boxes[a].y + boxes[a].height) return false;
      for (let k = 0; k <= n; k++) { const q = p.getPointAtLength(k); if (boxes.some((b) => q.x > b.x - 1 && q.x < b.x + b.width + 1 && q.y > b.y - 1 && q.y < b.y + b.height + 1)) return false; } return true; })`), `labels inside, apart from each other and off the line (${mode})`); }
  for (const i of ['sym', 'cal', 'trade', 'set', 'backup']) {
    const g = await T.js(`[...document.querySelectorAll('#${i} details.help p')].map((p) => p.textContent.trim())`);
    ok(g.length === 4 && ['언제 사용?', '입력 방법', '계산 예시', '주의'].every((h, k) => g[k].startsWith(h) && g[k].length > h.length + 5), i + ' guide');
    ok(await T.js(`document.querySelector('#nav a[href="#${i}"]').textContent === document.querySelector('#${i} h2').textContent`), i + ' menu link');
  }
  const all = await textOf('main');
  for (const x of ['423.6%', 'JSON 백업', 'PNG', '오프라인', '홈 화면', '미확인', '휴장일', '세금율', '중첩 구간']) ok(all.includes(x), 'the guide mentions ' + x);
  ok(!/매수 추천|매도 추천|강력 매수|승률|적중률|상승 확률|하락 확률|수익 보장|확정 신호입니다/.test(all) && /매수·매도 신호나 통계적 확률이 아님/.test(all), 'observation wording, no signal or probability');
  await setUI({ set_custom: '88.6, 113, 300, 350, 400, 450, 500', set_buy: 0.015, set_sell: 0.015, set_tax: 0.2, stock: '아주 긴 종목 이름 테스트 주식회사 우선주' });
  await T.set('sym', { ...base22, a: 2900000, b: 1500000, c: 2800000, now: 2100000, dc: '2026-09-01', view: 'all' });
  await T.js("document.getElementById('cal_ratio').value = 'all'; document.getElementById('cal_ratio').onchange(); for (let k = 0; k < 3; k++) document.getElementById('cal_prev').click(); document.getElementById('cal_today').click(); true");
  for (const [name, w, h, mobile] of [['v22-phone320', 320, 640, true], ['v22-phone360', 360, 780, true], ['v22-phone390', 390, 844, true], ['v22-wide', 844, 390, true], ['v22-tablet', 768, 1024, true], ['v22-pc', 1440, 900, false]]) {
    await T.size(w, h, mobile); await sleep(350);
    ok(await T.js('document.documentElement.scrollWidth <= innerWidth'), name + ': no sideways scrolling', await T.js("document.documentElement.scrollWidth + ' > ' + innerWidth"));
    const wide = await T.js("[...document.querySelectorAll('section, table, td, input, select, button, canvas, svg, nav a, details')].filter((e) => { const r = e.getBoundingClientRect(); if (!r.width) return false; const p = (e.parentElement.closest('section, details') || document.body).getBoundingClientRect(); return r.right > p.right + 1 || r.left < p.left - 1; }).map((e) => e.tagName + ' ' + (e.id || e.closest('section')?.id || ''))");
    ok(!wide.length, name + ': nothing sticks out', wide.slice(0, 5).join());
    const cut = await T.js(`[...document.querySelectorAll('.tight.one td, .tight td:first-child, details.more td, #root [id$="_out"] td')].filter((td) => { const t = td.firstChild; if (!t || t.nodeType !== 3 || !td.offsetWidth || td.closest('#trade_list')) return false; const r = document.createRange(); r.selectNodeContents(t); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1 && !/~|\\//.test(t.data); }).map((td) => td.textContent)`);
    ok(!cut.length, name + ': no number, price or date is cut into two lines', cut.slice(0, 5).join(' | '));
    ok(await T.js("[...document.querySelectorAll('button:not([hidden]), input, select')].every((e) => !e.offsetWidth || e.offsetHeight >= 40)"), name + ': buttons and inputs are large enough to touch');
    if (name === 'v22-phone390' || name === 'v22-pc') {
      for (const [k, sel] of [['sym', '#sym'], ['sym-out', '#sym_out'], ['sym-chart', '#sym_chart'], ['cal', '#cal .month'], ['ladder', '#fib_ladder'], ['trade', '#trade'], ['set', '#set'], ['cost', '#risk_cost'], ['backup', '#backup'], ['down', '#down']]) await T.shot(`${name}-${k}`, sel);
      await T.shot(name + '-top');
    }
  }
  await T.size(390, 844, true); await T.js("document.getElementById('theme').click()"); await sleep(200);
  await T.shot('v22-light-chart', '#sym_chart'); await T.shot('v22-light-cal', '#cal .month');
  await T.call('Emulation.clearDeviceMetricsOverride');
});

// ---------------------------------------------------------------- 2.2.2: the public page has no PWA. Old devices are cleaned; saved stocks stay.
const web0 = good + bad;
await group('no PWA: nothing to install, no offline copy', async () => {
  await fresh(); await sleep(500);
  const raw = await (await fetch(url)).text(), all = await textOf('main');
  ok(!/rel="manifest"|apple-touch-icon|apple-mobile-web-app|beforeinstallprompt|appinstalled|serviceWorker\.register|id="install"/.test(raw), 'no manifest, install button, install events or registration in the source');
  ok(await T.js("!document.getElementById('install') && ![...document.querySelectorAll('button')].some((b) => /설치/.test(b.textContent))"), 'no install button on the page');
  ok(!/홈 화면에 설치|홈 화면에 추가|앱 설치\.|인터넷 없이도/.test(all), 'no install or offline instructions');
  ok(/앱을 지우기 전에/.test(all) && /JSON 백업/.test(all), 'users of the old app are told to back up first');
  ok((await fetch(new URL('manifest.webmanifest', url))).status === 404, 'the manifest file is gone');
  const sw = await fetch(new URL('sw.js', url)), code = await sw.text();
  ok(sw.status === 200 && /javascript/.test(sw.headers.get('content-type')) && /registration\.unregister\(\)/.test(code) && !/addEventListener\('fetch'|localStorage\.|indexedDB|clients\.claim|navigate\(/.test(code), 'sw.js stays and only removes itself');
  const man = await T.call('Page.getAppManifest');
  ok(!man.data, 'the browser finds no manifest');
  ok(same(await T.js("(async () => [(await navigator.serviceWorker.getRegistrations()).length, (await caches.keys()).length])()"), [0, 0]), 'no offline helper and no cache');
  // the retiring helper alone, as a device would load it: own caches go, others stay
  await T.js("document.getElementById('stock').value = '기록유지'; document.getElementById('save').click()");
  const before = await T.js('JSON.stringify(Object.entries(localStorage).sort())');
  await T.js("(async () => { for (const n of ['one-wave-pro-2.2.1', 'one-wave-pro-old', 'some-other-app']) await (await caches.open(n)).put('/x', new Response('x')); await navigator.serviceWorker.register('./sw.js'); })()");
  let left = null;
  for (let k = 0; k < 60; k++) { left = await T.js("(async () => [(await navigator.serviceWorker.getRegistrations()).length, await caches.keys()])()"); if (same(left, [0, ['some-other-app']])) break; await sleep(100); }
  ok(same(left, [0, ['some-other-app']]), 'the old helper address removes itself and only our caches', JSON.stringify(left));
  // the page alone does the same
  await T.js("(async () => { await (await caches.open('one-wave-pro-2.2.1')).put('/x', new Response('x')); })()");
  await T.reload(); await sleep(500);
  ok(same(await T.js('caches.keys()'), ['some-other-app']), 'the page removes only our caches');
  ok((await T.js('JSON.stringify(Object.entries(localStorage).sort())')) === before && before.includes('기록유지'), 'the saved data is unchanged, byte for byte');
  await T.js("caches.delete('some-other-app')");
});
if (server) await group('no PWA: a device that used the old release', async () => {
  const keep = (n) => execFileSync('git', ['show', 'v2.2.1-pwa:' + n], { cwd: path.join(here, '..'), maxBuffer: 1e8 });
  const mine = (await T.call('Target.getTargetInfo')).targetInfo.targetId;
  for (const t of await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) if (t.type === 'page' && t.id !== mine) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
  const state = () => T.js("(async () => [(await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname).sort(), (await caches.keys()).sort()])()");
  const saved = () => T.js('JSON.stringify(Object.entries(localStorage).sort())');
  for (const how of ['normal visit', 'slow network: the old copy opens first']) {
    old = keep; await T.call('Page.navigate', { url: 'about:blank' }); await sleep(200); await T.open(); await fresh();
    await T.js('navigator.serviceWorker.ready.then(() => true)');
    for (let k = 0; k < 50 && !(await T.js('!!navigator.serviceWorker.controller')); k++) await sleep(100);
    await T.js("caches.open('some-other-app').then(() => true)");
    await T.js("navigator.serviceWorker.register('./another-app/sw.js').then(() => true)"); await sleep(600);
    ok(same(await state(), [['/', '/another-app/'], ['one-wave-pro-2.2.1', 'some-other-app']]), how + ': the old release is installed', JSON.stringify(await state()));
    for (const n of ['가나다', 'Old App 1']) await T.js(`document.getElementById('stock').value = '${n}'; document.getElementById('save').click()`);
    await T.js("document.getElementById('set_custom').value = '88.6'; document.getElementById('set_custom').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('theme').click()");
    const before = await saved();
    ok(['waveRecords2', 'wavePro2', 'waveTheme', '가나다', 'Old App 1'].every((x) => before.includes(x)), how + ': stocks, inputs and theme are saved');

    if (how === 'normal visit') old = null;
    else {                                                                   // the page comes from the old copy; only sw.js is new
      const fs2 = fs.readFileSync(path.join(path.dirname(file), 'sw.js'));
      old = (n) => (n === 'sw.js' ? fs2 : keep(n));
      await T.js("navigator.serviceWorker.getRegistration('./').then((r) => r.update()).then(() => true, () => true)");
    }
    await T.call('Page.navigate', { url: 'about:blank' }); await sleep(500);
    if (how !== 'normal visit') { old = null; }
    await T.open(); await sleep(1500); await T.reload(); await sleep(1500);
    const now = await state();
    ok(!now[0].includes('/') && now[0].includes('/another-app/') && !now[1].some((k) => k.startsWith('one-wave-pro-')) && now[1].includes('some-other-app'), how + ': our helper and caches are gone, another app\'s cache stays', JSON.stringify(now));
    ok((await saved()) === before, how + ': everything saved is unchanged, byte for byte');
    ok(await T.js("!document.getElementById('install') && [...document.getElementById('records').options].some((o) => o.value === '가나다') && !navigator.serviceWorker.controller"), how + ': the new page shows the old stocks');
    ok((await T.calc('abc', { a: 100000, b: 60000, c: 80000, now: 40000 })).text.includes('100%40,000원'), how + ': it calculates');
    await T.call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await T.call('Page.navigate', { url }); await sleep(1200);
    ok(await T.js("!document.getElementById('root')").catch(() => true), how + ': it no longer opens without a network');
    await T.call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await T.open(); ok((await saved()).includes('Old App 1'), how + ': the stocks are still there when online again');
    await T.js("(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); })()");
  }
  old = null; await fresh();
});
const web = good + bad - web0;

await group('V2.2 data cannot leave the page (browser rule)', async () => {
  const e0 = requests.length;
  const r = await T.js(`(async () => { const out = []; for (const f of [() => fetch('https://example.com/?x=1'), () => fetch(location.origin + '/x'), () => new Promise((a, b) => { const i = new Image(); i.onload = a; i.onerror = () => b(new Error('blocked')); i.src = 'https://example.com/p.png?x=1'; })]) { try { await f(); out.push('SENT'); } catch (e) { out.push('blocked'); } }
    let x = 'blocked'; try { const q = new XMLHttpRequest(); q.open('POST', 'https://example.com/', false); q.send('1'); x = 'SENT'; } catch (e) {} out.push(x); return out; })()`);
  ok(r.every((x) => x === 'blocked'), 'fetch, images and XHR are blocked by the page rule', r.join());
  requests.length = e0;                                                     // these three were the test's own blocked attempts
});
const v22 = good + bad - legacy - web;

// ---------------------------------------------------------------- new in V2.2.1: search and link previews. Read from the page's source, as a crawler does.
if (server && !server.listening) await new Promise((r) => server.listen(Number(new URL(url).port), '127.0.0.1', r));      // the offline test had closed it
await group('V2.2.1 search and link previews', async () => {
  const PAGE = 'https://hoony83.github.io/one-wave-pro/', raw = await (await fetch(url)).text(), head = raw.slice(0, raw.indexOf('<style>'));
  const meta = (n) => [...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)].filter((m) => m[1] === n).map((m) => m[2]);
  ok((raw.match(/<title>/g) || []).length === 1 && head.includes(`<title>${TITLE}</title>`), 'one title, exactly as asked');
  ok(Buffer.from(raw.slice(0, raw.indexOf('charset'))).length < 1024, 'the character set comes first');
  ok(meta('description').length === 1 && meta('description')[0].length >= 50 && meta('description')[0].length <= 160, 'one description of a fitting length', String(meta('description')[0]?.length));
  ok((head.match(/rel="canonical"/g) || []).length === 1 && head.includes(`<link rel="canonical" href="${PAGE}">`), 'the canonical address');
  ok(!/noindex/i.test(head), 'the page may be indexed');
  for (const [n, v] of [['og:type', 'website'], ['og:url', PAGE], ['og:image', PAGE + 'og-image.png'], ['og:image:width', '1200'], ['og:image:height', '630'], ['og:locale', 'ko_KR'], ['og:site_name', 'ONE WAVE PRO'], ['twitter:card', 'summary_large_image'], ['twitter:image', PAGE + 'og-image.png']]) ok(same(meta(n), [v]), n, meta(n).join());
  for (const n of ['og:title', 'og:description', 'og:image:alt', 'twitter:title', 'twitter:description']) ok(meta(n).length === 1 && meta(n)[0].length > 10 && meta(n)[0].length < 120, n);
  const ld = [...raw.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  ok(ld.length === 1 && ld[0]['@type'] === 'WebApplication' && ld[0]['@context'] === 'https://schema.org' && ld[0].url === PAGE && ld[0].offers.price === '0' && ld[0].offers.priceCurrency === 'KRW' && ld[0].applicationCategory === 'FinanceApplication', 'structured data of a free web application');
  ok(!('aggregateRating' in ld[0]) && !('review' in ld[0]), 'no invented ratings or reviews');
  ok(ld[0].softwareVersion === /const VERSION='([^']+)'/.exec(raw)[1] && (await (await fetch(new URL('sw.js', url))).text()).includes(`'${ld[0].softwareVersion}'`), 'the same version in the data, the page and the offline helper');
  const said = head.replace(/<script type="application/g, '<') + JSON.stringify(ld);
  ok(!/추천|승률|적중|수익 보장|매수 신호|매도 신호|확률/.test(said) && /관찰/.test(meta('description')[0]) && /관찰/.test(meta('og:description')[0]), 'search texts promise nothing');
  ok(raw.includes('<h1>ONE WAVE PRO V2.2</h1>') && /<noscript><p>[^<]{60,}<\/p><\/noscript>/.test(raw) && await T.js("!document.querySelector('noscript').offsetHeight"), 'the heading is unchanged; the no-JavaScript text is invisible with JavaScript');
  const img = Buffer.from(await (await fetch(new URL('og-image.png', url))).arrayBuffer());
  ok(img.toString('latin1', 1, 4) === 'PNG' && img.readUInt32BE(16) === 1200 && img.readUInt32BE(20) === 630 && img.length > 20000 && img.length < 1000000, 'the share image is 1200 x 630 and below 1 MB', String(img.length));
  const map = await fetch(new URL('sitemap.xml', url)), xml = await map.text();
  ok(/xml/.test(map.headers.get('content-type')) && same([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]), [PAGE]) && /<lastmod>\d{4}-\d\d-\d\d<\/lastmod>/.test(xml) && xml.startsWith('<?xml'), 'the sitemap lists exactly the canonical address');
  ok(await T.js(`!new DOMParser().parseFromString(${JSON.stringify(xml)}, 'application/xml').querySelector('parsererror')`), 'the sitemap is well-formed');
  const rob = await (await fetch(new URL('robots.txt', url))).text();
  ok(/^User-agent: \*$/m.test(rob) && /^Allow: \/$/m.test(rob) && !/^Disallow:/m.test(rob) && rob.includes('Sitemap: ' + PAGE + 'sitemap.xml'), 'robots.txt blocks nothing and names the sitemap');
});
const v221 = good + bad - legacy - v22 - web;

// ---------------------------------------------------------------- the owner's Google verification must survive every update
await group('search registration', async () => {
  const TAG = '<meta name="google-site-verification" content="AoJ52R9Wul9mbUYKKqtOX7Ia5eyBqYIJBdr8TSRT8Iw" />', raw = await (await fetch(url)).text();
  ok(raw.split(TAG).length === 2 && raw.split('google-site-verification').length === 2, 'the Google verification tag is in the source exactly once');
  ok(await T.js("document.head.querySelectorAll('meta[name=\"google-site-verification\"]').length === 1 && document.querySelectorAll('meta[name=\"google-site-verification\"]').length === 1"), 'the browser puts the Google verification tag into the head');
  // Google reported the tag as missing when the source had no <head>: browsers add one by themselves. So read the plain source, without a browser.
  const bare = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ''), one = (t) => bare.split(t).length === 2, at = (t) => bare.indexOf(t);
  const order = ['<html lang="ko">', '<head>', '</head>', '<body>', '</body>', '</html>'];
  ok(order.every(one) && order.every((t, i) => !i || at(order[i - 1]) < at(t)), 'the source itself has one head and one body, in order');
  ok(one(TAG) && at('<head>') < at(TAG) && at(TAG) < at('</head>') && raw.includes('\n' + TAG + '\n'), 'the tag is between <head> and </head>, on its own line, not in a comment or script');
  ok(!bare.slice(at('</head>') + 7, at('<body>')).trim() && !/<(?!\/?(?:meta|link|title)\b)\/?[a-z]/i.test(bare.slice(at('<head>') + 6, at('</head>'))), 'nothing in the head can end it early');
  const gf = await fetch(new URL('googleb5b79d93d2272940.html', url), { redirect: 'manual' }), body = await gf.text();
  ok(gf.status === 200 && body.trimEnd() === 'google-site-verification: googleb5b79d93d2272940.html', 'the Google verification file is served unchanged', gf.status + ' ' + body.slice(0, 80));
});
const reg = good + bad - legacy - v22 - v221 - web;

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
console.log(`\n${bad ? 'FAILED' : 'ALL PASSED'}: ${good} checks ok, ${bad} failed | V2.1 checks: ${good + bad - v22 - v221 - reg - web}, V2.2: ${v22}, new in V2.2.1: ${v221}, search registration: ${reg}, no PWA: ${web} (${url.startsWith('http://127') ? path.basename(file) : url})`);
process.exit(bad ? 1 : 0);
