#!/usr/bin/env python3
"""SciPy references for crates/patworks-core/src/specfun.rs.

    python3 -I tools/make_specfun_reference.py

PATworks' outlier limits call base MATLAB's betaincinv (fQuantile.m),
gammaincinv (chiSquareQuantile.m) and erfinv (jacksonMudholkar.m). This writes
a deterministic grid of SciPy values for those and for the forward functions
they invert:

- betaincinv(a, b, p): p in P_LIST, a and b log-spaced over 0.05..5000.
- F quantiles at the Hotelling T^2 parameters: d1 = A = 1..30, d2 = N - A and
  N - A - 1 for N in 5..2000, p in {0.95, 0.99}. Each row carries
  betaincinv(A/2, d2/2, p), the PATworks formula (d2/d1) beta / (1 - beta)
  evaluated in double, and scipy.special.fdtri, which inverts the upper tail
  for beta > 1/2 and so does not lose 1 - beta to cancellation.
- betainc(a, b, x) at the quantiles of the same (a, b) grid.
- gammaincinv(a, p) and gammainc(a, x), a log-spaced over 0.01..5000.
- Chi-square quantiles 2 gammaincinv(k/2, p) at integer and fractional k.
- ndtri (p down to 1e-300; -ndtri(1 - p) above 1/2), erfinv, gammaln
  (near 1 and 2 from a 50-digit Taylor series instead, see lgamma_near_zero).

Every forward row also carries a condition number kappa = max |d ln f / d ln
z| over its inputs z (analytic in x, central differences in the shapes), and
every inverse row kappa = |d ln x / d ln t| for the tail t = min(p, 1 - p)
that is solved for. The Rust test uses them to tell well-conditioned rows from
extreme tails, where no double-precision evaluation, SciPy's included, can be
expected to agree to 1e-13.

Writes crates/patworks-core/tests/fixtures/specfun_reference.json, read by
tests/specfun_reference.rs.
"""
import json
import pathlib
import platform
from decimal import Decimal, getcontext
from fractions import Fraction
from math import factorial

import numpy as np
import scipy
from scipy import special as sp

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "crates/patworks-core/tests/fixtures/specfun_reference.json"

P_LIST = [1e-10, 1e-6, 0.001, 0.01, 0.05, 0.1, 0.5, 0.9, 0.95, 0.975, 0.99, 0.999, 1 - 1e-9]


def clean(values, digits=6):
    """Round to a few significant digits so grid points are plain decimals."""
    return sorted({float(f"{v:.{digits}g}") for v in values})


def finite(row):
    return all(np.isfinite(v) for v in row)


def num(v):
    return float(v)


def zeta_decimal(k, n=60):
    """zeta(k) by Euler-Maclaurin at n, to ~50 digits."""
    total = sum(Decimal(m) ** -k for m in range(1, n))
    total += Decimal(n) ** (1 - k) / (k - 1) + Decimal(n) ** -k / 2
    for j, b2j in enumerate(BERNOULLI, start=1):
        rising = 1
        for i in range(2 * j - 1):
            rising *= k + i
        total += Decimal(b2j.numerator) / Decimal(b2j.denominator) / factorial(2 * j) \
            * rising * Decimal(n) ** (-k - 2 * j + 1)
    return total


def lgamma_near_zero(x):
    """ln Gamma(x) for |x - 1| or |x - 2| <= 1/4 from the Taylor series
    ln Gamma(1 + d) = -gamma d + sum_k zeta(k) (-d)^k / k in 50-digit Decimal.
    SciPy's gammaln loses relative accuracy next to its zeros (3.9e-4 at
    x = 1 - 1e-12), so it is not the reference there."""
    base = 1 if abs(x - 1) <= 0.25 else 2
    d = Decimal(x) - base  # exact: x is a double
    value = -EULER * d + sum(ZETA[k] * (-d) ** k / k for k in range(2, 80))
    if base == 2:
        value += (1 + d).ln()
    return float(value)


getcontext().prec = 50
EULER = Decimal("0.57721566490153286060651209008240243104215933593992")
BERNOULLI = [Fraction(1, 6), Fraction(-1, 30), Fraction(1, 42), Fraction(-1, 30), Fraction(5, 66),
             Fraction(-691, 2730), Fraction(7, 6), Fraction(-3617, 510), Fraction(43867, 798),
             Fraction(-174611, 330)]
ZETA = {k: zeta_decimal(k) for k in range(2, 80)}
PI = Decimal("3.14159265358979323846264338327950288419716939937510")
LN_SQRT_2PI = (2 * PI).ln() / 2


def ln_gamma_decimal(z):
    """ln Gamma(z), z > 0 Decimal: recurrence up to 40, then Stirling's series
    through B_20 (truncation below 1e-32)."""
    shift = Decimal(0)
    while z < 40:
        shift += z.ln()
        z += 1
    value = (z - Decimal("0.5")) * z.ln() - z + LN_SQRT_2PI
    for j, b2j in enumerate(BERNOULLI, start=1):
        value += Decimal(b2j.numerator) / Decimal(b2j.denominator) / (2 * j * (2 * j - 1)) / z ** (2 * j - 1)
    return value - shift


def hypergeometric_tail(a, b, x):
    """x^a (1-x)^b / (a B(a, b)) 2F1(a + b, 1; a + 1; x) = I_x(a, b)."""
    log_front = a * x.ln() + b * (1 - x).ln() - a.ln() \
        - (ln_gamma_decimal(a) + ln_gamma_decimal(b) - ln_gamma_decimal(a + b))
    term = total = Decimal(1)
    n = 0
    while True:
        term *= (a + b + n) / (a + 1 + n) * x
        total += term
        n += 1
        if term < total * Decimal("1e-45") and (a + b + n) * x < (a + 1 + n):
            break
    return log_front.exp() * total


def betainc_exact(a, b, x):
    """I_x(a, b) to ~40 digits, from the 2F1 series in min(x, 1 - x)."""
    a, b, x = Decimal(a), Decimal(b), Decimal(x)
    if x <= Decimal("0.5"):
        return float(hypergeometric_tail(a, b, x))
    lower = 1 - hypergeometric_tail(b, a, 1 - x)
    if lower < Decimal("1e-15"):
        lower = hypergeometric_tail(a, b, x)  # slow, but no cancellation
    return float(lower)


def gammainc_exact(a, x):
    """P(a, x) = x^a e^-x / Gamma(a + 1) sum x^n / (a+1)_n, to ~40 digits."""
    a, x = Decimal(a), Decimal(x)
    term = total = Decimal(1)
    n = 0
    while True:
        term *= x / (a + 1 + n)
        total += term
        n += 1
        if term < total * Decimal("1e-45") and x < a + 1 + n:
            break
    return float((a * x.ln() - x - ln_gamma_decimal(a + 1)).exp() * total)


AB = clean(np.geomspace(0.05, 5000, 11).tolist() + [1.0, 2.5])
A_GAMMA = clean(np.geomspace(0.01, 5000, 15).tolist() + [0.5, 1.0, 1.5, 2.5, 7.5])


def beta_log_pdf(x, a, b):
    return (a - 1) * np.log(x) + (b - 1) * np.log1p(-x) - sp.betaln(a, b)


def beta_inverse_kappa(p, a, b, x):
    """|d ln x / d ln t|, t = min(p, 1 - p): t / (x pdf(x))."""
    t = min(p, 1 - p)
    if x <= 0 or x >= 1:
        return 0.0
    return float(t / (x * np.exp(beta_log_pdf(x, a, b))))


def log_derivative(f, z, rel=1e-5):
    hi, lo = f(z * (1 + rel)), f(z * (1 - rel))
    if hi <= 0 or lo <= 0:
        return float("inf")
    return abs((np.log(hi) - np.log(lo)) / (2 * rel))


# --- betaincinv over the (a, b) grid ---------------------------------------
betaincinv = []
for a in AB:
    for b in AB:
        for p in P_LIST:
            x = num(sp.betaincinv(a, b, p))
            row = [p, a, b, x, beta_inverse_kappa(p, a, b, x)]
            if finite(row):
                betaincinv.append(row)

# --- F quantiles at Hotelling parameters ------------------------------------
f_rows = []
for n in [5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50, 75, 100, 200, 500, 1000, 2000]:
    for comps in range(1, 31):
        for d2 in sorted({n - comps, n - comps - 1}):
            if d2 < 1:
                continue
            for p in [0.95, 0.99]:
                d1 = float(comps)
                beta = num(sp.betaincinv(d1 / 2, d2 / 2, p))
                literal = (d2 / d1) * beta / (1 - beta)
                exact = num(sp.fdtri(d1, float(d2), p))
                row = [p, d1, float(d2), beta, literal, exact,
                       beta_inverse_kappa(p, d1 / 2, d2 / 2, beta)]
                if finite(row):
                    f_rows.append(row)

# --- betainc at quantiles of the (a, b) grid --------------------------------
betainc = []
for a in AB:
    for b in AB:
        xs = {num(sp.betaincinv(a, b, p)) for p in [1e-6, 0.01, 0.1, 0.5, 0.9, 0.99]}
        xs |= {0.001, 0.3, 0.7}
        for x in sorted(xs):
            if not 0 < x < 1:
                continue
            value = num(sp.betainc(a, b, x))
            if not 1e-300 < value <= 1:
                continue
            kx = x * np.exp(beta_log_pdf(x, a, b)) / value
            ka = log_derivative(lambda s: sp.betainc(s, b, x), a)
            kb = log_derivative(lambda s: sp.betainc(a, s, x), b)
            row = [x, a, b, value, float(max(kx, ka, kb)), betainc_exact(a, b, x)]
            if finite(row):
                betainc.append(row)

# --- gammaincinv and gammainc -----------------------------------------------
def gamma_log_pdf(x, a):
    return (a - 1) * np.log(x) - x - sp.gammaln(a)


gammaincinv = []
for a in A_GAMMA:
    for p in P_LIST:
        x = num(sp.gammaincinv(a, p))
        t = min(p, 1 - p)
        kappa = float(t / (x * np.exp(gamma_log_pdf(x, a)))) if x > 0 else 0.0
        row = [p, a, x, kappa]
        if finite(row):
            gammaincinv.append(row)

gammainc = []
for a in A_GAMMA:
    xs = {num(sp.gammaincinv(a, p)) for p in [1e-10, 1e-6, 0.01, 0.1, 0.5, 0.9, 0.99, 1 - 1e-6]}
    xs |= {float(f"{a * r:.6g}") for r in [0.1, 0.5, 0.9, 1.0, 1.1, 2.0, 5.0]}
    for x in sorted(xs):
        if not x > 0:
            continue
        value = num(sp.gammainc(a, x))
        if not 1e-300 < value <= 1:
            continue
        kx = x * np.exp(gamma_log_pdf(x, a)) / value
        ka = log_derivative(lambda s: sp.gammainc(s, x), a)
        row = [x, a, value, float(max(kx, ka)), gammainc_exact(a, x)]
        if finite(row):
            gammainc.append(row)

# --- chi-square quantiles ----------------------------------------------------
chi2 = []
for k in list(range(1, 31)) + [0.5, 1.5, 2.7, 3.3, 7.5, 12.25, 45.0, 60.0, 100.0, 250.0, 1000.0]:
    for p in [0.9, 0.95, 0.975, 0.99, 0.999]:
        value = 2 * num(sp.gammaincinv(k / 2, p))
        chi2.append([p, float(k), value])

# --- normal quantile, erfinv, gammaln ---------------------------------------
tails = [1e-300, 1e-200, 1e-100, 1e-50, 1e-20, 1e-15, 1e-10, float(np.exp(-25)), 1e-6, 1e-3]
p_norm = tails + [1 - t for t in tails if 1 - t < 1]
p_norm += [0.025, 0.075, 0.5, 0.925, 0.975, 0.4999999, 0.5000001]
p_norm += np.linspace(0.005, 0.995, 199).tolist()
# ndtri(p) itself loses accuracy for p near 1 (it does not use the exact tail
# 1 - p: at p = 1 - e^-25 it is off by 2e-7). 1 - p is exact for p > 1/2, so
# the reference there is -ndtri(1 - p).
ndtri = [[p, num(sp.ndtri(p) if p <= 0.5 else -sp.ndtri(1 - p))] for p in sorted(set(p_norm))]

y_erf = np.linspace(-0.999, 0.999, 111).tolist()
y_erf += [s * v for s in (1, -1) for v in (1e-300, 1e-20, 1e-10, 1e-5, 0.5, 0.85, 1 - 1e-10, 1 - 1e-15)]
erfinv = [[y, num(sp.erfinv(y))] for y in sorted(set(y_erf))]

x_lg = np.geomspace(1e-10, 1e5, 151).tolist()
x_lg += [c + s * 10.0 ** -k for c in (1.0, 2.0) for s in (1, -1) for k in range(1, 13)]
x_lg += [0.25, 0.5, 1.5, 2.5, 3.0, 4.0, 9.99, 10.0, 10.01, 170.5, 1e10, 1e100]

gammaln = []
for x in sorted(set(x_lg)):
    near = abs(x - 1) <= 0.25 or abs(x - 2) <= 0.25
    gammaln.append([x, lgamma_near_zero(x) if near else num(sp.gammaln(x)), num(sp.gammaln(x))])

fixture = {
    "generator": "tools/make_specfun_reference.py",
    "versions": {
        "python": platform.python_version(),
        "numpy": np.__version__,
        "scipy": scipy.__version__,
    },
    "columns": {
        "betaincinv": ["p", "a", "b", "x", "kappa"],
        "f_quantile": ["p", "d1", "d2", "beta", "patworks_formula", "fdtri", "kappa"],
        "betainc": ["x", "a", "b", "value", "kappa", "exact"],
        "gammaincinv": ["p", "a", "x", "kappa"],
        "gammainc": ["x", "a", "value", "kappa", "exact"],
        "chi2_quantile": ["p", "k", "value"],
        "ndtri": ["p", "value"],
        "erfinv": ["y", "value"],
        "gammaln": ["x", "value", "scipy"],
    },
    "betaincinv": betaincinv,
    "f_quantile": f_rows,
    "betainc": betainc,
    "gammaincinv": gammaincinv,
    "gammainc": gammainc,
    "chi2_quantile": chi2,
    "ndtri": ndtri,
    "erfinv": erfinv,
    "gammaln": gammaln,
}
text = json.dumps(fixture, separators=(",", ":"), allow_nan=False)
OUT.write_text(text + "\n")
counts = {k: len(v) for k, v in fixture.items() if isinstance(v, list)}
for key, col in [("betainc", 3), ("gammainc", 2)]:
    worst = max(betainc if key == "betainc" else gammainc,
                key=lambda r: abs(r[col] / r[-1] - 1))
    print(f"scipy {key} vs 40-digit series: worst {abs(worst[col] / worst[-1] - 1):.2e} at {worst}")
print(f"wrote {OUT.relative_to(ROOT)}: {len(text) / 1024:.0f} KiB, {sum(counts.values())} rows {counts}")
