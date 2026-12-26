# More regression models

## GaussianProcess

- Title: Gaussian process regression
- Stage: model
- Purpose: Follows any smooth relation and gives every prediction an error bar of its own.
- Use it when: The relation is curved, you have some tens to a few hundred samples, and it matters which predictions to trust: the interval is narrow near calibration samples and wide where there are none. Give it a few scores instead of spectra: a scatter correction, pca() with about 4 components, then this model. On whole beer spectra after SNV it predicts left-out samples better from 4 scores than PLS does with up to 10 components.
- Not when: The relation is straight: on beer from 1100 to 1328 nm PLS is better. You take the intervals on trust: they hold only if the model is right. On whole beer spectra 31 of 40 left-out samples lie in their 95 % interval, where 38 should. Count it on your own samples, as the example does; splitConformal() around this model needs no such assumption. Far from the calibration it predicts the calibration mean. ard: true with many scores fits chance. The time grows with the cube of the number of samples: 200 take a second, 800 half a minute.
- Also called: gp, gpr, kriging, nonlinear regression, bayesian, kernel, uncertainty, error bar, prediction interval, confidence interval, extrapolation, gaussian process model
- Needs: response
- Compare with: LSSVM, KernelPLS, PLS, SplitConformalRegressor
- Evidence: regression_patworks.json#gaussianProcess.density; regression_reference.json#gaussianProcess.fixed; regression_reference.json#gaussianProcess.search
- Time: 13 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| kernel | How smooth the relation is: "squaredexponential" has no kinks at all, "matern52" is rougher and "matern32" rougher still | | "squaredexponential", then "matern52" |
| ard | Gives each variable a length scale of its own, so that a score that says nothing is left out | | true for up to 5 scores, false for more |
| lengthScale | How far a variable may move before the response is another; with ard: true also a list. The search starts here | SDs of the variable | "auto", the median distance between two samples over √2 |
| signalSD | How far the response strays from its mean. The search starts here | SDs of the response | "auto", 1 |
| noiseSD | The error of one reference value. The search starts here | SDs of the response | "auto", 0.1 |
| optimize | Searches the three numbers above that make the calibration most likely; false takes them as they are | | true |
| minNoiseSD (only with optimize: true) | The search takes no smaller error of the reference than this | SDs of the response | the SD of repeated reference analyses over the SD of the response |
| numRestarts (only with optimize: true) | Searches from random starts too, and keeps the best end. Each takes as long as the first | | 2; 5 with ard: true |
| scale | Divides each variable by its SD first | | true for scores |
| maxIterations (only with optimize: true) | Most steps of each search; you are told when they did not suffice | steps | 200 |
| tolerance (only with optimize: true) | How flat the likelihood must be to stop | | 1e-5 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: Gaussian process on \d+ scores?( of at most 200 samples)?: RMSECV \d+\.\d{4}, \d+ of \d+ samples in their 95 % interval \(± \d+\.\d+ on average\) -->
```js
// After SNV, a few scores of a PCA: the error, and how many of the samples left out lie in their own 95 % interval.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const validated = (model) => pw.crossValidate(pw.pipeline(pw.snv(), model), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const training = [...new Set(foldIds)].map((fold) => foldIds.flatMap((other, i) => (other === fold ? [] : [i])));
const most = Math.max(1, Math.min(10, cal.cols - 1, Math.min(...training.map((rows) => rows.length)) - 1));
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(4, most);
for (const ard of [false, true]) {
  let [squares, inside, width] = [0, 0, 0];
  for (const rows of training) {
    const every = Math.ceil(rows.length / 200); // evenly spread: more samples take long
    const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents }), pw.gaussianProcess({ ard })).fit(cal.take(rows.filter((_, k) => k % every === 0)));
    const left = cal.take(foldIds.flatMap((_, i) => (rows.includes(i) ? [] : [i])));
    const { values, lower, upper } = await fitted.predictInterval(left);
    left.y.forEach((y, i) => ((squares += (values[i] - y) ** 2), (inside += y >= lower[i] && y <= upper[i]), (width += (upper[i] - lower[i]) / 2)));
  }
  const model = ard ? "... with a length scale for each" : `Gaussian process on ${numComponents} score${numComponents > 1 ? "s" : ""}${training[0].length > 200 ? " of at most 200 samples" : ""}`;
  print(`${model}: RMSECV ${Math.sqrt(squares / cal.rows).toFixed(4)}, ${inside} of ${cal.rows} samples in their 95 % interval (± ${(width / cal.rows).toFixed(2)} on average)`);
}
if (!whole && new Set(cal.groups).size > 1) print("The folds divide batches: for a new batch the errors are too low and the intervals too narrow.");
```

## ConsistencyRegressor

- Title: Calibration from pairs with few references
- Stage: studies
- Purpose: Fits a linear calibration to pairs of spectra, few with a reference value: both spectra of a pair get the same prediction, and the pairs without one count too.
- Use it when: Many samples were measured twice, on two instruments or wet and dry, and few of them have a reference value. The samples without one still show where the two views differ, and the model turns away from it. The example on beer from 1100 to 1328 nm, with a made-up second instrument and 11 references: ridge regression on the first instrument alone was off by 4.1 on the second, this model by 0.27. On the whole spectra there was hardly a difference, 0.93 and 0.91.
- Not when: All samples have references: fit PLS on the spectra of both instruments together. The two views show the same difference in every sample: correctBias() or a transfer function mends that. Correct both views for scatter before, where they need it. A fit takes about 6 s with 600 pairs of 1700 channels. Try ten times more and less regularization: that can matter more than the pairs, which keep the views together and make neither of them right.
- Also called: semi-supervised, unlabelled, unlabeled, co-regularisation, co-regularization, pseudo-label, self-training, two instruments, paired, few references, ridge
- Needs: response, second instrument
- Compare with: DomainInvariantPLS, DirectStandardization, correctBias, PLS
- Evidence: regression_patworks.json#consistency.teacher; regression_reference.json#consistency.cases
- Time: 37 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| method | "paired" fits one model for both views; "teacher" fits the first view, lets it stand in for the missing references of the second, and gives the second a constant of its own | | "paired" |
| regularization | Penalty on large coefficients, against noise and overfitting; what a number means depends on the units of the spectra | | 1e-4 for absorbance, then 10 times more and less |
| consistencyWeight | How much the agreement of the two views counts beside the fit of the references; 0 leaves ridge regression | | 1, then 100 |
| teacherUpdates (only with method: "teacher") | Rounds of standing in and fitting again | rounds | 8 |
| maxDisagreement (only with method: "teacher") | A sample stands in only where the predictions of its two views differ by no more. The first round counts a constant difference in full, so a smaller number takes none | units of the response | "Infinity" |
| syntheticCount (only with method: "teacher") | Pairs made up by a small neural network, beside the measured ones | pairs | 0; they add nothing that was measured |
| ganEpochs (only with syntheticCount: 20) | Training steps of that network | | 100 |
| seed (only with syntheticCount: 20) | Start of its random numbers | | 271 |

<!-- expect: \d+ pairs, \d+ of them with a reference value; \d+ other samples judge -->
<!-- expect: first instrument alone: error \d+\.\d{3} on the first, \d+\.\d{3} on the second -->
<!-- expect: paired: error \d+\.\d{3} on the first, \d+\.\d{3} on the second -->
```js
// Every fourth sample judges; of the others, measured on both instruments, every third has a reference value.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = unit.map((name) => turn.indexOf(name));
  const judge = (k) => (turn.length < 4 ? k === turn.length - 1 : k % 4 === 3);
  const last = Math.max(...place.filter((k) => !judge(k)));
  const [pairs, judges] = [false, true].map((side) => cal.take(place.flatMap((k, i) => (judge(k) === side ? [i] : []))));
  return { pairs, judges, y: pairs.y.map((v, i) => ((k) => (k % 3 === 0 || k === last ? v : NaN))(place[cal.ids.indexOf(pairs.ids[i])])) };
};
const varies = ({ pairs, y }) => pairs.rows > 1 && new Set(y.filter(Number.isFinite)).size > 1;
let parts = divide(whole ? cal.groups : cal.ids);
if (whole && !varies(parts)) {
  print("too few batches: the samples are divided one by one, which makes every error look too good");
  parts = divide(cal.ids);
}
const { pairs, judges, y } = parts;
print(`${pairs.rows} pairs, ${y.filter(Number.isFinite).length} of them with a reference value; ${judges.rows} other samples judge`);
const error = (p) => Math.sqrt(p.values.reduce((sum, v, i) => sum + (v - judges.y[i]) ** 2, 0) / judges.rows).toFixed(3);
for (const [name, options] of Object.entries({ "first instrument alone": { consistencyWeight: 0 }, paired: {}, "paired, weight 100": { consistencyWeight: 100 }, teacher: { method: "teacher" } })) {
  const model = await pw.consistencyRegressor(options).fitPaired(pairs, second(pairs), y);
  print(`${name}: error ${error(await model.predict(judges))} on the first, ${error(await model.predict(second(judges), { view: "second" }))} on the second`);
}
```

## PairedBarlowRegressor

- Title: Few variables that two instruments agree on
- Stage: studies
- Purpose: Learns a few variables that come out alike in both spectra of a pair and predict the reference value, from pairs of which few have one, for one linear model for both instruments.
- Use it when: Many samples were measured on two instruments, or in two states, and few of them have a reference value. As consistencyRegressor() it learns from those without one too, but it looks for variables that both views show alike, not only for predictions that agree. On whole beer spectra, with a made-up second instrument and 11 references for 30 pairs, 5 variables were off by 0.74 on either instrument, ridge regression on the first alone by 0.89 and 0.93, the best consistencyRegressor() by 0.77.
- Not when: consistencyRegressor() does as well or better: it has one best solution and is easier to explain. In the same example on beer from 1100 to 1328 nm it was off by 0.19 to 0.27, this model by 0.46 at best. The number of variables decides, and the best one differs: 5 on the whole spectra, 2 on that range. Choose it on samples that were not in the fit, in either view, and judge the choice on others. All samples have references: fit PLS on the spectra of both instruments together. Every sample shows the same difference: correctBias() mends that. Correct both views for scatter before, where they need it. A fit takes about 7 s with 600 pairs of 1700 channels.
- Also called: Barlow Twins, self-supervised, contrastive, representation learning, shared variables, invariant features, two instruments, paired, few references, semi-supervised
- Needs: response, second instrument
- Compare with: ConsistencyRegressor, DomainInvariantPLS, DirectStandardization, PLS
- Evidence: regression_patworks.json#pairedBarlow; regression_reference.json#pairedBarlow.cases
- Time: 70 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| dimension | Number of variables it learns, no more than numBasis | | 5, then 3 and 8 |
| numBasis | Principal components of the spectra of both instruments that the variables are made from; all of them count alike, also those that hold noise | components | 24, or 10 with few pairs |
| epochs | Steps of the learning at most; stopping early is part of the model | steps | 80 |
| redundancy | How much it counts that no two variables say the same, beside their agreement between the instruments | | 0.05 |
| supervisedWeight | How much the fit of the reference values counts beside that agreement; 0 learns the variables without them | | 1 |

<!-- expect: \d+ pairs, \d+ of them with a reference value; \d+ other samples judge -->
<!-- expect: first instrument alone: error \d+\.\d{3} on the first, \d+\.\d{3} on the second -->
<!-- expect: \d+ variables: error \d+\.\d{3} on the first, \d+\.\d{3} on the second -->
```js
// Every fourth sample judges; of the others, measured on both instruments, every third has a reference value.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = unit.map((name) => turn.indexOf(name));
  const judge = (k) => (turn.length < 4 ? k === turn.length - 1 : k % 4 === 3);
  const last = Math.max(...place.filter((k) => !judge(k)));
  const [pairs, judges] = [false, true].map((side) => cal.take(place.flatMap((k, i) => (judge(k) === side ? [i] : []))));
  return { pairs, judges, y: pairs.y.map((v, i) => ((k) => (k % 3 === 0 || k === last ? v : NaN))(place[cal.ids.indexOf(pairs.ids[i])])) };
};
const varies = ({ pairs, y }) => pairs.rows > 1 && new Set(y.filter(Number.isFinite)).size > 1;
let parts = divide(whole ? cal.groups : cal.ids);
if (whole && !varies(parts)) {
  print("too few batches: the samples are divided one by one, which makes every error look too good");
  parts = divide(cal.ids);
}
const { pairs, judges, y } = parts;
print(`${pairs.rows} pairs, ${y.filter(Number.isFinite).length} of them with a reference value; ${judges.rows} other samples judge`);
const error = (p) => Math.sqrt(p.values.reduce((sum, v, i) => sum + (v - judges.y[i]) ** 2, 0) / judges.rows).toFixed(3);
const judged = async (name, model) => print(`${name}: error ${error(await model.predict(judges))} on the first, ${error(await model.predict(second(judges)))} on the second`);
await judged("first instrument alone", await pw.consistencyRegressor({ consistencyWeight: 0 }).fitPaired(pairs, second(pairs), y));
for (const dimension of [2, 3, 5, 8].filter((d) => d <= Math.min(pairs.cols, pairs.rows - 1))) {
  const model = await pw.pairedBarlowRegressor({ dimension }).fitPaired(pairs, second(pairs), y);
  await judged(`${dimension} variables`, model);
}
```

## bayesianCLS

- Title: Amounts of pure spectra, with their limits
- Stage: studies
- Purpose: Finds the amounts in a mixture from the pure spectra of everything in it, and the limits between which each of them lies.
- Use it when: You would use cls() and must also say how sure each amount is. The limits follow from the noise of the spectrum itself and from how alike the pure spectra are; posteriorCorrelation shows which two amounts trade places. No reference values are needed. In mixtures of two beers made up with a little noise, 18 of 19 shares lay between their limits of 95 %, 0.006 apart.
- Not when: Something is missing from the pure spectra: a substance, a baseline, a band that moves. The limits know nothing of it: with 5 % of something else in the same mixtures 4 of 19 shares lay between theirs, though the noise found was 8 times that added. SNV and MSC are wrong here. Smoothed spectra share noise between channels: limits too narrow. Pure spectra much alike, with few channels or, with "nonnegative", an amount near zero: far too wide in some spectra. map is never exactly 0 with "simplex", also for what is absent. With many components the chains need more draws; warnings names the spectra. A thousand spectra take 5 to 10 s.
- Also called: Bayesian CLS, MCMC, Markov chain Monte Carlo, credible interval, posterior, Metropolis, Dirichlet, unmixing, fractions, uncertainty of amounts
- Needs: pure spectra
- Compare with: CLS, PACLS, MCR, propagateSpectralUncertainty
- Evidence: regression_patworks.json#bayesianCLS.conjugate; bayesian_cls_reference.json#exact[three on the simplex]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| constraint | "simplex": shares that are not negative and sum to one; "nonnegative": amounts of any size above zero; "unconstrained": also below zero | | "simplex" for whole mixtures, else "nonnegative" |
| baselineOrder | A polynomial of this order may lie under every spectrum and says nothing about the amounts: 0 an offset, 1 a slope too; -1 none | | -1; 1 where the baseline drifts |
| confidence | How sure it is that an amount lies between its limits | | 0.95 |
| numDraws | Draws kept from each chain; four times as many make the limits twice as steady | draws | 1000 |
| numWarmup | Steps before them in which each chain finds its way and its step size | steps | 400 |
| numChains | Chains, each from its own start; only from several can be told whether they agree | chains | 4 |
| priorAlpha (only with constraint: "simplex") | What is thought of the shares before the spectrum is seen, one number or one for each: 1 nothing, below 1 that many are absent, above 1 that all are present | | 1 |
| priorPrecision | Pulls the amounts to zero, or to equal shares, against pure spectra that are much alike | | 0 |
| keepDraws | Also gives every draw, for limits of a sum or a ratio of amounts | | false |
| seed | Start of the random numbers; another one shows how steady the limits are | | leave out |

<!-- expect: mixtures of the two: \d+ of 19 shares lie between their limits, \d\.\d{4} apart; noise found \d\.\d x that added -->
<!-- expect: 5 % of something else in them: \d+ of 19 shares lie between their limits, \d\.\d{4} apart; noise found \d+\.\d x that added -->
<!-- expect: the chains agree \(split R-hat up to 1\.\d{3}\) -->
```js
// Two of your spectra, the first and the one least like it, count as pure materials. The mixtures of them are made up, with a little noise.
const p = cal.cols;
const row = (i) => Array.from(cal.X.slice(i * p, (i + 1) * p));
const far = (i) => row(i).reduce((sum, v, j) => sum + (v - cal.X[j]) ** 2, 0);
const pureSpectra = [row(0), row(cal.ids.map((_, i) => i).reduce((a, b) => (far(b) > far(a) ? b : a)))];
const apart = Math.sqrt(pureSpectra[0].reduce((sum, v, j) => sum + (v - pureSpectra[1][j]) ** 2, 0) / p); // how much the two differ in a channel
const other = pureSpectra[0].map((_, j) => 5 * apart * Math.exp(-(((j - 0.6 * p) / Math.max(1, p / 20)) ** 2))); // a band of something else
const share = Array.from({ length: 19 }, (_, i) => (i + 1) / 20); // of the second material
const noise = apart / 20;
for (const [name, more] of [["mixtures of the two", 0], ["5 % of something else in them", 0.05]]) {
  const X = Float64Array.from(share.flatMap((b) => other.map((v, j) => (1 - more) * ((1 - b) * pureSpectra[0][j] + b * pureSpectra[1][j]) + more * v)));
  const about = { name: "mixtures", axis: cal.axis, y: Float64Array.from(share), ids: share.map(String), roles: share.map(() => "calibration"), sourceRows: share.map((_, i) => i) };
  const rows = await pw.augmentation.addNoise({ scale: noise, seed: 1 }).fitTransform(new pw.Dataset({ ...about, X }));
  const found = await pw.bayesianCLS(rows, pureSpectra);
  const [lower, upper] = [found.credibleLower, found.credibleUpper].map(({ X }) => share.map((_, i) => X[2 * i + 1]));
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  print(`${name}: ${share.filter((b, i) => lower[i] <= b && b <= upper[i]).length} of 19 shares lie between their limits, ${mean(upper.map((v, i) => v - lower[i])).toFixed(4)} apart; noise found ${(mean(found.noiseSigmaMean) / noise).toFixed(1)} x that added`);
  print(`the chains agree (split R-hat up to ${found.diagnostics.splitRHat.X.reduce((a, b) => Math.max(a, b)).toFixed(3)})`);
}
```
