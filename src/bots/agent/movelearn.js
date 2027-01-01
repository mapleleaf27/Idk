// Learned move picking (off unless P.wPos > 0). Features of where a candidate plan leaves the tank: the
// planner's danger features (risk.js) plus attack features (enemies in sight, facing, distance). Networks
// trained on self-play predict "I kill someone soon" (posModel) and "I die soon" (posDeath); the planner
// re-ranks its safe candidates by wPos * (posLam * death - kill). Moves that collide are never re-ranked.
import { riskFeatures, RISK_FEATURES } from './risk.js';
import { segmentClear } from '../../sim/geometry.js';

export const POS_FEATURES = RISK_FEATURES + 8;

export function posFeatures(pl, r, ctx, out = new Float64Array(POS_FEATURES)) {
  riskFeatures(pl, r.x, r.y, pl.H, ctx.nav, out);
  const me = ctx.me, cfg = pl.cfg, T = ctx.targets || [];
  let nd = 600, n = null, los = 0;
  for (let i = 0; i < T.length; i++) {
    const e = T[i], d = Math.hypot(e.x - r.x, e.y - r.y);
    if (d < nd) { nd = d; n = e; }
    if (d < 450 && segmentClear(r.x, r.y, e.x, e.y, pl.walls, 1)) los++;
  }
  const F = RISK_FEATURES;
  out[F] = nd / 300;
  out[F + 1] = Math.min(los, 4) / 2;
  if (n) {
    const b = Math.atan2(n.y - r.y, n.x - r.x);
    out[F + 2] = Math.cos(r.a - b);
    out[F + 3] = Math.cos(n.a - (b + Math.PI));
    out[F + 4] = nd < 450 && segmentClear(r.x, r.y, n.x, n.y, pl.walls, 1) ? 1 : 0;
  } else { out[F + 2] = 0; out[F + 3] = 0; out[F + 4] = 0; }
  out[F + 5] = (r.v || 0) / Math.max(30, cfg.tankSpeed || 80);
  out[F + 6] = Math.hypot(r.x - me.x, r.y - me.y) / 150;
  out[F + 7] = ctx.ammoFrac ?? 1;
  return out;
}
