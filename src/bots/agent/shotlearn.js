// Learned shot selection (off unless P.wShot > 0). Features of a plain-bullet fire decision, for a
// network trained on self-play: did shells fired in this situation kill an enemy (or their owner)?
// It can only ADD shots the hand-tuned rule passes up; it never stops a shot the rule would take.
import { segmentClear } from '../../sim/geometry.js';

export const SHOT_FEATURES = 20;

export function shotFeatures(ag, world, me, opp, r, fire0, out = new Float64Array(SHOT_FEATURES)) {
  const cfg = world.cfg, dx = opp.x - me.x, dy = opp.y - me.y, d = Math.hypot(dx, dy);
  const ev = ag.shotEval || {};
  let alive = 0;
  for (const t of world.tanks) if (t.alive && t.id !== me.id) alive++;
  out[0] = r.p;
  out[1] = r.pAll !== undefined ? r.pAll : r.p;
  out[2] = Math.min(isFinite(r.tHit) ? r.tHit : 5, 5) / 5;
  out[3] = Math.min(r.bounces || 0, 6) / 6;
  out[4] = Math.min(r.clutter || 0, 3);
  out[5] = Math.min(r.risk || 0, 3);
  out[6] = Math.min(ag.ownNear(me), 6) / 6;
  out[7] = Math.min(d, 900) / 500;
  out[8] = segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2) ? 1 : 0;
  out[9] = Math.hypot(opp.vx || 0, opp.vy || 0) / Math.max(1, cfg.tankSpeed);
  out[10] = d > 0 ? -(Math.cos(opp.a) * dx + Math.sin(opp.a) * dy) / d : 0;
  out[11] = world.ammo(me) / Math.max(1, cfg.maxBullets);
  out[12] = Math.min(cfg.bulletSpeed / Math.max(1, cfg.tankSpeed), 6) / 3;
  out[13] = Math.log1p(world.projectiles.length) / 4;
  out[14] = (ag.danger || 0) / 3;
  out[15] = ev.esc !== undefined ? Math.min(ev.esc, 3) / 3 : -0.5;
  out[16] = opp.shieldT > 0 ? 1 : 0;
  out[17] = alive / 8;
  out[18] = ag.lastThr >= 0 ? Math.min(ag.lastThr, 1) : -0.5;
  out[19] = fire0 ? 1 : 0;
  return out;
}
