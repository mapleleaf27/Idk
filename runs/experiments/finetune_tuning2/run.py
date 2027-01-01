# Round 2 (confirmation): tracks 700512-700523; configs include the old default (0.01, 0.003) and round-1 best (0.04, 0.01).
"""Tune real-finetune's defaults on the simulator (stand-in for TMNF: laps repeat exactly from reset, like the game).
Every config gets the same lap budget (20 generations x (2*8+1) laps = 340 laps, the CLI default), on 12 fresh tracks
700500-700511 never used before. Metric: seconds gained over the start policy (TMNF policy_v2). Simulator only."""
import itertools, json, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, ROOT); os.chdir(ROOT)
from velocity.integration.sim_adapter import SimGame
from velocity.learning.nn_train2 import track_for
from velocity.learning.real_finetune import real_finetune
from velocity.policy_api import NNPolicy

TRACKS = list(range(700512, 700524))
CONFIGS = [dict(sigma=s, lr=l, pairs=8, generations=20) for s, l in [(0.01, 0.003), (0.04, 0.01), (0.04, 0.03), (0.08, 0.01), (0.08, 0.03), (0.16, 0.01), (0.16, 0.03)]]
OUT = os.path.join(ROOT, "runs", "experiments", "finetune_tuning2")


def job(a):
    ci, tr = a
    c = CONFIGS[ci]
    w, r, _ = track_for(tr)
    p = NNPolicy("runs/editions/tmnf/policy_v2.json", r)
    t = time.time()
    res = real_finetune(SimGame(w, dt=0.02), p.ctl, p.policy["theta"], seed=tr, log=lambda s: None, **c)
    return ci, tr, {"start": res["start"], "best": res["best"], "laps": res["laps_driven"], "wall_s": time.time() - t,
                    "curve": [h["best_time"] for h in res["history"]]}


if __name__ == "__main__":
    out = {}
    with ProcessPoolExecutor(4) as ex:
        for ci, tr, r in ex.map(job, [(ci, tr) for ci in range(len(CONFIGS)) for tr in TRACKS]):
            out.setdefault(ci, {})[tr] = r
            print(ci, tr, r["start"]["time"], "->", r["best"]["time"], flush=True)
    rows = []
    for ci, c in enumerate(CONFIGS):
        g = [v["start"]["time"] - v["best"]["time"] for v in out[ci].values() if v["start"]["finished"] and v["best"]["finished"]]
        rows.append({**c, "mean_gain_s": float(np.mean(g)), "median_gain_s": float(np.median(g)), "min_gain_s": float(np.min(g)), "n": len(g)})
    json.dump({"configs": rows, "raw": {str(k): v for k, v in out.items()}}, open(os.path.join(OUT, "results.json"), "w", encoding="utf-8"), indent=1, default=float)
    for r in sorted(rows, key=lambda r: -r["mean_gain_s"]):
        print(f"sigma {r['sigma']:<6} lr {r['lr']:<6} mean gain {r['mean_gain_s']:.3f}s median {r['median_gain_s']:.3f}s min {r['min_gain_s']:.3f}s n={r['n']}")
