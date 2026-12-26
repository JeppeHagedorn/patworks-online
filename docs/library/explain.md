# Explaining a fitted model

## PredictionGateway

- Title: Which number is explained
- Stage: model
- Purpose: Fixes the one number that an explanation is about: a response, or the score of one class of a classifier.
- Use it when: The model is a classifier, which has a score for each class, or it predicts several responses, or you want to know what a class score means before you explain it: scoreDefinition says so. The gateway then goes in the place of the model. A function of yours, which gets a dataset and returns one number per spectrum, is explained in the same way: a sum of two models, or the output of a model of several blocks.
- Not when: The model has one response: give the model itself to permutationImportance or permutationShapley. No score is a calibrated probability; those of knn() are shares of a few votes and move in steps, so small effects do not show. A model that ends in a transfer or a correction is explained with it, as are all its steps, and never by its last step alone.
- Also called: explainability, explainable, class score, which output, target, interpret model, black box
- Needs: classes
- Compare with: PLSDA, SIMCA, KNN classification
- Evidence: explain_patworks.json#gateway[the score of a class, in the order of the model's classes]; check_explain.mjs[the score of a class against independent calculations] the class scores are those that independent calculations in Python give for the same models

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| classLabel | The class whose score is explained; every classifier needs it, unless its labels are explained | | none | the class you care about |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| predictionType | "numeric" explains a number, "labels" the predicted class itself, which only permutationImportance takes | | "numeric" | leave out |

<!-- expect: score of .+: PLSDA .*not a probability -->
<!-- expect: least like .+ among its own samples: \S+ \(-?\d -->
```js
// What the score of one class is, and which samples of that class have the lowest.
const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: 1 })).fit(cal);
const classLabel = cal.classes[0];
const gateway = await pw.predictionGateway(fitted, { classLabel });
print(`score of ${classLabel}: ${gateway.scoreDefinition}`);
const { ids, values } = await gateway.predict(cal);
const own = ids.map((id, i) => [id, values[i]]).filter((_, i) => cal.classes[i] === classLabel).sort((a, b) => a[1] - b[1]);
print(`least like ${classLabel} among its own samples: ${own.slice(0, 3).map(([id, score]) => `${id} (${score.toPrecision(3)})`).join(", ")}`);
```
