'use strict';
/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) { if (kid == null || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
  return el;
}
const LS = {
  get(k, d) { try { const v = localStorage.getItem('xs02:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('xs02:' + k, JSON.stringify(v)); } catch (e) {} }
};
const fmt = ms => { const s = Math.floor(ms / 1000), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60; const p = n => String(n).padStart(2, '0'); return (hh ? hh + ':' : '') + p(mm) + ':' + p(ss); };
const rnd = arr => arr[Math.floor(Math.random() * arr.length)];
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------- compilador (clang en WebAssembly, dentro de un worker) ---------- */
const GZ_BYTES = { clang: 10536412, lld: 6717935, memfs: 18876, sysroot: 1816305 };
const GZ_TOTAL = Object.values(GZ_BYTES).reduce((a, b) => a + b, 0);
const ASSET_MB = Math.round(GZ_TOTAL / 1048576);
const assetUrl = n => new URL('wasm/' + n + '.gz', location.href).href;
const TC = {
  worker: null, ready: false, loading: null, rid: 0, pend: new Map(), onProgress: null, got: {},
  async cached() {
    try { return !!(await (await caches.open('xs42-assets-v1')).match(assetUrl('clang'))); } catch (e) { return false; }
  },
  mk() {
    this.worker = new Worker('js/toolchain.js');
    this.worker.onmessage = e => {
      const { id, data } = e.data;
      if (id === 'progress') {
        this.got[data.file] = data.loaded;
        if (this.onProgress) this.onProgress(Object.values(this.got).reduce((a, b) => a + b, 0) / GZ_TOTAL);
        return;
      }
      const p = this.pend.get(data.rid); if (!p) return; this.pend.delete(data.rid);
      id === 'error' ? p.rej(new Error(data.message)) : p.res(data);
    };
    this.worker.onerror = e => {
      const err = new Error(tx('compFail', e.message || tx('unknown')));
      for (const p of this.pend.values()) p.rej(err);
      this.pend.clear(); this.ready = false;
    };
  },
  call(id, data, timeoutMs) {
    return new Promise((res, rej) => {
      const r = ++this.rid; let to = null;
      this.pend.set(r, { res: v => { clearTimeout(to); res(v); }, rej: v => { clearTimeout(to); rej(v); } });
      if (timeoutMs) to = setTimeout(() => { this.pend.delete(r); rej(Object.assign(new Error('timeout'), { timeout: true })); }, timeoutMs);
      this.worker.postMessage({ id, rid: r, data });
    });
  },
  ensure(onProgress) {
    if (this.ready) return Promise.resolve();
    if (onProgress) this.onProgress = onProgress;
    if (!this.loading) {
      this.got = {};
      this.loading = (async () => { if (!this.worker) this.mk(); await this.call('init', {}); this.ready = true; })()
        .catch(e => { if (this.worker) this.worker.terminate(); this.worker = null; throw e; })
        .finally(() => { this.loading = null; });
    }
    return this.loading;
  },
  async restart() {
    if (this.worker) this.worker.terminate();
    this.worker = null; this.pend.clear(); this.ready = false;
    await this.ensure();
  }
};

function parseArgs(s) {
  const out = []; let cur = '', q = null, has = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) cur += s[++i]; else cur += c; }
    else if (c === '"' || c === "'") { q = c; has = true; }
    else if (/\s/.test(c)) { if (cur || has) { out.push(cur); cur = ''; has = false; } }
    else cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}
/* como `cat -e`: marca el final de cada línea con $ */
const catE = s => (s === '' ? tx('noOut') : s.replace(/\n/g, '$\n'));
/* Resalta en cada salida lo que difiere de la otra: línea a línea, recortando prefijo y sufijo comunes.
   Dentro de lo marcado, espacios y tabuladores se muestran como · y →. */
function diffPair(a, b) {
  const vis = t => esc(t).replace(/ /g, '·').replace(/\t/g, '→');
  const A = a.split('\n'), B = b.split('\n'), n = Math.max(A.length, B.length), oa = [], ob = [];
  for (let i = 0; i < n; i++) {
    const la = A[i], lb = B[i];
    const cut = (x, y) => {
      if (x === undefined) return '';
      if (y === undefined) return x === '' ? '' : '<mark class="df">' + vis(x) + '</mark>';
      let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++;
      let q = 0; while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
      const mid = x.slice(p, x.length - q);
      const other = y.slice(p, y.length - q);
      return esc(x.slice(0, p)) + (mid ? '<mark class="df">' + vis(mid) + '</mark>' : other ? '<mark class="df">‸</mark>' : '') + esc(x.slice(x.length - q));
    };
    const same = la === lb;
    const da = i < A.length - 1, db = i < B.length - 1, dl = (x, y) => (x ? (y ? '$' : '<mark class="df">$</mark>') : '');
    oa.push(la === undefined ? null : (same ? esc(la) : cut(la, lb)) + dl(da, db));
    ob.push(lb === undefined ? null : (same ? esc(lb) : cut(lb, la)) + dl(db, da));
  }
  const fin = arr => { const t = arr.filter(x => x !== null).join('\n'); return t === '' ? tx('noOut') : t; };
  return [fin(oa), fin(ob)];
}
const clip = (s, n = 600) => (s.length > n ? s.slice(0, n) + '…' : s);

/* Compila el código del alumno con las mismas banderas que el primer test del tester
   y lo ejecuta con cada caso, comparando la salida con la que da la referencia con gcc. */
async function runTests(ex, code, onMsg) {
  const say = m => onMsg && onMsg(m);
  const t0 = performance.now();
  await TC.ensure();
  const mainFile = ex.main != null ? [{ name: 'main_' + ex.name, src: ex.main, flags: ['-w'] }] : [];
  say(tx('compiling'));
  const usr = await TC.call('build', { files: [...mainFile, { name: ex.name, src: code, flags: ['-Wall', '-Wextra', '-Werror'] }], headers: ex.headers || {}, wasm: 'usr.wasm' });
  if (!usr.out.ok) {
    const bad = usr.out.steps.find(s => !s.ok);
    return { compileOk: false, stage: bad.what, diag: bad.diag.trim(), ms: performance.now() - t0 };
  }
  const cases = []; let pass = 0, timeout = null;
  for (let i = 0; i < ex.tests.length; i++) {
    const t = ex.tests[i];
    say(tx('runCase', i + 1, ex.tests.length));
    let r;
    try { r = (await TC.call('run', { wasm: 'usr.wasm', args: parseArgs(t.args) }, 3000)).r; }
    catch (e) {
      if (!e.timeout) throw e;
      timeout = { args: t.args };
      say(tx('noEnd'));
      await TC.restart();
      break;
    }
    const same = r.out === t.out && !r.trap;
    if (same) pass++;
    cases.push({ args: t.args, same, exp: t.out, got: r.out, trap: r.trap });
  }
  return { compileOk: true, cases, pass, total: ex.tests.length, timeout, ms: performance.now() - t0 };
}

/* Interfaz de descarga con barra de progreso. Llama a done() al terminar. */
function downloadControl(done) {
  const bar = h('div', { class: 'bar', hidden: true }, h('i'));
  const msg = h('p', { class: 'note', style: 'margin:8px 0 0' });
  const btn = h('button', { class: 'btn primary wide', onclick: async () => {
    btn.disabled = true; bar.hidden = false; msg.textContent = tx('downloading');
    try {
      await TC.ensure(p => { bar.firstChild.style.width = Math.min(100, Math.round(p * 100)) + '%'; });
      if (done) done();
    } catch (e) { msg.textContent = tx('dlFail', e.message); btn.disabled = false; bar.hidden = true; }
  } }, tx('dlBtn', ASSET_MB));
  return h('div', null, btn, bar, msg);
}

const NOWASM = !(window.Worker && window.WebAssembly && "DecompressionStream" in window && window.caches !== undefined);

/* ---------- resaltado de sintaxis (C) ---------- */
const C_KW = new Set('if else while for do return break continue switch case default goto sizeof typedef struct enum union static const extern volatile register inline'.split(' '));
const C_TY = new Set('int char short long float double void unsigned signed size_t ssize_t bool FILE NULL'.split(' '));
const C_RE = /(\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(^[ \t]*#[^\n]*)|(\b0[xX][0-9a-fA-F]+\b|\b\d+\b)|([A-Za-z_]\w*)/gm;
function hl(src) {
  let out = '', last = 0, m;
  C_RE.lastIndex = 0;
  while ((m = C_RE.exec(src))) {
    if (m[0] === '') { C_RE.lastIndex++; continue; }
    out += esc(src.slice(last, m.index)); last = m.index + m[0].length;
    let cls;
    if (m[1] !== undefined) cls = 'c';
    else if (m[2] !== undefined) cls = 's';
    else if (m[3] !== undefined) cls = 'p';
    else if (m[4] !== undefined) cls = 'd';
    else { const w = m[5]; cls = C_KW.has(w) ? 'k' : (C_TY.has(w) || /^t_\w+$/.test(w)) ? 'y' : src.slice(last).match(/^\s*\(/) ? 'f' : ''; }
    out += cls ? '<span class="' + cls + '">' + esc(m[0]) + '</span>' : esc(m[0]);
  }
  return out + esc(src.slice(last));
}
const codeBlock = (text, cls = '') => h('pre', { class: 'code ' + cls, html: hl(text) });

/* ---------- efectos ---------- */
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const buzz = p => { try { if (!reduced() && navigator.vibrate) navigator.vibrate(p); } catch (e) {} };
function confetti(n = 36) {
  if (reduced()) return;
  const cols = ['var(--accent)', 'var(--coin)', 'var(--t-kw)', 'var(--t-type)', 'var(--ink)'];
  const fx = h('div', { class: 'fx' });
  for (let i = 0; i < n; i++) {
    const b = h('i'); const st = b.style;
    st.left = Math.random() * 100 + '%'; st.background = rnd(cols);
    st.setProperty('--d', (1 + Math.random() * 0.9) + 's'); st.setProperty('--x', (Math.random() * 120 - 60) + 'px'); st.setProperty('--r', (Math.random() * 720 - 360) + 'deg');
    st.animationDelay = Math.random() * 0.25 + 's'; fx.append(b);
  }
  document.body.append(fx); setTimeout(() => fx.remove(), 2600);
}
function banner(title, sub, cb) {
  const el = h('div', { class: 'banner' }, h('div', null, title, sub ? h('small', null, sub) : null));
  document.body.append(el); confetti(); buzz([40, 50, 40]);
  setTimeout(() => { el.remove(); cb(); }, reduced() ? 300 : 1100);
}


/* ---------- tema: sistema / claro / oscuro ---------- */
const THEMES = ['system', 'light', 'dark'];
const ART = {
  light: ['.....XX.....', '.XX..XX..XX.', '.XX......XX.', '....XXXX....', '...XXXXXX...', 'XX.XXXXXX.XX', 'XX.XXXXXX.XX', '...XXXXXX...', '....XXXX....', '.XX......XX.', '.XX..XX..XX.', '.....XX.....'],
  dark: ['....XXXX....', '...XXX......', '..XXX.......', '.XXXX.......', '.XXXX.......', '.XXXX.......', '.XXXX.....X.', '..XXXX...XX.', '..XXXXXXXXX.', '...XXXXXXX..', '....XXXXX...', '............'],
  system: ['....XXoo....', '..XXXXoooo..', '.XXXXXooooo.', '.XXXXXooooo.', 'XXXXXXoooooo', 'XXXXXXoooooo', 'XXXXXXoooooo', 'XXXXXXoooooo', '.XXXXXooooo.', '.XXXXXooooo.', '..XXXXoooo..', '....XXoo....']
};
function pixelIcon(art) {
  let r = '';
  art.forEach((row, y) => { for (const m of row.matchAll(/X+|o+/g)) r += `<rect x="${m.index}" y="${y}" width="${m[0].length}" height="1"${m[0][0] === 'o' ? ' opacity=".35"' : ''}/>`; });
  return `<svg viewBox="0 0 12 12" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">${r}</svg>`;
}
function applyTheme(t) {
  const r = document.documentElement;
  if (t === 'system') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', t);
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  if (metas.length === 2) { const c = t === 'light' ? ['#DCE8CC', '#DCE8CC'] : t === 'dark' ? ['#07100B', '#07100B'] : ['#DCE8CC', '#07100B']; metas[0].content = c[0]; metas[1].content = c[1]; }
}
let theme = THEMES.includes(LS.get('theme', 'system')) ? LS.get('theme', 'system') : 'system';
applyTheme(theme);
function themeButton() {
  const b = h('button', { class: 'theme', type: 'button' });
  const draw = () => { b.innerHTML = pixelIcon(ART[theme]); b.setAttribute('aria-label', tx('themeAria', tx('themeNames')[theme])); b.title = tx('themeTitle', tx('themeNames')[theme]); };
  b.addEventListener('click', () => { theme = THEMES[(THEMES.indexOf(theme) + 1) % 3]; LS.set('theme', theme); applyTheme(theme); draw(); buzz(15); });
  draw(); return b;
}
/* banderas en pixel art (12×8): R rojo, Y amarillo, B azul, W blanco */
const FLAGS = {
  es: ['RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'YYYYYYYYYYYY', 'YYYRRYYYYYYY', 'YYYRRYYYYYYY', 'YYYYYYYYYYYY', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR'],
  en: ['WBBBWRRWBBBW', 'BWBBWRRWBBWB', 'BWWWWRRWWWWB', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'BWWWWRRWWWWB', 'BWBBWRRWBBWB', 'WBBBWRRWBBBW']
};
const FLAG_COL = { R: '#C8102E', Y: '#FFC400', B: '#1F3A93', W: '#FFFFFF' };
function pixelFlag(code) {
  let r = '';
  FLAGS[code].forEach((row, y) => { for (const m of row.matchAll(/(.)\1*/g)) r += `<rect x="${m.index}" y="${y}" width="${m[0].length}" height="1" fill="${FLAG_COL[m[1]]}"/>`; });
  return `<svg viewBox="0 0 12 8" shape-rendering="crispEdges" aria-hidden="true">${r}</svg>`;
}
/* muestra la bandera del idioma al que se cambia */
function langButton() {
  const to = LANG === 'es' ? 'en' : 'es';
  return h('button', { class: 'theme lang', type: 'button', 'aria-label': tx('langLabel'), title: tx('langLabel'), html: pixelFlag(to), onclick: () => { setLang(to); buzz(15); screenHome(); } });
}

/* ---------- progreso: racha, récord, título ---------- */
const dayStr = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function streakNow() {
  const st = LS.get('streak', null); if (!st) return 0;
  const t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  return st.last === dayStr(t) || st.last === dayStr(y) ? st.n : 0;
}
function recordPass(name) {
  passed.add(name); LS.set('passed', [...passed]);
  const st = LS.get('streak', null), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  if (!st) LS.set('streak', { last: dayStr(t), n: 1 });
  else if (st.last !== dayStr(t)) LS.set('streak', { last: dayStr(t), n: st.last === dayStr(y) ? st.n + 1 : 1 });
}
const rankOf = f => tx('ranks')[f >= 1 ? 4 : f >= 0.6 ? 3 : f >= 0.3 ? 2 : f >= 0.08 ? 1 : 0];

/* ---------- estado ---------- */
let DATA = [];
let passed = new Set(LS.get('passed', []));
let exam = LS.get('exam', null);          // {level,picks:[],acc,finished,total}
let listLevel = 0, lightLevel = 'all';
let ticker = null, clockEl = null, tickN = 0;
const app = $('#app');
const byLevel = l => DATA.filter(e => e.level === l);
const nameOf = n => DATA.find(e => e.name === n);
const firstLine = sub => {
  const t = sub.split(/\n-{5,}\n/)[1] || '';
  const s = t.trim().replace(/\s+/g, ' ');
  return s.length > 110 ? s.slice(0, 107) + '…' : s;
};
function stopTicker() { if (ticker) clearInterval(ticker); ticker = null; clockEl = null; }
function startTicker(el) {
  stopTicker(); clockEl = el;
  ticker = setInterval(() => {
    if (!exam || exam.finished || document.visibilityState !== 'visible') return;
    exam.acc += 1000; if (clockEl) clockEl.textContent = fmt(exam.acc);
    if (++tickN % 5 === 0) LS.set('exam', exam);
  }, 1000);
}
function show(node) { stopTicker(); app.replaceChildren(node); }

/* ---------- portada ---------- */
function screenHome() {
  const active = exam && !exam.finished;
  const nodes = [0, 1, 2, 3].map(l => {
    const done = exam && (exam.finished || exam.level > l);
    const cur = active && exam.level === l;
    const tot = byLevel(l).length, got = byLevel(l).filter(e => passed.has(e.name)).length;
    return h('div', { class: 'node' + (done ? ' done' : '') + (cur ? ' cur' : '') },
      h('span', { class: 'n' }, tx('stage') + l),
      h('span', { class: 'ex' }, exam && exam.picks[l] ? exam.picks[l] : '—'),
      h('span', { class: 'cnt' }, got + '/' + tot));
  });
  const cnt = DATA.length;
  const done = DATA.filter(e => passed.has(e.name)).length, frac = cnt ? done / cnt : 0;
  const best = LS.get('best', null), streak = streakNow();
  const meter = h('i'); requestAnimationFrame(() => requestAnimationFrame(() => { meter.style.width = Math.round(frac * 100) + '%'; }));
  const s = h('div', { class: 'screen' },
    h('div', { class: 'scroll' },
      h('div', { class: 'hero' }, themeButton(), langButton(),
        h('div', { class: 'prompt' }, '/> 42-pocket --rank 02'),
        h('h1', null, '42-Pocket'),
        h('p', null, tx('heroP'))),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('small', null, tx('passedL')), h('b', null, done + '/' + cnt)),
        h('div', { class: 'stat' }, h('small', null, tx('streakL')), h('b', null, streak + ' ' + (streak === 1 ? tx('day') : tx('days')))),
        h('div', { class: 'stat' }, h('small', null, tx('bestL')), h('b', null, best ? fmt(best) : '—'))),
      h('div', { class: 'xp' }, h('div', { class: 'head' }, h('span', null, tx('rankL'), h('b', null, rankOf(frac))), h('span', null, Math.round(frac * 100) + '%')), h('div', { class: 'meter' }, meter)),
      h('div', { class: 'track' }, nodes),
      h('div', { class: 'row' },
        active
          ? [h('button', { class: 'btn primary', style: 'flex:1', onclick: resumeExam }, tx('resume', exam.level, fmt(exam.acc))),
             h('button', { class: 'btn ghost danger', onclick: () => { exam = null; LS.set('exam', null); screenHome(); } }, tx('giveUp'))]
          : h('button', { class: 'btn primary wide', onclick: newExam }, exam && exam.finished ? tx('retry', fmt(exam.total)) : tx('startExam'))),
      h('div', { class: 'cards' },
        card('{ }', tx('cFreeT'), tx('cFreeD'), () => screenList()),
        card('↕', tx('cOrdT'), tx('cOrdD'), () => screenOrder()),
        card('▾', tx('cGapT'), tx('cGapD'), () => screenGaps())),
      h('p', { class: 'foot' }, tx('footA'), h('a', { href: 'https://github.com/costapradillo', target: '_blank', rel: 'noopener' }, '@costapradillo'), tx('footB'),
        h('b', null, 'terminal-42s'), tx('footC'),
        h('a', { href: 'https://github.com/terminal-42s/42_examshell', target: '_blank', rel: 'noopener' }, 'terminal-42s/42_examshell'),
        tx('footD', ASSET_MB))));
  show(s);
}
function card(ic, t, d, fn) {
  return h('button', { class: 'card', onclick: fn }, h('div', { class: 'ic' }, ic), h('div', null, h('b', null, t), h('span', null, d)));
}

/* ---------- examen ---------- */
function newExam() {
  exam = { level: 0, picks: [], acc: 0, finished: false, total: 0 };
  LS.set('exam', exam); resumeExam();
}
function resumeExam() {
  if (!exam.picks[exam.level]) exam.picks[exam.level] = rnd(byLevel(exam.level)).name;
  LS.set('exam', exam);
  screenExercise(nameOf(exam.picks[exam.level]), 'exam');
}
function otherExercise() {
  const cur = exam.picks[exam.level], pool = byLevel(exam.level).filter(e => e.name !== cur);
  exam.picks[exam.level] = rnd(pool).name; LS.set('exam', exam); resumeExam();
}
function advanceExam() {
  recordPass(exam.picks[exam.level]);
  if (exam.level < 3) {
    const l = exam.level; exam.level++; LS.set('exam', exam);
    banner(tx('stageDone', l), tx('stageNext', exam.level), resumeExam);
  } else {
    exam.finished = true; exam.total = exam.acc;
    const best = LS.get('best', null); exam.record = !best || exam.total < best; if (exam.record) LS.set('best', exam.total);
    LS.set('exam', exam);
    banner(tx('examDone'), fmt(exam.total), screenFinish);
  }
}
function screenFinish() {
  show(h('div', { class: 'screen' },
    h('div', { class: 'scroll' },
      h('div', { class: 'hero' },
        h('div', { class: 'prompt' }, '/> exam finished'),
        h('h1', null, tx('rankDone')),
        h('p', null, tx('activeTime', fmt(exam.total)) + (exam.record ? tx('newRecord') : ''))),
      h('div', { class: 'track' }, exam.picks.map((n, l) => h('div', { class: 'node done' }, h('span', { class: 'n' }, tx('stage') + l), h('span', { class: 'ex' }, n)))),
      h('button', { class: 'btn primary wide', onclick: screenHome }, tx('backHome')))));
  setTimeout(confetti, 150);
}

/* ---------- lista de práctica ---------- */
function screenList() {
  const list = h('div', { class: 'list' });
  const seg = h('div', { class: 'seg' });
  const draw = () => {
    seg.replaceChildren(...[0, 1, 2, 3].map(l => h('button', { 'aria-pressed': String(listLevel === l), onclick: () => { listLevel = l; draw(); } }, `N${l} · ${byLevel(l).filter(e => passed.has(e.name)).length}/${byLevel(l).length}`)));
    list.replaceChildren(...byLevel(listLevel).map(e => h('button', { class: 'item', onclick: () => screenExercise(e, 'practice') },
      h('div', { class: 'body' }, h('b', null, e.name), h('small', null, firstLine(e.sub))),
      passed.has(e.name) ? h('span', { class: 'tick' }, '✓') : null)));
  };
  draw();
  show(h('div', { class: 'screen' }, topbar(tx('listT'), tx('listSub'), screenHome), seg, h('div', { class: 'scroll' }, list)));
}
function topbar(title, sub, back, extra) {
  return h('div', { class: 'top' },
    h('button', { class: 'back', 'aria-label': tx('back'), onclick: back }, '‹'),
    h('div', { class: 'title' }, h('b', null, title), sub ? h('small', null, sub) : null), extra);
}

/* ---------- editor ---------- */
let edFs = Math.min(22, Math.max(12, LS.get('fs', 15)));
const applyFs = () => document.documentElement.style.setProperty('--ed-fs', edFs + 'px');
applyFs();
const SYMS = ['⇥', '{', '}', '(', ')', '[', ']', ';', '*', '&', '"', "'", '\\', '#', '<', '>', '=', '+', '-', '!', '|', '%', '/', ',', '.', '->', '&&', '||', '==', '!=', '<=', '>=', '++', '--', "'\\0'", "'\\n'"];
function insertText(ta, text, back) {
  ta.focus();
  let ok = false; try { ok = document.execCommand('insertText', false, text); } catch (e) {}
  if (!ok) { ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  if (back) { const p = ta.selectionStart - back; ta.setSelectionRange(p, p); }
}
const fsBtn = (t, label, d) => h('button', { type: 'button', 'aria-label': label, onclick: () => { edFs = Math.min(22, Math.max(12, edFs + d)); LS.set('fs', edFs); applyFs(); } }, t);
/* Teclado propio para programar en C (sustituye al del móvil).
   - Atajos siempre visibles: [etiqueta, texto, retroceso del cursor].
   - Autocompletado: escribe el inicio de una palabra y pulsa ⇥ (o toca la sugerencia).
   - Teclas de carácter = cadena; teclas de función = objeto (f = función, w = ancho relativo). */
const MAIN = 'int\tmain(int ac, char **av)\n{\n\t\n}\n';
const SC = [
  [['if', 'if ()', 1], ['else', 'else'], ['while', 'while ()', 1], ['return', 'return ();', 2], ['{ }↵', '{\n\t\n}', 2], ['break', 'break;'], ['NULL', 'NULL'], ['main', MAIN, 3]],
  ['++', '--', '->', '&&', '||', '==', '!=', '<=', '>='].map(o => [o, o]),
  [['int', 'int\t'], ['char', 'char\t'], ['char*', 'char\t*'], ['void', 'void\t'], ['malloc', 'malloc()', 1], ['write', 'write(1, &c, 1);'], ['unistd', '#include <unistd.h>\n'], ['stdlib', '#include <stdlib.h>\n']]
];
/* Palabras que se autocompletan con ⇥ (las exactas cuyo texto coincide no hacen nada: ⇥ inserta un tab). */
const SNIP = [
  ['if', 'if ()', 1], ['while', 'while ()', 1], ['return', 'return ();', 2], ['break', 'break;'], ['continue', 'continue;'], ['else', 'else'],
  ['int', 'int\t'], ['char', 'char\t'], ['void', 'void\t'], ['size_t', 'size_t\t'], ['unsigned', 'unsigned\t'], ['static', 'static\t'], ['struct', 'struct\t'],
  ['sizeof', 'sizeof()', 1], ['malloc', 'malloc()', 1], ['free', 'free();', 2], ['write', 'write(1, &c, 1);'], ['main', MAIN, 3], ['NULL', 'NULL'],
  ['#include <unistd.h>', '#include <unistd.h>\n'], ['#include <stdlib.h>', '#include <stdlib.h>\n']
];
const KB_BOTTOM = nxt => [{ f: nxt, w: 1.4 }, { f: 'tab' }, nxt === 'sym' ? '_' : '-', { f: 'space', w: 2 }, ',', '.', { f: 'left' }, { f: 'right' }, { f: 'enter', w: 1.4 }];
const KB = {
  abc: [[...'qwertyuiop'], [...'asdfghjkl;'], [{ f: 'shift', w: 1.5 }, ...'zxcvbnm', { f: 'bksp', w: 1.5 }], KB_BOTTOM('sym')],
  sym: [[...'1234567890'], [...'{}()[]<>=+'], [...'*&|!%/\\"\'', { f: 'bksp', w: 1.2 }], KB_BOTTOM('sym2')],
  sym2: [[...'#?:~^@$`'], ['<<', '>>', '+=', '-=', '|=', '&=', "'\\0'", "'\\n'"], ['<=', '>=', '!=', '&&', '||', '->', { f: 'bksp', w: 1.2 }], KB_BOTTOM('abc')]
};
const NEXT_LAYER = { abc: 'sym', sym: 'sym2', sym2: 'abc' };
function makeEditor(ex, onChange) {
  const ta = h('textarea', { class: 'editor', id: 'code', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', wrap: 'off', inputmode: 'none', placeholder: `// ${ex.name}.c` });
  ta.value = LS.get('draft:' + ex.name, '');
  let noAuto = false, native = LS.get('nativekb', false), layer = 'abc', shift = 0, rt = 0, ri = 0;
  const sug = h('div', { class: 'sug' });
  const word = () => { if (ta.selectionStart !== ta.selectionEnd) return ''; const m = /[#\w]+$/.exec(ta.value.slice(0, ta.selectionStart)); return m ? m[0] : ''; };
  const cands = () => {
    const w = word(); if (!w) return [];
    const res = [], seen = new Set(), add = (k, t, b) => { if (!seen.has(k)) { seen.add(k); res.push({ k, t, b: b || 0 }); } };
    SNIP.forEach(([k, t, b]) => { if (k === w && t !== k) add(k, t, b); });
    if (w.length >= 2 || w === '#') {
      SNIP.forEach(([k, t, b]) => { if (k !== w && k.startsWith(w)) add(k, t, b); });
      if (w.length >= 2) [...new Set(ta.value.match(/[A-Za-z_]\w{2,}/g) || [])].forEach(id => { if (id !== w && id.startsWith(w) && !SNIP.some(x => x[0] === id)) add(id, id); });
    }
    return res.slice(0, 5);
  };
  const updateSug = () => {
    const c = cands();
    sug.replaceChildren(...(c.length ? c.map((x, i) => h('button', { type: 'button', class: i ? '' : 'first', onpointerdown: e => { e.preventDefault(); accept(x); }, onclick: e => { if (e.detail === 0) accept(x); } }, x.k)) : [h('span', { class: 'hintx' }, tx('sugHint'))]));
  };
  const ins = (t, back) => { noAuto = true; try { insertText(ta, t, back); } finally { noAuto = false; } updateSug(); };
  function accept(c) { const e = ta.selectionStart; ta.focus(); ta.setSelectionRange(e - word().length, e); ins(c.t, c.b); }
  const tabKey = () => { const c = cands(); if (c.length) accept(c[0]); else ins('\t'); };
  const key = (label, fn, cls) => h('button', { type: 'button', class: cls || '', 'aria-label': label === '⇥' ? tx('tabKey') : label, onpointerdown: e => e.preventDefault(), onclick: fn }, label);
  const row1 = h('div', { class: 'keys' }, SYMS.map(s => key(s, () => (s === '⇥' ? tabKey() : ins(s)))));
  const stopRep = () => { clearTimeout(rt); clearInterval(ri); };
  const scBtn = ([l, t, b]) => h('button', { type: 'button', 'aria-label': l, onpointerdown: e => { e.preventDefault(); ins(t, b || 0); }, onclick: e => { if (e.detail === 0) ins(t, b || 0); } }, l);
  const sc = h('div', { class: 'sc', oncontextmenu: e => e.preventDefault() }, SC.map(r => h('div', { class: 'r' }, r.map(scBtn))));

  const del = () => {
    ta.focus();
    const s = ta.selectionStart, e = ta.selectionEnd;
    if (s === e && s === 0) return;
    let ok = false; try { ok = document.execCommand('delete'); } catch (err) {}
    if (!ok) { ta.setRangeText('', s === e ? s - 1 : s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
    updateSug();
  };
  const move = d => {
    ta.focus();
    const s = ta.selectionStart, e = ta.selectionEnd;
    const p = s !== e ? (d < 0 ? s : e) : Math.max(0, Math.min(ta.value.length, s + d));
    ta.setSelectionRange(p, p); updateSug();
  };
  const enter = () => {
    const p = ta.selectionStart, line = ta.value.slice(0, p).split('\n').pop();
    const ind = (line.match(/^[\t ]*/) || [''])[0], open = /\{\s*$/.test(line), close = /^[ \t]*\}/.test(ta.value.slice(ta.selectionEnd));
    if (open && close) ins('\n' + ind + '\t\n' + ind, ind.length + 1);
    else ins('\n' + ind + (open ? '\t' : ''));
  };
  const kb = h('div', { class: 'kb', oncontextmenu: e => e.preventDefault() });
  const mk = d => {
    const f = typeof d === 'string' ? null : d.f, w = (f && d.w) || 1;
    let label = d, fn, aria = d, cls = '', rep = false;
    if (!f) { label = layer === 'abc' && shift ? d.toUpperCase() : d; aria = label; fn = () => { ins(label); if (shift === 1) { shift = 0; render(); } }; }
    else if (f === 'shift') { label = shift === 2 ? '⇪' : '⇧'; aria = tx('kbShift'); cls = 'fn' + (shift ? ' on' : ''); fn = () => { shift = (shift + 1) % 3; render(); }; }
    else if (f === 'bksp') { label = '⌫'; aria = tx('kbBksp'); cls = 'fn'; rep = true; fn = del; }
    else if (f === 'left') { label = '←'; aria = tx('kbLeft'); cls = 'fn'; rep = true; fn = () => move(-1); }
    else if (f === 'right') { label = '→'; aria = tx('kbRight'); cls = 'fn'; rep = true; fn = () => move(1); }
    else if (f === 'tab') { label = '⇥'; aria = tx('tabKey'); cls = 'fn'; fn = tabKey; }
    else if (f === 'space') { label = '␣'; aria = tx('kbSpace'); fn = () => ins(' '); }
    else if (f === 'enter') { label = '↵'; aria = tx('kbEnter'); cls = 'fn'; fn = enter; }
    else { label = f === 'abc' ? 'abc' : f === 'sym' ? '123' : '#+='; aria = tx(f === 'abc' ? 'kbAbc' : 'kbSym'); cls = 'fn'; fn = () => { layer = f; render(); }; }
    return h('button', {
      type: 'button', class: cls, style: `flex:${w} 1 0`, 'aria-label': aria,
      onpointerdown: e => { e.preventDefault(); stopRep(); fn(); if (rep) rt = setTimeout(() => { ri = setInterval(fn, 55); }, 380); },
      onpointerup: stopRep, onpointercancel: stopRep, onpointerleave: stopRep,
      onclick: e => { if (e.detail === 0) fn(); } /* activación con teclado físico / lector */
    }, label);
  };
  function render() { stopRep(); kb.replaceChildren(...KB[layer].map(r => h('div', { class: 'r' }, r.map(d => mk(d))))); }
  render();
  const kbBtn = h('button', { type: 'button', 'aria-label': tx('kbNative'), onclick: () => { native = !native; LS.set('nativekb', native); ta.blur(); applyKb(); if (native) ta.focus(); } }, '⌨');
  function applyKb() { ta.setAttribute('inputmode', native ? 'text' : 'none'); kb.hidden = native; row1.hidden = !native; kbBtn.setAttribute('aria-pressed', String(native)); }
  applyKb(); updateSug();
  ta.addEventListener('keydown', e => { if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); tabKey(); } });
  ta.addEventListener('pointerup', () => setTimeout(updateSug, 0));
  ta.addEventListener('keyup', updateSug);

  ta.addEventListener('input', e => {
    if (!noAuto && (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph')) {
      const p = ta.selectionStart, before = ta.value.slice(0, p - 1);
      const prev = before.slice(before.lastIndexOf('\n') + 1);
      let ind = (prev.match(/^[\t ]*/) || [''])[0];
      if (/\{\s*$/.test(prev)) ind += '\t';
      if (ind) ins(ind);
    }
    updateSug();
    LS.set('draft:' + ex.name, ta.value); if (onChange) onChange();
  });
  const pre = h('pre', { 'aria-hidden': 'true' });
  const sync = () => { pre.innerHTML = hl(ta.value) + '\n '; pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; };
  ta.addEventListener('input', sync);
  ta.addEventListener('scroll', () => { pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; });
  sync();
  return { ta, node: h('div', { class: 'panel' }, row1, h('div', { class: 'ed' }, pre, ta), h('div', { class: 'hint-line' }, h('span', null, tx('tabNote')), kbBtn, fsBtn('A−', tx('fsDown'), -1), fsBtn('A+', tx('fsUp'), 1)), sug, sc, kb) };
}

/* ---------- ejercicio ---------- */
function screenExercise(ex, mode) {
  const isExam = mode === 'exam';
  const editor = makeEditor(ex);
  const clock = h('span', { class: 'clock' }, isExam ? fmt(exam.acc) : '');
  const tabNames = ['Enunciado', 'Código', 'Casos', 'Resultado'], tabKeys = { Enunciado: 'tabEnunciado', Código: 'tabCodigo', Casos: 'tabCasos', Resultado: 'tabResultado' };
  const panels = {}, tabBtns = [];
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const setTab = i => {
    tabBtns.forEach((b, j) => b.setAttribute('aria-selected', String(i === j)));
    tabNames.forEach((n, j) => { panels[n].hidden = i !== j; });
  };
  tabNames.forEach((n, i) => { const b = h('button', { role: 'tab', onclick: () => setTab(i) }, tx(tabKeys[n])); tabBtns.push(b); tabs.append(b); });

  // enunciado
  panels.Enunciado = h('div', { class: 'panel' }, h('div', { class: 'pad' }, h('pre', { class: 'sub' }, ex.sub),
    h('div', { class: 'row', style: 'margin-top:16px' }, h('button', { class: 'btn primary', onclick: () => setTab(1) }, tx('writeSol')))));
  panels.Código = editor.node;

  // casos
  const cases = h('div', { class: 'pad' },
    h('p', { class: 'note', style: 'margin-top:0' }, ex.main !== null && ex.main !== undefined
      ? tx('casesNoteMain')
      : tx('casesNoteProg')));
  if (ex.main) cases.append(h('details', null, h('summary', null, tx('testerMain')), codeBlock(ex.main)));
  cases.append(h('div', { class: 'lbl' }, tx('casesExp', ex.tests.length)));
  ex.tests.forEach((t, i) => cases.append(h('details', null,
    h('summary', null, (t.args ? './prog ' + t.args : './prog').slice(0, 140)),
    h('pre', { class: 'code' }, t.out === '' ? tx('noOut') : t.out.replace(/\n$/, '\n⏎')))));
  panels.Casos = h('div', { class: 'panel' }, cases);

  // resultado
  const out = h('div', { class: 'pad' });
  panels.Resultado = h('div', { class: 'panel' }, out);
  let lastLocal = null, lastRun = null, aiBox = null, busy = false, needDl = false, statusEl = null;

  const passBlock = () => {
    if (!lastLocal || lastLocal.some(r => r.level === 'err')) return null;
    const tested = lastRun && lastRun.compileOk && !lastRun.timeout && lastRun.pass === lastRun.total;
    if (!tested && !NOWASM) return null;
    const idx = isExam ? exam.level : -1;
    return h('div', { class: 'pass' },
      h('div', { class: 'big' }, tested ? tx('passAll') : tx('passBasic')), h('p', null, tested ? tx('passAllP', lastRun.total) : tx('passBasicP')),
      h('button', { class: 'btn primary wide', onclick: () => {
        if (isExam) advanceExam(); else { recordPass(ex.name); banner(tx('passedBanner'), ex.name, screenList); }
      } }, isExam ? (idx < 3 ? tx('passNext', idx + 1) : tx('passFinish')) : tx('markPassed')));
  };
  const runView = () => {
    const r = lastRun; if (!r) return null;
    if (r.error) return h('div', { class: 'ai' }, h('b', null, tx('compErrT')), h('p', { class: 'note' }, r.error));
    if (!r.compileOk) return h('div', null, h('div', { class: 'lbl' }, tx('compLbl')), h('span', { class: 'badge bad' }, tx('noCompile')),
      h('p', { class: 'note' }, tx('noCompNote', r.stage)),
      h('pre', { class: 'code diag' }, clip(r.diag, 3000)));
    const allOk = r.pass === r.total && !r.timeout;
    const nodes = [h('div', { class: 'lbl' }, tx('testsLbl')), h('span', { class: 'badge ' + (allOk ? 'ok' : 'bad') }, tx('casesBadge', r.pass, r.total))];
    if (r.timeout) nodes.push(h('div', { class: 'msg' }, tx('timeoutMsg', r.timeout.args)));
    let openOne = false;
    r.cases.forEach(c => {
      const open = !c.same && !openOne; if (open) openOne = true;
      nodes.push(h('details', { open }, h('summary', { class: 'sum ' + (c.same ? 'ok' : 'bad') }, (c.args ? './prog ' + c.args : './prog').slice(0, 140)),
        c.same ? null : (() => { const [de, dg] = diffPair(clip(c.exp, 1500), clip(c.got, 1500)); return [h('div', { class: 'lbl', style: 'margin:0 10px' }, tx('expL')), h('pre', { class: 'code exp', html: de }),
          h('div', { class: 'lbl', style: 'margin:0 10px' }, tx('gotL')), h('pre', { class: 'code got', html: dg }),
          c.trap ? h('p', { class: 'note', style: 'margin:0 10px 10px' }, tx('trapNote', c.trap)) : null]; })()));
    });
    nodes.push(h('p', { class: 'note' }, tx('diffNote')));
    return h('div', null, nodes);
  };
  const renderOut = () => {
    out.replaceChildren(); statusEl = null;
    if (busy) { statusEl = h('p', { class: 'note', style: 'margin-top:0' }, tx('preparing')); out.append(statusEl); return; }
    if (needDl) out.append(h('div', { class: 'dl' }, h('p', null, tx('dlNote')), downloadControl(() => { needDl = false; probar(); })));
    if (!lastLocal && !needDl) out.append(h('p', { class: 'note', style: 'margin-top:0' }, tx('hintRun')));
    if (lastLocal) {
      const p = passBlock(); if (p) out.append(p);
      const rv = runView(); if (rv) out.append(rv);
      out.append(h('div', { class: 'lbl' }, tx('basicLbl')),
        h('ul', { class: 'chk' }, lastLocal.map(r => h('li', { class: r.level }, h('span', { class: 'm' }, r.level === 'ok' ? '✓' : r.level === 'err' ? '✗' : '!'), h('span', null, r.text)))),
        h('p', { class: 'note' }, tx('basicNote')));
    }
    if (aiBox) out.append(aiBox);
    out.append(h('div', { class: 'more' },
      h('button', { class: 'btn', onclick: showSolution }, tx('refBtn')),
      isExam ? h('button', { class: 'btn', onclick: otherExercise }, tx('otherEx')) : null,
      h('button', { class: 'btn ghost', onclick: () => (isExam ? screenHome() : screenList()) }, tx('exit'))));
  };
  const runLocal = () => { lastLocal = checkCode(editor.ta.value, ex); renderOut(); setTab(3); };
  const showSolution = () => {
    aiBox = h('div', { class: 'ai' }, h('b', null, tx('refT')),
      h('p', { class: 'note' }, tx('refCmp')), codeBlock(ex.ref));
    renderOut(); setTab(3);
  };
  async function probar() {
    if (busy) return;
    const code = editor.ta.value;
    lastLocal = checkCode(code, ex); lastRun = null; needDl = false; setTab(3);
    if (!code.trim() || NOWASM) { renderOut(); return; }
    if (!TC.ready && !(await TC.cached())) { needDl = true; renderOut(); return; }
    busy = true; renderOut();
    try { lastRun = await runTests(ex, code, m => { if (statusEl) statusEl.textContent = m; }); }
    catch (e) { lastRun = { error: tx('runErr', String(e.message || e)) }; }
    busy = false; renderOut();
    if (lastRun && lastRun.compileOk && !lastRun.timeout && lastRun.pass === lastRun.total && !lastLocal.some(r => r.level === 'err')) { confetti(28); buzz([30, 40, 30]); }
    else buzz(90);
  }
  const act = h('div', { class: 'actions' },
    h('button', { class: 'btn', onclick: runLocal }, tx('checkBtn')),
    h('button', { class: 'btn primary', onclick: probar }, tx('runBtn')));

  Object.values(panels).forEach(p => p.hidden = true);
  renderOut();
  const s = h('div', { class: 'screen' },
    topbar(ex.name, isExam ? tx('levelExam', ex.level) : tx('levelPractice', ex.level), () => (isExam ? screenHome() : screenList()), isExam ? clock : null),
    tabs, panels.Enunciado, panels.Código, panels.Casos, panels.Resultado, act);
  show(s); setTab(0);
  if (isExam) startTicker(clock);
}

/* ---------- ordenar líneas ---------- */
const refLines = ref => ref.split('\n').filter(l => l.trim() && !/^\s*#\s*include/.test(l) && !/^\s*(\/\/|\/\*|\*)/.test(l));
function levelSeg(cur, set) {
  const seg = h('div', { class: 'seg' });
  const draw = () => seg.replaceChildren(...['all', 0, 1, 2, 3].map(l => h('button', { 'aria-pressed': String(cur() === l), onclick: () => { set(l); draw(); } }, l === 'all' ? tx('all') : 'N' + l)));
  draw(); return seg;
}
function screenOrder() {
  const pickEx = () => rnd(DATA.filter(e => (lightLevel === 'all' || e.level === lightLevel) && refLines(e.ref).length >= 4 && refLines(e.ref).length <= 24));
  const host = h('div', { class: 'scroll' });
  const seg = levelSeg(() => lightLevel, l => { lightLevel = l; start(); });
  function start() {
    const ex = pickEx(); if (!ex) { host.replaceChildren(h('p', { class: 'note' }, tx('noShort'))); return; }
    const lines = refLines(ex.ref);
    let pool = shuffle(lines.map((t, i) => ({ id: i, t }))); if (pool.every((p, i) => p.id === i)) pool.reverse();
    let ans = [], solved = false, marks = null;
    const draw = () => {
      const poolEl = h('div', { class: 'pool' }, pool.map(p => h('button', { class: 'ln', onclick: () => { pool = pool.filter(x => x !== p); ans.push(p); marks = null; draw(); } }, p.t.trim())));
      const ansEl = h('div', { class: 'ans' }, ans.length ? ans.map((p, i) => h('button', { class: 'ln' + (marks ? (marks[i] ? ' ok' : ' bad') : ''), onclick: () => { if (solved) return; ans = ans.filter(x => x !== p); pool.push(p); marks = null; draw(); } },
        h('span', { class: 'i' }, i + 1), p.t.trim())) : h('span', { class: 'note', style: 'margin:6px' }, tx('tapLines')));
      host.replaceChildren(...[
        h('div', { class: 'lbl', style: 'margin-top:0' }, tx('lvlName', ex.name, ex.level)),
        h('details', null, h('summary', null, tx('viewSub')), h('pre', { class: 'sub', style: 'padding:0 12px 12px' }, ex.sub)),
        h('div', { class: 'lbl' }, tx('yourOrder')), ansEl,
        solved ? h('div', null, h('div', { class: 'msg' }, tx('ordOk')), codeBlock(lines.join('\n')),
          h('button', { class: 'btn primary wide', onclick: start }, tx('nextEx')))
        : [h('div', { class: 'lbl' }, tx('linesL')), poolEl,
          h('div', { class: 'row', style: 'margin-top:14px' },
            h('button', { class: 'btn primary', style: 'flex:1', disabled: pool.length > 0, onclick: () => {
              marks = ans.map((p, i) => p.t.trim() === lines[i].trim());
              if (marks.every(Boolean)) solved = true; draw();
            } }, tx('checkBtn')),
            h('button', { class: 'btn', onclick: start }, tx('other'))),
          marks && !solved ? h('p', { class: 'note' }, tx('ordBad')) : null]
      ].flat().filter(Boolean));
    };
    draw();
  }
  show(h('div', { class: 'screen' }, topbar(tx('ordT'), tx('ordSub'), screenHome), seg, host));
  start();
}

/* ---------- rellenar huecos ---------- */
const GROUPS = [
  { re: /^('(?:\\.|[^'\\])')$/, set: ["'\\0'", "' '", "'\\t'", "'\\n'", "'a'", "'-'"] },
  { re: /^\d+$/, set: ['0', '1', '2', '3', '10', '-1'] },
  { re: /^(==|!=|<=|>=|<|>)$/, set: ['==', '!=', '<', '>', '<=', '>='] },
  { re: /^(&&|\|\|)$/, set: ['&&', '||'] },
  { re: /^(\+\+|--)$/, set: ['++', '--'] }
];
function screenGaps() {
  const pickEx = () => rnd(DATA.filter(e => (lightLevel === 'all' || e.level === lightLevel) && refLines(e.ref).length >= 4 && refLines(e.ref).length <= 40));
  const host = h('div', { class: 'scroll' });
  const seg = levelSeg(() => lightLevel, l => { lightLevel = l; start(); });
  const CAND = /'(?:\\.|[^'\\])'|\b\d+\b|==|!=|<=|>=|&&|\|\||\+\+|--|(?<![<>-])[<>](?![<>])/g;
  function start() {
    const ex = pickEx(); if (!ex) { host.replaceChildren(h('p', { class: 'note' }, tx('noEx'))); return; }
    const lines = ex.ref.split('\n').filter(l => l.trim());
    const cands = [];
    lines.forEach((ln, li) => {
      if (/^\s*#/.test(ln) || /^\s*(\/\/|\/\*)/.test(ln)) return;
      for (const m of ln.matchAll(CAND)) {
        const before = ln.slice(0, m.index).replace(/\\./g, '');
        if ((before.match(/"/g) || []).length % 2) continue;
        cands.push({ li, idx: m.index, t: m[0] });
      }
    });
    const n = Math.min(cands.length, 5);
    const chosen = shuffle(cands).slice(0, n);
    if (n < 2) { start(); return; }
    const gaps = new Map(chosen.map(c => [c.li + ':' + c.idx, c]));
    const sels = [];
    const code = h('pre', { class: 'code gaps' });
    lines.forEach((ln, li) => {
      const mine = chosen.filter(c => c.li === li).sort((a, b) => a.idx - b.idx);
      let pos = 0; const frag = [];
      mine.forEach(c => {
        frag.push(ln.slice(pos, c.idx));
        const g = GROUPS.find(g => g.re.test(c.t));
        const opts = shuffle([c.t, ...shuffle((g ? g.set : []).filter(x => x !== c.t)).slice(0, 3)]);
        const sel = h('select', { class: 'gap', 'aria-label': tx('gapAria') }, h('option', { value: '' }, '▾'), opts.map(o => h('option', { value: o }, o)));
        sel.dataset.answer = c.t; sels.push(sel); frag.push(sel); pos = c.idx + c.t.length;
      });
      frag.push(ln.slice(pos) + '\n'); code.append(...frag.map(f => typeof f === 'string' ? document.createTextNode(f) : f));
    });
    const msg = h('div');
    const check = () => {
      let ok = 0; sels.forEach(s => { const good = s.value === s.dataset.answer; s.className = 'gap ' + (good ? 'ok' : 'bad'); if (good) ok++; });
      msg.replaceChildren(h('div', { class: 'msg' }, tx('gapsOk', ok, sels.length)));
    };
    const reveal = () => { sels.forEach(s => { s.value = s.dataset.answer; s.className = 'gap ok'; }); msg.replaceChildren(); };
    host.replaceChildren(
      h('div', { class: 'lbl', style: 'margin-top:0' }, tx('lvlName', ex.name, ex.level)),
      h('details', null, h('summary', null, tx('viewSub')), h('pre', { class: 'sub', style: 'padding:0 12px 12px' }, ex.sub)),
      code, msg,
      h('div', { class: 'row' }, h('button', { class: 'btn primary', style: 'flex:1', onclick: check }, tx('checkBtn')),
        h('button', { class: 'btn', onclick: reveal }, tx('reveal')), h('button', { class: 'btn', onclick: start }, tx('other'))));
  }
  show(h('div', { class: 'screen' }, topbar(tx('gapT'), tx('gapSub'), screenHome), seg, host));
  start();
}

/* ---------- arranque ---------- */
async function boot() {
  let data = null;
  try { const r = await fetch('data/rank02.json', { cache: 'no-cache' }); if (!r.ok) throw 0; data = await r.json(); LS.set('data', data); }
  catch (e) { data = LS.get('data', null); }
  if (!data) {
    app.replaceChildren(h('div', { class: 'center' }, h('div', null, h('p', null, tx('loadFail')), h('button', { class: 'btn primary', onclick: () => location.reload() }, tx('retryBtn')))));
    return;
  }
  DATA = data;
  if (exam && exam.finished) { /* se muestra en portada */ }
  screenHome();
}
boot();
