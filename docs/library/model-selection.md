# Splits, searches and screens

## crossValidate

- Title: Cross-validation
- Stage: compare
- Purpose: Predicts every calibration sample by a model that has not seen it.
- Also called: cv rmsecv rmsep validation venetian blinds leave one out folds
- Needs: response
- On the page: cv-method

## makeSplits

- Title: Make folds
- Stage: splits
- Purpose: Builds folds by group, class, time or at random; for time a column of the samples can give the order.
- Also called: cross validation design group batch stratified holdout time series venetian chronological order lot
- Needs: nothing
- On the page: batch-controls

## plsPathSearch

- Title: Compare preprocessings over components
- Stage: compare
- Purpose: Scores several recipes at every component count on the same folds.
- Also called: which preprocessing best grid search optimise optimize
- Needs: response
- On the page: check-grid

## selectSamples

- Title: Kennard-Stone and DUPLEX
- Stage: splits
- Purpose: Chooses samples that cover the spectra evenly.
- Also called: sample selection calibration test split design representative
- Needs: nothing
- On the page: split-card

## gridSearch

- Title: Grid search
- Stage: compare
- Purpose: Scores every combination of settings by cross-validation.
- Also called: optimise optimize tune hyperparameter settings best window
- Needs: response
- On the page: check-grid

## nextReferenceSample

- Title: Which sample to analyse next
- Stage: splits
- Purpose: Ranks unmeasured samples by what their reference would add.
- Also called: active learning assay lab next reference
- Needs: response, new spectra

## parameterGrid

- Title: List of settings
- Stage: compare
- Purpose: Makes every combination of the settings you give.
- Also called: grid hyperparameter combinations
- Needs: nothing

## plsdaPathSearch

- Title: Compare PLS-DA recipes
- Stage: compare
- Purpose: Scores several recipes at every component count, for classes.
- Also called: classification grid search preprocessing
- Needs: classes

## randomSearch

- Title: Random search
- Stage: compare
- Purpose: Tries settings drawn at random.
- Also called: tune hyperparameter optimise optimize
- Needs: response

## sampleParameters

- Title: Draw random settings
- Stage: compare
- Purpose: Draws settings from ranges, for a random search.
- Also called: hyperparameter random log uniform
- Needs: nothing

## screeningPlan

- Title: Plan a preprocessing screen
- Stage: compare
- Purpose: Combines options of each stage into a list of recipes.
- Also called: combinations preprocessing design
- Needs: nothing

## screenPLS

- Title: Screen many preprocessings
- Stage: compare
- Purpose: Fits hundreds of recipes quickly and shows the best trade-offs.
- Also called: which preprocessing best automatic autoscale pareto compare all
- Needs: response

## screenPLSDA

- Title: Screen many preprocessings, classes
- Stage: compare
- Purpose: Fits hundreds of PLS-DA recipes quickly.
- Also called: classification which preprocessing best automatic
- Needs: classes

## selectAssayBatch

- Title: Choose a batch of samples to analyse
- Stage: splits
- Purpose: Picks several samples that together reduce the model's uncertainty most.
- Also called: active learning lab assay d-optimal reference
- Needs: response, new spectra

## stepGrid

- Title: One step with several settings
- Stage: compare
- Purpose: Makes a list of steps, one for each combination of settings.
- Also called: savitzky golay windows grid
- Needs: nothing
