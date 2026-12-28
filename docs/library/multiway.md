# Three-way data

## PARAFAC

- Title: PARAFAC
- Stage: studies
- Purpose: Splits a stack of landscapes, such as fluorescence excitation-emission maps, into a few components with one profile per dimension.
- Use it when: Each sample is a table and every substance keeps its shape in it: excitation by emission, or retention time by spectrum. The components are then the substances themselves, with their spectra and relative amounts, also when bands overlap and nobody knows the pure ones. Fit one, two, three components: core consistency near 100 % says that the last one still belongs, a fall to below about 50 %, often far below zero, that it is one too many.
- Not when: Peaks move between samples, or scatter runs through the landscape: set scatter to NaN, with missingX "em". Amounts are relative until you calibrate them: every profile has length one and a positive largest value, and the component with the largest amounts comes first. A profile with both signs can still be mirrored in two dimensions. More components always fit better, so the fit does not say how many. A search can end badly or take thousands of iterations: try random starts, read the warning. No option keeps profiles above zero.
- Also called: candecomp, cp, canonical polyadic, trilinear, three-way, tensor, cube, eem, excitation emission, fluorescence, landscape, second-order advantage, core consistency, corcondia, harshman, bro, unmixing
- Needs: blocks
- Compare with: NPLS, Tucker, MultiwayPCA, MCR, landscape
- Evidence: multiway_patworks.json#cases[two components are found as they were made]; multiway_reference.json#parafac.optima

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components, as many as there are substances that differ | components | 1, then one more at a time |
| sampleMode | Which dimension of the array holds the samples, counted from 1 | | 1 |
| center | Subtract the mean landscape first. Amounts are then differences from the mean, and the profiles of substances that never vary are lost | | false |
| initialization | Where the search starts: "svd" from the main directions of each dimension, "random" from random numbers | | "svd" |
| seed (only with initialization: "random") | Another seed is another start | | any whole number |
| maxIterations | Most iterations of the search; when they are used up there is a warning | iterations | 200, for overlapping bands thousands |
| tolerance | The search ends when the sum of squared residuals changes by less than this part of it | | 1e-8 |
| missingX | What to do with NaN: "error" refuses it, "em" fits the cells that are there and fills the others from the model. A channel without a single value cannot be filled: leave it out of the array. With center: true neither can a cell that no sample has, as when scatter is cut out at the same place everywhere (a warning says so) | | "em" for cut-out scatter, with center: false |

<!-- expect: 1 component: \d+\.\d % left, core consistency 100 % -->
<!-- expect: 3 components: \d\.\d % left, core consistency (9\d|100) % -->
<!-- expect: 4 components: \d\.\d % left, core consistency (below 0|\d+) % -->
<!-- expect: component 1: emission highest at \d+ nm, excitation at \d+ nm, r with the amounts put in 1\.00 -->
```js
// Landscapes made up of three dyes with overlapping bands and some noise: how many are there, and how much of each?
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const emission = Array.from({ length: 25 }, (_, j) => 300 + 8 * j);
const excitation = Array.from({ length: 12 }, (_, k) => 230 + 8 * k);
const band = (x, at, width) => Math.exp(-(((x - at) / width) ** 2));
const dyes = [[340, 35, 254, 18], [380, 40, 286, 20], [428, 40, 238, 25]]; // place and width in emission, then in excitation
const amounts = Array.from({ length: 20 }, () => dyes.map(() => 0.2 + random()));
const cell = (own, em, ex) => dyes.reduce((sum, [a, b, c, d], r) => sum + own[r] * band(em, a, b) * band(ex, c, d), 0.04 * (random() - 0.5));
// Change this to your own: the numbers sample by sample, in each emission by emission, in each excitation by excitation.
const array = { data: amounts.flatMap((own) => emission.flatMap((em) => excitation.map((ex) => cell(own, em, ex)))), shape: [20, 25, 12], labels: [null, emission, excitation] };
const models = [];
for (const numComponents of [1, 2, 3, 4]) {
  const model = await pw.parafac({ numComponents, maxIterations: 2000 }).fit(array);
  const { relativeReconstructionError } = await model.diagnostics(array);
  const consistency = model.coreConsistency < 0 ? "below 0" : model.coreConsistency.toFixed(0);
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: ${(100 * relativeReconstructionError).toFixed(1)} % left, core consistency ${consistency} %`);
  models.push(model);
}
const [scores, em, ex] = models[2].factors; // of three components: amounts, emission profiles, excitation profiles
const column = ({ X, rows, cols }, r) => Array.from({ length: rows }, (_, i) => X[i * cols + r]);
const highest = (factor, r) => factor.labels[column(factor, r).indexOf(Math.max(...column(factor, r)))];
const correlation = (a, b) => {
  const [p, q] = [a, b].map((v) => v.map((x) => x - v.reduce((s, y) => s + y) / v.length));
  return p.reduce((s, x, i) => s + x * q[i], 0) / Math.hypot(...p) / Math.hypot(...q);
};
for (const r of [0, 1, 2]) {
  const best = Math.max(...dyes.map((_, d) => correlation(column(scores, r), amounts.map((own) => own[d]))));
  print(`component ${r + 1}: emission highest at ${highest(em, r)} nm, excitation at ${highest(ex, r)} nm, r with the amounts put in ${best.toFixed(2)}`);
}
```

## Tucker

- Title: Tucker model
- Stage: studies
- Purpose: Squeezes a stack of tables into a small core and one set of profiles per dimension, each with its own number of them.
- Use it when: Each sample is a table and its dimensions need different numbers of patterns, or a pattern in one dimension goes with several in another: two courses over time that share three spectra, say. It also makes a large cube small while keeping its three dimensions, with fewer numbers than PCA of the unfolded tables, and new samples can be scored and checked against it.
- Not when: You want the substances themselves: the profiles of Tucker span the same room as theirs but are mixtures of them, at right angles to each other, with no meaning one by one. For that, PARAFAC. Nothing tells you when ranks are too high; the fit only gets better. Batches of unequal length, or variables in different units, need to be brought together first; it only centres.
- Also called: tucker3, hosvd, hooi, higher-order svd, multilinear, compression, three-way, tensor, cube, batch process, core array, kroonenberg, lathauwer
- Needs: blocks
- Compare with: PARAFAC, MultiwayPCA
- Evidence: multiway_patworks.json#cases[hosvd: a dense core, and new samples of it]; multiway_reference.json#tucker.complete

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| ranks | How many profiles each dimension gets, one number per dimension in the order of the array; must be given | profiles | a few each, such as [3, 3, 3] |
| sampleMode | Which dimension of the array holds the samples, counted from 1 | | 1 |
| center | Subtract the mean table first | | true |
| algorithm | "hosvd" takes the main directions of each dimension by itself, in one step; "hooi" goes on from there to the best fit | | "hosvd", then see what "hooi" gains |
| maxIterations | Most iterations of "hooi", or of filling gaps; when they are used up there is a warning | iterations | 100 |
| tolerance | They end when the sum of squared residuals changes by less than this part of it | | 1e-8 |
| missingX | What to do with NaN: "error" refuses it, "em" fits the cells that are there and fills the others from the model. A cell that no sample has, as when scatter is cut out at the same place everywhere, can be filled only with center: false and ranks below the sizes of the modes, and a channel without a single value not at all (a warning says so) | | "error" |

<!-- expect: ranks 3 x 1 x 3: \d+\.\d % left, \d+ numbers instead of \d+ -->
<!-- expect: ranks 6 x 2 x 3: \d\.\d % left, \d+ numbers instead of \d+ -->
<!-- expect: PARAFAC with 3 components: \d+\.\d % left -->
<!-- expect: a new batch as the others: \d\.\d % left; one with a new band: \d+\.\d % -->
```js
// Batches over time made up of three spectra that come and go in only two courses, in other proportions each time.
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const [steps, channels] = [30, 40];
const courses = [(t) => t / steps, (t) => Math.sin((3 * t) / steps)];
const spectra = [8, 20, 31].map((at) => (j) => Math.exp(-(((j - at) / 6) ** 2)));
const batch = (extra = 0) => {
  const parts = courses.map(() => spectra.map(() => random()));
  const value = (t, j) => courses.reduce((sum, course, a) => sum + spectra.reduce((s, spectrum, b) => s + parts[a][b] * spectrum(j), 0) * course(t), 0.04 * (random() - 0.5));
  return Array.from({ length: steps }, (_, t) => Array.from({ length: channels }, (_, j) => value(t, j) + extra * Math.exp(-(((j - 14) / 2) ** 2))));
};
const cube = Array.from({ length: 25 }, () => batch()); // batches x times x channels, as nested lists
const left = async (model, tables) => `${(100 * (await model.diagnostics(tables)).relativeReconstructionError).toFixed(1)} % left`;
for (const ranks of [[3, 1, 3], [3, 2, 3], [6, 2, 3]]) {
  const model = await pw.tucker({ ranks, algorithm: "hooi", center: false }).fit(cube);
  const kept = [model.core.data, ...model.factors.map((f) => f.X)].reduce((sum, list) => sum + list.length, 0);
  print(`ranks ${ranks.join(" x ")}: ${await left(model, cube)}, ${kept} numbers instead of ${25 * steps * channels}`);
}
print(`PARAFAC with 3 components: ${await left(await pw.parafac({ numComponents: 3 }).fit(cube), cube)}`);
const model = await pw.tucker({ ranks: [6, 2, 3], center: false }).fit(cube);
print(`a new batch as the others: ${await left(model, [batch()])}; one with a new band: ${await left(model, [batch(0.5)])}`);
```

## NPLS

- Title: N-PLS
- Stage: model
- Purpose: Predicts reference values from a stack of landscapes or batch courses, with one short profile per dimension instead of a long unfolded spectrum.
- Use it when: Each sample is a table, such as excitation by emission or time by wavelength, you have a reference value for each, and what matters keeps its shape in the table. Each component then has far fewer numbers to learn than PLS on the unfolded rows, so it can do with fewer samples and gives profiles that can be read. Several responses can be fitted together. Compare both by cross-validation.
- Not when: Peaks move from sample to sample, or the pattern is no product of one profile per dimension: PLS on the unfolded rows then follows it better. New samples may hold only what the calibration samples held: a substance that is new to them disturbs the prediction, as in PLS. Dimensions are centred over the samples but never scaled. Gaps must be filled first, and only they: with imputedValues of parafac(), not with its reconstruct(), which replaces measured values too. More components always fit better; choose their number by cross-validation.
- Also called: n-pls, multilinear pls, trilinear pls, multiway pls, three-way calibration, second-order calibration, tensor, cube, eem, fluorescence, batch process, pls2, several responses, bro, de jong
- Needs: blocks
- Compare with: PLS, PARAFAC, MultiwayPCA
- Evidence: multiway_patworks.json#npls[two orthogonal components recover new samples]; npls_reference.json#models[two responses]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components, chosen by cross-validation | components | 1, then one more at a time |
| sampleMode | Which dimension of the array holds the samples, counted from 1 | | 1 |
| center | Subtract the mean landscape and the mean of each response, and add them again to a prediction. Nothing is scaled: of several responses the one with the largest numbers leads | | true |
| featureShape | How to read a sample that is given as one row, as in a pipeline: the sizes of its dimensions, the one that runs fastest first | | leave out for an array |
| maxIterations | Most iterations for the profiles of a component; when they are used up there is a warning | iterations | 200 |
| tolerance | They end when the profiles change by less than this | | 1e-8 |
| seed | Where the search for profiles starts with four or more dimensions; with three it changes nothing | | leave out |
| maxBytes | The most memory a fit may take; above it the fit is refused before it starts | bytes | leave out |

<!-- expect: 1 component: RMSECV dye A 0\.\d{3}, dye B 0\.\d{3} -->
<!-- expect: 3 components: RMSECV dye A 0\.0\d{2}, dye B 0\.0\d{2} -->
<!-- expect: ten new samples: RMSEP dye A 0\.0\d{2}, dye B 0\.0\d{2} -->
```js
// Fluorescence landscapes of two dyes and of something else that glows: how much of each dye is in new samples?
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const emission = Array.from({ length: 25 }, (_, j) => 300 + 8 * j);
const excitation = Array.from({ length: 12 }, (_, k) => 230 + 8 * k);
const band = (x, at, width) => Math.exp(-(((x - at) / width) ** 2));
const parts = [[340, 35, 254, 18], [380, 40, 286, 20], [428, 40, 238, 25]]; // place and width in emission, then in excitation
const amounts = Array.from({ length: 40 }, () => parts.map(() => random())); // dye A, dye B, the other
const cell = (own, em, ex) => parts.reduce((sum, [a, b, c, d], r) => sum + own[r] * band(em, a, b) * band(ex, c, d), 0.04 * (random() - 0.5));
const landscapes = (samples) => ({ data: samples.flatMap((own) => emission.flatMap((em) => excitation.map((ex) => cell(own, em, ex)))), shape: [samples.length, 25, 12], labels: [null, emission, excitation] });
const dyes = (samples) => ({ data: samples.flatMap(([a, b]) => [a, b]), shape: [samples.length, 2], labels: [null, ["dye A", "dye B"]] });
// Change these two to your own: the array sample by sample, and one row of reference values per sample (or a list, for one response).
const [array, Y] = [landscapes(amounts.slice(0, 30)), dyes(amounts.slice(0, 30))];
const errors = (perResponse) => perResponse.map(({ response, rmse }) => `${response} ${rmse.toFixed(3)}`).join(", ");
for (const numComponents of [1, 2, 3, 4]) {
  const { perResponse } = await pw.npls({ numComponents }).crossValidate(array, Y, { method: "kfold", folds: 6, seed: 1 });
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: RMSECV ${errors(perResponse)}`);
}
const model = await pw.npls({ numComponents: 3 }).fit(array, Y);
const { perResponse } = await model.diagnostics(landscapes(amounts.slice(30)), dyes(amounts.slice(30)));
print(`ten new samples: RMSEP ${errors(perResponse)}`);
model.factors.slice(1).forEach(({ X, cols, labels }, mode) => {
  const top = Array.from({ length: cols }, (_, r) => labels.reduce((best, _, i) => (Math.abs(X[i * cols + r]) > Math.abs(X[best * cols + r]) ? i : best), 0));
  print(`${["emission", "excitation"][mode]}: the largest weight of each component at ${top.map((i) => `${labels[i]} nm`).join(", ")}`);
});
```

## MLPCA

- Title: Maximum likelihood PCA
- Stage: explore
- Purpose: PCA in which every single value counts by how precise it is, so noisy channels and doubtful values pull less.
- Use it when: The noise differs strongly between values and you know how much: it grows with the signal, a detector is weak at its edge, or some spectra are averages of fewer scans. Standard deviations come from repeat scans or from what is known of the detector. New spectra are projected by their own precision. A missing value, or one to be ignored, gets a very large standard deviation and at first the mean of its variable; fit one component, put its reconstruct() there, and add one component at a time.
- Not when: The noise is about the same everywhere: that is ordinary PCA without centring, only slower. Guessed standard deviations can do harm. It never centres: subtract the mean yourself, if at all. Where standard deviations differ more than about tenfold, be it only for a few values, it can end in a poorer model than the best there is, and nothing warns you; compare with fewer components, or limit the smallest and largest ones.
- Also called: mlpca, weighted pca, wentzell, heteroscedastic noise, measurement errors, uncertainty, known noise, weights, signal dependent noise
- Needs: repeats
- Compare with: PCA
- Evidence: multiway_patworks.json#mlpca.cases[one component of two variables is the best of 50001 angles]; mlpca_reference.json#problems[errors that grow with the signal]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components, fewer than samples and fewer than variables | components | as many as substances that vary, plus one for the mean |
| maxIterations | Most iterations; when they are used up there is a warning | iterations | 1000 |
| tolerance | They end when the weighted sum of squared residuals falls by less than this part of it | | 1e-10 |

<!-- expect: PCA: \d+\.\d % from the spectra without noise -->
<!-- expect: MLPCA: \d+\.\d % from the spectra without noise -->
<!-- expect: a new spectrum with a spike: -?\d\.\d\d and -?\d\.\d\d off by PCA, -?\d\.\d\d and -?\d\.\d\d by MLPCA -->
```js
// Spectra of two substances on a detector that is weak at its edge: does PCA find them better when it knows the noise?
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
const [samples, channels] = [30, 60];
const bands = [22, 40].map((at) => (j) => Math.exp(-(((j - at) / 9) ** 2)));
const amounts = Array.from({ length: samples }, () => [0.5 + random(), 0.5 + random()]);
const clean = amounts.map((own) => Array.from({ length: channels }, (_, j) => own[0] * bands[0](j) + own[1] * bands[1](j)));
const weak = (j) => 0.01 + 0.5 * Math.exp(-j / 5); // the noise of the detector at each channel
const scan = (spectrum) => spectrum.map((v, j) => v + weak(j) * noise());
// Change these two to your own: the spectra as rows, and the standard deviation of every value, here from 10 repeats of one sample.
const X = clean.map(scan);
const repeats = Array.from({ length: 10 }, () => scan(clean[0]));
const spread = clean[0].map((_, j) => { const mean = repeats.reduce((s, r) => s + r[j], 0) / 10; return Math.sqrt(repeats.reduce((s, r) => s + (r[j] - mean) ** 2, 0) / 9); });
const known = X.map(() => spread);
const same = X.map(() => spread.map(() => 1)); // equal ones: ordinary PCA, not centred
const off = async (model) => {
  const { X: values } = await model.reconstruct();
  const size = (list) => Math.hypot(...list);
  return `${((100 * size(clean.flat().map((v, i) => v - values[i]))) / size(clean.flat())).toFixed(1)} % from the spectra without noise`;
};
const pca = await pw.mlpca({ numComponents: 2 }).fit(X, same);
const mlpca = await pw.mlpca({ numComponents: 2 }).fit(X, known);
print(`PCA: ${await off(pca)}`);
print(`MLPCA: ${await off(mlpca)}`);
// A spike at one channel of a new spectrum: a very large standard deviation takes it out.
const spiked = clean[1].map((v, j) => (j === 30 ? v + 3 : v));
const errors = spread.map((s, j) => (j === 30 ? 1000 : s));
const shift = async (model, s) => {
  const [a, b] = [await model.transform([clean[1]], [spread.map(() => 1)]), await model.transform([spiked], [s])];
  return Array.from(b.X, (v, r) => (v - a.X[r]).toFixed(2)).join(" and ");
};
print(`a new spectrum with a spike: ${await shift(pca, spread.map(() => 1))} off by PCA, ${await shift(mlpca, errors)} by MLPCA`);
```
