# Maps of the samples

## TSNE

- Title: t-SNE map
- Stage: explore
- Purpose: Draws the spectra as points on a flat map so that similar ones lie side by side.
- Use it when: There are many samples of several kinds, and in the score plot of PCA they lie on top of one another, because they differ in more than two components. Look on the map for groups, for a sample among those of another kind, and for samples that hang together by day or instrument. Then look at the spectra: the map gives a hint, no proof. trustworthiness says how far its neighbours are true.
- Not when: You want to read distances: how far apart two groups lie, how wide or how dense they are says little, and a small perplexity finds groups in noise. New samples cannot be placed: take UMAP or PCA. Fewer than about 30 samples: PCA shows them. The coordinates are no input for a model. Spectra with scatter need SNV first, or the map shows path length. Time grows with the square of the number of samples.
- Also called: tsne, stochastic neighbor embedding, nonlinear map, clusters, find groups, two dimensional picture, map of samples
- Needs: nothing
- Compare with: UMAP, trustworthiness, PCA, KernelPCA
- Evidence: maps_patworks.json#tsne.gradient; maps_patworks.json#tsne.neighborhoods; maps_reference.json#tsne
- Time: 10 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numComponents | Coordinates of the map | | 2 | 2 |
| perplexity | About how many neighbours of a sample count. Small: many little groups, some by chance. Large: the broad picture. More than 1, and at most one less than the samples | samples | 30 | 30, or a third of the samples if that is fewer; then half and twice it |
| maxIterations | Most steps of the search | steps | 1000 | 1000; more if the last values of costHistory still fall |
| learningRate | Length of a step. Too small: the samples stay in a ball. Too large: they are thrown about, and klDivergence stays higher | | 200 | 200 for some hundreds of samples, 20 for fewer than about 100; the lower klDivergence is the better map |
| earlyExaggeration | How much harder neighbours are pulled together in the first steps, so that groups can form | | 12 | 12 |
| exaggerationIterations | How many first steps that is | steps | 250 | 250 |
| minGradientNorm | The search ends when the slope is below this | | 0.0000001 | leave it out |
| initialization | "pca" starts from the first components and uses no random numbers; "random" from a small cloud | | "pca" | "pca" |
| seed (only with initialization: "random") | Start of the random numbers: another one gives another map, turned or with its groups elsewhere | | 0 | 0, then a few others: what stays is there |
| standardize | Divides every wavelength by its spread first. For variables of different kinds; in spectra it raises noise | | false | false for spectra |
| maxMemoryMB | Refuses more samples than fit in this, by PATworks' count: about 2300 for 512 | MB | 512 | 512 |

<!-- expect: \d+ samples, perplexity \d+(\.\d)?: KL \d+\.\d{3} after \d+ steps -->
<!-- expect: of the \d+ nearest on the map: trustworthiness \d\.\d{3}; in the score plot of PCA \d\.\d{3} -->
```js
// A map of the spectra after SNV, and whether it shows neighbours better than the first two components of a PCA.
const spectra = pw.preprocess(cal, [pw.snv()]);
const perplexity = Math.min(30, (cal.rows - 1) / 3);
const map = await pw.tsne(spectra, { perplexity, learningRate: cal.rows < 100 ? 20 : 200 }); // few samples: short steps
const along = (c) => cal.ids.map((_, i) => map.embedding[map.numComponents * i + c]);
plot.scatter({ x: along(0), y: along(1), labels: cal.ids, xLabel: "tsne0", yLabel: "tsne1", title: "t-SNE after SNV" });
print(`${cal.rows} samples, perplexity ${Number(perplexity.toFixed(1))}: KL ${map.klDivergence.toFixed(3)} after ${map.numIterations} steps`);
map.warnings.forEach((warning) => print(warning));

const numNeighbors = Math.min(5, Math.ceil(cal.rows / 2) - 1);
const flat = await (await pw.pca({ numComponents: 2, solver: "auto" }).fit(spectra)).transform(spectra);
const [own, plain] = [await pw.trustworthiness(spectra, map, { numNeighbors }), await pw.trustworthiness(spectra, flat, { numNeighbors })];
print(`of the ${numNeighbors} nearest on the map: trustworthiness ${own.value.toFixed(3)}; in the score plot of PCA ${plain.value.toFixed(3)}`);
map.dispose();
```

## UMAP

- Title: UMAP map
- Stage: explore
- Purpose: Draws the spectra as points on a flat map by their nearest neighbours, and can place new ones on it.
- Use it when: You want what t-SNE shows, groups and samples that lie among another kind, and also to see where new samples fall, or you have more samples than t-SNE can take. As a step it is fitted again in every fold. Try a few seeds and numbers of neighbours: what is there in all of them is in the spectra. trustworthiness says how far its neighbours are true.
- Not when: You want to read distances or density: they are partly made by the method. A sample unlike all others is still placed beside someone, and nothing warns: keep T² and Q of a PCA beside it. There are no loadings. As the input of a calibration it seldom beats PCA or PLS; compare them in the same folds. Spectra with scatter need SNV first.
- Also called: map of samples, uniform manifold approximation and projection, manifold, neighbor graph, nonlinear map, clusters, find groups
- Needs: nothing
- Compare with: TSNE, trustworthiness, PCA, KernelPCA
- Evidence: maps_patworks.json#umap.neighborhoods; maps_patworks.json#umap.graph; maps_reference.json#umap; maps_reference.json#curves
- Time: 13 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Coordinates of the map | | 2 |
| numNeighbors | How many nearest samples each is tied to. Few: small groups, some by chance. Many: the broad picture. Fewer than the samples | samples | 15, or a quarter of the samples if that is fewer; then half and twice it |
| minDist | How close neighbours may lie on the map; larger loosens the groups | | 0.1 |
| spread | The size of the map; minDist cannot exceed it | | 1 |
| localConnectivity | How many nearest samples count as fully tied, whatever their distance. Below the logarithm to base 2 of numNeighbors, or the ties cannot be weighed, and a warning says so | samples | 1 |
| maxIterations | Rounds over all pairs of neighbours; all of them are done | rounds | 300; 500 for fewer than some hundreds of samples |
| transformEpochs | Rounds for a new sample | rounds | 100 |
| learningRate | Length of the first steps; they get shorter to the end | | 1 |
| negativeSampleRate | How many samples drawn at random push for every neighbour that pulls | samples | 5 |
| repulsionStrength | How hard they push; larger drives groups apart | | 1 |
| initialization | "spectral" starts from the ties of all samples, so that the broad order is more alike from seed to seed; "random" from a cloud | | "spectral" |
| standardize | Divides every wavelength by its spread first. For variables of different kinds; in spectra it raises noise | | false for spectra |
| seed | Start of the random numbers: another one gives another map | | 0, then a few others: what stays is there |
| maxMemoryMB | Refuses data that need more, by PATworks' count | MB | 512 |

<!-- expect: UMAP, seed 0: trustworthiness \d\.\d{3}, continuity \d\.\d{3} -->
<!-- expect: PCA: trustworthiness \d\.\d{3}, continuity \d\.\d{3} -->
```js
// A map of the spectra after SNV, how far its neighbours are true with three seeds, and the same of a PCA.
const spectra = pw.preprocess(cal, [pw.snv()]);
const numNeighbors = Math.max(2, Math.min(15, Math.round(cal.rows / 4)));
const nearest = Math.min(5, Math.ceil(cal.rows / 2) - 1); // the neighbours that are looked at
const judge = async (name, map) => {
  const { value, continuity } = await pw.trustworthiness(spectra, map, { numNeighbors: nearest });
  print(`${name}: trustworthiness ${value.toFixed(3)}, continuity ${continuity.toFixed(3)}`);
};
for (const seed of [0, 1, 2]) {
  const map = await pw.umap({ numNeighbors, seed }).fit(spectra); // map.transform(others) places other samples
  const along = (c) => cal.ids.map((_, i) => map.embedding[map.numComponents * i + c]);
  if (seed === 0) plot.scatter({ x: along(0), y: along(1), labels: cal.ids, xLabel: "umap0", yLabel: "umap1", title: "UMAP after SNV" });
  await judge(`UMAP, seed ${seed}`, map);
  map.dispose();
}
await judge("PCA", await (await pw.pca({ numComponents: 2, solver: "auto" }).fit(spectra)).transform(spectra));
```

## trustworthiness

- Title: trustworthiness of a map
- Stage: explore
- Purpose: Says how many of the neighbours seen on a map are neighbours in the spectra, and how many of those the map keeps.
- Use it when: You are about to believe a score plot, a t-SNE or a UMAP map. Near 1: samples side by side on the map are alike. About 0.5: as a map drawn at random. A low continuity says the reverse: like samples were torn apart. Compare maps of the same spectra, with the same number of neighbours.
- Not when: You want to know whether groups are real, or whether distances between them mean something: it looks at the nearest few only. It is no test and has no limit. It takes the spectra as you give them: give those that the map was made from, so after SNV if the map was. Repeated scans of one sample are each other's neighbours and make every map look good.
- Also called: neighborhood preservation, continuity, quality of a map, embedding quality, can I trust the score plot
- Needs: nothing
- Compare with: TSNE, UMAP, PCA
- Evidence: maps_patworks.json#trustworthiness.byHand; maps_patworks.json#trustworthiness.definition; maps_reference.json#trust
- Time: 10 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numNeighbors | How many nearest samples are looked at; fewer than half of the samples. A list gives a value for each | samples | 5 | 5, and the size of the groups you see |

<!-- expect: 1 component: trustworthiness \d\.\d{3}, continuity \d\.\d{3} -->
```js
// Up to 4 components of a PCA after SNV: from how many on do samples that lie together have like spectra?
const spectra = pw.preprocess(cal, [pw.snv()]);
const numNeighbors = Math.min(5, Math.ceil(cal.rows / 2) - 1);
const most = Math.min(4, cal.cols - 1, cal.rows - 1);
const pca = await pw.pca({ numComponents: most, solver: "auto" }).fit(spectra);
const { scores } = await pca.transform(spectra);
for (let k = 1; k <= most; k++) {
  const map = { X: scores.filter((_, i) => i % most < k), rows: cal.rows }; // the first k of each row
  const { value, continuity } = await pw.trustworthiness(spectra, map, { numNeighbors });
  print(`${k} component${k > 1 ? "s" : ""}: trustworthiness ${value.toFixed(3)}, continuity ${continuity.toFixed(3)}`);
}
```
