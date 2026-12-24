# Regression models

## Pipeline

- Title: Pipeline
- Stage: model
- Purpose: Chains preprocessing steps and one model, so that everything is refitted inside every fold.
- Also called: chain workflow recipe combine sequence
- Needs: response
- On the page: recipe-card

## PLS

- Title: PLS
- Stage: model
- Purpose: The standard linear calibration for spectra.
- Also called: partial least squares pls1 calibration latent variables regression simpls ikpls
- Needs: response
- On the page: model

## MLR

- Title: MLR
- Stage: model
- Purpose: Least squares on a few wavelengths.
- Also called: multiple linear regression ols few wavelengths filter
- Needs: response

## PCR

- Title: PCR
- Stage: model
- Purpose: Least squares on principal component scores.
- Also called: principal component regression
- Needs: response
- On the page: model

## HuberPLS

- Title: Huber PLS
- Stage: model
- Purpose: PLS that gives less weight to samples with large residuals.
- Also called: robust wrong references outlier irls
- Needs: response

## KernelPLS

- Title: Kernel PLS
- Stage: model
- Purpose: PLS for curved relations, through a kernel.
- Also called: nonlinear rbf gaussian polynomial
- Needs: response

## KNN regression

- Title: k-NN regression
- Stage: model
- Purpose: Predicts the mean response of the nearest spectra.
- Also called: nearest neighbour neighbor library local
- Needs: response
- Script name: knnRegression

## LocallyWeightedPLS

- Title: Locally weighted PLS
- Stage: model
- Purpose: Fits a small PLS model near each new sample.
- Also called: local lwr lw-pls nonlinear just in time
- Needs: response

## LSSVM

- Title: LS-SVM
- Stage: model
- Purpose: Kernel regression for curved relations.
- Also called: least squares support vector machine nonlinear rbf kernel ridge
- Needs: response

## MultiBlockRegressor

- Title: Several instruments in one model
- Stage: model
- Purpose: Joins blocks of data by sample id and fits one model.
- Also called: multiblock data fusion nir raman sensors process data
- Needs: response, blocks

## PredictionEnsemble

- Title: Average several models
- Stage: model
- Purpose: Combines models by a mean, a median or weights from cross-validation.
- Also called: ensemble stacking consensus combine
- Needs: response

## SPORT

- Title: SPORT
- Stage: model
- Purpose: Combines several preprocessings, one after another, in one PLS model.
- Also called: sequential preprocessing orthogonalization boosting so-pls roger
- Needs: response

## Leverage

- Title: Leverage
- Stage: model
- Purpose: How much a sample can pull the model.
- Also called: hat influence extreme sample
- Needs: response
- On the page: diagnostics-panel
- Script name: FittedPipeline.regressionInfluence

## CooksDistance

- Title: Cook's distance
- Stage: model
- Purpose: How much the model changes when a sample is left out.
- Also called: influence influential outlier
- Needs: response
- On the page: diagnostics-panel

## StudentizedResiduals

- Title: Studentized residuals
- Stage: model
- Purpose: Residuals corrected for the pull of each sample.
- Also called: wrong reference outlier y residual
- Needs: response
- On the page: diagnostics-panel

## modelContributions

- Title: Which wavelengths caused the alarm?
- Stage: model
- Purpose: Splits T2 and Q of a sample over the wavelengths.
- Also called: contribution plot why outlier fault diagnosis
- Needs: response

## plsInnerRelations

- Title: Inner relation: T against U
- Stage: model
- Purpose: Shows whether each component is linear in the response.
- Also called: t u scores nonlinearity curvature linearity
- Needs: response

## regressionInfluence

- Title: Influence table
- Stage: model
- Purpose: Leverage, residual and Cook's distance of every sample.
- Also called: influence plot outlier
- Needs: response
- On the page: diagnostics-panel

## sampleDiagnostics

- Title: Which samples need a look?
- Stage: model
- Purpose: One table of every outlier measure, with a word for each sample.
- Also called: outlier triage suspicious sample good leverage bad
- Needs: response
- On the page: diagnostics-panel
