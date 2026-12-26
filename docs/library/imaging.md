# Similarity to known materials, and pure pixels

## spectralSimilarity

- Title: Similarity to target spectra (SAM, GSAM, ACE)
- Stage: explore
- Purpose: Gives every spectrum one cosine for each spectrum of a library: 1 the same shape, 0 unrelated, -1 opposite, whatever the intensity.
- Use it when: You have reference spectra and ask which one a spectrum is, or where in an image a material is. "sam" compares the spectra as they are, for materials that stand alone. Where the material is only a small part of what is measured, give background spectra as clutter and take "gsam" or "ace": they count a difference for less where the background itself varies. In the example "gsam" puts all 10 spectra with 4 % of a substance first, "sam" 4 of them.
- Not when: You want a yes or no without a limit of your own: some target is always the most alike, also for a material the library does not hold. Set the limit on spectra you know, and check it on others. Background spectra that hold much of the target hide it, and nothing warns you. An offset upsets "sam": preprocess spectra and targets alike first, by SNV or a derivative. A cosine is no amount; for that see CLS and PLS.
- Also called: spectral angle mapper, sam, gsam, ace, adaptive cosine estimator, matched filter, cosine similarity, library search, spectral matching, identify material, target detection, hyperspectral, imaging, contamination, whitening
- Needs: pure spectra
- Compare with: iterativeTargetDetection, unmixSuccessiveProjection, spectralDistance, fitNetAnalyteSignal, SIMCA, detectionPerformance
- Evidence: imaging_patworks.json#similarity[GSAM: the ridge keeps directions the clutter does not show]; imaging_reference.json#similarity

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | "sam": the cosine of the angle as it is. "gsam": after weighting by how the background varies. "ace": the mean of the background is taken away too | | "sam" | "sam" for whole materials; "gsam" and "ace" for traces, compared on spectra you know |
| clutter | Spectra of the background, for "gsam" and "ace", at least two; "sam" does not look at them. On the same axis and preprocessed as the others | | none | 80 or more; with few, a smaller regularization |
| regularization (only with method: "ace") | Share of the background's largest variance that is added in every direction, for "gsam" too. It must be above 0 with fewer background spectra than wavelengths. A small one lets directions that hold only noise decide; a large one leaves the background in | | 0.01 | 0.01, then 0.001 |

<!-- expect: ^sam: 4 of the 10 are among the 10 most alike -->
<!-- expect: gsam: 10 of the 10 are among the 10 most alike -->
<!-- expect: ace: 9 of the 10 are among the 10 most alike -->
```js
// Made-up spectra: two materials in changing amounts, and in 10 of 200 spectra also 4 % of a third. Which method puts these 10 first?
let state = 7;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 60 }, (_, j) => j);
const spectrum = (centre, width) => channels.map((j) => 0.3 + Math.exp(-(((j - centre) / width) ** 2)));
const [first, second, target] = [spectrum(20, 14), spectrum(42, 12), spectrum(31, 4)];
const scan = (share) => {
  const [a, level] = [random(), 0.7 + 0.6 * random()];
  return channels.map((j) => level * ((1 - share) * (a * first[j] + (1 - a) * second[j]) + share * target[j]) + 0.002 * noise());
};
const clutter = Array.from({ length: 80 }, () => scan(0)); // other spectra, without the third material
const spectra = Array.from({ length: 200 }, (_, i) => scan(i % 20 === 0 ? 0.04 : 0));
for (const method of ["sam", "gsam", "ace"]) {
  const { scores } = await pw.spectralSimilarity(spectra, [target], { method, clutter });
  const order = Array.from(scores.X, (cosine, i) => [cosine, i]).sort((a, b) => b[0] - a[0]);
  const found = order.slice(0, 10).filter(([, i]) => i % 20 === 0).length;
  const [lowest] = order.findLast(([, i]) => i % 20 === 0);
  const [highest] = order.find(([, i]) => i % 20 !== 0);
  print(`${method}: ${found} of the 10 are among the 10 most alike; the least alike of them has ${lowest.toFixed(3)}, the most alike of the others ${highest.toFixed(3)}`);
}
```

## unmixSuccessiveProjection

- Title: Pure pixels of an image and their fractions
- Stage: explore
- Purpose: Picks the most different pixels of a spectral image as its pure materials, and gives the fractions of these in every pixel.
- Use it when: You have an image, or many spectra of mixtures, and no reference spectra, and each material fills at least one pixel by itself. The pixels chosen come back by number: look at their spectra, and give them to spectralSimilarity or a library to learn what they are. A high residual marks a pixel that these materials do not explain. With reference spectra take spectralSimilarity or CLS instead.
- Not when: Some material is nowhere pure: a mixture is taken for it, every fraction is off, and nothing warns you. A saturated or broken pixel is chosen among the first; an empty or edge pixel keeps a high residual with any number of materials: mask both. Then the residuals tell the number: a real material lowers the largest or the median clearly, one too many neither. Where the thickness changes, even by 1 or 2 %, one too many lowers the median as well: go by the largest there. Fractions are shares of signal, not of mass. They need signals that add up: absorbance at one thickness, without SNV or other scaling.
- Also called: spa, endmember, endmember extraction, pure pixel, unmixing, fraction map, abundance, hyperspectral, imaging, fcls, spectral unmixing, nmf, chemical image
- Needs: nothing
- Compare with: MCR, spectralSimilarity, CLS, PCA
- Evidence: imaging_patworks.json#unmixing[pure pixels recovered, mixtures reconstructed]; imaging_reference.json#unmixing

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imageSize | [height, width] of the image, whose pixels are given column by column: checked against the number of spectra and kept with the result | pixels | none | the size of your image |
| mask | One true or false per pixel: false leaves it out, and its fractions are NaN | | none | false for the edge, empty and saturated pixels |
| maxIterations | Most steps for the fractions, with three materials or more. Materials that look alike need more than others: converged is then false, though the fractions are often right already | steps | 500 | 500, and 5000 when converged is false. Take one material fewer only if neither the largest nor the median residual then clearly rises, with empty and edge pixels masked (where the thickness changes: only the largest) |
| tolerance | When they stop: no fraction changed by this much | | 1e-8 | 1e-8 |
| tileSize | Pixels worked on at a time, to bound the memory. The steps stop when all of these have settled, so it changes the fractions by about the tolerance | pixels | 8192 | leave out |

<!-- expect: ^as measured: 3 of the 3 chosen are pure, the fractions are off by at most 0\.0\d -->
<!-- expect: one pixel saturated: [0-2] of the 3 chosen are pure -->
<!-- expect: ... left out by the mask: 3 of the 3 chosen are pure -->
<!-- expect: no pixel pure: 0 of the 3 chosen are pure, the fractions are off by at most 0\.[12]\d -->
```js
// A made-up image of 12 x 16 pixels: three materials in known fractions, one pure pixel of each, a little noise. How far off are the fractions?
let state = 5;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 50 }, (_, j) => j);
const materials = [12, 25, 38].map((centre) => channels.map((j) => 0.2 + Math.exp(-(((j - centre) / 8) ** 2))));
const image = (purest) => Array.from({ length: 12 * 16 }, (_, i) => {
  const parts = [random(), random(), random()].map((v) => -Math.log(v));
  const fractions = parts.map((v) => v / parts.reduce((a, b) => a + b));
  const pure = [20, 90, 150].indexOf(i);
  if (pure >= 0) return [0, 1, 2].map((k) => (k === pure ? purest : (1 - purest) / 2));
  return fractions.map((v) => (1 - purest) / 2 + (1.5 * purest - 0.5) * v);
});
const measured = (fractions) => fractions.map((f) => channels.map((j) => f.reduce((sum, v, k) => sum + v * materials[k][j], 0) + 0.002 * noise()));
const show = async (name, fractions, spectra, options = {}) => {
  const { pixelIndices, abundances } = await pw.unmixSuccessiveProjection(spectra, 3, { imageSize: [12, 16], ...options });
  const material = pixelIndices.map((i) => fractions[i].indexOf(Math.max(...fractions[i]))); // what each chosen pixel mostly is
  const off = Array.from(abundances.X, (v, k) => Math.abs(v - fractions[Math.floor(k / 3)][material[k % 3]])).filter(Number.isFinite);
  print(`${name}: ${pixelIndices.filter((i) => Math.max(...fractions[i]) === 1).length} of the 3 chosen are pure, the fractions are off by at most ${Math.max(...off).toFixed(2)}`);
};
const known = image(1);
const spectra = measured(known);
await show("as measured", known, spectra);
const broken = spectra.map((row, i) => (i === 7 ? row.map(() => 3) : row));
await show("one pixel saturated", known, broken);
await show("... left out by the mask", known, broken, { mask: broken.map((row) => Math.max(...row) < 3) });
const mixed = image(0.8);
await show("no pixel pure", mixed, measured(mixed));
```

## iterativeTargetDetection

- Title: Known materials in an image (target detection)
- Stage: explore
- Purpose: Finds the pixels of a spectral image that hold a material of which you have a reference spectrum, also as a small part of the pixel, and calls each one detected, possible, no-call or clutter.
- Use it when: You look for a contaminant, a polymer or an active substance in an image that mostly holds none of it. The background is learned from the image. Scores count in its standard deviations, so one limit serves every target; a cosine of spectralSimilarity needs one for each. A "no-call" is a pixel that neither background nor targets explain: look at its spectrum. A large image takes long: fit on a part with all of its background, 40 pixels or more for each variable, then call the whole with applyTargetDetection.
- Not when: The target fills much of the image: it is then taken for background. Too many background directions hide a target without a word: in the example four find none of the ten. Too few miss other materials. Try 1, 2 and 3 on pixels you know. The limits of 2.5 and 5 are for screening: count false alarms on images without the target. Dark pixels, whose noise counts for more, become no-calls. The amounts are shares of the signal, not of mass; for those see CLS and PLS.
- Also called: target detection, itd, els, gls, extended least squares, generalized least squares, hyperspectral, imaging, contaminant, foreign matter, microplastic, find material, identify material, chemical image, anomaly, no-call
- Needs: pure spectra
- Compare with: applyTargetDetection, spectralSimilarity, StreamingRX, unmixSuccessiveProjection, detectionPerformance, CLS
- Evidence: imaging_patworks.json#targetDetection.tests[targetLikeAndUnmodeledPixelsTakeDifferentRoutes]; imaging_reference.json#targetDetection

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imageSize | [height, width] of the image, whose pixels are given column by column: checked against the number of spectra and kept with the result | pixels | none | the size of your image |
| mask | One true or false per pixel: false leaves it out of the fit, and it is called "excluded" | | none | false for the edge, empty and saturated pixels |
| targetNames | A name for each target. Without them: the ids of a dataset of targets, or Target 1, Target 2 and so on | | none | the materials |
| axis | Position of each variable, for spectra given as rows (a dataset has its own). The model keeps it, and calls only images on the same one | that of axisUnits | none | give it when you keep the model |
| axisUnits | Unit of axis, given together with it | | "" | "nm" or "cm-1" |
| clutterComponents | Directions of the background: about one for every material or effect that varies in it. Too many hide the target; with too few the limit of the residual is high, and other materials pass for background | | 1 | 1, then 2 and 3: the target should stay |
| method | "els-gls": a difference counts for less where the background varies beside its directions. "els": all variables count alike | | "els-gls" | "els-gls" |
| maxCondition | The most that these weights may differ, as a ratio of variances; 1 is "els" | | 10 | 10 |
| lowThreshold | Score above which a pixel is "possible" and leaves the background | SD of the background | 2.5 | 2.5 |
| highThreshold | Score above which it is "detected" | SD of the background | 5 | 5 |
| confidence | Share of the background's residuals that the limit for "no-call" is to hold | | 0.999 | 0.999, as every pixel is judged |
| maxIterations | Most times that pixels leave the background and it is fitted anew. A pixel that an earlier pass called possible or no-call stays so, even where its final score or residual is within the limits; applyTargetDetection judges once, and may call it otherwise. The time grows with the passes and the pixels: 128 x 128 pixels of 200 variables took 7 to 12 s on a computer | passes | 10 | 10 |

<!-- expect: ^1 background direction, stable -->
<!-- expect: target: (9|10) detected, 0 possible, [01] no-call, 0 clutter -->
<!-- expect: other: 0 detected, 0 possible, 4 no-call, 0 clutter -->
<!-- expect: target: 0 detected, 0 possible, 0 no-call, 10 clutter -->
<!-- expect: without the target, 2 background directions -->
```js
// A made-up image of 24 x 24 pixels: two background materials in changing amounts, 10 pixels with 3 to 10 % of a target, 4 with another material. What is each pixel called?
let state = 11;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 60 }, (_, j) => j);
const material = (centre, width) => channels.map((j) => 0.3 + Math.exp(-(((j - centre) / width) ** 2)));
const [first, second, target, other] = [material(20, 14), material(42, 12), material(31, 4), material(50, 3)];
const pixel = (share, unknown) => {
  const [a, level] = [random(), 0.9 + 0.2 * random()];
  return channels.map((j) => level * ((1 - share - unknown) * (a * first[j] + (1 - a) * second[j]) + share * target[j] + unknown * other[j]) + 0.002 * noise());
};
const holds = (i) => (i % 58 === 5 ? "target" : i % 140 === 90 ? "other" : "nothing");
const image = (blank) => Array.from({ length: 24 * 24 }, (_, i) => pixel(!blank && holds(i) === "target" ? 0.03 + (0.07 * i) / 576 : 0, !blank && holds(i) === "other" ? 0.1 : 0));
const count = (list) => ["detected", "possible", "no-call", "clutter"].map((call) => `${list.filter((v) => v === call).length} ${call}`).join(", ");
const spectra = image(false);
for (const clutterComponents of [1, 2, 4]) {
  const { pixelClass, stopReason } = await pw.iterativeTargetDetection(spectra, [target], { imageSize: [24, 24], clutterComponents });
  print(`${clutterComponents} background direction${clutterComponents > 1 ? "s" : ""}, ${stopReason}`);
  for (const what of ["target", "other", "nothing"]) print(`  ${what}: ${count(pixelClass.filter((_, i) => holds(i) === what))}`);
}
const { pixelClass } = await pw.iterativeTargetDetection(image(true), [target], { imageSize: [24, 24], clutterComponents: 2 });
print(`an image without the target, 2 background directions\n  ${count(pixelClass)}`);
```

## applyTargetDetection

- Title: Known materials in the next image, with a fitted detector
- Stage: predict
- Purpose: Calls every pixel of a new spectral image with the background, the targets and the limits that iterativeTargetDetection fitted on an earlier one; nothing is learned from the new image.
- Use it when: You inspect one image after another, and the calls must not depend on what else is in the picture, or an image is too small, or too full of the target, to give a background of its own; one spectrum is enough. Fit on an image, or on several stacked, that shows the background as it comes, check the limits on images without the target, then keep the model: it is plain data, also for JSON.
- Not when: The background changed (product, lamp, camera): its pixels are then no-calls, or targets that are none; fit anew. The fit had few pixels for each variable: 10 give three times the no-calls of 80; take 40 or more. Preprocess alike. A model with an axis takes only spectra on the same one: a dataset, or rows with axis and axisUnits; one fitted on plain rows only counts the variables. On the image of the fit some calls may differ: the fit keeps what an earlier pass called possible or no-call.
- Also called: apply target detection, calibrated detector, itd, inspection, screening, hyperspectral, imaging, find material, contaminant, score image, inline
- Needs: pure spectra
- Compare with: iterativeTargetDetection, scoreTargetTiles, spectralSimilarity, fitNetAnalyteSignal, detectionPerformance
- Evidence: imaging_patworks.json#targetDetection.modelTests[heldOutSpectraScoreIndependentlyOfCompanionRows]; imaging_reference.json#targetDetection

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imageSize | [height, width] of the image, whose pixels are given column by column: checked against the number of spectra and kept with the result | pixels | none | the size of your image |
| mask | One true or false per pixel: false leaves it out, and it is called "excluded" | | none | false for the edge, empty and saturated pixels |
| axis | Position of each variable, for spectra given as rows (a dataset has its own). It must be the model's, to the last digit and in its order | that of axisUnits | none | as in the fit |
| axisUnits | Unit of axis, given together with it; only where the axis of the model has none may it be left out. "cm-1", "cm^-1" and "1/cm" are one | | "" | as in the fit |

<!-- expect: half of the pixels hold it -->
<!-- expect: with the target: 18\d detected, 0 possible, 1\d no-call, 0 clutter -->
<!-- expect: with the target: 0 detected, 0 possible, 0 no-call, 200 clutter -->
<!-- expect: without: 0 detected, \d possible, 39\d no-call, 0 clutter -->
```js
// Three made-up images of 20 x 20 pixels with 8 % of a target in 8, 200 and 8 pixels; the background of the last one is another. How are they called with the model of the first?
let state = 23;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 60 }, (_, j) => j);
const material = (centre, width) => channels.map((j) => 0.3 + Math.exp(-(((j - centre) / width) ** 2)));
const target = material(31, 4);
const image = (every, shift = 0) => {
  const [first, second] = [material(20 + shift, 14), material(42, 12)];
  return Array.from({ length: 20 * 20 }, (_, i) => {
    const [a, level, share] = [random(), 0.9 + 0.2 * random(), i % every === 1 ? 0.08 : 0];
    return channels.map((j) => level * ((1 - share) * (a * first[j] + (1 - a) * second[j]) + share * target[j]) + 0.002 * noise());
  });
};
const options = { imageSize: [20, 20], axis: channels.map((j) => 900 + 10 * j), axisUnits: "nm" };
const show = (name, { pixelClass }, every) => {
  const count = (held) => ["detected", "possible", "no-call", "clutter"].map((call) => `${pixelClass.filter((v, i) => v === call && (i % every === 1) === held).length} ${call}`).join(", ");
  print(`${name}\n  with the target: ${count(true)}\n  without: ${count(false)}`);
};
const first = image(50);
const { model } = await pw.iterativeTargetDetection(first, [target], { ...options, clutterComponents: 2, targetNames: ["polymer"] });
const kept = JSON.parse(JSON.stringify(model)); // as from a file
show("the first image", await pw.applyTargetDetection(kept, first, options), 50);
const full = image(2);
show("half of the pixels hold it", await pw.applyTargetDetection(kept, full, options), 2);
show("... with a model of its own", await pw.iterativeTargetDetection(full, [target], { ...options, clutterComponents: 2 }), 2);
show("another background", await pw.applyTargetDetection(kept, image(50, 3), options), 50);
```

## scoreTargetTiles

- Title: Known materials in a large image, strip by strip
- Stage: predict
- Purpose: Does what applyTargetDetection does with an image, a few rows of it at a time, and can give each strip to a function of yours as soon as it is called.
- Use it when: An image is so large that a copy of it in the engine and all results at once are more than the tablet's memory holds, or you want to draw or count while the calls come. Give a sink then: it gets the row numbers and what was found in them, and nothing is kept. The calls are the same as those of the whole image, to the last digit.
- Not when: The image is of ordinary size: applyTargetDetection does the same and is simpler. The spectra themselves are held whole either way. A fit needs the whole image, or a part that shows all of its background: see iterativeTargetDetection.
- Also called: tiles, blocks, strips, large image, memory, out of memory, apply target detection, hyperspectral, imaging, callback, line by line
- Needs: pure spectra
- Compare with: applyTargetDetection, iterativeTargetDetection
- Evidence: imaging_patworks.json#tiles

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imageSize | [height, width] of the image, whose pixels are given column by column | pixels | must be given | the size of your image |
| tileHeight | Rows of a strip. The calls are the same with any | rows of the image | 32 | 32 |
| sink | Function (rows, tile) that is called with every strip in turn: rows are its row numbers from 0, tile has imageSize, pixelIndices (the numbers of its pixels in the image) and the results of these. Nothing is returned then. When it returns a promise, the next strip waits for that: a page of your own draws only then before the last strip is done (a dataset is copied once for it). What a script prints shows at once | | none | count or draw what you need of each strip |
| mask | One true or false per pixel of the whole image: false leaves it out, and it is called "excluded" | | none | false for the edge, empty and saturated pixels |
| axis | Position of each variable, for spectra given as rows (a dataset has its own). It must be the model's, to the last digit and in its order | that of axisUnits | none | as in the fit |
| axisUnits | Unit of axis, given together with it; only where the axis of the model has none may it be left out. "cm-1", "cm^-1" and "1/cm" are one | | "" | as in the fit |

<!-- expect: rows 20 to 39: 20 detected, the first in row 36, column 10 -->
<!-- expect: rows 40 to 59: 5 detected -->
<!-- expect: 25 in the strips, 25 in the whole image, 25 hold it -->
```js
// A made-up image of 60 x 40 pixels with a target in a few: count the detections of every strip as it comes.
let state = 31;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 40 }, (_, j) => j);
const material = (centre, width) => channels.map((j) => 0.3 + Math.exp(-(((j - centre) / width) ** 2)));
const [background, target] = [material(16, 12), material(27, 3)];
const [height, width] = [60, 40];
const holds = (row, column) => (row - 38) ** 2 + (column - 12) ** 2 < 9; // a speck
const spectra = Array.from({ length: height * width }, (_, i) => {
  const [level, share] = [0.9 + 0.2 * random(), holds(i % height, Math.floor(i / height)) ? 0.1 : 0]; // down the first column, then the second
  return channels.map((j) => level * ((1 - share) * background[j] + share * target[j]) + 0.002 * noise());
});
const imageSize = [height, width];
const { model } = await pw.iterativeTargetDetection(spectra, [target], { imageSize });
let detected = 0;
await pw.scoreTargetTiles(model, spectra, {
  imageSize,
  tileHeight: 20,
  sink: (rows, tile) => {
    const there = tile.pixelIndices.filter((_, k) => tile.pixelClass[k] === "detected");
    detected += there.length;
    print(`rows ${rows[0]} to ${rows.at(-1)}: ${there.length} detected${there.length ? `, the first in row ${there[0] % height}, column ${Math.floor(there[0] / height)}` : ""}`);
  },
});
const atOnce = await pw.applyTargetDetection(model, spectra, { imageSize });
print(`${detected} in the strips, ${atOnce.pixelClass.filter((call) => call === "detected").length} in the whole image, ${spectra.filter((_, i) => holds(i % height, Math.floor(i / height))).length} hold it`);
```

## StreamingRX

- Title: What stands out in the lines of a camera (RX)
- Stage: predict
- Purpose: Gives every pixel of a line-scan image, line by line as they arrive, its distance to the background of the lines before; what is unusual lies far, whatever it is.
- Use it when: Goods pass under a line-scan camera, you do not know what might be wrong with them, and the background drifts slowly. The distance counts in standard deviations of the background, all directions together. Each score() gives the detector for the next lines. It takes several at once with imageSize: [lines, pixels], pixel 0 of every line first, then pixel 1: lines.flat() is the wrong order, and nothing warns you. Set updateLimit when something odd may stay in view: without it the detector learns it as background after a few lines.
- Not when: You have spectra of what you look for: iterativeTargetDetection finds smaller amounts and says what it found. No limit comes with it: good pixels reach about 6 with 8 projections and 10 with 50, so choose one on lines you know to be good. A small feature counts for less in 8 random projections, in the example 10 instead of 54: take all variables when the lines have pixels enough. regularization is in squared units of the spectra: the default suits absorbance, not counts.
- Also called: rx, reed xiaoli, anomaly detection, line scan, pushbroom, inline, conveyor, streaming, real time, foreign matter, unknown material, hyperspectral, imaging, mahalanobis
- Needs: order of time
- Compare with: iterativeTargetDetection, HotellingT2, PCA
- Evidence: imaging_patworks.json#streaming.spike; imaging_reference.json#streaming[8 projections]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numProjections | Random sums of a few variables each that take the place of the spectrum. All variables are used as they are when there are no more than this | | | the number of variables when the lines it looks back on have many times as many pixels; else 8 to 20 |
| warmupLines | Lines at the start that are only learned from; their distances are NaN | lines | | as many as show the background as it is |
| momentum | Weight of each new line in the background, above 0 and at most 1: 0.1 looks back about 10 lines, 0.01 about 100 | | | 0.1 when lines are wide, less for narrow ones |
| updateLimit | Pixels farther than this are not learned from; without it all are | distance | | twice the largest distance of good lines |
| regularization | Added to every variance, so that the distance stays finite where nothing varies | squared units of the spectra | | about the variance of the noise |
| seed | Start of the random projections; the same gives the same | | | 380 |

<!-- expect: ^without a limit: good pixels up to (9|1\d)\.\d; the unknown from 5\d\.\d in its first line, \d\.\d in the 6th -->
<!-- expect: updateLimit 20: .* 5\d\.\d in the last -->
<!-- expect: all 60 lines at once: the unknown from 5\d\.\d in its first line -->
```js
// 60 made-up lines of 40 pixels on a slowly changing background. From line 30 on something unknown lies in pixels 11 to 13, for 20 lines.
let state = 3;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 50 }, (_, j) => j);
const material = (centre, width) => channels.map((j) => Math.exp(-(((j - centre) / width) ** 2)));
const [background, unknown] = [material(20, 14), material(36, 4)];
const there = (line, pixel) => line >= 30 && line < 50 && pixel >= 11 && pixel <= 13;
const lines = Array.from({ length: 60 }, (_, line) =>
  Array.from({ length: 40 }, (_, pixel) => {
    const level = 1 + 0.002 * line + 0.03 * noise();
    return channels.map((j) => level * background[j] + (there(line, pixel) ? 0.1 * unknown[j] : 0) + 0.004 * noise());
  }),
);
for (const updateLimit of [Infinity, 20]) {
  let detector = await pw.streamingRx({ numProjections: 50, momentum: 0.05, updateLimit });
  const largest = { good: 0 }; // the largest distance of a good pixel; and of the unknown in some of its lines, the smallest
  lines.forEach((line, k) => {
    const found = detector.score(line); // a line as it comes from the camera
    detector = found.detector; // for the next one
    const [odd, good] = [true, false].map((what) => Array.from(found.distances).filter((v, pixel) => there(k, pixel) === what && !Number.isNaN(v)));
    largest.good = Math.max(largest.good, ...good);
    if (odd.length) largest[k] = Math.min(...odd);
  });
  print(`${updateLimit === Infinity ? "without a limit" : "updateLimit 20"}: good pixels up to ${largest.good.toFixed(1)}; the unknown from ${largest[30].toFixed(1)} in its first line, ${largest[35].toFixed(1)} in the 6th, ${largest[49].toFixed(1)} in the last`);
}
// Several lines at once: pixel 0 of every line first, then pixel 1 of every line, and so on; the distances come in that order too.
const strip = lines[0].flatMap((_, pixel) => lines.map((line) => line[pixel]));
const { distances } = (await pw.streamingRx({ numProjections: 50, momentum: 0.05 })).score(strip, { imageSize: [60, 40] });
print(`all 60 lines at once: the unknown from ${Math.min(...[11, 12, 13].map((pixel) => distances[30 + 60 * pixel])).toFixed(1)} in its first line`);
```
