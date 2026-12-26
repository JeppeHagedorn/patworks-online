# Similarity to known materials, and pure pixels

## spectralSimilarity

- Title: Similarity to target spectra (SAM, GSAM, ACE)
- Stage: explore
- Purpose: Gives every spectrum one cosine for each spectrum of a library: 1 the same shape, 0 unrelated, -1 opposite, whatever the intensity.
- Use it when: You have reference spectra and ask which one a spectrum is, or where in an image a material is. "sam" compares the spectra as they are, for materials that stand alone. Where the material is only a small part of what is measured, give background spectra as clutter and take "gsam" or "ace": they count a difference for less where the background itself varies. In the example "gsam" puts all 10 spectra with 4 % of a substance first, "sam" 4 of them.
- Not when: You want a yes or no without a limit of your own: some target is always the most alike, also for a material the library does not hold. Set the limit on spectra you know, and check it on others. Background spectra that hold much of the target hide it, and nothing warns you. An offset upsets "sam": preprocess spectra and targets alike first, by SNV or a derivative. A cosine is no amount; for that see CLS and PLS.
- Also called: spectral angle mapper, sam, gsam, ace, adaptive cosine estimator, matched filter, cosine similarity, library search, spectral matching, identify material, target detection, hyperspectral, imaging, contamination, whitening
- Needs: pure spectra
- Compare with: spectralDistance, fitNetAnalyteSignal, SIMCA, detectionPerformance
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
