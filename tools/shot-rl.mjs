// Learning loop for learned shot selection (on-policy, gated). Same gates as rl.mjs (the danger network):
//   1. collect: 48 self-play matches with the CURRENT best brain switched on (the bots learn from their own play)
//   2. fit:     train two network shapes on the replay buffer (last 10 collections), keep the better held-out AUC
//   3. test:    candidate (new network + a varied weight / re-rank size) vs the current best, half the seats each:
//               stage 1 (16 matches) > +8, stage 2 (16 fresh) > 0 and total > +14, then a gate vs the ORIGINAL bots
//               (32 matches, no learning at all) > 0. Only then does it become the best.
// Resumable: state in tools/shot-state.json, log tools/shot-log.txt, data in shot-data/ (not committed),
// accepted networks in tools/rl-models/. Usage: node tools/rl.mjs <stop ISO time> [chunk minutes]
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..');
const DATA = join(root, 'shot-data'), MODELS = join(here, 'shot-models'), STATE = join(here, 'shot-state.json'), LOG = join(here, 'shot-log.txt');
mkdirSync(DATA, { recursive: true }); mkdirSync(MODELS, { recursive: true });
const STOP = Date.parse(process.argv[2] || '2027-01-04T08:00:00Z'), CHUNK = Date.now() + (+(process.argv[3] || 110)) * 60e3;
const PROCS = 4, MODS = ['roulette', 'maxed', 'frenzy+longlife', '', 'roulette', 'maxed', 'fast+swarm', ''];
const SHAPES = ['32,16', '64,32', '24', '64,32,16', '48,24', '128,64'];
// Extra-shot threshold, as a quantile of the kill score over shots the rule passed up: 0.9 = the best
// 10% of passed-up chances get fired (cut by the own-shell penalty).
const QS = [0.98, 0.99, 0.95, 0.995, 0.97, 0.9];
import { riskPredict } from '../src/bots/agent/risk.js';
function quantileAdd(killFile, selfFile, q) {
  const mk = JSON.parse(readFileSync(killFile, 'utf8')), ms = JSON.parse(readFileSync(selfFile, 'utf8')), v = [];
  for (const f of readdirSync(DATA).filter((f) => f.endsWith('-kill.json')).slice(-8)) {
    const d = JSON.parse(readFileSync(join(DATA, f), 'utf8'));
    for (const x of d.X) if (x[19] === 0) v.push(riskPredict(x, mk) - 2 * riskPredict(x, ms));
  }
  v.sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : 1;
}

const st = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { it: 0, seed: 5000, abSeed: 20000, best: null, cur: null, accepted: [], history: [] };
const save = () => writeFileSync(STATE, JSON.stringify(st, null, 1));
const log = (s) => { const l = new Date().toISOString().slice(0, 16) + ' ' + s; appendFileSync(LOG, l + '\n'); console.log(l); };
const kids = new Set();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const k of kids) k.kill('SIGKILL'); process.exit(1); });

function run(args, env = {}) {
  return new Promise((res) => {
    const p = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env } });
    kids.add(p);
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => { kids.delete(p); res({ out, err, code }); });
  });
}
const bestPatch = () => (st.best ? { wShot: 1, shotAdd: st.best.shotAdd, selfPen: 2, shotModelFile: join(MODELS, st.best.file), selfModelFile: join(MODELS, st.best.selfFile) } : null);
const asSet = (p) => (p ? { set: p } : {});

async function abBatch(a, b, nPer = 4) {
  const jobs = [];
  for (let i = 0; i < PROCS; i++) {
    const seeds = []; for (let j = 0; j < nPer; j++) seeds.push(st.abSeed++);
    jobs.push(run([join(here, 'train-run.mjs'), JSON.stringify({ a: asSet(a), b: asSet(b), seeds, mods: MODS, secs: 60, difficulty: i === 3 ? 'insane' : 'untouchable' })]));
  }
  save();
  const T = { a: { k: 0, d: 0 }, b: { k: 0, d: 0 } };
  for (const r of await Promise.all(jobs)) { try { const j = JSON.parse(r.out.trim().split('\n').pop()); for (const s of ['a', 'b']) { T[s].k += j[s].k; T[s].d += j[s].d; } } catch { log('a test batch failed: ' + r.err.slice(-300)); } }
  return { score: (T.a.k - T.a.d) - (T.b.k - T.b.d), T, txt: `${T.a.k}/${T.a.d} vs ${T.b.k}/${T.b.d}` };
}

log(`start: stop ${new Date(STOP).toISOString()}, best ${st.best ? JSON.stringify({ ...st.best }) : 'none (original bots)'}`);
while (Date.now() < STOP && Date.now() < CHUNK) {
  if (!st.cur) { st.it++; st.cur = { it: st.it, phase: 'collect' }; save(); }
  const c = st.cur;
  if (c.phase === 'collect') {
    const files = [], jobs = [], patch = bestPatch();
    for (let i = 0; i < PROCS; i++) { const f = join(DATA, `it${c.it}-${i}`); files.push(f); jobs.push(run([join(here, 'learn-shot.mjs'), 'collect', String(st.seed + i * 10), '10', f, ...(patch ? [JSON.stringify(patch)] : [])])); }
    st.seed += 40; save();
    const rs = await Promise.all(jobs);
    if (rs.some((r) => r.code !== 0)) { log('collect failed: ' + rs.map((r) => r.err.slice(-200)).join(' | ')); }
    c.phase = 'fit'; save();
    log(`iteration ${c.it}: collected 40 matches ${patch ? 'with the best brain on' : 'with the original bots'}`);
  }
  if (c.phase === 'fit') {
    const buf = (lab) => readdirSync(DATA).filter((f) => f.endsWith(`-${lab}.json`)).map((f) => join(DATA, f));
    const shapes = [SHAPES[(c.it * 2) % SHAPES.length], SHAPES[(c.it * 2 + 1) % SHAPES.length]];
    let pick = null;
    for (const sh of shapes) {
      const file = `it${c.it}-kill-${sh.replace(/,/g, 'x')}.json`;
      const r = await run(['--max-old-space-size=6000', join(here, 'learn-risk.mjs'), 'fit', join(MODELS, file), sh, ...buf('kill')], { EPOCHS: '30' });
      try { const j = JSON.parse(r.out.trim().split('\n').pop()); log(`  kill network ${sh}: held-out AUC ${j.auc} on ${j.n} shots (${j.pos} kills)`); if (!pick || j.auc > pick.auc) pick = { file, auc: j.auc, shape: sh }; } catch { log('  fit failed ' + r.err.slice(-300)); }
    }
    const selfFile = `it${c.it}-self.json`;
    const rs = await run(['--max-old-space-size=6000', join(here, 'learn-risk.mjs'), 'fit', join(MODELS, selfFile), '16', ...buf('self')], { EPOCHS: '20' });
    try { const j = JSON.parse(rs.out.trim().split('\n').pop()); log(`  own-shell network: held-out AUC ${j.auc} (${j.pos} own-shell deaths)`); } catch { log('  self fit failed ' + rs.err.slice(-300)); pick = null; }
    if (!pick) { st.cur = null; save(); continue; }
    const q0 = st.best ? st.best.q : null, qs = q0 ? [q0, Math.min(0.998, q0 + (1 - q0) / 2), Math.max(0.8, q0 - (1 - q0)), q0] : QS, q = qs[c.it % qs.length];
    c.cand = { file: pick.file, selfFile, auc: pick.auc, shape: pick.shape, q, shotAdd: +quantileAdd(join(MODELS, pick.file), join(MODELS, selfFile), q).toFixed(4) };
    c.phase = 'ab1'; save();
  }
  const cand = { wShot: 1, shotAdd: c.cand.shotAdd, selfPen: 2, shotModelFile: join(MODELS, c.cand.file), selfModelFile: join(MODELS, c.cand.selfFile) };
  const desc = `kill network ${c.cand.shape} (AUC ${c.cand.auc}), extra shots for the top ${+((1 - c.cand.q) * 100).toFixed(1)}% of passed-up chances (score ${c.cand.shotAdd})`;
  if (c.phase === 'ab1') {
    const r = await abBatch(cand, bestPatch());
    c.s1 = r.score;
    if (r.score <= 8) { log(`iteration ${c.it}: ${desc}: stage 1 ${r.score} (${r.txt}) rejected`); st.history.push({ it: c.it, ...c.cand, s1: r.score }); st.cur = null; save(); continue; }
    c.phase = 'ab2'; save(); log(`iteration ${c.it}: ${desc}: stage 1 +${r.score} (${r.txt}), checking fresh matches`);
  }
  if (c.phase === 'ab2') {
    const r = await abBatch(cand, bestPatch());
    c.s2 = r.score;
    if (r.score <= 0 || c.s1 + r.score <= 14) { log(`iteration ${c.it}: stage 2 ${r.score} (${r.txt}) rejected`); st.history.push({ it: c.it, ...c.cand, s1: c.s1, s2: r.score }); st.cur = null; save(); continue; }
    c.phase = 'gate'; save(); log(`iteration ${c.it}: stage 2 +${r.score} (${r.txt}), final gate vs the original bots`);
  }
  if (c.phase === 'gate') {
    const r1 = await abBatch(cand, null), r2 = await abBatch(cand, null), g = r1.score + r2.score;
    st.history.push({ it: c.it, ...c.cand, s1: c.s1, s2: c.s2, gate: g });
    if (g > 0) {
      st.best = { ...c.cand, at: c.it, gate: g };
      st.accepted.push(st.best);
      copyFileSync(join(MODELS, c.cand.file), join(MODELS, 'best.json')); copyFileSync(join(MODELS, c.cand.selfFile), join(MODELS, 'best-self.json'));
      log(`iteration ${c.it}: ACCEPTED ${desc}: vs original +${g} (${r1.txt}; ${r2.txt})`);
    } else log(`iteration ${c.it}: gate vs original ${g} (${r1.txt}; ${r2.txt}) rejected`);
    st.cur = null; save();
  }
}
log(Date.now() >= STOP ? 'deadline reached' : 'chunk done (resume to continue)');
