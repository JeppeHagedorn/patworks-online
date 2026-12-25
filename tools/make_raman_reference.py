#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the Raman methods.

    python3 -I tools/make_raman_reference.py

Reads crates/patworks-core/tests/fixtures/raman_patworks.json (PATworks' own
numbers, tools/extract_raman_fixtures.py) and stops if this file does not meet
them at PATworks' tolerances. Then writes raman_reference.json beside it: data
that PATworks' tests do not cover, solved here. Read by
crates/patworks-core/tests/raman_patworks.rs and tools/check_raman.mjs.

Written from PATworks' help text and docs/design/COSMIC_RAY_REMOVAL.md, not
from the Rust port, and by other numerical routes:

- Cosmic rays: the weighted line by numpy lstsq on the square roots of the
  weights (the port: closed formulas); medians by numpy; the scale of the
  "ubs" rule by counting the residuals of every candidate (the port: sorted
  break points). Whether a line has an offset is the port's one deliberate
  difference from PATworks: here it is judged by the product of two separate
  regressions, y on x and x on y (the port: a correlation from sums).
- Detector noise: var() of numpy, chi-square quantiles and tails of
  scipy.stats, the gamma model by lstsq (the port: its own QR and incomplete
  gamma function).
- HampelFilter: numpy medians of explicit windows.
- BackgroundFit: scipy nnls, or lstsq for free amounts, on what the best
  baseline of each leaves of the spectrum and of the backgrounds.
- BEADS: a dense solve in the coordinates of the signal, refined in
  longdouble. No banded matrix, no conjugate gradients.
- VSN: numpy RandomState (the same mt19937) with the port's order of draws:
  all targets, all partners, then per couple and trial distinct variables,
  each drawn again while it is already in the set. The basis of each trial by
  numpy solve; the final correction by the weighted projection with pinv.

The draws are not MATLAB's (mrg32k3a with substreams), so weights of noisy
data can only be compared here, not with PATworks.
"""
import json
import os
import pathlib

# One thread: the same bytes on every machine, and faster on a busy one.
for _name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[_name] = "1"

import numpy as np  # noqa: E402
from scipy import stats  # noqa: E402
from scipy.linalg import cho_factor, cho_solve  # noqa: E402
from scipy.optimize import nnls  # noqa: E402

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures"
OUT = FIXTURES / "raman_reference.json"
K = 1.482602218505602
INF = float("inf")


def half_window_variance(m):
    """Variance of the median of m values, relative to one value."""
    return {1: 1.0, 2: 0.5}.get(m, np.pi / 2 / m)


# --------------------------------------------------------------- cosmic rays

def noise(level, o):
    return np.maximum(o["gain"] * np.maximum(level, 0) + o["variance"], o["gain"] ** 2)


def tukey(y, x, factor, o, offset):
    """y = c x + d by Tukey's weights; None without an answer. With an offset
    also what the scans share, and where the weighted scans have their centre."""
    both = (x > 0) & (y > 0)
    c = float(np.median(y[both] / x[both])) if both.any() else 1.0
    c = c if np.isfinite(c) and c > 0 else 1.0
    d = float(np.median(y - c * x)) if offset else 0.0
    ones = np.ones(len(x))
    share, centre = None, None
    for _ in range(100):
        v = noise(c * x + d, o) + c * c * factor * noise(x, o)
        e = (y - c * x - d) / np.sqrt(v)
        sigma = K * np.median(np.abs(e))
        w = np.where(np.abs(e) < 4.685 * sigma, (1 - (e / (4.685 * sigma)) ** 2) ** 2, 0) if sigma > 0 else (e == 0).astype(float)
        root = np.sqrt(w / v)
        if not (root * x).any():
            return None
        if offset:
            used = w > 0
            if any(np.ptp(t[used]) <= 1e-12 * np.abs(t[used]).max() for t in (x, y)):
                return None  # a flat scan
            high = np.abs(x).max()
            new_c, new_d = np.linalg.lstsq(np.column_stack([x / high, ones]) * root[:, None], y * root, rcond=None)[0]
            new_c /= high
            top = np.abs(y).max()
            back = np.linalg.lstsq(np.column_stack([y / top, ones]) * root[:, None], x * root, rcond=None)[0][0] / top
            share = new_c * back
            centre = np.average(x, weights=w / v), np.average(y, weights=w / v)
        else:
            new_c, new_d = np.linalg.lstsq((x * root)[:, None], y * root, rcond=None)[0][0], 0.0
        done = abs(new_c - c) <= 1e-12 * max(1, abs(c)) and abs(new_d - d) <= 1e-12 * max(1, abs(d))
        c, d = float(new_c), float(new_d)
        if done:
            break
    if not (np.isfinite(c) and np.isfinite(d)):
        return None
    return {"c": c, "d": d, "share": share, "centre": centre}


SHARES = []  # what decided on each offset, to keep the cases away from the limit


def lines_of(jobs, o):
    """The lines of (y, x, factor) jobs that stand or fall together: with an
    offset where every one shares half of its variance, else through zero.
    None where one has no positive scale."""
    found = [tukey(y, x, factor, o, True) for y, x, factor in jobs] if o["offset"] else [None]
    SHARES.extend(f["share"] for f in found if f)
    fitted = all(f and f["share"] >= 0.5 for f in found)
    if not fitted:
        found = [tukey(y, x, factor, o, False) for y, x, factor in jobs]
    good = all(f and f["c"] > 0 for f in found)
    return (found if good else None), fitted


def pair_line(A, B, o):
    """(c, d), fitted of A = c B + d, the regressions both ways joined; None without a scale."""
    found, fitted = lines_of([(A, B, 1), (B, A, 1)], o)
    if not found:
        return None, False
    ab, ba = found
    c = np.sqrt(ab["c"] / ba["c"])
    if not fitted:
        return (c, 0.0), False
    d = (ab["d"] - c * ba["d"]) / 2
    # Onto the centre of the scans, where the joined line misses it by over a tenth of the noise.
    b, a = np.mean([ab["centre"], ba["centre"][::-1]], 0)
    miss = a - (c * b + d)
    return (c, d + miss if abs(miss) > 0.1 * np.hypot(np.sqrt(noise(a, o)), c * np.sqrt(noise(b, o))) else d), True


def runs(mask):
    out, start = [], None
    for j, on in enumerate([*mask, False]):
        if on and start is None:
            start = j
        if not on and start is not None:
            out.append((start, j - 1))
            start = None
    return out


def excursions(z, o):
    found, near = [], np.zeros(len(z), dtype=bool)
    for a, b in runs(z > o["threshold"] / 2):
        if z[a:b + 1].max() > o["threshold"]:
            peak = a + int(np.argmax(z[a:b + 1]))
            lo, hi = max(0, a - o["width"]), min(len(z) - 1, b + o["width"])
            found.append((a, b, peak, float(z[peak]), lo, hi))
            near[lo:hi + 1] = True
    return found, near


def mismatch(z, usable, o):
    ratio = float(K * np.median(np.abs(z[usable] - np.median(z[usable]))))
    return ratio, bool(ratio > o["maxNoiseRatio"] or np.mean(np.abs(z[usable]) > o["threshold"]) > o["maxFlagFraction"])


def ubs_scale(A, B):
    x = nnls(A[:, None], B)[0][0] if A.any() else 0.0
    penalty = ((B - x * A) ** 2).sum()
    ratios = np.array([a / b for a, b in zip(A, B) if b != 0])
    ratios = ratios[(ratios >= 0) & (ratios <= 1)]
    candidates = [0.0, 1.0, *ratios, *np.clip(ratios - 1e-9, 0, 1), *np.clip(ratios + 1e-9, 0, 1)]
    if B.any():
        candidates.append(float(np.clip((A @ B) / (B @ B), 0, 1)))
    best = (INF, 0.0)
    for c in sorted(set(candidates), reverse=True):
        r = A - c * B
        above = int((r > 0).sum())
        value = (r @ r) + penalty * (above < 0.45 * len(A) or above > 0.55 * len(A))
        if value < best[0]:
            best = (value, c)
    return float(best[1])


DEFAULTS = {"method": "auto", "threshold": 5, "gain": 1, "variance": 0, "width": 1, "maxEventWidth": 5, "maxNoiseRatio": 3, "maxFlagFraction": 0.05, "offset": True, "saturationLevel": INF, "detectOnly": False}


def settings(options):
    o = {**DEFAULTS, **options}
    o["variance"] = o.pop("readVariance", None) or o.pop("sigNu", None) or o.pop("readNoise", 0) ** 2 or 0
    return o


def cosmic(X, groups, options, order=None):
    X = np.asarray(X, dtype=float)
    o = settings(options)
    n, p = X.shape
    order = np.arange(n) if order is None else order
    full = X >= o["saturationLevel"]
    out = {"scale": [None] * n, "offset": [None] * n, "offsetFitted": [False] * n, "noiseRatio": [None] * n, "limit": np.full((n, p), np.nan), "score": np.full((n, p), np.nan),
           "flagged": np.zeros((n, p), bool), "review": np.zeros((n, p), bool), "replacement": np.full((n, p), np.nan), "donor": np.zeros((n, p), int), "count": np.zeros((n, p), int),
           "events": [], "scanReason": [""] * n, "mismatch": [False] * n}

    def book(row, event, reason, values=None, donors=None, core=False):
        a, b, peak, score, lo, hi = event
        out["events"].append({"row": int(row), "first": a, "last": b, "peak": peak, "peakScore": score, "repairFirst": lo, "repairLast": hi, "reason": reason,
                              "donors": [] if reason else sorted({int(r) for d in donors for r in d}, key=lambda r: order[r])})
        if reason:
            out["review"][row, a:b + 1] = True
            return
        out["flagged"][row, lo:hi + 1] = True
        out["replacement"][row, lo:hi + 1] = values
        out["donor"][row, lo:hi + 1] = [d[0] for d in donors]
        out["count"][row, lo:hi + 1] = [len(d) for d in donors]

    for label in sorted(set(groups)):
        rows = sorted((r for r in range(n) if groups[r] == label), key=lambda r: order[r])
        m = len(rows)
        method = o["method"] if o["method"] != "auto" else ("pair" if m == 2 else "replicates")
        G, S = X[rows], full[rows]
        usable = ~S.any(0)
        if m == 1:
            out["scanReason"][rows[0]] = "IncompleteGroup"
        elif method == "ubs":
            for i, k in ((0, 1), (1, 0)):
                c = ubs_scale(G[i], G[k])
                bound = c * G[k] + 3.5 * np.sqrt(o["gain"] * np.minimum(G[i], c * G[k]) + o["variance"])
                out["scale"][rows[i]], out["offset"][rows[i]], out["limit"][rows[i]] = c, 0.0, bound
                for a, b in runs(G[i] > bound):
                    book(rows[i], (a, b, a + int(np.argmax((G[i] - bound)[a:b + 1])), None, a, b), "DonorSaturated" if S[k, a:b + 1].any() else "",
                         c * G[k, a:b + 1], [[rows[k]]] * (b - a + 1))
        elif usable.sum() < 3:
            for r in rows:
                out["scanReason"][r] = "TooFewChannels"
        else:
            if method == "pair":
                first, joined = pair_line(G[0, usable], G[1, usable], o)
                good = first is not None
                if good:
                    lines = [first, (1 / first[0], -first[1] / first[0])]
                    fitted = [joined] * 2
            else:
                middle = np.median(G, 0)
                each = [lines_of([(G[i, usable], middle[usable], half_window_variance(m))], o) for i in range(m)]
                good = all(found for found, _ in each)
                if good:
                    lines, fitted = [(found[0]["c"], found[0]["d"]) for found, _ in each], [f for _, f in each]
            if not good:
                for r in rows:
                    out["scanReason"][r] = "ScaleNotPositive"
                continue
            Z, found, near, wrong, peers_of = [], [], [], [], []
            common = np.array([(G[i] - d) / c for i, (c, d) in enumerate(lines)])
            for i, (c, d) in enumerate(lines):
                peers = [k for k in range(m) if k != i]
                if method == "pair":
                    # A against B on the scale of A; the scores of B are those of A with the sign turned.
                    c0, d0 = lines[0]
                    seen = c0 * G[1] + d0
                    level = np.minimum(G[0], seen)
                    sd = np.sqrt(noise(level, o) + c0 ** 2 * noise((level - d0) / c0, o))
                    z = (G[0] - seen) / sd * (1 if i == 0 else -1)
                    limit = seen + o["threshold"] * sd if i == 0 else (G[0] - d0) / c0 + o["threshold"] * sd / c0
                else:
                    middle = np.median(common[peers], 0)
                    level = np.minimum(common[i], middle)
                    own = noise(c * level + d, o) / c ** 2
                    others = np.mean([noise(lines[k][0] * level + lines[k][1], o) / lines[k][0] ** 2 for k in peers], 0)
                    sd = np.sqrt(own + half_window_variance(m - 1) * others)
                    z = (common[i] - middle) / sd
                    limit = c * (middle + o["threshold"] * sd) + d
                ratio, bad = mismatch(z, usable, o)
                events, mask = excursions(z, o)
                r = rows[i]
                out["scale"][r], out["offset"][r], out["offsetFitted"][r], out["noiseRatio"][r], out["mismatch"][r] = float(c), float(d), fitted[i], ratio, bad
                out["limit"][r], out["score"][r] = limit, z
                Z.append(z); found.append(events); near.append(mask); wrong.append(bad); peers_of.append(peers)
            barred = np.array(near) | S | np.array(wrong)[:, None]
            for i, (c, d) in enumerate(lines):
                for event in found[i]:
                    a, b, *_, lo, hi = event
                    clean = [[k for k in peers_of[i] if not barred[k, j]] for j in range(lo, hi + 1)]
                    if wrong[i]:
                        reason = "GlobalMismatch"
                    elif b - a + 1 > o["maxEventWidth"]:
                        reason = "BroadEvent"
                    elif method == "pair":
                        k = 1 - i
                        reason = "DonorFlagged" if near[k][lo:hi + 1].any() else "DonorSaturated" if S[k, lo:hi + 1].any() else ""
                    else:
                        reason = "" if all(clean) else "NoCleanDonor"
                    values = None if reason else [c * np.median([common[k, j] for k in ks]) + d for j, ks in zip(range(lo, hi + 1), clean)]
                    if not reason and method == "pair":
                        k = 1 - i
                        values = [c * G[k, j] + d for j in range(lo, hi + 1)]
                    book(rows[i], event, reason, values, None if reason else [[rows[k] for k in ks] for ks in clean])
    scans = []
    for r in range(n):
        reasons = sorted({e["reason"] for e in out["events"] if e["row"] == r and e["reason"]})
        if out["scanReason"][r]:
            pair = ("incomplete" if out["scanReason"][r] == "IncompleteGroup" else "review", out["scanReason"][r])
        elif out["mismatch"][r]:
            pair = ("review", "GlobalMismatch")
        elif reasons:
            pair = ("review", ",".join(reasons))
        else:
            pair = (("flagged" if o["detectOnly"] else "corrected") if out["flagged"][r].any() else "unchanged", "")
        scans.append({"disposition": pair[0], "reason": pair[1]})
    out["scans"] = scans
    out["corrected"] = X if o["detectOnly"] else np.where(out["flagged"], out["replacement"], X)
    return out


def close(name, actual, expected, relative=0.0, absolute=0.0):
    actual, expected = np.asarray(actual, dtype=float), np.asarray(expected, dtype=float)
    error = np.abs(actual - expected)
    if actual.shape != expected.shape or not (error <= np.maximum(absolute, relative * np.abs(expected))).all():
        raise SystemExit(f"{name}: off by {error.max():.3g}" if actual.shape == expected.shape else f"{name}: shape {actual.shape} for {expected.shape}")


def same(name, actual, expected):
    if actual != expected:
        raise SystemExit(f"{name}: {actual} for {expected}")


def where(mask):
    return [[int(j) for j in np.flatnonzero(row)] for row in mask]


def check_cosmic(fixture):
    for c in fixture["ubs"]["cases"]:
        r = cosmic(c["X"], [1, 1], {"method": "ubs", "sigNu": c["sigNu"]})
        close(c["name"], r["scale"], c["scale"], absolute=1e-8)
        close(c["name"], r["limit"], c["limit"], relative=1e-8)
        close(c["name"], r["corrected"], c["corrected"], relative=1e-8)
        same(c["name"], where(r["flagged"]), c["flagged"])
    for c in fixture["cases"]:
        order = None
        if "scanIds" in c:
            order = np.argsort(np.argsort(np.array(c["scanIds"]), kind="stable"))
        r = cosmic(c["X"], c["groups"], c["options"], order)
        e = c["expected"]
        name = c["name"]
        if "flagged" in e:
            same(name, where(r["flagged"]), e["flagged"])
        if "events" in e:
            same(name, [{"row": v["row"], "first": v["first"], "width": v["last"] - v["first"] + 1, "reason": v["reason"]} for v in r["events"]], e["events"])
        if "peaks" in e:
            same(name, [v["peak"] for v in r["events"]], e["peaks"])
        for i, columns in enumerate(e.get("reviewed", [])):
            same(name, bool(r["review"][i, columns].all()), True)
        for i, columns in enumerate(e.get("mustFlag", [])):
            same(name, bool(r["flagged"][i, columns].all()), True)
        for i, columns in enumerate(e.get("notFlagged", [])):
            same(name, bool(r["flagged"][i, columns].any()), False)
        if "eventReasons" in e:
            same(name, [v["reason"] for v in r["events"]], e["eventReasons"])
        if "firstChannels" in e:
            same(name, [v["first"] for v in r["events"]], e["firstChannels"])
        if "everyReason" in e:
            same(name, {v["reason"] for v in r["events"]}, {e["everyReason"]})
        if "scans" in e:
            same(name, r["scans"], e["scans"])
        if "lastScan" in e:
            same(name, r["scans"][-1], e["lastScan"])
        if "limit" in e:
            close(name, r["limit"][0], np.full(r["limit"].shape[1], e["limit"]), relative=1e-12)
        if "corrected" in e:
            close(name, r["corrected"], e["corrected"], absolute=1e-9)
        if "scale" in e:
            close(name, r["scale"], e["scale"], absolute=1e-12)
        if "noiseRatio" in e:
            same(name, all(e["noiseRatio"][0] < v < e["noiseRatio"][1] for v in r["noiseRatio"]), True)
        if "clean" in e:
            truth = np.array(e["clean"]["gains"])[:, None] * np.array(fixture["mean"])
            deviation = np.abs(r["corrected"] - truth) / np.sqrt(truth)
            same(name, bool(deviation[r["flagged"]].max() < e["clean"]["maxDeviation"]), True)
        for d in e.get("donors", []):
            same(name, [int(r["donor"][d["row"], d["column"]]), int(r["count"][d["row"], d["column"]])], [d["donor"], d["count"]])


def raman_scene(rng, p, gains, gain=1.0, read=0.0, height=3000.0, base=600.0):
    x = np.arange(p)
    mean = base + 0.4 * base * np.sin(x / 40) + height / (1 + ((x - 0.3 * p) / 3) ** 2) + 0.5 * height / (1 + ((x - 0.7 * p) / 5) ** 2)
    return np.array([np.round(gain * rng.poisson(g * mean / gain) + rng.normal(0, read, p)) for g in gains])


def cosmic_reference():
    rng = np.random.default_rng(20261)
    cases = []

    def add(name, X, groups, options=None, detail=(0,), order=None):
        X = np.asarray(X, dtype=float)
        options = options or {}
        SHARES.clear()
        r = cosmic(X, groups, options, None if order is None else np.argsort(np.argsort(order)))
        if any(abs(share - 0.5) < 0.02 for share in SHARES):
            raise SystemExit(f"{name}: a pair shares {min(SHARES, key=lambda v: abs(v - 0.5)):.3f} of its variance, too near a half; use another seed")
        changes = [{"row": i, "column": j, "replacement": float(r["replacement"][i, j]), "donor": int(r["donor"][i, j]), "donorCount": int(r["count"][i, j])} for i, columns in enumerate(where(r["flagged"])) for j in columns]
        # Scores near a limit would make a case depend on the last digit.
        limit = settings(options)["threshold"]
        margin = min((float(np.nanmin(np.abs(np.abs(r["score"]) / t - 1))) for t in (limit, limit / 2) if np.isfinite(r["score"]).any()), default=1.0)
        if margin < 1e-6:
            raise SystemExit(f"{name}: a score lies {margin:.1g} from a limit; use another seed")
        cases.append({"name": name, "X": X.tolist(), "groups": groups, "options": options, **({"scanIds": [int(v) for v in order]} if order is not None else {}),
                      "expected": {"scale": r["scale"], "offset": r["offset"], "offsetFitted": r["offsetFitted"], "noiseRatio": r["noiseRatio"], "scans": r["scans"], "events": r["events"],
                                   "review": where(r["review"]), "changes": changes,
                                   "detail": [{"row": i, **{key: None if np.isnan(r[key][i]).all() else r[key][i].tolist() for key in ("limit", "score")}} for i in detail]}})
        return r

    two = raman_scene(rng, 120, [1.0, 1.13])
    two[0, 60] += 2500
    two[1, 20:22] += [900, 4000]
    two[1, 119] += 1500
    add("pair", two, [1, 1], detail=(0, 1))
    add("pair_no_offset", two, [1, 1], {"offset": False, "width": 0})
    add("pair_wide_repair", two, [1, 1], {"width": 2, "threshold": 6})
    add("pair_ubs", two, [1, 1], {"method": "ubs", "readNoise": 5}, detail=(0, 1))
    add("pair_turned", two[:, ::-1], [1, 1])
    add("pair_other_order", two, [1, 1], order=[2, 1])
    three = raman_scene(rng, 120, [1.0, 0.8, 1.2], gain=2.5, read=6)
    three[0, 50] += 6000
    three[2, 50:52] += [5000, 4000]
    three[1, 90] += 3000
    add("three_gain_read_noise", three, ["a", "a", "a"], {"gain": 2.5, "readNoise": 6}, detail=(0, 1, 2))
    blocked = three.copy()
    blocked[1, 50] += 5500
    add("three_hit_in_all", blocked, ["a", "a", "a"], {"gain": 2.5, "readNoise": 6})
    six = raman_scene(rng, 100, [1, 1.1, 0.9, 1.05, 0.95, 1.2])
    six[4, 10] += 1800
    six[5, 0] += 2600
    six[2, 70:73] += [700, 5000, 800]
    add("six", six, [3] * 6, detail=(2,))
    add("four_and_two", np.vstack([six[:4], two[:, :100]]), ["b", "b", "a", "b", "b", "a"])
    dark = raman_scene(rng, 120, [1.0, 1.0], base=60.0, height=400.0) - 90
    dark += np.round(rng.normal(0, 9, dark.shape))
    dark[1, 33] += 700
    add("negative_counts", dark, [1, 1], {"readVariance": 81.0}, detail=(1,))
    clipped = raman_scene(rng, 120, [1.0, 0.9, 1.1])
    clipped[1, 80] += 2500
    clipped = np.minimum(clipped, 3300)
    clipped[0, 36] += 4000
    add("three_saturated", clipped, [1, 1, 1], {"saturationLevel": 3300})
    big = two * 75 + 400
    add("large_counts", big, [1, 1], {"gain": 75}, detail=(0,))
    flat = np.array([[100.0, 101, 99, 100, 100, 101, 99, 100, 180, 100], [50, 50, 50, 50, 50, 50, 50, 50, 50, 50]])
    add("flat_scan", flat, [1, 1], {"readNoise": 3})
    level = np.repeat([[1000.0], [1100.0], [900.0]], 30, 1)
    level[1, 12:14] += [800, 300]
    add("three_level_scans", level, [1, 1, 1], detail=(1,))
    add("not_positive", np.vstack([two[0, :40], -two[1, :40]]), [1, 1])
    # Little structure: here the offset cannot be told from the scale. PATworks
    # fits it at low counts and drops it at high ones.
    x = np.arange(300)

    def weak(base, wave, band, gains, offset=0.0):
        mean = base * (1 + wave * np.sin(x / 20) + band * np.exp(-(((x - 90) / 3) ** 2)))
        return np.array([np.round(g * mean + (offset if i == 0 else 0) + rng.normal(0, np.sqrt(g * mean + 25))) for i, g in enumerate(gains)])

    level = weak(1e5, 0.0, 0.0, [0.9, 1.1])
    level[0, 200] += 9000
    add("pair_level_with_spike", level, [1, 1], {"readNoise": 5}, detail=(0,))
    add("pair_weak_band", weak(1e5, 0.002, 0.012, [0.9, 1.1]), [1, 1], {"readNoise": 5}, detail=(0, 1))
    add("pair_weak_low_counts", weak(3e3, 0.005, 0.03, [0.9, 1.1]), [1, 1], {"readNoise": 5})
    level = weak(1e5, 0.0, 0.0, [0.8, 1.0, 1.2])
    level[2, 200] += 9000
    add("three_level_with_spike", level, [1, 1, 1], {"readNoise": 5}, detail=(2,))
    # Enough structure for the offset, and one so high that PATworks' line
    # would pass above the scans.
    high = weak(1e6, 0.01, 0.005, [1.2, 0.5], offset=3e5)
    high[1, 200] += 30000
    add("pair_high_offset", high, [1, 1], {"readNoise": 5}, detail=(0, 1))
    add("too_few_channels", np.array([[5.0, 9, 9, 9], [6, 9, 4, 5]]), [1, 1], {"saturationLevel": 9})
    return cases


# ------------------------------------------------------------ detector noise

def darks(D, threshold=5.0, level=INF):
    D = np.asarray(D, dtype=float)
    k, p = D.shape
    nu = k - 1
    full = (D >= level).any(0)
    s2 = D.var(0, ddof=1)
    constant = nu / stats.chi2.median(nu)
    sd = np.sqrt(constant * np.median(s2[~full]) * (1 + half_window_variance(k - 1)))
    hits = np.array([D[i] - np.median(np.delete(D, i, 0), 0) > threshold * sd for i in range(k)]) if sd > 0 else np.zeros((k, p), bool)
    used = ~full & ~hits.any(0)
    v = s2[used]
    n = len(v)
    mean = v.mean()
    return {"readVariance": mean, "readVarianceSE": v.std(ddof=1) / np.sqrt(n) if n > 1 else mean * np.sqrt(2 / nu / n), "nominalSE": mean * np.sqrt(2 / nu / n),
            "medianReadVariance": constant * np.median(v), "consistencyConstant": constant, "dispersion": v.var(ddof=1) / (2 * mean ** 2 / nu) if n > 1 and mean > 0 else None,
            "degreesOfFreedom": nu * n, "used": n, "excluded": [int(j) for j in np.flatnonzero(~used)], "channelVariance": s2.tolist(),
            "meanDark": [float(D[~hits[:, j], j].mean()) if not hits[:, j].all() else float(np.median(D[:, j])) for j in range(p)],
            "flagged": [{"row": int(i), "column": int(j)} for i, j in zip(*np.nonzero(hits))]}


def gamma_line(L, v, nu, usable, degree, fixed, threshold):
    """E[v] = R + G L (+ Q L^2), var(v) = 2 mu^2 / nu."""
    tail = stats.norm.sf(threshold)
    s = np.abs(L[usable]).max()
    powers = np.arange(0 if fixed is None else 1, degree + 1)
    D = (L / s)[:, None] ** powers
    base = 0.0 if fixed is None else fixed
    robust = v * nu / stats.chi2.median(nu)
    order = np.flatnonzero(usable)[np.argsort(L[usable], kind="stable")]
    n = len(order)
    bins = min(20, max(2, n // 10))
    parts = [order[b * n // bins:(b + 1) * n // bins] for b in range(bins)]
    B = np.array([np.median(L[q]) / s for q in parts])[:, None] ** np.arange(0 if fixed is None else 1, 2)
    start = np.linalg.lstsq(B, np.array([np.median(robust[q]) for q in parts]) - base, rcond=None)[0]
    beta = np.concatenate([start, np.zeros(len(powers) - len(start))])
    tiny = max(1e-9 * np.median(robust[usable]), np.finfo(float).tiny)
    keep = None
    for rounds in range(1, 201):
        mu = np.maximum(D @ beta + base, tiny)
        new = usable & (stats.chi2.sf(nu * v / mu, nu) >= tail)
        root = np.sqrt(nu / 2) / mu
        fresh = np.linalg.lstsq(D[new] * root[new, None], (v[new] - base) * root[new], rcond=None)[0]
        done = keep is not None and (keep == new).all() and np.abs(fresh - beta).max() <= 1e-12 * max(1, np.abs(beta).max())
        keep, beta = new, fresh
        if done:
            break
    mu = np.maximum(D @ beta + base, tiny)
    root = np.sqrt(nu / 2) / mu
    A = D[keep] * root[keep, None]
    df = int(keep.sum()) - len(powers)
    dispersion = (((v[keep] - base) * root[keep] - A @ beta) ** 2).sum() / df
    covariance = dispersion * np.linalg.pinv(A) @ np.linalg.pinv(A).T
    return beta / s ** powers.astype(float), np.sqrt(np.diag(covariance)) / s ** powers.astype(float), keep, mu, dispersion, df, done


def transfer(X, groups, dark=None, fixed=None, threshold=5.0, level=INF):
    X = np.asarray(X, dtype=float)
    Y = X - (0 if dark is None else np.asarray(dark, dtype=float))
    labels = sorted(set(groups))
    rows = [[r for r, g in enumerate(groups) if g == label] for label in labels]
    p = X.shape[1]
    L = np.concatenate([Y[r].mean(0) for r in rows])
    v = np.concatenate([Y[r].var(0, ddof=1) for r in rows])
    nu = np.concatenate([np.full(p, len(r) - 1.0) for r in rows])
    usable = np.concatenate([~(X[r] >= level).any(0) for r in rows])
    beta, se, keep, mu, dispersion, df, done = gamma_line(L, v, nu, usable, 1, fixed, threshold)
    qb, qs, *_, qdone = gamma_line(L, v, nu, usable, 2, fixed, threshold)
    scales, statistic, scale_df = [None] * len(X), 0.0, 0
    for g, r in enumerate(rows):
        k = keep[g * p:(g + 1) * p]
        m = mu[g * p:(g + 1) * p][k]
        middle = Y[r][:, k].mean(0)
        weight = (middle ** 2 / m).sum()
        for i in r:
            scales[i] = float((middle / m) @ (Y[i, k] - middle) / weight)
            statistic += weight * scales[i] ** 2
        scale_df += len(r) - 1
    if not (done and qdone):
        raise SystemExit("photon transfer: no convergence")
    return {"gain": beta[-1], "gainSE": se[-1], "readVariance": beta[0] if fixed is None else fixed, "readVarianceSE": se[0] if fixed is None else 0, "dispersion": dispersion, "degreesOfFreedom": df,
            "used": int(keep.sum()), "excluded": [int(j) for j in np.flatnonzero(~keep)], "curvatureZ": qb[-1] / qs[-1], "scaleStatistic": statistic, "scaleDegreesOfFreedom": scale_df,
            "scalePValue": stats.chi2.sf(statistic, scale_df), "scales": scales, "fitted": mu}


def check_detector(f):
    for name in ("darks", "twoDarks"):
        r = darks(f[name]["X"])
        for key in ("readVariance", "readVarianceSE", "nominalSE", "medianReadVariance", "consistencyConstant", "meanDark", "channelVariance"):
            close(f"{name} {key}", r[key], f[name][key], relative=1e-10)
        for key in ("excluded", "flagged", "used", "degreesOfFreedom"):
            same(f"{name} {key}", r[key], f[name][key])
    for name in ("transfer", "transferFixed", "flicker"):
        e = f[name]
        r = transfer(f[e["X"]], f["groups"], f["trueDark"], e.get("fixedReadVariance"))
        for key, tolerance in (("gain", 1e-8), ("readVariance", 1e-8), ("fitted", 1e-8), ("gainSE", 1e-6), ("readVarianceSE", 1e-6), ("dispersion", 1e-6), ("curvatureZ", 1e-6), ("scaleStatistic", 1e-6)):
            close(f"{name} {key}", r[key], e[key], relative=tolerance)
        for key in ("excluded", "used", "scaleDegreesOfFreedom"):
            same(f"{name} {key}", r[key], e[key])


def detector_reference():
    rng = np.random.default_rng(20262)
    out = {"darks": [], "transfer": []}
    for name, k, extra in (("two", 2, {}), ("three", 3, {"threshold": 4.5}), ("seven", 7, {"saturationLevel": 620.0})):
        D = np.round(500 + 20 * np.sin(np.arange(90) / 9) + rng.normal(0, 7, (k, 90)))
        D[0, 12] += 90
        D[k - 1, 40:42] += [130, 60]
        out["darks"].append({"name": name, "X": D.tolist(), "options": extra, "expected": darks(D, extra.get("threshold", 5.0), extra.get("saturationLevel", INF))})
    x = np.arange(70)
    electrons = 60 + 5000 / (1 + ((x - 30) / 6) ** 2)
    groups = ["high"] * 3 + ["low"] * 5 + ["middle"] * 2
    power = {"high": 1.0, "low": 0.02, "middle": 0.3}
    dark = np.round(300 + 10 * np.cos(x / 7))
    X = np.array([np.round(dark + 1.8 * rng.poisson(power[g] * electrons) + rng.normal(0, 5, 70)) for g in groups])
    X[1, 55] += 1500
    for name, options in (("unequal_groups", {}), ("fixed_read_variance", {"readVariance": 25.0}), ("saturated", {"saturationLevel": 6500.0}), ("threshold_3", {"threshold": 3})):
        r = transfer(X, groups, dark, options.get("readVariance"), options.get("threshold", 5.0), options.get("saturationLevel", INF))
        out["transfer"].append({"name": name, "X": X.tolist(), "groups": groups, "dark": dark.tolist(), "options": options, "expected": {**r, "fitted": r["fitted"].tolist()}})
    return out


# ---------------------------------------------------------- the Hampel filter

def hampel(row, window, threshold, least):
    out = []
    for j, value in enumerate(row):
        near = row[max(0, j - window // 2):j + window // 2 + 1]
        middle = np.median(near)
        sigma = K * np.median(np.abs(near - middle))
        if abs(value - middle) > max(least, threshold * sigma):
            out.append({"column": j, "original": float(value), "localMedian": float(middle), "robustSigma": float(sigma)})
    return out


def hampel_reference(fixture):
    X = np.array(fixture["X"], dtype=float)
    cut = hampel(X[fixture["row"]], 7, 3, 0)
    apex = next(v for v in cut if v["column"] == fixture["column"])
    same("hampel", apex["original"] - apex["localMedian"] > fixture["cutByMoreThan"] and len(cut) > fixture["replacedMoreThan"], True)
    out = [{"name": "band", "row": i, "options": {}, "replaced": hampel(X[i], 7, 3, 0)} for i in range(2)]
    out.append({"name": "wide", "row": 1, "options": {"window": 15, "threshold": 4, "minDeviation": 60}, "replaced": hampel(X[1], 15, 4, 60)})
    return out


# ------------------------------------------------------------- BackgroundFit

def background_fit(X, options):
    o = {"baseline": "polynomial", "order": 2, "lambda": 1e6, "asymmetry": 0.01, "nonNegativeScale": True, "removeBaseline": True, "maxIterations": 50, **options}
    X, R = np.atleast_2d(np.asarray(X, dtype=float)), np.atleast_2d(np.asarray(o["background"], dtype=float)).T
    p = X.shape[1]
    P = np.linspace(-1, 1, p)[:, None] ** np.arange(o["order"] + 1)
    second = np.diff(np.eye(p), 2, axis=0)
    rough = o["lambda"] * second.T @ second
    out = {"corrected": [], "scale": [], "baseline": [], "iterations": []}
    for y in X:
        w = np.ones(p)
        for rounds in range(1, o["maxIterations"] + 1):
            root = np.sqrt(w)
            weigh = lambda v: (v.T * root).T
            # The best baseline of any curve v, and what it leaves: residuals and, for whittaker, roughness. The amounts are a least-squares fit between those.
            if o["baseline"] == "polynomial":
                inverse = np.linalg.pinv(P * root[:, None])
                smooth = lambda v: P @ (inverse @ weigh(v))
            elif o["baseline"] == "whittaker":
                factor = cho_factor(np.diag(w) + rough)
                smooth = lambda v: cho_solve(factor, (v.T * w).T)
            else:
                smooth = lambda v: np.zeros_like(v)
            left = lambda v: np.concatenate([weigh(v - smooth(v)), np.sqrt(o["lambda"]) * second @ smooth(v)] if o["baseline"] == "whittaker" else [weigh(v - smooth(v))])
            a = nnls(left(R), left(y))[0] if o["nonNegativeScale"] else np.linalg.lstsq(left(R), left(y), rcond=None)[0]
            b = smooth(y - R @ a)
            new = np.where(y - R @ a - b > 1e-10 * np.abs(y).max(), o["asymmetry"], 1 - o["asymmetry"])
            if (new == w).all():
                break
            w = new
        out["corrected"].append((y - R @ a - (b if o["removeBaseline"] else 0)).tolist())
        out["scale"].append(a.tolist())
        out["baseline"].append(b.tolist())
        out["iterations"].append(rounds)
    return out


def background_reference(fixture):
    for c in fixture:
        r = background_fit(c["X"], c["options"])
        close(c["name"], r["scale"], c["scale"], relative=c.get("relTol", 0), absolute=c.get("absTol", 0))
        if "corrected" in c:
            close(c["name"], r["corrected"], c["corrected"], absolute=c["absTol"])
    rng = np.random.default_rng(20263)
    x = np.linspace(-1, 1, 160)
    glass = np.exp(-((x + 0.2) / 0.5) ** 2) + 0.3 * np.exp(-((x - 0.5) / 0.15) ** 2)
    solvent = np.exp(-((x + 0.75) / 0.1) ** 2)
    peaks = np.exp(-((x - 0.3) / 0.03) ** 2) + 0.5 * np.exp(-((x + 0.6) / 0.03) ** 2)
    X = np.round(peaks + np.array([[0.6], [1.4], [0.9]]) * glass + np.array([[0.5], [0.0], [0.2]]) * solvent + 0.1 + 0.05 * x - 0.08 * x ** 2 + rng.normal(0, 0.01, (3, 160)), 6)
    X[1] -= 0.2 * solvent
    X = np.round(X, 6)
    both = np.round([glass, solvent], 6).tolist()
    cases = [("polynomial", {}), ("cubic_free", {"order": 3, "asymmetry": 0.05, "nonNegativeScale": False}), ("whittaker", {"baseline": "whittaker", "lambda": 1e5, "asymmetry": 0.001}),
             ("whittaker_kept", {"baseline": "whittaker", "lambda": 1e4, "removeBaseline": False}), ("none", {"baseline": "none", "asymmetry": 0.2})]
    return {"X": X.tolist(), "background": both, "cases": [{"name": name, "options": options, "expected": background_fit(X, {**options, "background": both})} for name, options in cases]}


# --------------------------------------------------------------------- BEADS

def beads(X, options):
    o = {"cutoff": 0.006, "filterOrder": 1, "asymmetry": 6, "lambdas": [0.4, 4, 3.2], "maxIterations": 30, "padding": None, **options}
    X = np.atleast_2d(np.asarray(X, dtype=float))
    p, d = X.shape[1], o["filterOrder"]
    m = min(int(np.ceil(0.5 / o["cutoff"])), p - 1) if o["padding"] is None else o["padding"]
    n = p + 2 * m
    high, low = np.array([1.0]), np.array([1.0])
    for _ in range(d):
        high, low = np.convolve(high, [-1, 2, -1]), np.convolve(low, [1, 2, 1])
    low = low * np.tan(np.pi * o["cutoff"]) ** (2 * d)
    band = lambda c: sum(np.diag(np.full(n - abs(k), c[k + d]), k) for k in range(-d, d + 1))
    H = np.eye(n) - np.linalg.solve(band(high + low), band(low))  # both symmetric: H' is the filter
    filter_twice = H @ H.T
    D = np.vstack([np.diff(np.eye(n), axis=0), np.diff(np.eye(n), 2, axis=0)])
    w = np.concatenate([np.full(n - 1, o["lambdas"][1]), np.full(n - 2, o["lambdas"][2])])
    r, l0 = o["asymmetry"], o["lambdas"][0]
    signal, base = [], []
    for y in X:
        y = np.concatenate([y[m:0:-1], y, y[-2:-m - 2:-1]])
        x = y.copy()
        right = filter_twice @ y - l0 * (1 - r) / 2
        for _ in range(o["maxIterations"]):
            S = filter_twice + np.diag(l0 * (1 + r) / 2 / np.maximum(np.abs(x), 1e-6)) + D.T @ ((w / np.sqrt((D @ x) ** 2 + 1e-6))[:, None] * D)
            factor = cho_factor(S)
            x = cho_solve(factor, right)
            for _ in range(2):
                rest = right.astype(np.longdouble) - S.astype(np.longdouble) @ x.astype(np.longdouble)
                x = x + cho_solve(factor, rest.astype(float))
        rest = y - x
        signal.append(x[m:m + p].tolist())
        base.append((rest - H.T @ rest)[m:m + p].tolist())
    return {"signal": signal, "baseline": base}


def beads_scene(rng, n, first, second):
    t = np.arange(1, n + 1)
    peaks = np.exp(-((t - first) / 5) ** 2) + 0.7 * np.exp(-((t - second) / 8) ** 2)
    baseline = 0.6 + 0.5 * np.sin(np.pi * t / n)
    return peaks, baseline, np.round(peaks + baseline + 0.01 * rng.normal(size=n), 8)


def beads_reference(fixture):
    c = fixture["dense"]
    close("beads dense", beads(c["X"], c["options"])["signal"], c["signal"], absolute=c["absTol"])
    rng = np.random.default_rng(20264)
    scene = fixture["scene"]
    peaks, baseline, X = beads_scene(rng, 800, 250, 520)
    r = beads(X, {"lambdas": scene["lambdas"]})
    root = lambda a: float(np.sqrt(np.mean(np.asarray(a) ** 2)))
    same("beads scene", root(r["baseline"][0] - baseline) < scene["maxBaselineError"] and root(r["signal"][0] - peaks) < scene["maxSignalError"], True)
    *_, Y = beads_scene(rng, 200, 60, 140)
    cases = [("order_1", {"lambdas": scene["lambdas"]}), ("order_1_cutoff_0.045", {"cutoff": 0.045, "maxIterations": 8}), ("order_2_pcg", {"solver": "pcg", "filterOrder": 2, "maxIterations": 8, "padding": 40}),
             ("no_padding", {"padding": 0, "asymmetry": 3, "maxIterations": 10})]
    counts = {"lambdas": [400, 4000, 3200], "maxIterations": 10}
    return {"counts": {"X": [np.round(Y * 1e4, 4).tolist()], "options": counts, "expected": beads(np.round(Y * 1e4, 4), counts)}, "long": {"X": X.tolist(), "options": {"lambdas": scene["lambdas"]}, "expected": r}, "X": Y.tolist(), "cases": [{"name": name, "options": options, "expected": beads(Y, options)} for name, options in cases]}


# ----------------------------------------------------------------------- VSN

def draw(stream, n):
    return int(np.floor(stream.random_sample() * n))


def vsn(X, options):
    o = {"numParameters": 2, "residualTolerance": "auto", "numCouples": "auto", "numIterations": "auto", "seed": 2300, **options}
    X = np.asarray(X, dtype=float)
    n, p = X.shape
    listed = lambda v: list(v) if isinstance(v, (list, tuple)) else [v]
    orders = list(range(1, min(5, p) + 1)) if o["numParameters"] == "auto" else listed(o["numParameters"])
    if n < 2:
        raise ValueError("VSNTooFewSamples")
    if p < max(2, *orders):
        raise ValueError("VSNTooFewVariables")
    limits = (X.std(ddof=1) * 10.0 ** np.arange(-4, 3)).tolist() if o["residualTolerance"] == "auto" else listed(o["residualTolerance"])
    couples = max(1, round(200 * np.log10(n))) if o["numCouples"] == "auto" else o["numCouples"]
    trials = max(1, round(100 * np.log10(p))) if o["numIterations"] == "auto" else o["numIterations"]
    stream = np.random.RandomState(o["seed"] or 5489)  # MATLAB's seed 0
    targets = [draw(stream, n) for _ in range(couples)]
    partners = [q + (q >= t) for t, q in zip(targets, [draw(stream, n - 1) for _ in range(couples)])]
    state = stream.get_state()
    candidates, nearest = [], INF
    for order in orders:
        stream.set_state(state)
        powers = np.linspace(-1, 1, p)[:, None] ** np.arange(order - 1)
        votes, valid = np.zeros((len(limits), p)), 0
        for t, q in zip(targets, partners):
            D = np.column_stack([X[q] / (np.abs(X[q]).max() or 1.0), powers])
            best, full = [(0, np.zeros(p, bool))] * len(limits), False
            for _ in range(trials):
                chosen = []
                while len(chosen) < order:
                    j = draw(stream, p)
                    if j not in chosen:
                        chosen.append(j)
                if np.linalg.matrix_rank(D[chosen]) < order or not 1 / np.linalg.cond(D[chosen], 1) > 1e-12:
                    continue
                full = True
                residual = np.abs(X[t] - D @ np.linalg.solve(D[chosen], X[t][chosen]))
                for k, limit in enumerate(limits):
                    nearest = min(nearest, float(np.abs(residual - limit).min() / np.abs(X[t]).max()))
                    count = int((residual <= limit).sum())
                    if count > best[k][0]:
                        best[k] = (count, residual <= limit)
            if full:
                valid += 1
                votes += [mask for _, mask in best]
        for k, limit in enumerate(limits):
            share = votes[k] / valid if valid else votes[k]
            enough = valid and (share > 0).sum() >= max(1, order - 1)
            candidates.append({"order": order, "tolerance": limit, "score": float(share.std(ddof=1)) if enough else None, "couples": valid, "probability": share})
    scores = [-INF if c["score"] is None else c["score"] for c in candidates]
    if max(scores) == -INF:
        raise ValueError("VSNNoConsensus")
    chosen = candidates[int(np.argmax(scores))]
    return {**chosen, "pairs": [[int(t), int(q)] for t, q in zip(targets, partners)], "candidates": candidates, "nearest": nearest}


def vsn_apply(X, weights, order):
    X, w = np.asarray(X, dtype=float), np.asarray(weights, dtype=float)
    p = X.shape[1]
    if order > 1:
        L = np.linspace(-1, 1, p)[:, None] ** np.arange(order - 1)
        X = X - X @ (w[:, None] * L) @ np.linalg.pinv(L.T @ (w[:, None] * L)) @ L.T
    return X / (X * w).std(1, ddof=1)[:, None]


def vsn_reference(fixture):
    for c in fixture["cases"]:
        m = vsn(c["X"], c["options"])
        w = m["probability"] ** 2
        Z = vsn_apply(c["future"], w, m["order"])
        if "weights" in c:
            close(c["name"], w, c["weights"], absolute=c["weightsAbsTol"])
        else:
            same(c["name"], bool((w[c["unitWeights"]] == 1).all() and (w[c["zeroWeights"]] == 0).all()), True)
            close(c["name"], Z[0], Z[1], absolute=c["equalRowsTol"] * np.abs(Z).max())
    grid = vsn(fixture["grid"]["X"], fixture["grid"]["options"])
    same("vsn grid", len(grid["candidates"]), fixture["grid"]["candidates"])
    for e in fixture["errors"]["cases"]:
        try:
            vsn(e["X"], {**fixture["errors"]["options"], **e["options"]})
            raise SystemExit(f"vsn {e['name']}: no error")
        except ValueError as error:
            same(e["name"], str(error), e["id"])
    rng = np.random.default_rng(20265)
    v = np.linspace(-1, 1, 60)
    shape = 1 + 0.5 * np.exp(-((v + 0.4) / 0.2) ** 2) + 0.4 * np.cos(5 * v)
    band = np.exp(-((v - 0.5) / 0.08) ** 2)
    level = rng.uniform(0.5, 2, (12, 1))
    X = np.round(rng.uniform(0.7, 1.3, (12, 1)) * (shape + 0.4 * level * band) + rng.uniform(-0.2, 0.2, (12, 1)) + rng.normal(0, 0.004, (12, 60)), 7)
    cases = []
    for name, options in (("defaults", {"numCouples": 40, "numIterations": 60}), ("scale_only", {"numParameters": 1, "residualTolerance": 0.02, "numCouples": 25, "numIterations": 30, "seed": 5}),
                          ("slope", {"numParameters": 3, "residualTolerance": 0.02, "numCouples": 30, "numIterations": 80, "seed": 0}),
                          ("every_order", {"numParameters": "auto", "numCouples": 12, "numIterations": 25}), ("lists", {"numParameters": [2, 4], "residualTolerance": [0.01, 0.03], "numCouples": 15, "numIterations": 40})):
        m = vsn(X, options)
        if m["nearest"] < 1e-12:
            raise SystemExit(f"vsn {name}: a residual lies on its tolerance; use another seed")
        w = m["probability"] ** 2
        cases.append({"name": name, "options": options, "expected": {"probability": m["probability"].tolist(), "numParameters": m["order"], "tolerance": m["tolerance"], "pairs": m["pairs"], "nearestResidual": m["nearest"],
                      "candidates": [{k: c[k] for k in ("order", "tolerance", "score", "couples")} for c in m["candidates"]], "corrected": vsn_apply(X[:4], w, m["order"]).tolist()}})
    return {"X": X.tolist(), "cases": cases}


def plain(value):
    """JSON: counts without ".0", numpy numbers as numbers, NaN refused."""
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [plain(v) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (float, np.floating)):
        return int(value) if float(value).is_integer() and abs(value) < 2 ** 53 else float(value)
    return int(value) if isinstance(value, np.integer) else value


def main():
    fixture = json.loads((FIXTURES / "raman_patworks.json").read_text(encoding="utf-8"))
    check_cosmic(fixture["cosmicRays"])
    check_detector(fixture["detectorNoise"])
    out = {"description": "Independent NumPy/SciPy reference for the Raman methods (see the generator's docstring).", "generator": "tools/make_raman_reference.py",
           "cosmicRays": cosmic_reference(), "detectorNoise": detector_reference(), "hampel": hampel_reference(fixture["hampel"]),
           "backgroundFit": background_reference(fixture["backgroundFit"]), "beads": beads_reference(fixture["beads"]), "vsn": vsn_reference(fixture["vsn"])}
    OUT.write_text(json.dumps(plain(out), separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {OUT.stat().st_size} bytes; PATworks' numbers met at PATworks' tolerances")


if __name__ == "__main__":
    main()
