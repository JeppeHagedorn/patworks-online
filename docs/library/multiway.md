# Three-way data

## PARAFAC

- Title: PARAFAC
- Stage: studies
- Purpose: Splits a stack of landscapes, such as fluorescence excitation-emission maps, into a few components with one profile per dimension.
- Use it when: Each sample is a table and every substance keeps its shape in it: excitation by emission, or retention time by spectrum. The components are then the substances themselves, with their spectra and relative amounts, also when bands overlap and nobody knows the pure ones. Fit one, two, three components: core consistency near 100 % says that the last one still belongs, a fall to below about 50 %, often far below zero, that it is one too many.
- Not when: Peaks move from sample to sample, or scatter runs through the landscape: that is no such pattern, so remove scatter first and set the cells to NaN with missingX "em". Amounts are relative until you calibrate them. More components always fit better, so the fit alone does not say how many. A search can end in a poor place or take thousands of iterations: try some random starts, and read the warning. No option keeps profiles above zero.
- Also called: candecomp, cp, canonical polyadic, trilinear, three-way, tensor, cube, eem, excitation emission, fluorescence, landscape, second-order advantage, core consistency, corcondia, harshman, bro, unmixing
- Needs: blocks
- Compare with: MultiwayPCA, MCR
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
| missingX | What to do with NaN: "error" refuses it, "em" fits the cells that are there and fills the others from the model | | "em" for cut-out scatter |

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
