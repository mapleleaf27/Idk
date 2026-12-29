// Learn shot selection from self-play.
//   node tools/learn-shot.mjs collect <firstSeed> <matches> <outPrefix> [patchJson]
// Writes <outPrefix>-kill.json and <outPrefix>-self.json ({X, Y, G}, fit them with learn-risk.mjs fit).
// A sample is a plain-bullet shot that was fired: the shot-decision features (shotlearn.js), labelled by
// what that shell did (killed an enemy / killed its owner). To learn about the shots the rule passes up,
// bots also fire some of those (exploration, EXPLORE fraction, deterministic per tick and tank).
import { readFileSync, writeFileSync } from 'node:fs';
import { Match, MOD_NAMES } from '../web/engine.js';
import { World } from '../src/sim/world.js';
import { Agent } from '../src/bots/agent/index.js';

const EXPLORE = +(process.env.EXPLORE || 0.008);
const MAXED = { bulletSpeed: 340, maxBullets: 40, fireCooldown: 0.01, bulletLife: 20, tankSpeed: 170, tankTurnRate: 8 };
const SCEN = [
  { roulette: true }, { mods: Object.keys(MOD_NAMES), custom: MAXED }, { mods: ['frenzy', 'longlife'] }, { mods: [] },
  { mods: ['fast', 'swarm'] }, { roulette: true, custom: { fireCooldown: 0.05, maxBullets: 25 } }, { mods: [] }, { mods: ['bouncy'] },
];
const ALL = ['balanced', 'attack', 'defense', 'sniper', 'trapper', 'ambusher', 'collector', 'trickster', 'hunter', 'vulture', 'ghost', 'flexer'];
let salt = 0;
const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

function collect(seed0, n, prefix, patchJson) {
  const patch = patchJson ? JSON.parse(patchJson) : null;
  if (patch) for (const k of ['shotModel', 'selfModel']) if (patch[k + 'File']) { patch[k] = JSON.parse(readFileSync(patch[k + 'File'], 'utf8')); delete patch[k + 'File']; }
  const _nr = Match.prototype.newRound;
  Match.prototype.newRound = function () { _nr.call(this); for (const b of this.bots) if (b) { if (patch) Object.assign(b.P, patch); b.shotHook = hook; } };
  let pending = {}, rec = [];
  function hook(world, me, f, fire) {
    if (!fire && hash(world.tick + this.id * 7919, salt) < EXPLORE) fire = true;
    if (fire) pending[me.id] = { t: world.tick, f: Array.from(f, (v) => +v.toFixed(3)), pid: -1 };
    return fire;
  }
  const _sp = World.prototype.spawnProjectile;
  World.prototype.spawnProjectile = function (t, kind, ...rest) {
    const p = _sp.call(this, t, kind, ...rest);
    const q = pending[t.id];
    if (q && kind === 'bullet' && q.t === this.tick) { q.pid = p.id; rec.push(q); delete pending[t.id]; }
    return p;
  };
  const XK = [], YK = [], YS = [], G = [];
  for (let s = seed0; s < seed0 + n; s++) {
    const sc = SCEN[s % SCEN.length];
    const styles = Array.from({ length: 8 }, (_, i) => ALL[(i * 5 + s) % 12]);
    const m = new Match({ watch: true, tanks: 8, seed: 52000 + s * 13, difficulty: s % 3 === 2 ? 'insane' : 'untouchable', device: 'high', styles, mods: sc.mods || [], roulette: !!sc.roulette, custom: sc.custom || {} });
    m.budget = Infinity;
    let kills = {}; salt = s;
    const flush = (endTick) => {
      for (const r of rec) {
        const k = kills[r.pid];
        if (!k && endTick - r.t < 90) continue;   // shell may still have been flying when the round ended
        XK.push(r.f); YK.push(k && !k.self ? 1 : 0); YS.push(k && k.self ? 1 : 0); G.push(s);
      }
      rec = []; kills = {}; pending = {};
    };
    let lastTick = 0, inRound = false;
    for (let i = 0; i < 60 * 45; i++) {
      m.step([]); m.fx.length = 0;
      if (m.banner) { if (inRound) { flush(lastTick); inRound = false; } continue; }
      inRound = true; lastTick = m.world.tick;
      for (const e of m.world.events) if (e.type === 'kill' && e.pid !== undefined) kills[e.pid] = { self: e.killer === e.victim };
    }
    flush(lastTick);
    process.stderr.write(`match ${s}: ${XK.length} shots, ${YK.reduce((a, b) => a + b, 0)} kills, ${YS.reduce((a, b) => a + b, 0)} self\n`);
  }
  writeFileSync(prefix + '-kill.json', JSON.stringify({ X: XK, Y: YK, G }));
  writeFileSync(prefix + '-self.json', JSON.stringify({ X: XK, Y: YS, G }));
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'collect') collect(+a[0], +a[1], a[2], a[3]);
else console.log('usage: collect <seed> <n> <outPrefix> [patchJson]');
