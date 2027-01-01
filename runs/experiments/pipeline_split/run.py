"""How should real-pipeline spend game time? (sim stand-in for TMNF; fresh tracks 700524-700531)
  A: fine-tune 20 gens (the default) then input bruteforce 60 iters/segment (the default)
  B: fine-tune only, 40 gens
  C: input bruteforce only, 120 iters/segment
Cost = simulated game time spent, in laps of the start policy (what the real game charges). Metric: final lap time."""
import json, os, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, ROOT); os.chdir(ROOT)
from velocity.integration.sim_adapter import SimGame
from velocity.integration.real_run import run_laps
from velocity.learning.nn_train2 import track_for
from velocity.learning.real_finetune import real_finetune
from velocity.optimise.game_bruteforce import game_bruteforce, controls_of
from velocity.policy_api import NNPolicy

TRACKS = list(range(700524, 700532))
PLANS = {"A_ft20_bf60": (20, 60), "B_ft40": (40, 0), "C_bf120": (0, 120)}


class Counting(SimGame):
    steps = 0
    def step(self, c):
        self.steps += 1; return super().step(c)
    def load_state(self, snap):
        return super().load_state(snap)


class Rec:
    def __init__(s, inner): s.inner, s.A = inner, []
    def reset(s): s.inner.reset(); s.A = []
    def act(s, st):
        c = s.inner.act(st)
        a = (1.0 if c.steer > 0.5 else -1.0 if c.steer < -0.5 else 0.0, -1.0 if c.brake > 0.5 else 1.0 if c.gas > 0.5 else 0.0)
        s.A.append(a); return controls_of(a)


def job(a):
    plan, tr = a
    ft, bf = PLANS[plan]
    w, r, _ = track_for(tr)
    g = Counting(w, dt=0.02)
    p = NNPolicy("runs/editions/tmnf/policy_v2.json", r)
    rec = Rec(p.ctl)
    t0 = run_laps(g, rec, laps=1, log=lambda s: None)[0]["time"]
    lap_steps = t0 / 0.02
    t = t0
    if ft:
        res = real_finetune(g, p.ctl, p.policy["theta"], generations=ft, seed=tr, log=lambda s: None)
        p.ctl.theta = res["best_theta"][None]
        t = run_laps(g, rec, laps=1, log=lambda s: None)[0]["time"]
    t_ft = t
    if bf:
        t = game_bruteforce(g, np.array(rec.A), dt=0.02, iters_per_segment=bf, seed=tr, log=lambda s: None).best_time
    return plan, tr, {"start": t0, "after_ft": t_ft, "final": t, "cost_laps": g.steps / lap_steps}


if __name__ == "__main__":
    out = {}
    with ProcessPoolExecutor(4) as ex:
        for plan, tr, r in ex.map(job, [(p, t) for p in PLANS for t in TRACKS]):
            out.setdefault(plan, {})[tr] = r; print(plan, tr, r, flush=True)
    summ = {}
    for plan, v in out.items():
        summ[plan] = {"mean_gain_s": float(np.mean([x["start"] - x["final"] for x in v.values()])),
                      "mean_cost_laps": float(np.mean([x["cost_laps"] for x in v.values()]))}
        print(plan, summ[plan])
    json.dump({"summary": summ, "raw": out}, open(os.path.join(ROOT, "runs/experiments/pipeline_split/results.json"), "w", encoding="utf-8"), indent=1, default=float)
