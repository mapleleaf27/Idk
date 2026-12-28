// Learn the planner's danger model from self-play.
//   node tools/learn-risk.mjs collect <firstSeed> <matches> <out.json>   record (features, died soon) samples
//   node tools/learn-risk.mjs train <out.json>...                         fit the network, write risk-model.js
// A sample: the features of the end of the plan a bot chose (risk.js), labelled 1 if that bot died between
// 20 and H+40 ticks later in the same round. Samples whose window outlives the round are dropped.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Match, MOD_NAMES } from '../web/engine.js';
import { Planner } from '../src/bots/agent/planner.js';
import { Agent } from '../src/bots/agent/index.js';
import { riskFeatures, RISK_FEATURES } from '../src/bots/agent/risk.js';

const here = dirname(fileURLToPath(import.meta.url));
const MAXED = { bulletSpeed: 340, maxBullets: 40, fireCooldown: 0.01, bulletLife: 20, tankSpeed: 170, tankTurnRate: 8 };
const SCEN = [
  { roulette: true }, { mods: Object.keys(MOD_NAMES), custom: MAXED }, { mods: ['frenzy', 'longlife'] }, { mods: [] },
  { mods: ['fast', 'swarm'] }, { roulette: true, custom: { fireCooldown: 0.05, maxBullets: 25 } },
];
const ALL = ['balanced', 'attack', 'defense', 'sniper', 'trapper', 'ambusher', 'collector', 'trickster', 'hunter', 'vulture', 'ghost', 'flexer'];

function collect(seed0, n, out, patchJson) {
  // On-policy: the bots play with the patch (e.g. the current best learned model switched on).
  const patch = patchJson ? JSON.parse(patchJson) : null;
  if (patch && patch.riskModelFile) { patch.riskModel = JSON.parse(readFileSync(patch.riskModelFile, 'utf8')); delete patch.riskModelFile; }
  if (patch) { const _nr = Match.prototype.newRound; Match.prototype.newRound = function () { _nr.call(this); for (const b of this.bots) if (b) Object.assign(b.P, patch); }; }
  let cur = null;
  const _act = Agent.prototype.act;
  Agent.prototype.act = function (w) { this.riskLog = true; cur = { id: this.id, tick: w.tick }; try { return _act.call(this, w); } finally { cur = null; } };
  const _ch = Planner.prototype.chosen;
  let rec = [];
  Planner.prototype.chosen = function (ctx, best) {
    if (cur && !this.squeezing && best.x !== undefined && best.coll < 0 && (cur.tick + cur.id) % 3 === 0)
      rec.push({ id: cur.id, t: cur.tick, f: Array.from(riskFeatures(this, best.x, best.y, this.H, ctx.nav, new Float64Array(RISK_FEATURES)), (v) => +v.toFixed(3)), H: this.H });
    return _ch.call(this, ctx, best);
  };
  const X = [], Y = [], G = [];
  for (let s = seed0; s < seed0 + n; s++) {
    const sc = SCEN[s % SCEN.length];
    const styles = Array.from({ length: 8 }, (_, i) => ALL[(i * 5 + s) % 12]);
    const m = new Match({ watch: true, tanks: 8, seed: 31000 + s * 17, difficulty: s % 3 === 2 ? 'insane' : 'untouchable', device: 'high', styles, mods: sc.mods || [], roulette: !!sc.roulette, custom: sc.custom || {} });
    m.budget = Infinity;
    let deaths = {};
    const flush = (endTick) => {
      for (const r of rec) {
        const lo = r.t + 20, hi = r.t + r.H + 40, td = deaths[r.id];
        const y = td !== undefined && td > lo && td <= hi ? 1 : 0;
        if (!y && (td !== undefined && td <= lo)) continue;
        if (!y && hi > endTick) continue;
        X.push(r.f); Y.push(y); G.push(s);
      }
      rec = []; deaths = {};
    };
    let lastTick = 0, inRound = false;
    for (let i = 0; i < 60 * 45; i++) {
      m.step([]); m.fx.length = 0;
      if (m.banner) { if (inRound) { flush(lastTick); inRound = false; } continue; }
      inRound = true; lastTick = m.world.tick;
      for (const e of m.world.events) if (e.type === 'kill' && deaths[e.victim] === undefined) deaths[e.victim] = m.world.tick;
    }
    flush(lastTick);
    process.stderr.write(`match ${s}: ${X.length} samples, ${Y.reduce((a, b) => a + b, 0)} positive\n`);
  }
  writeFileSync(out, JSON.stringify({ X, Y, G }));
}

function auc(p, y) {
  const idx = p.map((v, i) => i).sort((a, b) => p[a] - p[b]);
  let pos = 0, neg = 0, rank = 0;
  for (let r = 0; r < idx.length; r++) if (y[idx[r]]) { pos++; rank += r + 1; } else neg++;
  return (rank - (pos * (pos + 1)) / 2) / Math.max(1, pos * neg);
}

function train(files) {
  let X = [], Y = [], G = [];
  for (const f of files) { const d = JSON.parse(readFileSync(f, 'utf8')); X = X.concat(d.X); Y = Y.concat(d.Y); G = G.concat(d.G); }
  const F = RISK_FEATURES, groups = [...new Set(G)].sort((a, b) => a - b), test = new Set(groups.filter((g, i) => i % 5 === 4));
  const tr = [], te = [];
  for (let i = 0; i < X.length; i++) (test.has(G[i]) ? te : tr).push(i);
  const mu = Array(F).fill(0), sd = Array(F).fill(0);
  for (const i of tr) for (let j = 0; j < F; j++) mu[j] += X[i][j] / tr.length;
  for (const i of tr) for (let j = 0; j < F; j++) sd[j] += (X[i][j] - mu[j]) ** 2 / tr.length;
  for (let j = 0; j < F; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Hn = 12;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5);
  const w1 = Array.from({ length: Hn * F }, () => rnd() * 0.6), b1 = Array(Hn).fill(0), w2 = Array.from({ length: Hn }, () => rnd() * 0.6);
  let b2 = Math.log((Y.filter(Boolean).length + 1) / (Y.length + 1));
  const params = [w1, b1, w2], m1 = params.map((a) => a.map(() => 0)), v1 = params.map((a) => a.map(() => 0));
  let mb2 = 0, vb2 = 0, step = 0;
  const posRate = tr.reduce((a, i) => a + Y[i], 0) / tr.length, wPos = Math.min(10, (1 - posRate) / posRate) ** 0.5;
  const fwd = (x) => { const z = new Float64Array(F); for (let j = 0; j < F; j++) z[j] = (x[j] - mu[j]) / sd[j]; const h = new Float64Array(Hn); let o = b2; for (let k = 0; k < Hn; k++) { let a = b1[k]; for (let j = 0; j < F; j++) a += w1[k * F + j] * z[j]; h[k] = Math.tanh(a); o += w2[k] * h[k]; } return { z, h, p: 1 / (1 + Math.exp(-o)) }; };
  const evalSet = (S) => { const p = S.map((i) => fwd(X[i]).p), y = S.map((i) => Y[i]); let ll = 0; for (let i = 0; i < p.length; i++) ll -= y[i] ? Math.log(p[i] + 1e-9) : Math.log(1 - p[i] + 1e-9); return { auc: auc(p, y), ll: ll / p.length }; };
  const lr = 0.003, B = 256;
  for (let ep = 0; ep < 25; ep++) {
    for (let i = tr.length - 1; i > 0; i--) { const j = Math.floor((rnd() + 0.5) * (i + 1)); [tr[i], tr[j]] = [tr[j], tr[i]]; }
    for (let s0 = 0; s0 < tr.length; s0 += B) {
      const g = params.map((a) => a.map(() => 0)); let gb2 = 0, n = 0;
      for (let q = s0; q < Math.min(tr.length, s0 + B); q++) {
        const i = tr[q], { z, h, p } = fwd(X[i]), wt = Y[i] ? wPos : 1, d = (p - Y[i]) * wt; n++;
        gb2 += d;
        for (let k = 0; k < Hn; k++) { g[2][k] += d * h[k]; const dh = d * w2[k] * (1 - h[k] * h[k]); g[1][k] += dh; for (let j = 0; j < F; j++) g[0][k * F + j] += dh * z[j]; }
      }
      step++;
      const upd = (val, gr, m, v) => { m = 0.9 * m + 0.1 * gr; v = 0.999 * v + 0.001 * gr * gr; return [val - (lr * (m / (1 - 0.9 ** step))) / (Math.sqrt(v / (1 - 0.999 ** step)) + 1e-8), m, v]; };
      for (let a = 0; a < 3; a++) for (let k = 0; k < params[a].length; k++) { const gr = g[a][k] / n + (a !== 1 ? 1e-4 * params[a][k] : 0); [params[a][k], m1[a][k], v1[a][k]] = upd(params[a][k], gr, m1[a][k], v1[a][k]); }
      [b2, mb2, vb2] = upd(b2, gb2 / n, mb2, vb2);
    }
    if (ep % 5 === 4) { const a = evalSet(tr), b = evalSet(te); console.log(`epoch ${ep + 1}: train AUC ${a.auc.toFixed(3)}  held-out AUC ${b.auc.toFixed(3)}`); }
  }
  const single = (j, sign) => auc(te.map((i) => sign * X[i][j]), te.map((i) => Y[i]));
  console.log(`samples ${X.length} (${Y.filter(Boolean).length} died soon), held-out matches ${test.size}`);
  console.log(`baselines on held-out: nearest-shell distance AUC ${single(4, -1).toFixed(3)}, shells within 80px AUC ${single(1, 1).toFixed(3)}`);
  const r = (a) => a.map((v) => +v.toFixed(5));
  const model = { w1: r(w1), b1: r(b1), w2: r(w2), b2: +b2.toFixed(5), mu: r(mu), sd: r(sd), posRate: +posRate.toFixed(4) };
  writeFileSync(join(here, '../src/bots/agent/risk-model.js'), `// Written by tools/learn-risk.mjs from ${X.length} self-play samples (held-out AUC ${evalSet(te).auc.toFixed(3)}).\nexport const RISK_MODEL = ${JSON.stringify(model)};\n`);
  console.log('wrote src/bots/agent/risk-model.js');
}

// fit <model.json> <hidden e.g. 32,16> <data files...>: multi-layer network, Adam, matches held out by seed.
// Prints one JSON line { auc, ll, n } for the held-out fifth.
function fit(outFile, hidden, files) {
  let X = [], Y = [], G = [];
  for (const f of files) { const d = JSON.parse(readFileSync(f, 'utf8')); for (let i = 0; i < d.X.length; i++) { X.push(d.X[i]); Y.push(d.Y[i]); G.push(f + ':' + d.G[i]); } }
  const F = RISK_FEATURES, sizes = [F, ...hidden.split(',').map(Number), 1];
  const groups = [...new Set(G)], test = new Set(groups.filter((g, i) => i % 5 === 4)), tr = [], te = [];
  for (let i = 0; i < X.length; i++) (test.has(G[i]) ? te : tr).push(i);
  const mu = Array(F).fill(0), sd = Array(F).fill(0);
  for (const i of tr) for (let j = 0; j < F; j++) mu[j] += X[i][j] / tr.length;
  for (const i of tr) for (let j = 0; j < F; j++) sd[j] += (X[i][j] - mu[j]) ** 2 / tr.length;
  for (let j = 0; j < F; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  let seed = 11 + hidden.length; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5);
  const L = [];
  for (let l = 0; l + 1 < sizes.length; l++) { const nIn = sizes[l], n = sizes[l + 1], sc = 2 / Math.sqrt(nIn); L.push({ w: Float64Array.from({ length: n * nIn }, () => rnd() * sc), b: new Float64Array(n), nIn, n }); }
  const posRate = tr.reduce((a, i) => a + Y[i], 0) / tr.length; L[L.length - 1].b[0] = Math.log(posRate / (1 - posRate));
  const wPos = Math.min(10, (1 - posRate) / posRate) ** 0.5;
  const opt = L.map((l) => ({ mw: new Float64Array(l.w.length), vw: new Float64Array(l.w.length), mb: new Float64Array(l.n), vb: new Float64Array(l.n), gw: new Float64Array(l.w.length), gb: new Float64Array(l.n) }));
  const acts = sizes.map((n) => new Float64Array(n)), dels = sizes.map((n) => new Float64Array(n));
  const fwd = (x) => { const a0 = acts[0]; for (let j = 0; j < F; j++) a0[j] = (x[j] - mu[j]) / sd[j]; for (let l = 0; l < L.length; l++) { const { w, b, nIn, n } = L[l], xi = acts[l], y = acts[l + 1], last = l === L.length - 1; for (let h = 0; h < n; h++) { let s = b[h]; const o = h * nIn; for (let j = 0; j < nIn; j++) s += w[o + j] * xi[j]; y[h] = last ? s : Math.tanh(s); } } return 1 / (1 + Math.exp(-acts[L.length][0])); };
  const evalSet = (S) => { const p = S.map((i) => fwd(X[i])), y = S.map((i) => Y[i]); let ll = 0; for (let i = 0; i < p.length; i++) ll -= y[i] ? Math.log(p[i] + 1e-9) : Math.log(1 - p[i] + 1e-9); return { auc: auc(p, y), ll: ll / Math.max(1, p.length) }; };
  const lr = 0.002, B = 256, EP = +(process.env.EPOCHS || 20);
  let step = 0, best = null, bestAuc = -1;
  const val = te.filter((_, k) => k % 2 === 0), hold = te.filter((_, k) => k % 2 === 1);
  for (let ep = 0; ep < EP; ep++) {
    for (let i = tr.length - 1; i > 0; i--) { const j = Math.floor((rnd() + 0.5) * (i + 1)); const t = tr[i]; tr[i] = tr[j]; tr[j] = t; }
    for (let s0 = 0; s0 < tr.length; s0 += B) {
      for (const o of opt) { o.gw.fill(0); o.gb.fill(0); }
      let n = 0;
      for (let q = s0; q < Math.min(tr.length, s0 + B); q++) {
        const i = tr[q], p = fwd(X[i]); n++;
        dels[L.length][0] = (p - Y[i]) * (Y[i] ? wPos : 1);
        for (let l = L.length - 1; l >= 0; l--) {
          const { w, nIn, n: nn } = L[l], o = opt[l], xi = acts[l], d = dels[l + 1], dn = dels[l];
          for (let h = 0; h < nn; h++) { const dh = d[h]; o.gb[h] += dh; const off = h * nIn; for (let j = 0; j < nIn; j++) o.gw[off + j] += dh * xi[j]; }
          if (l > 0) for (let j = 0; j < nIn; j++) { let s = 0; for (let h = 0; h < nn; h++) s += w[h * nIn + j] * d[h]; dn[j] = s * (1 - xi[j] * xi[j]); }
        }
      }
      step++;
      const c1 = 1 - 0.9 ** step, c2 = 1 - 0.999 ** step;
      for (let l = 0; l < L.length; l++) {
        const P = L[l], o = opt[l];
        for (let k = 0; k < P.w.length; k++) { const g = o.gw[k] / n + 3e-5 * P.w[k]; o.mw[k] = 0.9 * o.mw[k] + 0.1 * g; o.vw[k] = 0.999 * o.vw[k] + 0.001 * g * g; P.w[k] -= (lr * o.mw[k] / c1) / (Math.sqrt(o.vw[k] / c2) + 1e-8); }
        for (let k = 0; k < P.n; k++) { const g = o.gb[k] / n; o.mb[k] = 0.9 * o.mb[k] + 0.1 * g; o.vb[k] = 0.999 * o.vb[k] + 0.001 * g * g; P.b[k] -= (lr * o.mb[k] / c1) / (Math.sqrt(o.vb[k] / c2) + 1e-8); }
      }
    }
    // Early stopping on half the held-out matches; the other half gives the honest score.
    const v = evalSet(val).auc;
    if (v > bestAuc) { bestAuc = v; best = L.map((l) => ({ w: Array.from(l.w, (x) => +x.toFixed(5)), b: Array.from(l.b, (x) => +x.toFixed(5)) })); }
  }
  for (let l = 0; l < L.length; l++) { L[l].w = Float64Array.from(best[l].w); L[l].b = Float64Array.from(best[l].b); }
  const h = evalSet(hold);
  writeFileSync(outFile, JSON.stringify({ layers: best, mu: mu.map((v) => +v.toFixed(5)), sd: sd.map((v) => +v.toFixed(5)), hidden, n: X.length, auc: +h.auc.toFixed(4) }));
  console.log(JSON.stringify({ auc: +h.auc.toFixed(4), ll: +h.ll.toFixed(4), n: X.length, pos: Y.filter(Boolean).length, hidden }));
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'collect') collect(+a[0], +a[1], a[2], a[3]);
else if (cmd === 'fit') fit(a[0], a[1], a.slice(2));
else if (cmd === 'train') train(a);
else console.log('usage: collect <seed> <n> <out> | train <files...>');
