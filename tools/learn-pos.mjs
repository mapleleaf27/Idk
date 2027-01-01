// Learn move picking from self-play.
//   node tools/learn-pos.mjs collect <firstSeed> <matches> <outPrefix> [patchJson]
// Writes <outPrefix>-kill.json and <outPrefix>-death.json ({X, Y, G}; fit them with learn-risk.mjs fit).
// A sample: the features (movelearn.js) of where the plan a bot chose leaves it, labelled by whether that bot
// then killed someone (10 to H+90 ticks later) / died (20 to H+40 ticks later) in the same round.
import { readFileSync, writeFileSync } from 'node:fs';
import { Match, MOD_NAMES } from '../web/engine.js';
import { Planner } from '../src/bots/agent/planner.js';
import { Agent } from '../src/bots/agent/index.js';
import { posFeatures, POS_FEATURES } from '../src/bots/agent/movelearn.js';

const MAXED = { bulletSpeed: 340, maxBullets: 40, fireCooldown: 0.01, bulletLife: 20, tankSpeed: 170, tankTurnRate: 8 };
const SCEN = [
  { roulette: true }, { mods: Object.keys(MOD_NAMES), custom: MAXED }, { mods: ['frenzy', 'longlife'] }, { mods: [] },
  { mods: ['fast', 'swarm'] }, { roulette: true, custom: { fireCooldown: 0.05, maxBullets: 25 } }, { mods: [] }, { mods: ['bouncy'] },
];
const ALL = ['balanced', 'attack', 'defense', 'sniper', 'trapper', 'ambusher', 'collector', 'trickster', 'hunter', 'vulture', 'ghost', 'flexer'];

function collect(seed0, n, prefix, patchJson) {
  const patch = patchJson ? JSON.parse(patchJson) : null;
  if (patch) for (const k of ['posModel', 'posDeath']) if (patch[k + 'File']) { patch[k] = JSON.parse(readFileSync(patch[k + 'File'], 'utf8')); delete patch[k + 'File']; }
  const _nr = Match.prototype.newRound;
  Match.prototype.newRound = function () { _nr.call(this); for (const b of this.bots) if (b) { if (patch) Object.assign(b.P, patch); b.posLog = true; } };
  let cur = null, rec = [];
  const _act = Agent.prototype.act;
  Agent.prototype.act = function (w) { cur = { id: this.id, tick: w.tick }; try { return _act.call(this, w); } finally { cur = null; } };
  const _ch = Planner.prototype.chosen;
  Planner.prototype.chosen = function (ctx, best) {
    if (cur && !this.squeezing && best.x !== undefined && best.coll < 0 && ctx.targets && (cur.tick + cur.id) % 3 === 0)
      rec.push({ id: cur.id, t: cur.tick, H: this.H, f: Array.from(posFeatures(this, best, ctx, new Float64Array(POS_FEATURES)), (v) => +v.toFixed(3)) });
    return _ch.call(this, ctx, best);
  };
  const X = [], YK = [], YD = [], G = [];
  for (let s = seed0; s < seed0 + n; s++) {
    const sc = SCEN[s % SCEN.length];
    const styles = Array.from({ length: 8 }, (_, i) => ALL[(i * 5 + s) % 12]);
    const m = new Match({ watch: true, tanks: 8, seed: 61000 + s * 13, difficulty: s % 3 === 2 ? 'insane' : 'untouchable', device: 'high', styles, mods: sc.mods || [], roulette: !!sc.roulette, custom: sc.custom || {} });
    m.budget = Infinity;
    let deaths = {}, kills = {};
    const flush = (endTick) => {
      for (const r of rec) {
        const td = deaths[r.id], ks = kills[r.id] || [];
        const kLo = r.t + 10, kHi = r.t + r.H + 90, dLo = r.t + 20, dHi = r.t + r.H + 40;
        const yk = ks.some((t) => t > kLo && t <= kHi) ? 1 : 0, yd = td !== undefined && td > dLo && td <= dHi ? 1 : 0;
        if (td !== undefined && td <= dLo) continue;          // already dead before the window
        if (!yk && kHi > endTick && (td === undefined || td > kHi)) continue;   // window outlived the round
        X.push(r.f); YK.push(yk); YD.push(yd); G.push(s);
      }
      rec = []; deaths = {}; kills = {};
    };
    let lastTick = 0, inRound = false;
    for (let i = 0; i < 60 * 45; i++) {
      m.step([]); m.fx.length = 0;
      if (m.banner) { if (inRound) { flush(lastTick); inRound = false; } continue; }
      inRound = true; lastTick = m.world.tick;
      for (const e of m.world.events) if (e.type === 'kill') {
        if (deaths[e.victim] === undefined) deaths[e.victim] = m.world.tick;
        if (e.killer >= 0 && e.killer !== e.victim) (kills[e.killer] || (kills[e.killer] = [])).push(m.world.tick);
      }
    }
    flush(lastTick);
    process.stderr.write(`match ${s}: ${X.length} samples, ${YK.reduce((a, b) => a + b, 0)} kill, ${YD.reduce((a, b) => a + b, 0)} death\n`);
  }
  writeFileSync(prefix + '-kill.json', JSON.stringify({ X, Y: YK, G }));
  writeFileSync(prefix + '-death.json', JSON.stringify({ X, Y: YD, G }));
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'collect') collect(+a[0], +a[1], a[2], a[3]);
else console.log('usage: collect <seed> <n> <outPrefix> [patchJson]');
