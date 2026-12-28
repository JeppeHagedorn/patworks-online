//! The fixed Python text of an exported model: PATworks' `emitPython` and
//! `bundleVerifier` templates, with "WebAssembly" for "MATLAB" and the
//! engine's stricter flat-spectrum rule. Only numbers, hexadecimal digits and
//! the names of fixed operations are ever inserted.

use crate::preprocess::portable::Map;

pub const HEAD: &str = r#"# PATworks. @USE@@NOTE@
import math
from numbers import Real

N_FEATURES = @WIDTH@

def _checked(values):
    if not all(math.isfinite(x) for x in values):
        raise ValueError('Nonfinite input or intermediate result')
    return values

def _finite(f):
    # Float powers raise OverflowError where other languages give
    # Infinity; report both as the nonfinite-input ValueError.
    def checked(*args, **kwargs):
        try:
            return f(*args, **kwargs)
        except OverflowError:
            raise ValueError('Nonfinite input or intermediate result') from None
    checked.__name__, checked.__doc__ = f.__name__, f.__doc__
    return checked
"#;

/// What the first line asks for, and what it says of a program that checks
/// the axis ([`super::Schema`]).
pub const USE: [&str; 2] = [
    "Use finite numeric rows in the training column order.",
    "Supply the axis of each row in the metadata dictionary.",
];

pub const IMPUTER_NOTE: &str = " NaN marks a missing channel; the fitted imputer fills it.";

/// The engine's rule (snv.rs `constant_to_rounding`), PATworks' `_flat`: such
/// a spectrum has a derivative of exactly 0 and no scatter to correct.
pub const CONSTANT: &str = r#"
def _constant(values):
    # Constant up to the rounding of its own values.
    lo, hi = min(values), max(values)
    return hi - lo <= len(values)*2.220446049250313e-16*max(abs(lo), abs(hi))
"#;

/// The engine's rule (snv.rs `is_flat`), used before SNV and MSC.
pub const FLAT: &str = r#"
def _flat(row, dif):
    # Constant, or spread at most 1e-12 of the largest value: no scatter to correct.
    scale = max(map(abs, dif))
    if scale == 0 or _constant(row):
        return True
    sd = scale * math.sqrt(math.fsum((x/scale)**2 for x in dif) / len(row))
    return sd <= 1e-12 * max(map(abs, row))
"#;

pub const SNV: &str = r#"
def _snv(row):
    mu = math.fsum(x / len(row) for x in row)
    dif = [x - mu for x in row]
    if _flat(row, dif):
        raise ValueError('SNV requires a nonconstant spectrum')
    scale = max(map(abs, dif))
    sd = scale * math.sqrt(math.fsum((x/scale)**2 for x in dif) / len(row))
    return _checked([x/sd for x in dif])
"#;

pub const WINDOW: &str = r#"
def _window(x, idx, kernel, edges):
    if 0 not in idx and _constant(x):
        # Smoothing weights sum to 1, derivative weights to 0.
        return [x[0]*round(math.fsum(kernel))]*(len(idx) - len(kernel) + 1)
    w = len(kernel)
    padded = [0.0 if i == 0 else x[i-1] for i in idx]
    n = len(idx) - w + 1
    half = len(edges) // (2*w)
    y = [0.0] * n
    for j in range(half, n-half):
        y[j] = math.fsum(padded[j+i]*v for i, v in enumerate(kernel))
    for j in range(half):
        y[j] = math.fsum(x[i]*edges[j*w+i] for i in range(w))
        y[n-half+j] = math.fsum(x[n-w+i]*edges[(half+j)*w+i] for i in range(w))
    return _checked(y)
"#;

pub const SCATTER: &str = r#"
def _scatter(x, weights, ref, basis):
    p = len(x)
    m = len(basis) // (2*p)
    for row in (x, [v for v, w in zip(x, weights) if w != 0]):
        mu = math.fsum(v / len(row) for v in row)
        if _flat(row, [v - mu for v in row]):
            raise ValueError('Scatter correction requires a nonconstant spectrum')
    z = _checked([a*b for a, b in zip(x, weights)])
    coeff = _checked([math.fsum(z[i]*basis[j*p+i] for i in range(p)) for j in range(m)])
    slope = coeff[ref]
    scale = math.fsum(abs(z[i]*basis[ref*p+i]) for i in range(p))
    if abs(slope) <= p * 2.220446049250313e-16 * scale:
        raise ValueError('Scatter correction has an unresolved slope')
    return _checked([(x[i]-math.fsum(coeff[j]*basis[(m+j)*p+i] for j in range(m)))/slope
                     for i in range(p)])
"#;

/// [`crate::preprocess::portable::Stage::Project`].
pub const PROJECT: &str = r#"
def _project(x, weights, loadings):
    # The row without its part that is a sum of the loadings.
    p = len(x)
    scores = [math.fsum(v*w for v,w in zip(x, weights[j:j+p])) for j in range(0, len(weights), p)]
    y = _checked([v - math.fsum(t*w for t,w in zip(scores, loadings[i::p])) for i,v in enumerate(x)])
    if max(map(abs, y)) <= p * 2.220446049250313e-16 * max(map(abs, x)):
        # Rounding alone, as of a flat row: no later step may take it for a signal.
        return [0.0]*p
    return y
"#;

/// [`crate::preprocess::portable::Stage::Filter`]: PATworks' operations
/// "project" and "sequential".
pub const FILTER: &str = r#"
def _filter(x, mean, weights, loadings, sequential, restore):
    # The row about the mean without the components of an orthogonal filter.
    p = len(x)
    z = [v-m for v,m in zip(x, mean)]
    y = z
    for j in range(0, len(weights), p):
        score = math.fsum(v*w for v,w in zip(y if sequential else z, weights[j:j+p]))
        y = [v-score*w for v,w in zip(y, loadings[j:j+p])]
    return _checked([v+m for v,m in zip(y, mean)] if restore else y)
"#;

/// What the Whittaker smoother and the reweighted baselines share: the
/// engine's own operations in its order ([`super::whittaker`]).
pub const WHITTAKER: &str = r#"
def _line(x):
    # A straight line, a flat one too, to the rounding of its values.
    steps = max(len(x)-1, 1)
    away = max(abs(v-(x[0]+(x[-1]-x[0])*(i/steps))) for i,v in enumerate(x))
    return away <= len(x)*2.220446049250313e-16*max(map(abs, x))

def _penalty(p, lam):
    # The three diagonals of lam times the matrix of squared second differences.
    d = [[0.0]*p for _ in range(3)]
    for k in range(p-2):
        for i in range(3):
            for j in range(i+1):
                d[i-j][k+i] += (1.0, -2.0, 1.0)[i]*(1.0, -2.0, 1.0)[j]
    return [[lam*v for v in line] for line in d]

def _curve(x, w, penalty):
    # Solve (diag(w) + penalty) z = w x. Every step in this order: a sum taken
    # another way would round another way, which a large lam makes visible.
    p = len(x)
    a0, a1, a2 = penalty
    # (two places more: zeros for what lies before the first and after the last)
    d, inv, l1, l2, y, z = ([0.0]*(p+2) for _ in range(6))
    for i in range(p):
        l2[i] = a2[i]*inv[i-2]
        l1[i] = (a1[i]-l2[i]*d[i-2]*l1[i-1])*inv[i-1]
        pivot = a0[i]+w[i]-l1[i]*l1[i]*d[i-1]-l2[i]*l2[i]*d[i-2]
        if not pivot > 0:
            raise ValueError('The smooth curve of this spectrum is not defined')
        d[i], inv[i] = pivot, 1.0/pivot
        y[i] = x[i]*w[i]-l1[i]*y[i-1]-l2[i]*y[i-2]
    for i in reversed(range(p)):
        z[i] = y[i]*inv[i]-l1[i+1]*z[i+1]-l2[i+2]*z[i+2]
    return z[:p]
"#;

pub const SMOOTH: &str = r#"
def _smooth(x, lam, weights):
    return x if _line(x) else _checked(_curve(x, weights, _penalty(len(x), lam)))
"#;

/// PATworks' operation "adaptive".
pub const BASELINE: &str = r#"
def _exp(x):
    # e to the power x by fixed steps: math.exp differs between computers in the last digit.
    if abs(x) < 3.725293851175593e-09:
        return 1.0+x
    k = 0 if abs(x) < 0.3465735912322998 else int(1.4426950408889634*x+(0.5 if x > 0 else -0.5))
    high, low = x-k*0.6931471803691238, k*1.9082149292705877e-10
    r = high-low
    s = r*r
    c = r-s*(0.16666666666666602+s*(-0.0027777777777015593+s*(6.613756321437934e-05
        +s*(-1.6533902205465252e-06+s*4.1381367970572385e-08))))
    return math.ldexp(1.0+(r*c/(2.0-c)-low+high), k)

def _add(values):
    # One after the other, as the browser does.
    total = 0.0
    for v in values:
        total += v
    return total

def _baseline(x, lam, rounds, rule, option):
    # The row minus a smooth curve below its peaks: each round gives the channels
    # new weights by what the last curve left of them.
    if _line(x):
        return [0.0]*len(x)
    penalty = _penalty(len(x), lam)
    w, left = [1.0]*len(x), x
    for t in range(rounds):
        left = [v-z for v,z in zip(x, _curve(x, w, penalty))]
        below = [v for v in left if v < 0]
        if rule == 'AsLS':
            fresh = [1.0-option if v < 0 else option for v in left]
            if fresh == w:
                break
        elif rule == 'AirPLS':
            depth = -_add(below)
            if not below or depth < 0.001*_add(map(abs, x)):
                break
            fresh = [_exp(t*-v/depth) if v < 0 else 0.0 for v in left]
            fresh[0] = fresh[-1] = _exp(t*-min(below)/depth)
        else:
            if not below:
                break
            mean = _add(below)/len(below)
            spread = math.sqrt(_add((v-mean)*(v-mean) for v in below)/len(below))
            if spread == 0:
                break
            shift = 2.0*spread-mean
            fresh = [1.0/(1.0+_exp(min(709.0, max(-709.0, 2.0*(v-shift)/spread)))) for v in left]
            change = _add((v-u)*(v-u) for v,u in zip(w, fresh))
            if change < option*option*_add(v*v for v in w):
                break
        w = fresh
    return _checked(left)
"#;

/// [`crate::preprocess::portable::Stage::Kernel`]: PATworks' operation
/// "kernel".
pub const KERNEL: &str = r#"
def _kernel(x, kind, width, degree, offset, centers, coef):
    # How alike the row is to each stored calibration spectrum; then a sum of
    # that for each output.
    p = len(x)
    alike = []
    for start in range(0, len(centers), p):
        center = centers[start:start+p]
        if kind == 'rbf':
            distance = 0.0
            for v,w in zip(x, center):
                d = (v-w)/width
                distance += d*d
            alike.append(math.exp(-0.5*distance))
        else:
            inner = math.fsum(v*w for v,w in zip(x, center))/(width*width)+offset
            alike.append(inner**degree if kind == 'polynomial' else math.tanh(inner))
    _checked(alike)
    return [math.fsum(v*w for v,w in zip(alike, line)) for line in coef]
"#;

/// [`crate::preprocess::portable::Stage::Votes`]: what PATworks' "kernel" does
/// for classes.
pub const VOTES: &str = r#"
def _votes(margins, classes):
    # Each machine votes for a class of its pair. What it is sure by, less than
    # 1/3 for all of them together, decides between classes with equal votes.
    votes, tie = [0]*classes, [0.0]*classes
    pairs = [(i, j) for i in range(classes) for j in range(i+1, classes)]
    for margin, (first, second) in zip(margins, pairs):
        votes[first if margin >= 0 else second] += 1
        part = margin/(1+abs(margin))
        tie[first] += part
        tie[second] -= part
    return [v+t/(3*len(pairs)) for v,t in zip(votes, tie)]
"#;

/// PATworks' `classInterface`: the names of the classes as hexadecimal digits.
pub const CLASSES: &str = r#"
CLASS_NAMES = tuple(bytes.fromhex(s).decode('utf-8') for s in [@NAMES@])

def classify(row@ARGS@):
    # The name of the class with the largest decision value, the first of equal ones.
    scores = decision(row@ARGS@)
    return CLASS_NAMES[max(range(len(scores)), key=scores.__getitem__)]
"#;

/// The normalisations, [`crate::preprocess::portable::Divisor`].
pub const DIVIDE: &str = r#"
def _divide(values, divisor):
    if not math.isfinite(divisor) or divisor == 0:
        raise ValueError('A normalization has no divisor for this spectrum')
    return _checked([v/divisor for v in values])
"#;

pub const NORM: &str = r#"
def _norm(x, order):
    # By the largest value first: no power then leaves the range of a double.
    z = _divide(x, max(map(abs, x)))
    return _divide(z, math.fsum(abs(v)**order for v in z)**(1/order))
"#;

pub const RANGE: &str = r#"
def _range(x, from_min):
    low = 0.0
    if from_min:
        mu = math.fsum(v / len(x) for v in x)
        if _flat(x, [v - mu for v in x]):
            raise ValueError('Range normalization requires a nonconstant spectrum')
        low = min(x)
    return _divide([v-low for v in x], max(x)-low)
"#;

/// PATworks' `nearZeroFactor`: the row unchanged where the factor is only
/// rounding.
pub const FACTOR: &str = r#"
def _factor(x, columns, weights, span):
    factor = math.fsum(x[i]*w for i,w in zip(columns, weights))
    spacing = math.ldexp(1.0, max(-1074, math.frexp(max(map(abs, x)))[1]-53))
    if abs(factor) <= len(x)*spacing*abs(span):
        # Nothing to divide by at this place: the spectrum stays as it is.
        return x
    return _divide(x, factor)
"#;

pub const INTERVAL: &str = r#"
def _interval(x, columns, sample, zero):
    band = [x[i] for i in columns]
    mu = math.fsum(v / len(band) for v in band)
    dif = [v - mu for v in band]
    if _flat(band, dif):
        if zero:
            return [0.0]*len(x)
        raise ValueError('The spectrum is flat in the interval of its normalization')
    z = _divide([v-mu for v in x], max(map(abs, dif)))
    return _divide(z, math.sqrt(math.fsum(z[i]*z[i] for i in columns)/(len(band)-1 if sample else 1)))
"#;

pub const QUOTIENT: &str = r#"
def _quotient(x, columns, reference):
    q = sorted(x[i]/r for i,r in zip(columns, reference))
    half = len(q)//2
    factor = q[half] if len(q)%2 else q[half-1]/2+q[half]/2
    if factor <= 0:
        raise ValueError('The median quotient to the reference spectrum is not above 0')
    return _divide(x, factor)
"#;

pub const TAIL: &str = r#"
def _tail(x, percentile, epsilon):
    ordered = sorted(x)
    pos = 1+(len(x)-1)*percentile/100
    lo, hi = ordered[math.floor(pos)-1], ordered[math.ceil(pos)-1]
    f = pos-math.floor(pos)
    cutoff = lo+f*(hi-lo) if f < 0.5 else hi-(1-f)*(hi-lo)
    low = [v for v in x if v <= cutoff]
    if _constant(low) and len(low)*2.220446049250313e-16*max(map(abs, low)) > 1e-11*epsilon:
        raise ValueError('The lowest values of the spectrum are all the same')
    mu = math.fsum(v/len(low) for v in low)
    return _divide([v-cutoff for v in x], math.sqrt(math.fsum((v-mu)*(v-mu) for v in low)/len(low))+epsilon)
"#;

pub const LEVEL: &str = r#"
def _level(x, offset):
    mu = math.fsum(v/len(x) for v in x)
    return _divide(x, math.hypot(math.sqrt(abs(mu)), math.sqrt(offset)) or 1.0)
"#;

pub const PATH: &str = r#"
def _path(x, weights):
    length = math.fsum(v*w for v,w in zip(x, weights))
    if length <= len(x)*2.220446049250313e-16*math.fsum(abs(v*w) for v,w in zip(x, weights)):
        raise ValueError('The optical path length of the spectrum is not above 0')
    return _divide(x, length)
"#;

/// The line of a [`Map`]; one that does not take every value looks at the
/// smallest first, as PATworks' program does for reflectance.
pub fn map(map: Map) -> &'static str {
    match map {
        Map::Transmittance => "    x = _checked([10.0**(-v) for v in x])\n",
        Map::Absorbance => "    if min(x) <= 0:\n        raise ValueError('Transmittance and reflectance must be above 0')\n    x = [-math.log10(v) for v in x]\n",
        Map::KubelkaMunk => "    if min(x) <= 0:\n        raise ValueError('Reflectance must be above 0')\n    x = _checked([(1-v)*(1-v)/(2*v) for v in x])\n",
        Map::Reflectance => "    if min(x) < 0:\n        raise ValueError('A Kubelka-Munk value must not be negative')\n    x = _checked([1+v-math.sqrt((1+v)*(1+v)-1) for v in x])\n",
        Map::Clip => "    x = [max(v, 0.0) for v in x]\n",
        Map::Abs => "    x = [abs(v) for v in x]\n",
    }
}

pub const ENTRY: &str = r#"
@_finite
def @ENTRY@(row):
    # One spectrum in, one list of output values out.
    values = list(row)
    if len(values) != N_FEATURES:
        raise ValueError(f'Expected {N_FEATURES} input columns')
    if any(isinstance(v, bool) or not isinstance(v, Real) for v in values):
        raise TypeError('Expected real numeric inputs')
"#;

pub const GUARD: &str = "    x = _checked([float(v) for v in values])\n";

/// NaN passes to the imputer; +Inf and -Inf stop here with the error of the
/// usual guard.
pub const IMPUTER_GUARD: &str = r#"    x = [float(v) for v in values]
    if any(math.isinf(v) for v in x):
        raise ValueError('Nonfinite input or intermediate result')
"#;

pub const FINISH: &str = r#"
@_finite
def @OUTER@(row):
    return _finish(_prepare(row))

@_finite
def _finish(x):
"#;

pub const MANY: &str = r#"
def @OPERATION@_many(rows):
    return [@OPERATION@(row) for row in rows]
"#;

/// PATworks' `emitFeatureSchema` for an axis and its unit, which are all that
/// a dataset has: no channel names and no unit of the values. The unit is
/// written as the hexadecimal digits of its UTF-8 bytes, so no text of a user
/// is ever code.
pub const SCHEMA: &str = r#"
_AXIS = @AXIS@
_AXIS_UNIT = @UNIT@
_TOL = @TOL@
_REORDER = @REORDER@

@_finite
def _feature_order(metadata):
    # Which value of the row belongs to each fitted channel, or a refusal.
    if not isinstance(metadata, dict):
        raise ValueError('MissingFeatureMetadata: expected a dictionary')
    axis = metadata.get('XAxis')
    if axis is None:
        raise ValueError('MissingFeatureMetadata: XAxis')
    axis = [axis] if isinstance(axis, (str, bytes)) or not hasattr(axis, '__iter__') else list(axis)
    unit = metadata.get('XAxisUnits')
    if _AXIS_UNIT is not None and unit is None:
        raise ValueError('MissingFeatureMetadata: XAxisUnits')
    if len(axis) != N_FEATURES:
        raise ValueError('FeatureAxis: expected one coordinate per channel')
    if any(isinstance(v, bool) or not isinstance(v, Real) or not math.isfinite(v) for v in axis):
        raise ValueError('FeatureAxis: expected finite numbers')
    axis = [float(v) for v in axis]
    incoming = sorted(range(N_FEATURES), key=axis.__getitem__)
    if any(axis[j]-axis[i] <= 2*_TOL for i,j in zip(incoming, incoming[1:])):
        raise ValueError('FeatureAxis: ambiguous coordinates')
    if unit is not None and (not isinstance(unit, str) or not unit):
        raise ValueError('FeatureUnits: expected one unit name')
    order = list(range(N_FEATURES))
    if _REORDER:
        for i,j in zip(sorted(range(N_FEATURES), key=_AXIS.__getitem__), incoming):
            order[i] = j
    if any(abs(axis[j]-_AXIS[i]) > _TOL for i,j in enumerate(order)):
        raise ValueError('FeatureAxis: not the axis of the calibration')
    if _AXIS_UNIT is not None and _AXIS_UNIT != unit:
        raise ValueError('FeatureUnits: not the unit of the calibration axis')
    return order

def _align(row, order):
    values = list(row)
    if len(values) != N_FEATURES:
        raise ValueError(f'Expected {N_FEATURES} input columns')
    return [values[i] for i in order]

def @OPERATION@(row, metadata):
    return _ordered(_align(row, _feature_order(metadata)))

def @OPERATION@_many(rows, metadata):
    order = _feature_order(metadata)
    return [_ordered(_align(row, order)) for row in rows]
"#;

pub const ASSESS: &str = r#"
@_finite
def assess(row@ARGS@):
    """Return output and calibration-relative diagnostics for one raw spectrum."""
    x = _prepare(@ROW@)
    z = _checked([(v-c)/s for v,c,s in zip(x, _DMean, _DScale)])
    p, a = len(z), len(_DScoreScale)
    scores = _checked([math.fsum(z[i]*_DProjection[j*p+i] for i in range(p)) for j in range(a)])
    residual = list(z)
    for j, score in enumerate(scores):
        for i in range(p):
            residual[i] -= score*_DLoadings[j*p+i]
    t2 = math.fsum((t/s)**2 for t,s in zip(scores, _DScoreScale))
    q = math.fsum((r*s)**2 for r,s in zip(residual, _DScale))
    centered = [t-c for t,c in zip(scores, _DCenter)]
    h = 1.0/@N@ + math.fsum(math.fsum(centered[i]*_DLeverageMap[j*a+i]
                                      for i in range(a))**2 for j in range(a))
    _checked([t2, q, h])
    lt, lq, lh = _DLimits
    return dict(output=_finish(x), t2=t2, q=q, leverage=h,
                t2_limit=lt, q_limit=lq, leverage_limit=lh,
                t2_flag=t2>lt, q_flag=q>lq, leverage_flag=h>lh,
                outside_domain=t2>lt or q>lq or h>lh)
"#;

/// How verify.py reads the four header lines: without labels, or
/// ([`super::Schema`]) as the metadata of the rows.
pub const HEADER: [&str; 2] = [
    r#"    for key, line in zip(("FeatureNames", "XAxis", "XAxisUnits", "FeatureUnits"), lines):
        if key != line:
            raise ValueError(f"{file} expected {key}")
"#,
    r#"    metadata = {}
    for key, line in zip(("FeatureNames", "XAxis", "XAxisUnits", "FeatureUnits"), lines):
        label, *values = line.split("\t")
        if key != label:
            raise ValueError(f"{file} expected {key}")
        if values and key == "XAxis":
            metadata[key] = [float(v) for v in values]
        elif values:
            decoded = [bytes.fromhex(v).decode("utf-8") for v in values]
            metadata[key] = decoded[0] if key == "XAxisUnits" else decoded
"#,
];

pub const VERIFY: &str = r#""""Check this local PATworks export against WebAssembly. No installed packages required."""
import importlib.util
import math
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("Calibration", HERE / "Calibration.py")
model = importlib.util.module_from_spec(spec)
spec.loader.exec_module(model)
P, Q = @P@, @Q@
ABS, REL = @ABS@, @REL@
GAPS = @GAPS@


def verify(file, count, rejection):
    lines = (HERE / file).read_text(encoding="utf-8").splitlines()
    if len(lines) != 4 + count:
        raise ValueError(f"{file} expected {count} check rows")
@HEADER@    largest = 0.0
    for i, line in enumerate(lines[4:], 1):
        values = [float(v) for v in line.split("\t")]
        if len(values) != P + (0 if rejection else Q) or not all(map(math.isfinite, values[P:])) \
                or not all(math.isfinite(v) or (GAPS and (math.isnan(v) or rejection)) for v in values[:P]):
            raise ValueError(f"{file} invalid check row {i}")
        row = values[:P]
        try:
            actual = model.@OPERATION@(row@META@)
@EXTRA@        except ValueError as exc:
            if rejection and str(exc).split(":")[0] == rejection:
                for other in (@OTHERS@,):
                    try:
                        other()
                    except ValueError as again:
                        if str(again).split(":")[0] == rejection:
                            continue
                        raise
                    raise ValueError(f"{file} row {i} was accepted by another operation")
                continue
            raise ValueError(f"{file} row {i} unexpectedly rejected: {exc}") from exc
        if rejection:
            raise ValueError(f"{file} row {i} should have failed with {rejection}")
        if len(actual) != Q:
            raise ValueError(f"{file} row {i} expected {Q} outputs")
        for j, (got, expected) in enumerate(zip(actual, values[P:]), 1):
            delta = abs(got - expected)
            limit = ABS + REL * abs(expected)
            if not math.isfinite(got) or not math.isfinite(delta) or delta > limit:
                raise ValueError(f"{file} row {i} output {j}: WebAssembly {expected:.17g}, "
                                 f"Python {got:.17g}, absolute error {delta:.5g}, limit {limit:.5g}")
            largest = max(largest, delta)
    result = f"rejected with {rejection}" if rejection else f"max absolute error {largest:.6g}"
    print(f"PASS {file} ({count} rows) {result}")


if __name__ == "__main__":
@CHECKS@"#;
