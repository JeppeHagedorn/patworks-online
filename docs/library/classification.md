# Classification

## DiscriminantAnalysis

- Title: LDA, QDA and regularised
- Stage: model
- Purpose: Separates classes by their means and covariances.
- Also called: linear quadratic discriminant analysis classification rda
- Needs: classes

## KNN classification

- Title: k-NN classification
- Stage: model
- Purpose: Gives a sample the class of its nearest spectra.
- Also called: nearest neighbour neighbor classification library identification
- Needs: classes

## PLSDA

- Title: PLS-DA
- Stage: model
- Purpose: Classification through PLS on the class memberships.
- Also called: discriminant analysis classes classification
- Needs: classes
- On the page: model

## SIMCA

- Title: SIMCA
- Stage: model
- Purpose: One PCA model per class; a sample may fit one class, several or none.
- Use it when: You must be able to say "this is none of the known materials", as in identity tests.
- Not when: The classes overlap and every sample must get a class; PLS-DA or discriminant analysis separate them better.
- Also called: class model, identity, authentication, soft independent modelling, raw material identification
- Needs: classes
- Compare with: PLSDA, DiscriminantAnalysis
- Evidence: classifiers_patworks.json#simca; classifiers_reference.json#crossValidation[beer SNV SIMCA 2 PCs]
- Time: 5 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Components of each class model; one number, or one per class | components | 2, then compare |
| confidence | Share of a class that its limits should accept | | 0.95 |
| scale | Divides each wavelength by its standard deviation within the class | | false for spectra |
| rule | Which limits a sample must meet: T2, Q, both, or their combined distance | | "both" |
| predictionRule | "strict": a class only when exactly one accepts. "mostprobable": always the nearest class | | "strict" |

<!-- expect: cross-validated: \d+ of \d+ in the right class only, \d+ in none or several -->
```js
// How many samples does exactly the right class accept, when they were not in the class models?
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.simca({ components: 2 })), cal, folds);
const given = cv.predictions.labels, right = given.filter((label, i) => label === cal.classes[i]).length, none = given.filter((label) => label === null).length;
print(`cross-validated: ${right} of ${cal.rows} in the right class only, ${none} in none or several`);
```
