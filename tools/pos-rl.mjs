// Learning loop for learned move picking (movelearn.js; on-policy, gated). Same gates as shot-rl.mjs:
//   1. collect: 40 self-play matches with the CURRENT best brain on (learn-pos.mjs)
//   2. fit:     two kill-network shapes + one death network on the whole buffer, keep the better kill AUC
//   3. test:    candidate (new networks + a weight wPos / death penalty posLam) vs the current best, half the
//               seats each: stage 1 (16 matches) > +8, stage 2 (16 fresh) > 0 and total > +14, then a gate vs
//               the shipped game (32 matches) > 0. Only then does it become the best.
// Resumable: state tools/pos-state.json, log tools/pos-log.txt, data pos-data/ (not committed), networks
// tools/pos-models/. Usage: node tools/pos-rl.mjs <stop ISO time> [chunk minutes]
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..');
const DATA = join(root, 'pos-data'), MODELS = join(here, 'pos-models'), STATE = join(here, 'pos-state.json'), LOG = join(here, 'pos-log.txt');
mkdirSync(DATA, { recursive: true }); mkdirSync(MODELS, { recursive: true });
const STOP = Date.parse(process.argv[2] || '2027-01-04T08:00:00Z'), CHUNK = Date.now() + (+(process.argv[3] || 110)) * 60e3;
const PROCS = 4, MODS = ['roulette', 'maxed', 'frenzy+longlife', '', 'roulette', 'maxed', 'fast+swarm', ''];
const SHAPES = ['32,16', '64,32', '24', '64,32,16', '48,24', '128,64'];
// Weight of the learned term (cost units) and how much a predicted death counts against a predicted kill.
const WS = [1000, 300, 3000, 100, 10000, 600], LAMS = [1, 0, 2, 0.5];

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
const patchOf = (b) => ({ wPos: b.wPos, posLam: b.posLam, posPool: 20, posModelFile: join(MODELS, b.file), posDeathFile: join(MODELS, b.selfFile) });
const bestPatch = () => (st.best ? patchOf(st.best) : null);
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
    for (let i = 0; i < PROCS; i++) { const f = join(DATA, `it${c.it}-${i}`); files.push(f); jobs.push(run([join(here, 'learn-pos.mjs'), 'collect', String(st.seed + i * 10), '10', f, ...(patch ? [JSON.stringify(patch)] : [])])); }
    st.seed += 40; save();
    const rs = await Promise.all(jobs);
    if (rs.some((r) => r.code !== 0)) { log('collect failed: ' + rs.map((r) => r.err.slice(-200)).join(' | ')); }
    c.phase = 'fit'; save();
    log(`iteration ${c.it}: collected 40 matches ${patch ? 'with the best brain on' : 'with the shipped bots'}`);
  }
  if (c.phase === 'fit') {
    const itOf = (f) => +(f.match(/it(\d+)-/) || [0, 0])[1];
    const buf = (lab) => readdirSync(DATA).filter((f) => f.endsWith(`-${lab}.json`)).sort((a, b) => itOf(b) - itOf(a)).slice(0, 16).map((f) => join(DATA, f));
    const shapes = [SHAPES[(c.it * 2) % SHAPES.length], SHAPES[(c.it * 2 + 1) % SHAPES.length]];
    let pick = null;
    for (const sh of shapes) {
      const file = `it${c.it}-kill-${sh.replace(/,/g, 'x')}.json`;
      const r = await run(['--max-old-space-size=6000', join(here, 'learn-risk.mjs'), 'fit', join(MODELS, file), sh, ...buf('kill')], { EPOCHS: '30' });
      try { const j = JSON.parse(r.out.trim().split('\n').pop()); log(`  kill network ${sh}: held-out AUC ${j.auc} on ${j.n} positions (${j.pos} kills)`); if (!pick || j.auc > pick.auc) pick = { file, auc: j.auc, shape: sh }; } catch { log('  fit failed ' + r.err.slice(-300)); }
    }
    const selfFile = `it${c.it}-death.json`;
    const rs = await run(['--max-old-space-size=6000', join(here, 'learn-risk.mjs'), 'fit', join(MODELS, selfFile), '32,16', ...buf('death')], { EPOCHS: '20' });
    try { const j = JSON.parse(rs.out.trim().split('\n').pop()); log(`  death network: held-out AUC ${j.auc} (${j.pos} deaths)`); } catch { log('  self fit failed ' + rs.err.slice(-300)); pick = null; }
    if (!pick) { st.cur = null; save(); continue; }
    const w0 = st.best ? st.best.wPos : null, l0 = st.best ? st.best.posLam : null;
    const ws = w0 ? [w0, w0 * 2, w0 * 0.5, w0] : WS, ls = l0 !== null ? [l0, l0 + 1, Math.max(0, l0 - 0.5), l0] : LAMS;
    c.cand = { file: pick.file, selfFile, auc: pick.auc, shape: pick.shape, wPos: ws[c.it % ws.length], posLam: ls[Math.floor(c.it / 2) % ls.length] };
    c.phase = 'ab1'; save();
  }
  const cand = patchOf(c.cand);
  const desc = `kill network ${c.cand.shape} (AUC ${c.cand.auc}), weight ${c.cand.wPos}, death penalty ${c.cand.posLam}`;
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
    c.phase = 'gate'; save(); log(`iteration ${c.it}: stage 2 +${r.score} (${r.txt}), final gate vs the shipped game`);
  }
  if (c.phase === 'gate') {
    const r1 = await abBatch(cand, null), r2 = await abBatch(cand, null), g = r1.score + r2.score;
    st.history.push({ it: c.it, ...c.cand, s1: c.s1, s2: c.s2, gate: g });
    if (g > 0) {
      st.best = { ...c.cand, at: c.it, gate: g };
      st.accepted.push(st.best);
      copyFileSync(join(MODELS, c.cand.file), join(MODELS, 'best.json')); copyFileSync(join(MODELS, c.cand.selfFile), join(MODELS, 'best-death.json'));
      log(`iteration ${c.it}: ACCEPTED ${desc}: vs shipped +${g} (${r1.txt}; ${r2.txt})`);
    } else log(`iteration ${c.it}: gate vs shipped ${g} (${r1.txt}; ${r2.txt}) rejected`);
    st.cur = null; save();
  }
}
log(Date.now() >= STOP ? 'deadline reached' : 'chunk done (resume to continue)');
