# Maps of the samples

## TSNE

- Title: t-SNE map
- Stage: explore
- Purpose: Draws the spectra as points on a flat map so that similar ones lie side by side.
- Use it when: There are many samples of several kinds, and in the score plot of PCA they lie on top of one another, because they differ in more than two components. Look on the map for groups, for a sample among those of another kind, and for samples that hang together by day or instrument. Then look at the spectra: the map gives a hint, no proof. trustworthiness says how far its neighbours are true.
- Not when: You want to read distances: how far apart two groups lie, how wide or how dense they are says little, and a small perplexity finds groups in noise. New samples cannot be placed: take PCA. Fewer than about 30 samples: PCA shows them. The coordinates are no input for a model. Spectra with scatter need SNV first, or the map shows path length. Time grows with the square of the number of samples.
- Also called: tsne, stochastic neighbor embedding, nonlinear map, clusters, find groups, two dimensional picture
- Needs: nothing
- Compare with: trustworthiness, PCA, KernelPCA
- Evidence: maps_patworks.json#tsne.gradient; maps_patworks.json#tsne.neighborhoods; maps_reference.json#tsne

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numComponents | Coordinates of the map | | 2 | 2 |
| perplexity | About how many neighbours of a sample count. Small: many little groups, some by chance. Large: the broad picture. More than 1 and fewer than the samples | samples | 30 | 30, or a third of the samples if that is fewer; then half and twice it |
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
const flat = await (await pw.pca({ numComponents: 2 }).fit(spectra)).transform(spectra);
const [own, plain] = [await pw.trustworthiness(spectra, map, { numNeighbors }), await pw.trustworthiness(spectra, flat, { numNeighbors })];
print(`of the ${numNeighbors} nearest on the map: trustworthiness ${own.value.toFixed(3)}; in the score plot of PCA ${plain.value.toFixed(3)}`);
map.dispose();
```

## trustworthiness

- Title: trustworthiness of a map
- Stage: explore
- Purpose: Says how many of the neighbours seen on a map are neighbours in the spectra, and how many of those the map keeps.
- Use it when: You are about to believe a score plot or a t-SNE map. Near 1: samples side by side on the map are alike. About 0.5: as a map drawn at random. A low continuity says the reverse: like samples were torn apart. Compare maps of the same spectra, with the same number of neighbours.
- Not when: You want to know whether groups are real, or whether distances between them mean something: it looks at the nearest few only. It is no test and has no limit. It takes the spectra as you give them: give those that the map was made from, so after SNV if the map was. Repeated scans of one sample are each other's neighbours and make every map look good.
- Also called: neighborhood preservation, continuity, quality of a map, embedding quality, can I trust the score plot
- Needs: nothing
- Compare with: TSNE, PCA
- Evidence: maps_patworks.json#trustworthiness.byHand; maps_patworks.json#trustworthiness.definition; maps_reference.json#trust

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numNeighbors | How many nearest samples are looked at; fewer than half of the samples. A list gives a value for each | samples | 5 | 5, and the size of the groups you see |

<!-- expect: 1 component: trustworthiness \d\.\d{3}, continuity \d\.\d{3} -->
```js
// Up to 4 components of a PCA after SNV: from how many on do samples that lie together have like spectra?
const spectra = pw.preprocess(cal, [pw.snv()]);
const numNeighbors = Math.min(5, Math.ceil(cal.rows / 2) - 1);
const most = Math.min(4, cal.cols - 1, cal.rows - 1);
for (let k = 1; k <= most; k++) {
  const pca = await pw.pca({ numComponents: k }).fit(spectra);
  const { value, continuity } = await pw.trustworthiness(spectra, await pca.transform(spectra), { numNeighbors });
  print(`${k} component${k > 1 ? "s" : ""}: trustworthiness ${value.toFixed(3)}, continuity ${continuity.toFixed(3)}`);
  pca.dispose();
}
```
