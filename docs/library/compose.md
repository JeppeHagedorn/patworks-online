# Steps in branches, steps by name, and augmentation

## Transformer

- Title: Any step by its PATworks name
- Stage: preprocess
- Purpose: Makes a step from the name and option names used in MATLAB.
- Also called: matlab name generic transformer
- Needs: nothing
- Script name: step

## AddNoise

- Title: Add noise
- Stage: preprocess
- Purpose: Makes noisy copies of training spectra.
- Also called: augmentation robust simulate
- Needs: nothing

## Augmenter

- Title: Stack augmented copies
- Stage: preprocess
- Purpose: Adds changed copies of the training spectra to the training data.
- Also called: augmentation robust more data simulate
- Needs: nothing
- Script name: augmentation.augment

## BaselineShift

- Title: Add baseline offsets
- Stage: preprocess
- Purpose: Makes copies with a random offset.
- Also called: augmentation robust simulate
- Needs: nothing

## FractionalShift

- Title: Add small axis shifts
- Stage: preprocess
- Purpose: Makes copies shifted by a fraction of a point.
- Also called: augmentation wavelength shift robust simulate
- Needs: nothing

## GaussianBroadening

- Title: Broaden peaks
- Stage: preprocess
- Purpose: Makes copies with lower resolution.
- Also called: augmentation resolution bandwidth instrument simulate
- Needs: nothing

## IndexShift

- Title: Add whole-point shifts
- Stage: preprocess
- Purpose: Makes copies shifted by whole points.
- Also called: augmentation wavelength shift simulate
- Needs: nothing

## ScatterShift

- Title: Add scatter effects
- Stage: preprocess
- Purpose: Makes copies with random scale, offset and slope.
- Also called: augmentation scatter robust simulate particle size
- Needs: nothing

## SpectrumScale

- Title: Add random scaling
- Stage: preprocess
- Purpose: Makes copies multiplied by a random factor.
- Also called: augmentation path length robust simulate
- Needs: nothing

## ColumnTransformer

- Title: Different steps for different regions
- Stage: preprocess
- Purpose: Treats parts of the spectrum differently and joins the results.
- Also called: branch parallel region blocks split preprocessing
- Needs: nothing

## FeatureUnion

- Title: Several treatments side by side
- Stage: preprocess
- Purpose: Puts the outputs of several treatments beside each other for one model.
- Also called: branch parallel combine fusion scores bands
- Needs: nothing

## fitSteps

- Title: Apply steps without a model
- Stage: preprocess
- Purpose: Fits preprocessing on the calibration rows and applies it to others; also undoes some steps.
- Also called: transform preprocessed spectra inverse
- Needs: nothing
