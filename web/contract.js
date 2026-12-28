/**
 * The contract of every pipeline step and model: what each learns, from what,
 * what it needs per row, and which routes take it. Plain data and pure
 * functions; this file imports nothing, so patworks.js, the page and the Node
 * checks (tools/check_contract.mjs) read the same table.
 *
 * STEPS and MODELS declare the parts, ROUTES the functions that fit or refit
 * them, REFUSALS why a route does not take a step. planOf(template, route)
 * puts the four together: the first refusal, or how the route runs the
 * pipeline. resolvePlan in patworks.js throws the refusal.
 *
 * What the engine (Rust) uses is the engine's to say: a Rust test writes the
 * same facts from the engine's own functions to
 * crates/patworks-core/tests/fixtures/step_facts.json, and check_contract.mjs
 * compares them with STEPS, and tests the flags by behaviour.
 */

// ------------------------------------------------------------------ steps

/**
 * One entry per step of the engine. A field is a value, or a function of the
 * step (canonical option names) where an option changes it.
 *
 *   item        how the engine's chain holds it: "plain", "selector",
 *               "filter", "smoother", "prep", "pca", "composite" (a
 *               ColumnTransformer or FeatureUnion: branches of steps),
 *               "later" for a step of a later family (and a GroupCenter with
 *               a groupField), which patworks.js fits between the engine's
 *               chains (families.js), or
 *               "augmenter" for an augmenter of pw.augmentation, which no
 *               chain holds
 *   module      "start", "extra" or "more": where its fitting code is
 *   learns      from the rows it is fitted on: "none", "x", or "y" (the
 *               spectra and the response). "x" may be cautious (MSC with a
 *               reference), never the reverse
 *   response    "none", or of a step that learns y "numeric" or "labels" (the
 *               classes of the rows: it stands before a classifier only)
 *   responses   how many it then takes together: 1, SO_FAR (several in
 *               PATworks, one here) or "several"
 *   rows        whether it reads the rows' groups: [{ field: "group", at:
 *               "fit" or "fit+predict" }]
 *   columns     the columns about the samples it reads, by name; the step says
 *               so when data lack one. columnsAt: "fit" where it reads none of
 *               new rows, else "fit+predict"
 *   missing     "refuses" or "accepts" spectra with NaN, as the first step;
 *               "em" for a pca() that imputes, which no route takes yet
 *   holdsFittedModel  it carries a model fitted before, on all its rows
 *   nuisance    options that are matrices, passed beside the JSON
 *   output      "same" columns, a fixed "subset", a "chosen" (learned)
 *               subset, or new "features", which stand at no wavelength
 *   axis        "kept", or "gone" where no output has a wavelength any more
 *   mixesRows   the output of a row depends on the rows beside it
 *   asEngines   of a step that one of its options makes "later": what it is
 *               without that option, for the advice of a refusal; else null
 *
 * A composite has `branches`, and every field that is not in the table is the
 * strongest of its branches' steps: it learns when one of them does.
 *
 * Only a step with learns "none" and without mixesRows may run once before
 * the folds of a cross-validation (leadingSteps).
 */
const DEFAULTS = { item: "plain", module: "start", learns: "none", response: "none", responses: 1, rows: [], columns: [], columnsAt: "fit+predict", missing: "refuses", holdsFittedModel: false, nuisance: [], output: "same", axis: "kept", mixesRows: false, asEngines: null };

const SO_FAR = "one so far";

const is = (value, text) => typeof value === "string" && value.toLowerCase() === text;
/** Whether an option was given: a list, a matrix ({ rows, ... }) or a dataset counts when it is not empty. */
const given = (value) => value !== undefined && value !== null && (typeof value !== "object" || (value.length ?? value.rows ?? 1) > 0);
const acrossRows = (s) => s.dimension === 1;
/** A smoothing parameter chosen by GCV or CV on the calibration rows. */
const tuned = (s) => ((is(s.lambda, "gcv") || is(s.lambda, "cv")) && is(s.lambdaScope, "calibration") ? "x" : "none");
const group = (at) => [{ field: "group", at }];
const byGroupField = (s) => (given(s.groupField) && s.groupField !== "" ? group("fit") : []);
/** The column that a GroupCenter reads instead of the dataset's groups; undefined or null for none. */
const centredBy = (s) => s.groupField ?? s.metadataField;

const rowwise = {};
const learned = { learns: "x" };
const scaler = { module: "extra", learns: "x" };
const smoother = { item: "smoother", module: "extra" };
const selector = { item: "selector", module: "extra", learns: "y", response: "numeric", responses: SO_FAR, output: "chosen" };
/** A selector whose supporting model is a plsda(): it learns the classes. */
const onClasses = (s) => inAnyCase(s.supportModel, "op") === "plsda";
const responseFilter = { item: "filter", module: "extra", learns: "y", response: "numeric", responses: "several" };
const composite = { item: "composite", module: "extra", output: "features" };
/**
 * A step of a later family that keeps the columns and learns from the spectra;
 * what differs is said beside it. One that learns from the reference values
 * says both `learns: "y"` and `response: "numeric"`: without the second it
 * would be let into a route that has none, and it does not get them.
 */
const laterStep = { item: "later", module: "more", learns: "x" };
const ifEmpty = (option, yes, no) => (s) => (given(s[option]) ? no : yes);

export const STEPS = {
  SNV: rowwise,
  MSC: learned,
  EMSC: learned,
  SavGol: { mixesRows: acrossRows },
  NorrisWilliamsDerivative: rowwise,
  PolynomialBaseline: rowwise,
  LinearBaseline: rowwise,
  VectorNormalizer: rowwise,
  RangeNormalizer: rowwise,
  StandardScaler: learned,
  ParetoScaler: learned,
  MeanCenter: learned,
  NonNegativeClip: rowwise,
  MeanFilter: rowwise,
  MedianFilter: rowwise,
  IntensityConverter: rowwise,
  RangeSelector: { output: "subset" },
  IndexSelector: { output: "subset" },
  AsLS: rowwise,
  ArPLS: rowwise,
  AirPLS: rowwise,
  WhittakerFilter: { learns: tuned },
  RNV: rowwise,
  RubberbandBaseline: rowwise,
  HampelFilter: rowwise,
  BandNormalizer: rowwise,
  PeakNormalizer: rowwise,
  MinMaxScaler: scaler,
  VastScaler: scaler,
  PoissonScaler: scaler,
  BlockScaler: scaler,
  FeatureModeScaler: { module: "extra", learns: (s) => (s.scaling === undefined || s.scaling === null || is(s.scaling, "none") ? "none" : "x") },
  PQN: { module: "extra", learns: ifEmpty("reference", "x", "none") },
  SubsetSNV: { module: "extra" },
  CenteredVectorNormalizer: { module: "extra" },
  ConstantBaseline: { module: "extra" },
  ReferenceBaseline: { module: "extra" },
  SplineBaseline: smoother,
  IModPolyBaseline: smoother,
  SNIPBaseline: smoother,
  TopHatBaseline: smoother,
  GaussianSmoother: smoother,
  LOWESSSmoother: smoother,
  PSplineSmoother: { ...smoother, learns: tuned },
  ModifiedSincFilter: { ...smoother, mixesRows: acrossRows },
  WaveletDenoiser: smoother,
  // It drops the columns at the ends its window does not reach, or pads them with NaN.
  SIMCADerivative: { ...smoother, output: (s) => (is(s.paddingMode, "nan") ? "same" : "subset") },
  EISC: { ...smoother, learns: ifEmpty("constituentSpectra", "y", "x"), response: ifEmpty("constituentSpectra", "numeric", "none"), responses: "several" },
  OPLEC: { ...smoother, learns: "y", response: "numeric" },
  SpectralBandFeatures: { ...smoother, output: "features", axis: "gone" },
  BackgroundFit: smoother,
  BEADS: smoother,
  VSN: { ...smoother, learns: "x" },
  FoldPLSSelector: { ...selector, responses: "several", response: (s) => (onClasses(s) ? "labels" : "numeric") },
  IntervalPLSSelector: selector,
  CARSSelector: { ...selector, responses: 1, rows: byGroupField },
  MCUVESelector: { ...selector, responses: "several", rows: byGroupField },
  SPASelector: { ...selector, learns: "x", response: "none" },
  CovSelSelector: { ...selector, responses: "several" },
  RecursivePLSSelector: { ...selector, responses: 1 },
  OSC: responseFilter,
  OPLSFilter: responseFilter,
  DirectOrthogonalization: responseFilter,
  EPO: { item: "filter", module: "extra", learns: "x", nuisance: ["xExternal"] },
  GLSW: {
    item: "filter",
    module: "extra",
    learns: ifEmpty("xExternal", "x", "none"),
    rows: (s) => (is(s.mode, "grouped") && !given(s.xExternal) ? group("fit") : []),
    nuisance: ["xExternal", "xReference"],
  },
  // With a column of its own (groupField) it is fitted as the steps of the later families are, which see the columns about the samples.
  GroupCenter: { item: (s) => (given(centredBy(s)) ? "later" : "prep"), module: "extra", learns: "x", rows: (s) => (given(centredBy(s)) ? [] : group(is(s.mode, "centroid") ? "fit" : "fit+predict")), columns: (s) => (given(centredBy(s)) ? [centredBy(s)] : []), columnsAt: (s) => (is(s.mode, "centroid") ? "fit" : "fit+predict"), asEngines: (s) => (given(centredBy(s)) ? declared({ op: "GroupCenter", mode: s.mode }) : null) },
  FittedImputer: { item: "prep", module: "extra", learns: "x", missing: "accepts" },
  // The VIP of a fitted PLS, its variables fixed; SR computes its ratios on the rows it is fitted on.
  VIPSelector: { item: "prep", module: "extra", holdsFittedModel: true, output: "subset" },
  SRSelector: { item: "prep", module: "extra", learns: "x", holdsFittedModel: true, output: "chosen" },
  // Scores of the rows, refitted with everything after it.
  PCA: { item: "pca", module: "extra", learns: "x", missing: (s) => (is(s.missingX, "em") ? "em" : "refuses"), output: "features", axis: "gone" },
  ColumnTransformer: composite,
  FeatureUnion: composite,
  // The steps of the later families (docs/ADDING_A_FAMILY.md), e.g. `Name: { ...laterStep, output: "features", axis: "gone" },`,
  // each under the line of its family:
  // ---- robust
  RobustPCA: { ...laterStep, output: "features", axis: "gone" },
  // ---- explain
  // ---- impute
  PCAImputer: { ...laterStep, missing: "accepts" },
  // Its designed set is xExternal, or the rows it is fitted on.
  LoadingSpaceStandardization: { ...laterStep, module: "extra", learns: ifEmpty("xExternal", "x", "none"), nuisance: ["xExternal"], columns: (s) => [s.temperatureField ?? "Temperature", ...(given(s.xExternal) ? [] : [s.sampleIDField ?? "SampleID"])] },
  // (What a function of one's own learns from the rows it gets is not known; the helpers take each row by itself.)
  MetadataFunctionTransformer: { ...laterStep, module: "start", learns: (s) => (typeof s.func === "string" ? "none" : "x"), output: (s) => (s.preserveFeatures === false ? "features" : "same"), axis: (s) => (s.preserveFeatures === false ? "gone" : "kept"), columns: (s) => Object.values(typeof s.metadataFields === "string" ? [s.metadataFields] : (s.metadataFields ?? [])) },
  // ---- svm
  // ---- projection
  RotatedPCA: { ...laterStep, output: "features", axis: "gone" },
  SparsePCA: { ...laterStep, output: "features", axis: "gone" },
  KernelPCA: { ...laterStep, output: "features", axis: "gone" },
  // ---- maps
  UMAP: { ...laterStep, output: "features", axis: "gone" },
  // ---- multiway
  // ---- imaging
  // ---- trees
  // ---- regression
};

/** Other names the engine reads. */
const ALIASES = {
  savitzkygolay: "SavGol",
  sg: "SavGol",
  norriswilliams: "NorrisWilliamsDerivative",
  detrend: "PolynomialBaseline",
  whittaker: "WhittakerFilter",
  rubberband: "RubberbandBaseline",
  hampel: "HampelFilter",
};
const names = new Map([...Object.entries(ALIASES), ...Object.keys(STEPS).map((name) => [name.toLowerCase(), name])]);
/** PATworks' package of a step (the engine reads VIPSelector and SRSelector under either of the first two). */
const HOMES = { selector: ["featureSelection"], composite: ["compose"], pca: ["decomposition"], later: ["preprocessing", "featureSelection", "decomposition", "compose", "adaptation"] };
const homes = (name) => (STEPS[name].holdsFittedModel ? ["preprocessing", "featureSelection"] : (HOMES[STEPS[name].item] ?? ["preprocessing"]));

/** The table's name of a step's `op` in any spelling the engine reads (alias, case, PATworks' package), or null. */
export function stepName(op) {
  const text = String(op ?? "");
  const [, area, bare] = /^(?:patworks\.(preprocessing|featureSelection|decomposition|compose|adaptation)\.)?(.*)$/s.exec(text);
  const name = names.get(bare.toLowerCase());
  return name && (!area || homes(name).includes(area)) ? name : null;
}

const OPTION_NAMES = new Map(["branches", "constituentSpectra", "dimension", "groupField", "lambda", "lambdaScope", "metadataField", "metadataFields", "missingX", "mode", "paddingMode", "preserveFeatures", "reference", "sampleIDField", "scaling", "supportModel", "temperatureField", "xExternal", "xReference"].map((key) => [key.toLowerCase(), key]));

/**
 * `step` with the table's name and option names, whatever spelling it has:
 * { op, ...options }, op null for a name the engine does not know. Of an
 * option given in two spellings the engine reads the first; the smoothers'
 * reader takes the first that is not null.
 */
export function canonicalStep(step) {
  const { op, version: _, ...options } = step ?? {};
  const name = stepName(op);
  const skipsNull = name !== null && STEPS[name].item === "smoother";
  const out = { op: name };
  for (const [key, value] of Object.entries(options)) {
    const canonical = OPTION_NAMES.get(key.toLowerCase()) ?? key.slice(0, 1).toLowerCase() + key.slice(1);
    if (canonical !== "op" && !Object.hasOwn(out, canonical) && !(skipsNull && value === null)) out[canonical] = value;
  }
  return out;
}

/** The value of `object` under `key` in any case. */
const inAnyCase = (object, key) => Object.entries(object ?? {}).find(([k]) => k.toLowerCase() === key)?.[1];
/** A step of a branch, whichever key names it (the engine reads step, op or kind). */
const branchStep = (step) => (step && typeof step === "object" && typeof step.op !== "string" ? { ...step, op: inAnyCase(step, "step") ?? inAnyCase(step, "op") ?? inAnyCase(step, "kind") } : step);

/** The branches of a composite step, as { name, steps }: steps is [] for one that passes its columns on or drops them. */
export function branchesOf(step) {
  const s = canonicalStep(step);
  if (s.op === null || STEPS[s.op].item !== "composite" || !Array.isArray(s.branches)) return [];
  return s.branches.map((b) => {
    const steps = inAnyCase(b, "steps");
    return { name: String(inAnyCase(b, "name") ?? ""), steps: Array.isArray(steps) ? steps.map(branchStep) : [] };
  });
}

/** Call visit(step, branch) for every step in order, those of a composite's branches after it; branch is "" outside one, `outer__inner` when nested. */
export function walkSteps(steps, visit, branch = "") {
  for (const step of steps) {
    visit(step, branch);
    for (const b of branchesOf(step)) walkSteps(b.steps, visit, inside(branch, b.name));
  }
}
const inside = (branch, name) => (branch ? `${branch}__${name}` : name);

/** The fields a composite has from its branches: of each the strongest. */
function fromBranches(branches) {
  const steps = branches.flatMap((b) => b.steps);
  const strongest = (key, ...order) => order[Math.max(0, ...steps.map((s) => order.indexOf(s[key])))];
  const rows = steps.flatMap((s) => s.rows);
  return {
    learns: strongest("learns", "none", "x", "y"),
    response: strongest("response", "none", "numeric", "labels"),
    rows: rows.length ? group(rows.some((f) => f.at === "fit+predict") ? "fit+predict" : "fit") : [],
    columns: [...new Set(steps.flatMap((s) => s.columns))],
    holdsFittedModel: steps.some((s) => s.holdsFittedModel),
    nuisance: [...new Set(steps.flatMap((s) => s.nuisance))],
    axis: strongest("axis", "kept", "gone"),
    mixesRows: steps.some((s) => s.mixesRows),
  };
}
/** The same fields of a composite itself, without its branches. */
const WITHOUT_BRANCHES = fromBranches([]);

/**
 * The declaration of a step with its options applied: every field of the
 * table, `op` (the table's name) and `as` (the name as it was given), and of a
 * composite `branches`: [{ name, steps: their declarations }]. An unknown step
 * passes as a plain one that learns: the engine refuses it in fit, with the
 * steps it knows.
 */
export function declared(step) {
  const s = canonicalStep(step);
  const entry = { ...DEFAULTS, ...(s.op === null ? learned : STEPS[s.op]), ...(isAugmenter(step) ? { item: "augmenter" } : {}) };
  for (const key in entry) if (typeof entry[key] === "function") entry[key] = entry[key](s);
  entry.op = s.op;
  entry.as = String(step?.op ?? "");
  if (entry.item !== "composite") return entry;
  const branches = branchesOf(step).map((b) => ({ name: b.name, steps: b.steps.map(declared) }));
  return { ...entry, ...fromBranches(branches), branches };
}

/**
 * Declared steps and those of their branches, in order: [{ s, at, branch }],
 * `at` the position of the step it stands in. A composite itself comes first,
 * with what it does on its own.
 */
function everyStep(steps, branch = "", at = null) {
  return steps.flatMap((s, k) => {
    const top = at ?? k;
    if (!s.branches) return [{ s, at: top, branch }];
    return [{ s: { ...s, ...WITHOUT_BRANCHES }, at: top, branch }, ...s.branches.flatMap((b) => everyStep(b.steps, inside(branch, b.name), top))];
  });
}

/** Augmenters (pw.augmentation.*) are objects of a class of their own, which says so. */
const isAugmenter = (step) => step?.augmenter === true;

const isSelector = (s) => s.item === "selector" || s.holdsFittedModel;
const isFilter = (s) => s.item === "filter";
const isSmoother = (s) => s.item === "smoother";
const isPrep = (s) => s.item === "prep" && !s.holdsFittedModel;
const isChained = (s) => s.item !== "plain";
const isLater = (s) => s.item === "later";
/** A step whose outputs stand at no wavelength of the data. */
const isFeatures = (s) => s.output === "features";
/** PCA and the composites (band features are a smoother). */
const isCompound = (s) => s.item === "pca" || s.item === "composite";
const shownName = (s) => (s.item === "pca" ? "pca()" : s.op === "ColumnTransformer" ? "columnTransformer()" : s.op === "FeatureUnion" ? "featureUnion()" : s.op);
/** What makes a GroupCenter with a groupField one of the engine's steps, for the end of a refusal by a route that takes that one (`other`). */
const withGroups = (other) => (other ? " Without groupField it is one of the engine's steps, and reads the dataset's groups, which withGroups() makes of a column." : "");
const onlyPlain = (s) => (isSmoother(s) ? s.op : s.as);
const bare = (s) => s.as.replace(/^patworks\.(preprocessing|featureSelection)\./, "");

/**
 * How many of the first `steps` the routes that refit apply once to all rows
 * instead of in every fold: those that treat every spectrum by itself and
 * learn nothing from the others. Plain steps and smoothers only: a composite
 * or a filter judges the rows it is fitted on. The variables stay as they
 * are, or are cut by a plain selector where no later step holds spectra on
 * the variables of the data. As the engine's own loops (SplitChain).
 */
export function leadingSteps(steps) {
  const facts = steps.map(declared);
  const held = facts.map((s) => s.nuisance.length > 0).lastIndexOf(true);
  const learns = facts.findIndex((s, k) => s.learns !== "none" || s.mixesRows || !(s.output === "same" ? !isChained(s) || isSmoother(s) : s.output === "subset" && !isChained(s) && k > held));
  return learns < 0 ? facts.length : learns;
}

// ------------------------------------------------------------------ models

/**
 * One entry per model.
 *
 *   kind       "regression", "classifier" or "detector" (a boundary around
 *              the spectra: inside or outside, so there is no value to score)
 *   module     where its fitting code is: "start", "extra" or "more"
 *   response   "numeric", "labels" or "none" (a mixture model with a fixed library)
 *   responses  as of a step
 *   missing    "accepts" when it fits spectra with NaN itself, as the first
 *              part of a pipeline (missingX: "em"); else it refuses them
 *   path       "components" when one cross-validation gives every count (not
 *              after "em": every count has an imputation of its own)
 *   engine     its name in the engine's cross-validation loops; a model
 *              without one is refitted in every fold
 *   library    whether its variables are fixed by given pure spectra
 */
const extraModel = { kind: "regression", module: "extra", response: "numeric", responses: 1 };
const classifier = { kind: "classifier", module: "extra", response: "labels", responses: 1 };
/** The models of the later families: refitted in every fold. */
const laterRegressor = { ...extraModel, module: "more" };
const laterClassifier = { ...classifier, module: "more" };
const laterDetector = { ...laterRegressor, kind: "detector", response: "none" };
const imputes = (m) => m.missingX === "em";
/** `value` of a model that does not impute. */
const unlessImputing = (value) => (m) => (imputes(m) ? null : value);
/** pls() and plsda(), which can impute gaps while they are fitted. */
const imputing = (engine) => ({ missing: (m) => (imputes(m) ? "accepts" : "refuses"), path: unlessImputing("components"), engine: unlessImputing(engine) });
const mixture = { ...extraModel, responses: "several", response: (m) => (m.pureSpectra ? "none" : "numeric"), library: (m) => Boolean(m.pureSpectra) };

export const MODELS = {
  pls1: { kind: "regression", module: (m) => (m.algorithm || m.storeCovariance || imputes(m) ? "extra" : "start"), response: "numeric", responses: "several", ...imputing("pls") },
  pcr: { kind: "regression", module: "start", response: "numeric", responses: "several", path: "components", engine: "pcr" },
  mlr: { kind: "regression", module: "start", response: "numeric", responses: "several", engine: "mlr" },
  plsda: { ...classifier, ...imputing("plsda") },
  simca: classifier,
  knn: classifier,
  discriminantAnalysis: classifier,
  knnRegression: { ...extraModel, responses: "several" },
  cls: mixture,
  pacls: mixture,
  HuberPLS: extraModel,
  KernelPLS: { ...extraModel, responses: "several" },
  LocallyWeightedPLS: { ...extraModel, responses: "several" },
  LSSVM: { ...extraModel, responses: "several" },
  SPORT: extraModel,
  // The models of the later families (docs/ADDING_A_FAMILY.md), each under the line of its family:
  // ---- envelope
  PredictorEnvelope: laterRegressor,
  // ---- robust
  RobustPLS: laterRegressor,
  // ---- explain
  // ---- impute
  // ---- svm
  SVR: { ...laterRegressor, responses: SO_FAR },
  SVMDA: laterClassifier,
  OneClassSVM: laterDetector,
  // ---- projection
  // ---- maps
  // ---- multiway
  NPLS: laterRegressor,
  // ---- imaging
  // ---- trees
  GradientBoostingRegressor: laterRegressor,
  RandomForestRegressor: laterRegressor,
  GradientBoostingClassifier: laterClassifier,
  RandomForestClassifier: laterClassifier,
  // ---- regression
  GaussianProcess: laterRegressor,
};

/** The models a pipeline may end with, and those the refitting workflows take, for messages. (Those of the later families are too many to name: the Library has them all.) */
export const REGRESSION_MODELS = "pls(), pcr(), mlr(), knnRegression(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm(), sport(), cls(), pacls() or another regression model of the Library";
export const PIPELINE_MODELS = "pls(), pcr(), mlr(), knnRegression(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm(), sport(), plsda(), simca(), knn(), discriminantAnalysis(), cls(), pacls() or another model of the Library";

const LATENT = ["pls1", "pcr", "mlr"];
const CALIBRATED = ["knnRegression", "cls", "pacls"];
/** pw.predictionEnsemble(): a template of templates. */
MODELS.PredictionEnsemble = { ...extraModel, responses: "several", kind: "ensemble" };

const isLatent = (m) => LATENT.includes(m.op);
const isClass = (m) => m.kind === "classifier";
const isDetector = (m) => m.kind === "detector";

/** The declaration of a model step (or of none), its options applied. */
export function declaredModel(step) {
  const entry = { op: step?.op ?? null, ...MODELS[step?.op] };
  for (const key in entry) if (typeof entry[key] === "function") entry[key] = entry[key](step);
  return entry;
}

// ------------------------------------------------------------------ refusals

const unsupported = { code: "UNSUPPORTED_PIPELINE", id: null };
const invalid = { code: "INVALID_OPTION", id: null };
const FITTED = "patworks:modelSelection:FittedTemplate";
const CLASS_SELECTOR = "foldPLSSelector with a plsda() as its supportModel";
/** Whether a route on class labels gives them to its steps. */
const givesClasses = (where) => where !== "screenPLSDA";
/** The selector to use instead: a route on the spectra alone takes the one that learns no response. */
const refitted = (m, where) => (m.op === null || (m.response === "labels" && !givesClasses(where)) ? "spaSelector, which learns no response and" : m.response === "labels" ? `${CLASS_SELECTOR}, which` : "foldPLSSelector, which");
const fittedModel = (code, id = FITTED) => ({
  reason: "fitted-model",
  applies: (s) => s.holdsFittedModel,
  code,
  id,
  message: (s, m, where) => `Every model and pipeline step must be unfitted in ${where}: ${s.as} holds a PLS model fitted on all its data, so its selection would see the held-out or calibration rows. Use ${refitted(m, where)} is refitted on each training fold. (${FITTED})`,
  upstream: true,
  opens: null,
});
/** The engine's own words, for the models its loops cross-validate. */
const fittedModelInFolds = (id) => ({
  ...fittedModel("CV_FAILED", id),
  applies: (s, m) => s.holdsFittedModel && isLatent(m),
  message: (s) => `Every model and pipeline step must be unfitted before cross-validation: ${s.op} holds a PLS model fitted on all its data, so its selection would see the held-out rows. Use FoldPLSSelector, which is refitted on each training fold. (${FITTED})`,
});
/** Before a classifier: the steps that learn from numbers, and what to use instead. */
const filterOnClasses = (s, m, where) =>
  `${s.as} is not available in ${where}: it learns its directions from a numeric response, and a ${m.op}() pipeline is fitted on class labels. EPO and GLSW (which learn no response) may stay; OSC, OPLSFilter and DirectOrthogonalization work in pipelines ending with ${REGRESSION_MODELS}, with fit, predict, crossValidate, gridSearch, permutationTest and nestedValidate.`;
const selectorOnClasses = (s, m, where) =>
  `${s.as} is not available in ${where}: it learns which variables to keep from a numeric response, and a ${m.op}() pipeline is fitted on class labels (PATworks refuses text labels as its response), so here it would select from the dataset's reference values, which the classifier never sees. Use ${givesClasses(where) ? `${CLASS_SELECTOR}, which learns the classes, or ` : ""}spaSelector (it learns no response), or select the variables first (carsSelect, mcuveSelect, covSel or recursivePLS on a response you choose) and keep them with selectFeatures.`;
/** A selector that learns which variables to keep from the numeric references. */
const learnsSelection = (s) => isSelector(s) && s.response === "numeric";
const learnsReferences = (rest) => (s) =>
  `selectSamples measures the spectra alone, but ${onlyPlain(s)} learns from the reference values: fitted on every candidate row, the references of the rows that end up as test rows would shape the split. Leave it out of steps${rest(s)}.`;

/** preprocess() has no reference values; the other steps it refuses are fitted in the extras' chain, which it does not run. */
const inPreprocess = (s) => (s.response === "numeric" ? "no-response" : "chain");

/**
 * Why a route does not take a step.
 *
 *   reason    what kind of reason, for the user: "fitted-model", "labels",
 *             "classes", "no-response", "columns", "rows", "samples", "keeps-model", "missing",
 *             "features", "chain", "family", "augmenter", "map"
 *   applies   (step, model, branch) => boolean, on declarations; branch is ""
 *             outside a composite
 *   code, id  of the PatworksError
 *   message   (step, model, where, other), `other` whether the route takes
 *             what `asEngines` of the step says
 *   upstream  whether PATworks refuses it too
 *   opens     the work package that would open it (docs of the port), or null
 *             when the refusal stays (these three may depend on the step and the route)
 *   by        "engine" when the engine raises it during the fit: declared
 *             here, never thrown by resolvePlan
 */
export const REFUSALS = {
  /** PATworks takes an augmenter with a seed in a pipeline; here it is applied first, on purpose. */
  augmenter: {
    ...unsupported,
    reason: "augmenter",
    applies: (s) => s.item === "augmenter",
    message: (s, _, where) => `${s.as} is an augmenter, not a step of ${where}: augment the calibration data first with await pw.augmentation.augment(dataset, augmenters), then fit or cross-validate on it.`,
    upstream: false,
    opens: null,
  },

  /** A t-SNE map moves the samples it is made of, so there is nothing to apply to the rows of a prediction or a fold. */
  mapInSteps: {
    ...unsupported,
    id: "patworks:decomposition:TransductiveEmbedding",
    reason: "map",
    applies: (s) => /(^|\.)TSNE$/i.test(s.as),
    message: (_, __, where) => `t-SNE is no step of ${where}: it cannot place new samples on its map. Call await pw.tsne(dataset) for the map alone, or take the step pw.umap(), which can. (patworks:decomposition:TransductiveEmbedding)`,
    upstream: true,
    opens: null,
  },

  /** The steps around it take complete spectra only. */
  gapsInPca: {
    code: "INVALID_STEP",
    id: "MATLAB:validators:mustBeFinite",
    reason: "missing",
    applies: (s) => s.item === "pca" && s.missing === "em",
    message: () => `pca() with missingX: "em" cannot be a step yet: the steps before and after it take complete spectra only. Fill the gaps in the first step (fittedImputerStep), or fit it on its own with pw.pca(...).fit(dataset). (MATLAB:validators:mustBeFinite)`,
    upstream: false,
    opens: "A3",
  },

  /** A plsda() fitted on numbers would take every value for a class; PATworks refuses those that are no whole numbers. */
  classesForNone: {
    ...unsupported,
    reason: "classes",
    applies: (s, m) => s.response === "labels" && !isClass(m),
    message: (s, m, where) => `${s.as} with a plsda() as its supportModel learns from class labels, and ${where === "a pipeline" ? "a pipeline that ends with no classifier" : where} has none. Put it before plsda(), simca(), knn(), discriminantAnalysis() or another classifier${m.op === null ? "" : ", or give it a pls() as its supportModel"}.`,
    upstream: true,
    opens: null,
  },

  // ---- before a model, refused when the pipeline is built
  /** PATworks' Pipeline gives every step of a classifier the class labels, which these refuse. */
  filterOnLabels: {
    ...unsupported,
    reason: "labels",
    applies: (s, m) => isClass(m) && isFilter(s) && s.response === "numeric",
    message: (s, m) => filterOnClasses(s, m, `${m.op}()`),
    upstream: true,
    opens: null,
  },
  selectorOnLabels: {
    ...unsupported,
    reason: "labels",
    applies: (s, m) => isClass(m) && learnsSelection(s),
    message: (s, m) => selectorOnClasses(s, m, m.op === "plsda" ? "plsda()" : `a ${m.op}() pipeline`),
    upstream: true,
    opens: null,
  },
  smootherOnLabels: {
    code: "INVALID_STEP",
    id: null,
    reason: "labels",
    applies: (s, m) => isClass(m) && isSmoother(s) && s.response === "numeric",
    message: (s, m) => `${s.op} learns from a numeric response, and a ${m.op}() pipeline is fitted on class labels (PATworks refuses text labels as EISC's and OPLEC's response); use it in a regression pipeline${s.op === "EISC" ? ", or give EISC constituentSpectra" : ""}.`,
    upstream: true,
    opens: null,
  },

  // ---- raised by the engine in the fit
  /** domainInvariantPls applies its steps to the target spectra without their groups. */
  groupsInTarget: { code: "INVALID_STEP", id: null, reason: "rows", applies: (s) => s.rows.some((f) => f.at === "fit+predict"), message: () => "Provide one known group ID per row (groups). (patworks:preprocessing:MissingGroupLabels)", upstream: false, opens: "A5", by: "engine" },
  noResponseInPca: { code: "INVALID_STEP", id: "patworks:preprocessing:MissingResponse", reason: "no-response", applies: (s) => s.response === "numeric", message: () => "This projection requires calibration responses Y. (patworks:preprocessing:MissingResponse)", upstream: true, opens: null, by: "engine" },
  /** The library is on the wavelengths. The engine compares widths, which a composite can leave as they were. */
  libraryAfterFeatures: {
    ...unsupported,
    reason: "features",
    applies: (s, m) => m.library === true && isFeatures(s),
    message: (s, m) => `${m.op}() with pureSpectra cannot follow ${shownName(s)}: the pure spectra stand at the wavelengths of the data, and ${shownName(s)} gives computed features. Leave pureSpectra out (the library is then learned from the references), or the step.`,
    upstream: (s) => s.item !== "composite",
    opens: null,
  },
  libraryWidth: { code: "AXIS_MISMATCH", id: "patworks:estimator:FeatureMismatch", reason: "columns", applies: (s, m) => m.library === true && s.output !== "same", message: () => "Pure spectra must match the measured variable width. (patworks:estimator:FeatureMismatch)", upstream: true, opens: null, by: "engine" },

  // ---- a step that holds a fitted model, wherever rows are held out
  fittedInFolds: fittedModelInFolds(null),
  fittedInSearch: fittedModelInFolds(FITTED),
  fittedInRefit: fittedModel("CV_FAILED"),
  fittedInScreen: { ...fittedModel("CV_FAILED"), upstream: false },
  fittedInTemplate: fittedModel("FITTED_TEMPLATE"),

  // ---- lists of steps, and the engine's own loops
  filterInPlsdaSearch: { ...unsupported, reason: "labels", applies: (s) => isFilter(s) && s.response === "numeric", message: filterOnClasses, upstream: true, opens: null },
  fittedInPlsdaSearch: fittedModel("UNSUPPORTED_PIPELINE"),
  selectorInPlsdaSearch: { ...unsupported, reason: "labels", applies: learnsSelection, message: selectorOnClasses, upstream: true, opens: null },
  classesInScreen: {
    ...unsupported,
    reason: "classes",
    applies: (s) => s.response === "labels",
    message: (s, _, where) => `${s.as} with a plsda() as its supportModel is not available in ${where}, whose steps do not see the class labels (a port limitation). plsdaPathSearch() and gridSearch() compare pipelines with it.`,
    upstream: false,
    opens: null,
  },
  /** PATworks' BatchMonitor looks at IsFitted alone, which VIPSelector and SRSelector pass; its held-out distances would then come from rows the selection has seen. */
  fittedInMonitor: { ...fittedModel("UNSUPPORTED_PIPELINE"), upstream: false },
  responseInMonitor: {
    ...unsupported,
    reason: "no-response",
    applies: (s) => s.response === "numeric",
    message: (s, _, where) => `${shownName(s)} is not available in ${where}: it learns from the reference values, and a monitor is fitted on the spectra alone, in PATworks too.${s.op === "EISC" ? " Give EISC constituentSpectra." : isFilter(s) ? " EPO and GLSW learn no reference values." : isSelector(s) ? " SPASelector learns no reference values." : ""}`,
    upstream: true,
    opens: null,
  },
  fittedInMccv: fittedModel("UNSUPPORTED_PIPELINE"),
  /** PATworks takes no step here with a property Model: FoldPLSSelector has one too, though it is refitted. Inside a composite it does not see them. */
  modelInDeletion: {
    ...unsupported,
    id: "patworks:diagnostics:InfluenceRefitPrefix",
    reason: (s) => (s.holdsFittedModel ? "fitted-model" : "keeps-model"),
    applies: (s, _, branch) => s.holdsFittedModel || (s.op === "FoldPLSSelector" && !branch),
    message: (s, _, where) =>
      s.holdsFittedModel
        ? `${s.as} is not available in ${where}: it holds a PLS model fitted on all its data, so the deleted row would still shape its selection. Use foldPLSSelector in a branch, which is refitted without the row. (patworks:diagnostics:InfluenceRefitPrefix)`
        : `${s.as} is not available in ${where}: PATworks takes no step there that keeps a fitted model, this one included although it is refitted without each row. In a branch it runs, there as here: featureUnion([["picked", foldPLSSelector()]]). (patworks:diagnostics:InfluenceRefitPrefix)`,
    upstream: (_, __, branch) => !branch,
    opens: null,
  },

  // ---- the bootstraps
  /**
   * PATworks runs both. The variables of VIPSelector are then the same in every replicate, out-of-bag rows included;
   * SRSelector computes its ratios on the replicate, so PATworks stops where one keeps others than the full fit.
   */
  fittedInBootstrap: {
    ...unsupported,
    reason: "fitted-model",
    applies: (s) => s.holdsFittedModel,
    message: (s, _, where) => `${bare(s)} is not available in ${where}: it holds a PLS model fitted on all its data, so every replicate would use a selection that has seen the rows it leaves out, and the intervals would not show how uncertain that selection is. To take the variables as given, keep them with selectFeatures.`,
    upstream: (s) => s.output === "chosen",
    opens: null,
  },
  selectorInBootstrap: {
    ...unsupported,
    id: "patworks:modelSelection:FeatureIdentity",
    reason: "columns",
    applies: isSelector,
    message: (s) => `${s.as.replace(/^patworks\.featureSelection\./, "")} selects variables from the data, so it chooses different variables in each replicate; the bootstrap needs the same variables in every replicate (fix the variables first, e.g. selectFeatures with the columns it chose). (patworks:modelSelection:FeatureIdentity)`,
    upstream: true,
    opens: null,
  },

  pcaInBootstrap: {
    ...unsupported,
    id: "patworks:modelSelection:Preprocessing",
    reason: "columns",
    applies: (s) => s.item === "pca",
    message: (_, __, where) => `pca() before the model is not available in ${where}: its components turn from replicate to replicate, so the loadings after it cannot be compared; the bootstrap aligns the components of the model itself. Leave pca() out, or bootstrap it with bootstrapPCA. (patworks:modelSelection:Preprocessing)`,
    upstream: true,
    opens: null,
  },

  // ---- the interval searches
  /** PATworks looks into the branches too. */
  fittedInIntervals: {
    ...invalid,
    id: FITTED,
    reason: "fitted-model",
    applies: (s) => s.holdsFittedModel,
    message: (s, _, where) => `Every step before ${where} must be unfitted: ${s.as} holds a PLS model fitted on all its data, so its selection would see the held-out rows. Leave it out: the search chooses the variables. (${FITTED})`,
    upstream: true,
    opens: null,
  },
  /** The engine compares widths, which a composite can leave as they were. */
  featuresInIntervals: {
    ...unsupported,
    reason: "features",
    applies: isFeatures,
    message: (s, _, where) => `${where} searches intervals of wavelengths, and ${shownName(s)} gives computed features, which stand at none. Leave it out, or put the interval in one of its branches (intervalPLSSelector, selectRange).`,
    upstream: (s) => s.item !== "composite",
    opens: null,
  },
  selectorInIntervals: {
    ...invalid,
    reason: "columns",
    applies: isSelector,
    message: () => "The preprocessing of an interval search holds preprocessing steps only (no model, no selector).",
    upstream: true,
    opens: null,
  },
  widthInIntervals: { ...invalid, id: "patworks:modelSelection:IntervalPreprocessingWidth", reason: "columns", applies: (s) => s.output !== "same", message: () => "Interval preprocessing must preserve the original variable count. (patworks:modelSelection:IntervalPreprocessingWidth)", upstream: true, opens: null, by: "engine" },

  // ---- routes that see the spectra alone
  selectedReferences: { ...invalid, reason: "no-response", applies: (s) => s.response === "numeric" && !isSmoother(s), message: learnsReferences(() => " (EPO, GLSW and SPASelector, which learn no references, may stay)"), upstream: true, opens: null },
  smoothedReferences: { ...invalid, reason: "no-response", applies: (s) => s.response === "numeric" && isSmoother(s), message: learnsReferences((s) => `${s.op === "EISC" ? ", or give EISC constituentSpectra" : ""} (the other baselines and smoothers learn no references and may stay)`), upstream: true, opens: null },
  filterInPreprocess: { ...invalid, reason: inPreprocess, applies: isFilter, message: () => "preprocess takes steps that do not need reference values or the extras module; an orthogonal filter (OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW) does: use it in a pipeline.", upstream: (s) => s.response === "numeric", opens: null },
  learnerInPreprocess: {
    ...invalid,
    reason: inPreprocess,
    applies: (s) => isSelector(s) && s.op !== "SPASelector",
    message: () => "preprocess takes steps that do not need reference values; FoldPLSSelector, IntervalPLSSelector, CARSSelector, MCUVESelector, CovSelSelector and RecursivePLSSelector do: put them in a pipeline, or run carsSelect / mcuveSelect / covSel / recursivePLS on their own.",
    upstream: (s) => !s.holdsFittedModel,
    opens: null,
  },
  selectorInPreprocess: {
    ...invalid,
    reason: "chain",
    applies: isSelector,
    message: () => "preprocess does not take selector steps: SPASelector needs no reference values, but runs in the extras module, which preprocess does not wait for. Use pw.spaSelect(dataset, options) (then selectFeatures({ features: result.selected.columns })), or spaSelector() in a pipeline.",
    upstream: false,
    opens: null,
  },
  compoundInPreprocess: {
    ...invalid,
    reason: "features",
    applies: isCompound,
    message: (s) => `preprocess takes the steps of the start module and returns spectra; ${shownName(s)} gives computed features: use await pw.fitSteps([...], dataset), or a pipeline.`,
    upstream: false,
    opens: null,
  },
  smootherInPreprocess: { ...invalid, reason: inPreprocess, applies: isSmoother, message: () => "preprocess takes the steps of the start module; fit SNIPBaseline, EISC and the other steps of their section with await pw.fitStep(step, dataset).", upstream: (s) => s.response === "numeric", opens: null },
  chainInFitSteps: {
    ...invalid,
    reason: "no-response",
    applies: (s) => s.response === "numeric",
    message: (s) => `fitSteps takes steps that do not need reference values, and ${onlyPlain(s)} learns from them: use it in a pipeline${isSmoother(s) ? `, or fit it on its own with await pw.fitStep(step, dataset)${s.op === "EISC" ? ", or give it constituentSpectra" : ""}` : ""}.`,
    upstream: true,
    opens: null,
  },
  /** PATworks' validateSpectralView: such a filter would make a prediction depend on the specimens predicted with it. */
  samplesInView: {
    ...invalid,
    id: "patworks:regression:SpectralView",
    reason: "samples",
    applies: (s) => s.mixesRows,
    message: (s, _, where) => `Filter wavelengths (dimension: 2) in ${where}, to predict each specimen independently: ${s.as} with dimension 1 filters along the samples. (patworks:regression:SpectralView)`,
    upstream: true,
    opens: null,
  },
  /** PATworks' validateSpectralView too, in a branch as well. (domainInvariantPls holds no row out, but takes unfitted steps only.) */
  fittedInView: {
    ...invalid,
    id: "patworks:regression:SpectralView",
    reason: "fitted-model",
    applies: (s) => s.holdsFittedModel,
    message: (s, _, where) => `Use unfitted steps in ${where}: ${s.as} holds a PLS model fitted before. Keep the variables it chose with selectFeatures instead. (patworks:regression:SpectralView)`,
    upstream: true,
    opens: null,
  },
  chainInView: {
    ...invalid,
    id: "patworks:regression:SpectralView",
    reason: "chain",
    applies: isChained,
    message: (s) => `SPORT views take the plain preprocessing steps (pw.snv(), pw.step("SavGol", ...)); ${onlyPlain(s)} is not ported in views (selectors, orthogonal filters and the baselines and smoothers of pw.fitStep run in pipelines). (patworks:regression:SpectralView)`,
    upstream: false,
    opens: null,
  },
  /** The later families' steps are fitted between the engine's chains (families.js), so a route that hands the whole chain to the engine cannot hold one. */
  laterInEngine: {
    ...unsupported,
    reason: "family",
    applies: isLater,
    message: (s, _, where, other) => `${where} runs its steps inside the engine, where ${s.as} is not: fit it first with fitSteps(), and give ${where} the spectra it transforms. A search that must refit it is gridSearch() over a pipeline.${withGroups(other)}`,
    upstream: false,
    opens: null,
  },
  laterInBranch: {
    ...unsupported,
    reason: "family",
    applies: (s, _, branch) => isLater(s) && branch !== "",
    message: (s, _, __, other) => `${s.as} does not run in a branch of columnTransformer() or featureUnion() yet: put it before or after that step.${withGroups(other)}`,
    upstream: false,
    opens: null,
  },
  chainInReport: { ...invalid, reason: "chain", applies: isChained, message: (s, _, where) => `${where} takes plain preprocessing steps; ${onlyPlain(s)} (a selector, orthogonal filter or a baseline/smoother of pw.fitStep) is not one: report a step before it.`, upstream: false, opens: null },
};

// ------------------------------------------------------------------ routes

/** Whether the engine's loops fit the model: they know no imputation. */
const inEngine = (m) => isLatent(m) && m.missing !== "accepts";
/** The loop of a model the engine cross-validates: by the kinds of its steps, else one refit per fold. */
const chainLoop = (steps, m) => (!inEngine(m) || steps.some(isLater) ? "refit" : steps.some((s) => s.module === "extra") ? "engine-chain" : "engine-plain");
// The engine's loop for plsda() takes the plain steps alone.
const crossValidateLoop = (steps, m) => (m.op === "plsda" ? (m.missing === "accepts" || steps.some(isChained) ? "refit" : "engine-plain") : chainLoop(steps, m));
// The searches' engine loops fit the scaler steps too, but take no nuisance matrices.
const searchLoop = (steps, m) => (!inEngine(m) || steps.some((s) => isFilter(s) || isLater(s)) ? "refit" : steps.some(isChained) ? "engine-chain" : "engine-plain");
const bootstrapLoop = (steps) => (steps.some((s) => isFilter(s) || isSmoother(s) || isCompound(s) || isPrep(s)) ? "engine-chain" : "engine-plain");

const BUILD = ["filterOnLabels", "selectorOnLabels", "smootherOnLabels"];
const FIT = ["libraryAfterFeatures", "libraryWidth"];
/** A template the route does not take. `got` describes it, `what` or `k` says which one it is. */
const invalidTemplate = { code: "INVALID_OPTION", id: "patworks:regression:InvalidTemplate", message: (_, { what }) => `${what} must be a regression model step (pw.pls(), pw.kernelPls(), ...) or a pipeline ending with one. (patworks:regression:InvalidTemplate)` };
const REGRESSORS = ["regression", "ensemble"];
/** What a route that scores values or classes says of a detector. */
const nothingToScore = (m, where) => `${where} scores predicted values or classes, and ${m.op} only says whether a sample is inside its boundary. Fit it on samples known to be good, then look at predict() for others that are good or bad.`;
const scored = { kinds: [...REGRESSORS, "classifier"], notTaken: { code: "UNSUPPORTED_MODEL", id: null, message: (m) => nothingToScore(m, "crossValidate()") } };
/** The wave-7 regressors and the ensembles are refitted by the workflows' loop, which says so. */
const refitWhere = (m) => (CALIBRATED.includes(m.op) || isClass(m) ? "crossValidate()" : "a cross-validation");
/** The searches cut windows of the wavelengths after the steps. */
const INTERVALS = ["laterInEngine", "fittedInIntervals", "featuresInIntervals", "selectorInIntervals", "widthInIntervals"];

/**
 * One entry per public function that fits or refits steps.
 *
 *   refits  whether it fits them again on part of the rows
 *   missing whether it lets spectra with NaN through to what fills them: true
 *           for a first step that does or a model without steps that imputes
 *           (missingX: "em"), "step" for a first step alone (mostly more than
 *           PATworks takes, see README: the route refits that step with the
 *           rest, and says so where the step's own imputation did not
 *           converge; a model's it does not report).
 *           Default: it refuses them
 *   model   the model it puts after a list of steps
 *   kinds, models   the templates it takes (default: every kind)
 *   notTaken        the refusal of the others: { code, id, message(model,
 *                   about), opens(model) }, opens given where PATworks takes them
 *   refuse  the REFUSALS it tests, in order (a pipeline has passed "build")
 *   where   its name in messages: a text, or (model) => text
 *   loop    (steps, model) => "engine-plain" | "engine-chain" | "refit"
 *   responses  as of a step (default: 1). "several": what it fits decides
 *   through the route that does its work
 */
export const ROUTES = {
  build: { refuse: BUILD, where: "a pipeline" },
  fit: { missing: true, responses: "several", refuse: FIT },
  crossValidate: { refits: true, responses: "several", missing: true, ...scored, refuse: ["fittedInFolds", "fittedInRefit", ...FIT], where: refitWhere, loop: crossValidateLoop },
  "crossValidate(splits)": { refits: true, responses: "several", missing: true, ...scored, refuse: ["fittedInRefit", ...FIT], where: "crossValidate()", loop: crossValidateLoop },
  gridSearch: {
    refits: true,
    responses: "several",
    missing: true,
    kinds: [...REGRESSORS, "classifier"],
    notTaken: { code: "INVALID_ESTIMATOR", id: null, message: (m, { k, got }) => isDetector(m) ? nothingToScore(m, "A search (gridSearch(), randomSearch())") : `The factory must return a pipeline template (pw.pipeline(...) ending with ${PIPELINE_MODELS}) or pw.predictionEnsemble(...); for candidate ${k} it returned ${got}.` },
    refuse: ["fittedInSearch", "fittedInRefit", ...FIT],
    where: "a cross-validation",
    loop: searchLoop,
  },
  randomSearch: { refits: true, through: "gridSearch" },
  plsPathSearch: { refits: true, missing: "step", through: "gridSearch", model: "pls1" },
  permutationTest: {
    refits: true,
    responses: "several",
    missing: "step",
    kinds: [...REGRESSORS, "classifier"],
    notTaken: {
      code: "INVALID_OPTION",
      id: null,
      message: (m, { got }) => isDetector(m) ? nothingToScore(m, "permutationTest()") : `permutationTest needs a workflow: a pipeline template (ending with ${PIPELINE_MODELS}), a predictionEnsemble(), or (dataset) => number | { score, scoring }; got ${got}.`,
    },
    refuse: ["fittedInSearch", "fittedInRefit", ...FIT],
    where: "a cross-validation",
    loop: searchLoop,
  },
  nestedValidate: { refits: true, through: "gridSearch" },
  splitConformal: {
    refits: true,
    responses: "several",
    missing: "step",
    kinds: REGRESSORS,
    notTaken: {
      code: "UNSUPPORTED_MODEL",
      id: "patworks:regression:ConformalEstimator",
      message: (m) =>
        `${
          isClass(m)
            ? "splitConformal needs a regression pipeline (pls(), pcr(), mlr(), cls(), pacls(), knnRegression() or a wave-7 regressor such as kernelPls() last), not a classifier."
            : isDetector(m)
              ? `splitConformal puts an interval around a predicted value, and ${m.op} predicts none.`
              : "Supply an unfitted value estimator: a pipeline template (pw.pipeline(...))."
        } (patworks:regression:ConformalEstimator)`,
    },
    refuse: ["fittedInTemplate", ...FIT],
    where: "splitConformal()",
  },
  predictionEnsemble: { refits: true, responses: "several", missing: "step", kinds: ["regression"], notTaken: invalidTemplate, refuse: ["fittedInTemplate", ...FIT], where: "predictionEnsemble()" },
  imputedCrossValidate: { refits: true, through: "crossValidate" },
  bootstrapPLS: {
    refits: true,
    missing: "step",
    responses: "several",
    models: ["pls1"],
    notTaken: { code: "UNSUPPORTED_MODEL", id: "patworks:modelSelection:Template", message: () => "The template must end in the corresponding native PCA or PLS class: a pipeline ending with pls(), or a number of components. (patworks:modelSelection:Template)" },
    refuse: ["laterInEngine", "fittedInBootstrap", "selectorInBootstrap", "pcaInBootstrap"],
    where: "bootstrapPLS",
    loop: bootstrapLoop,
  },
  bootstrapPCA: { refits: true, missing: "step", model: null, refuse: ["laterInEngine", "fittedInBootstrap", "selectorInBootstrap", "pcaInBootstrap", "noResponseInPca"], where: "bootstrapPCA", loop: bootstrapLoop },
  plsdaPathSearch: {
    refits: true,
    missing: "step",
    model: "plsda",
    refuse: ["fittedInPlsdaSearch", "filterInPlsdaSearch", "selectorInPlsdaSearch", "smootherOnLabels"],
    where: "plsdaPathSearch",
    loop: crossValidateLoop,
  },
  screenPLS: { refits: true, responses: SO_FAR, missing: "step", model: "pls1", refuse: ["laterInEngine", "fittedInScreen"], where: "screenPLS", loop: () => "engine-chain" },
  screenPLSDA: {
    refits: true,
    missing: "step",
    model: "plsda",
    refuse: ["laterInEngine", "fittedInScreen", "filterOnLabels", "selectorInPlsdaSearch", "classesInScreen", "smootherOnLabels"],
    where: "screenPLSDA",
    loop: () => "engine-chain",
  },
  intervalPLSSearch: { refits: true, responses: SO_FAR, model: "pls1", refuse: INTERVALS, where: "intervalPLSSearch()", loop: chainLoop },
  multiIntervalPLSSearch: { refits: true, responses: SO_FAR, model: "pls1", refuse: INTERVALS, where: "multiIntervalPLSSearch()", loop: chainLoop },
  mccvOutlierMap: { refits: true, models: LATENT, notTaken: { code: "INVALID_ESTIMATOR", id: null, message: () => "template must be a number of PLS components or a pipeline ending with pls(), pcr() or mlr()." }, refuse: ["laterInEngine", "fittedInMccv"], where: "mccvOutlierMap()", loop: chainLoop },
  deletionRefit: { refits: true, responses: "several", models: LATENT, notTaken: { code: "UNSUPPORTED_MODEL", id: null, message: () => 'method "refit" refits a fitted pls(), pcr() or mlr() pipeline.' }, refuse: ["laterInEngine", "modelInDeletion"], where: 'the deletion refit (method: "refit")', loop: chainLoop },
  batchMonitor: { refits: true, model: null, refuse: ["laterInEngine", "fittedInMonitor", "responseInMonitor"], where: "batchMonitor()", loop: chainLoop },
  selectSamples: { missing: "step", model: null, refuse: ["selectedReferences", "smoothedReferences"], where: "selectSamples()" },
  preprocess: { model: null, refuse: ["laterInEngine", "filterInPreprocess", "learnerInPreprocess", "selectorInPreprocess", "smootherInPreprocess", "compoundInPreprocess"], where: "preprocess()" },
  fitSteps: { missing: "step", model: null, refuse: ["chainInFitSteps"], where: "fitSteps()" },
  sportView: { model: null, refuse: ["samplesInView", "fittedInView", "chainInView"], where: "a sport() view" },
  normalizationReport: { model: null, refuse: ["chainInReport"], where: "normalizationReport" },
  multiBlockRegressor: { model: null, responses: "several", refuse: [], where: "multiBlockRegressor()", kinds: ["regression"], notTaken: invalidTemplate },
  domainInvariantPls: { model: null, refuse: ["laterInEngine", "samplesInView", "fittedInView", "groupsInTarget"], where: "domainInvariantPls()" },
};

/** The models with missingX: "em". */
const IMPUTING = [
  { op: "pls1", kind: "regression", name: "pls()" },
  { op: "plsda", kind: "classifier", name: "plsda()" },
];

const valueOf = (v, ...of) => (typeof v === "function" ? v(...of) : v);

/** The first refusal of `route` that applies to the declared steps, or to a step in one of their branches, before the declared model, or null. */
function refusalOf(route, steps, m) {
  const r = ROUTES[route];
  const all = everyStep(steps);
  for (const name of ["augmenter", "mapInSteps", "gapsInPca", "laterInBranch", "classesForNone", ...(r.refuse ?? [])]) {
    if (name === "classesForNone" && r.refuse === INTERVALS) continue; // (they take no selector at all, and say so)
    const rule = REFUSALS[name];
    const found = all.find(({ s, branch }) => rule.applies(s, m, branch));
    if (!found) continue;
    const { s, at, branch } = found;
    const field = (key) => valueOf(rule[key], s, route, branch);
    const other = s.asEngines !== null && !(r.refuse ?? []).some((key) => REFUSALS[key].applies(s.asEngines, m, branch));
    return { reason: field("reason"), code: field("code"), id: field("id"), message: `${branch ? `Branch "${branch}": ` : ""}${rule.message(s, m, valueOf(r.where, m) ?? "a pipeline", other)}`, upstream: field("upstream"), opens: field("opens"), by: rule.by ?? "contract", step: at, branch: branch || null };
  }
  return null;
}

/** Responses in a sentence: `3 ("Moisture", "Protein", "Fat")`. */
export const countedResponses = (names, noun = "") => `${names.length}${noun} (${names.slice(0, 8).map((name) => JSON.stringify(name)).join(", ")}${names.length > 8 ? ", …" : ""})`;

/** What a script writes for a step or a model: "HuberPLS" is huberPls(), "CARSSelector" carsSelector(). */
export const scriptName = (op) => `${op.replace(/^[A-Z]+(?![a-z])|^[A-Z]/, (start) => start.toLowerCase()).replace(/PLS$/, "Pls")}()`;

/**
 * Why `plan` does not take a dataset with the responses `names`, or null: the
 * first of its route, its steps and its model that takes one response in
 * PATworks too, else that does so here. What learns no numbers takes any.
 */
export function responsesRefusal(plan, names) {
  const { route, steps, members, model, response } = plan;
  if (!(names?.length > 1)) return null;
  const main = ROUTES[ROUTES[route].through ?? route];
  // A model of given spectra reads no references: it is fitted, and predicts one value of a row, which several cannot be compared with.
  if ((main.loop || main === ROUTES.splitConformal) && model.kind === "regression" && model.response === "none" && !members) {
    const message = `${scriptName(model.op)} with given spectra predicts one value of a spectrum, and this dataset has ${countedResponses(names)}: give it the one to compare with, data.response(${JSON.stringify(names[0])}).`;
    return { reason: "responses", code: "SEVERAL_RESPONSES", id: null, message, upstream: false, opens: "A8", by: "contract", step: null, branch: null };
  }
  if (response !== "numeric") return null;
  const fixed = members?.find((p) => p.model.response === "none");
  if (fixed) return predictsOne(fixed.model, names);
  const inMembers = (members ?? []).map((p) => responsesRefusal(p, names)).filter(Boolean);
  if (inMembers.length) return inMembers.find((refusal) => refusal.upstream) ?? inMembers[0];
  const parts = [...everyStep(steps), { s: model, fits: true }].filter(({ s }) => s.response === "numeric").map(({ s, ...at }) => ({ takes: s.responses, name: scriptName(s.op), ...at }));
  parts.unshift({ takes: main.responses ?? 1, name: route.replace(/(\(.*)?$/, "()") });
  const found = parts.find(({ takes }) => takes === 1) ?? parts.find(({ takes }) => takes === SO_FAR);
  if (!found) return null;
  const upstream = found.takes === 1;
  const one = `data.response(${JSON.stringify(names[0])})`;
  const message = `${found.name} ${upstream ? "takes one response" : "works with one response so far"}, and this dataset has ${countedResponses(names)}${upstream && found.fits ? `. Fit one model for each: template.fit(${one}).` : `: give it ${one}.`}${upstream ? "" : ` PATworks takes several.`}`;
  return { reason: "responses", code: "SEVERAL_RESPONSES", id: null, message, upstream, opens: upstream ? null : "A8", by: "contract", step: found.at ?? null, branch: found.branch || null };
}

/** Why `model`, which learns none of the responses `names`, is no part of a model of them all: it predicts one value. (PATworks' CLS predicts every component of its library.) */
export function predictsOne(model, names) {
  const message = `${scriptName(model.op)} with pureSpectra predicts one component, and this dataset has ${countedResponses(names)}: leave it out, or give data.response(${JSON.stringify(names[0])}).`;
  return { reason: "responses", code: "SEVERAL_RESPONSES", id: null, message, upstream: false, opens: "A8", by: "contract", step: null, branch: null };
}

/**
 * How `route` runs `template`, or why it does not. `template` is a pipeline
 * ({ steps }, its last the model), an ensemble ({ members }), a list of steps
 * for a route that adds its own model or none, or null for what is no
 * template at all. `about` describes it for the refusal of a template the
 * route does not take: { got, what, k }; and, where the dataset is known, its
 * references: { responses: their names, missingResponses }. Returns
 *
 *   refusal   null, or { reason, code, id, message, upstream, opens, by,
 *             step, branch }: the first that applies, in the order: a model
 *             the route does not take, then the route's own list (a pipeline
 *             has passed the list of "build" when it was made), then
 *             responsesRefusal. branch names where in the composite at `step`
 *             it stands, or is null
 *   steps     the declaration of each step ([] for an ensemble: see members)
 *   members   an ensemble's plans
 *   model     the declaration of the model
 *   module    "start", "extra" when a step or the model needs that module, or
 *             "more" when they need only that of the later families. The
 *             engine's loops fit pls1, pcr and mlr themselves, by IKPLS 1
 *             whatever the algorithm: there the model needs no module
 *   missing   whether the spectra may hold NaN: the first step fills them (of an
 *             ensemble: in every member), or the model of a pipeline without
 *             steps does, and the route lets them through
 *   gaps      what the route lets fill NaN in any template, for the refusal of
 *             one that fills none: null (nothing), or { steps, models }: the
 *             steps that do it as the first, and the models it takes that
 *             impute, as they are written
 *   response  what the whole pipeline is fitted on: "labels" for a classifier,
 *             "numeric" when the model or any step needs numbers, else "none"
 *   several   whether its model learns from more than one response (steps
 *             before a model that reads no references get them all the same)
 *   omits     whether its model (missingY: "omit") leaves out rows without one
 *   rows      the per-row fields the steps read
 *   prefix    how many leading steps learn nothing and may run once
 *   loop      "engine-plain", "engine-chain" or "refit": the engine's loop over
 *             the folds, or refitFolds of patworks.js, which fits each fold here
 *             (undefined for a route without held-out rows). The engine's know
 *             one response, complete
 */
export function planOf(template, route, about = {}) {
  const r = ROUTES[route];
  const list = Array.isArray(template) ? template : (template?.steps?.slice(0, -1) ?? []);
  const members = Array.isArray(template) || !template?.members ? null : template.members.map((t) => planOf(t, route, { ...about, responses: undefined }));
  const model = Array.isArray(template) ? (r.model ? { op: r.model } : null) : members ? { op: "PredictionEnsemble" } : (template?.steps?.at(-1) ?? null);
  const m = declaredModel(model);
  const steps = list.map(declared);
  const taken = Array.isArray(template) || ((!r.kinds || r.kinds.includes(m.kind)) && (!r.models || r.models.includes(m.op)));
  const refusal = taken
    ? ((members?.find((p) => p.refusal?.by === "contract") ?? members?.find((p) => p.refusal))?.refusal ?? refusalOf(route, steps, m))
    : { reason: "model", code: valueOf(r.notTaken.code, m), id: r.notTaken.id, message: r.notTaken.message(m, about), upstream: !(r.notTaken.opens?.(m) || isDetector(m)), opens: r.notTaken.opens?.(m) ?? null, by: "contract", step: null, branch: null };
  const learning = steps.findIndex((s) => s.learns !== "none" || s.mixesRows);
  const response = m.response === "labels" ? "labels" : m.response === "numeric" || steps.some((s) => s.response === "numeric") ? "numeric" : "none";
  const several = response === "numeric" && !(model && m.response === "none") && about.responses?.length > 1;
  const omits = model?.missingY === "omit" && Boolean(about.missingResponses);
  const loop = r.loop && (several || omits ? "refit" : r.loop(everyStep(steps).map(({ s }) => s), m));
  const plan = {
    route,
    refusal,
    steps,
    members,
    model: m,
    module: several || omits || (m.module === "extra" && !(isLatent(m) && loop?.startsWith("engine"))) || steps.some((s) => s.module === "extra") ? "extra" : [m, ...steps].some((s) => s.module === "more") ? "more" : "start",
    missing: r.missing !== undefined && (members ? members.length > 0 && members.every((p) => p.missing && p.steps.length > 0) : (steps[0] ?? (r.missing === true ? m : null))?.missing === "accepts"),
    gaps: r.missing ? { steps: r.refuse?.includes("laterInEngine") ? ["fittedImputerStep()"] : ["pcaImputerStep()", "fittedImputerStep()"], models: r.missing === true ? IMPUTING.filter(({ op, kind }) => (!r.kinds || r.kinds.includes(kind)) && (!r.models || r.models.includes(op))).map(({ name }) => name) : [] } : null,
    response,
    several,
    omits,
    rows: [...new Set((members ?? []).flatMap((p) => p.rows).concat(steps.flatMap((s) => s.rows.map((f) => f.field))))],
    prefix: learning < 0 ? steps.length : learning,
    loop,
  };
  plan.refusal ??= responsesRefusal(plan, about.responses);
  return plan;
}
