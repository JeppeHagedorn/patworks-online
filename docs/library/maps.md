# Maps of the samples

## trustworthiness

- Title: trustworthiness of a map
- Stage: explore
- Purpose: Says how many of the neighbours seen on a map are neighbours in the spectra, and how many of those the map keeps.
- Use it when: You are about to believe a score plot, or another map of the samples. Near 1: samples side by side on the map are alike. About 0.5: as a map drawn at random. A low continuity says the reverse: like samples were torn apart. Compare maps of the same spectra, with the same number of neighbours.
- Not when: You want to know whether groups are real, or whether distances between them mean something: it looks at the nearest few only. It is no test and has no limit. It takes the spectra as you give them: give those that the map was made from, so after SNV if the map was. Repeated scans of one sample are each other's neighbours and make every map look good.
- Also called: neighborhood preservation, continuity, quality of a map, embedding quality, can I trust the score plot
- Needs: nothing
- Compare with: PCA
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
