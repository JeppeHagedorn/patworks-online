# Similarity to known materials, and pure pixels

## spectralSimilarity

- Title: Similarity to target spectra (SAM, GSAM, ACE)
- Stage: explore
- Purpose: Gives every spectrum one cosine for each spectrum of a library: 1 the same shape, 0 unrelated, -1 opposite, whatever the intensity.
- Use it when: You have reference spectra and ask which one a spectrum is, or where in an image a material is. "sam" compares the spectra as they are, for materials that stand alone. Where the material is only a small part of what is measured, give background spectra as clutter and take "gsam" or "ace": they count a difference for less where the background itself varies. In the example "gsam" puts all 10 spectra with 4 % of a substance first, "sam" 4 of them.
- Not when: You want a yes or no without a limit of your own: some target is always the most alike, also for a material the library does not hold. Set the limit on spectra you know, and check it on others. Background spectra that hold much of the target hide it, and nothing warns you. An offset upsets "sam": preprocess spectra and targets alike first, by SNV or a derivative. A cosine is no amount; for that see CLS and PLS.
- Also called: spectral angle mapper, sam, gsam, ace, adaptive cosine estimator, matched filter, cosine similarity, library search, spectral matching, identify material, target detection, hyperspectral, imaging, contamination, whitening
- Needs: pure spectra
- Compare with: unmixSuccessiveProjection, spectralDistance, fitNetAnalyteSignal, SIMCA, detectionPerformance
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
- Not when: Some material is nowhere pure: a mixture is then taken for it, every fraction is off, and nothing warns you. A saturated or broken pixel is chosen among the first: leave such pixels out with mask. One material too many is only noise; the fractions then often do not settle (converged is false). The fractions are shares of the signal, not of mass. They need signals that add up, such as absorbance: SNV, or any other scaling of each spectrum by itself, undoes that.
- Also called: spa, endmember, endmember extraction, pure pixel, unmixing, fraction map, abundance, hyperspectral, imaging, fcls, spectral unmixing, nmf, chemical image
- Needs: nothing
- Compare with: MCR, spectralSimilarity, CLS, PCA
- Evidence: imaging_patworks.json#unmixing[pure pixels recovered, mixtures reconstructed]; imaging_reference.json#unmixing

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imageSize | [height, width] of the image, whose pixels are given column by column: checked against the number of spectra and kept with the result | pixels | none | the size of your image |
| mask | One true or false per pixel: false leaves it out, and its fractions are NaN | | none | false for saturated and empty pixels |
| maxIterations | Most steps for the fractions, with three materials or more | steps | 500 | 500. When converged is false, first try one material fewer |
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
