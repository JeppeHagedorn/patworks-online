# Preprocessing

## AirPLS

- Title: airPLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background; points above the baseline lose all weight.
- Also called: background fluorescence drift adaptive reweighted asymmetric raman
- Needs: nothing
- On the page: prep-card

## ArPLS

- Title: arPLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background with weights from the noise below the baseline.
- Also called: background fluorescence drift asymmetric reweighted raman
- Needs: nothing
- On the page: prep-card

## AsLS

- Title: AsLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background by asymmetric least squares.
- Also called: als background fluorescence drift eilers asymmetric raman
- Needs: nothing
- On the page: prep-card

## BandNormalizer

- Title: Normalise to a band
- Stage: preprocess
- Purpose: Divides each spectrum by the mean or area of a reference band.
- Also called: internal standard reference band area ratio normalization
- Needs: nothing
- On the page: prep-card
- Script name: bandNormalize

## EMSC

- Title: EMSC
- Stage: preprocess
- Purpose: Corrects scatter, baseline and known interferents in one least-squares fit.
- Also called: extended multiplicative scatter correction interferent path length martens
- Needs: nothing
- On the page: prep-card

## HampelFilter

- Title: Hampel spike filter
- Stage: preprocess
- Purpose: Replaces single points that stand out from their neighbours by the local median.
- Also called: spike cosmic ray despike outlier pixel dead pixel
- Needs: nothing
- On the page: prep-card
- Script name: hampel

## IntensityConverter

- Title: Convert intensity units
- Stage: preprocess
- Purpose: Converts between absorbance, transmittance, reflectance and Kubelka-Munk.
- Also called: absorbance transmittance reflectance log 1/r kubelka munk unit
- Needs: nothing
- Script name: convertIntensity

## LinearBaseline

- Title: Straight-line baseline
- Stage: preprocess
- Purpose: Subtracts the line through the first and last point.
- Also called: two point offset slope tilt
- Needs: nothing
- On the page: prep-card

## MeanCenter

- Title: Mean-centre
- Stage: preprocess
- Purpose: Subtracts the mean calibration spectrum.
- Also called: centering centring centre average
- Needs: nothing
- On the page: prep-card

## MeanFilter

- Title: Moving mean
- Stage: preprocess
- Purpose: Smooths with a moving average.
- Also called: boxcar smoothing noise average
- Needs: nothing
- On the page: prep-card

## MedianFilter

- Title: Moving median
- Stage: preprocess
- Purpose: Smooths with a moving median; removes narrow spikes.
- Also called: spike cosmic ray smoothing noise despike
- Needs: nothing
- On the page: prep-card

## MSC

- Title: MSC
- Stage: preprocess
- Purpose: Removes offset and scale of each spectrum against a reference spectrum.
- Also called: multiplicative scatter correction scattering particle size path length geladi
- Needs: nothing
- On the page: prep-card

## NonNegativeClip

- Title: Clip negative values
- Stage: preprocess
- Purpose: Sets negative values to zero, or takes their size.
- Also called: negative zero absolute
- Needs: nothing
- Script name: nonNegative

## NorrisWilliamsDerivative

- Title: Norris-Williams derivative
- Stage: preprocess
- Purpose: Gap derivative with segment averaging.
- Also called: gap segment first second derivative nw
- Needs: nothing
- On the page: prep-card
- Script name: norrisWilliams

## ParetoScaler

- Title: Pareto scaling
- Stage: preprocess
- Purpose: Divides each variable by the square root of its standard deviation.
- Also called: scaling umetrics simca
- Needs: nothing
- On the page: prep-card
- Script name: paretoScale

## PeakNormalizer

- Title: Normalise to a peak
- Stage: preprocess
- Purpose: Divides each spectrum by its value at one position.
- Also called: internal standard ratio normalization height
- Needs: nothing
- On the page: prep-card
- Script name: peakNormalize

## PolynomialBaseline

- Title: Detrend (polynomial baseline)
- Stage: preprocess
- Purpose: Subtracts a low-order polynomial from each spectrum.
- Also called: baseline background slope curvature barnes offset
- Needs: nothing
- On the page: prep-card
- Script name: detrend

## RangeNormalizer

- Title: Scale to 0-1
- Stage: preprocess
- Purpose: Scales each spectrum to its own minimum and maximum.
- Also called: min max normalization
- Needs: nothing
- On the page: prep-card
- Script name: rangeNormalize

## RNV

- Title: RNV
- Stage: preprocess
- Purpose: Robust version of SNV, from percentiles.
- Also called: robust normal variate scatter
- Needs: nothing
- On the page: prep-card

## RubberbandBaseline

- Title: Rubber-band baseline
- Stage: preprocess
- Purpose: Subtracts the lower convex hull of each spectrum.
- Also called: convex hull background raman ir
- Needs: nothing
- On the page: prep-card
- Script name: rubberband

## SavGol

- Title: Savitzky-Golay
- Stage: preprocess
- Purpose: Smooths or differentiates by fitting a polynomial in a moving window.
- Also called: sg derivative smoothing first second noise golay
- Needs: nothing
- On the page: prep-card

## SNV

- Title: SNV
- Stage: preprocess
- Purpose: Removes scatter by centring and scaling each spectrum on its own.
- Also called: standard normal variate scatter scattering particle size path length normalization barnes
- Needs: nothing
- On the page: prep-card

## StandardScaler

- Title: Autoscale
- Stage: preprocess
- Purpose: Centres each variable and divides it by its standard deviation.
- Also called: standardize unit variance uv scaling
- Needs: nothing
- On the page: prep-card
- Script name: standardScale

## VectorNormalizer

- Title: Vector normalisation
- Stage: preprocess
- Purpose: Divides each spectrum by its length.
- Also called: unit length l2 area norm normalization
- Needs: nothing
- On the page: prep-card
- Script name: vectorNormalize

## WhittakerFilter

- Title: Whittaker smoother
- Stage: preprocess
- Purpose: Smooths by penalised least squares; can choose its own strength.
- Also called: penalized smoothing noise eilers gcv
- Needs: nothing
- On the page: prep-card
- Script name: whittaker

## BlockScaler

- Title: Block scaling
- Stage: preprocess
- Purpose: Gives every block of variables the same total variance.
- Also called: fusion block weighting multi block
- Needs: nothing
- Script name: blockScale

## CenteredVectorNormalizer

- Title: Centred vector normalisation
- Stage: preprocess
- Purpose: Centres each spectrum, then scales it to length one.
- Also called: snv unit length normalization
- Needs: nothing
- Script name: centeredVectorNormalize

## ConstantBaseline

- Title: Offset correction
- Stage: preprocess
- Purpose: Subtracts the mean of a flat region from each spectrum.
- Also called: offset shift zero baseline single point
- Needs: nothing

## DirectOrthogonalization

- Title: DO: direct orthogonalisation
- Stage: preprocess
- Purpose: Removes the largest variation that is orthogonal to the response.
- Also called: orthogonal do filter andersson
- Needs: response

## EISC

- Title: EISC
- Stage: preprocess
- Purpose: Inverse scatter correction with wavelength terms; uses the response unless pure spectra are given.
- Also called: extended inverted signal correction scatter
- Needs: response

## EPO

- Title: EPO
- Stage: preprocess
- Purpose: Removes the directions that an external disturbance, such as temperature or moisture, moves the spectra in.
- Also called: external parameter orthogonalisation temperature moisture humidity robust interference roger
- Needs: response, external spectra

## FeatureModeScaler

- Title: Scale one mode of a data cube
- Stage: preprocess
- Purpose: Centres or scales unfolded multiway data along one mode.
- Also called: multiway tensor unfold
- Needs: nothing
- Script name: featureModeScale

## FittedImputer

- Title: Fill missing readings
- Stage: preprocess
- Purpose: Fills gaps from the calibration rows, refitted in every fold.
- Also called: nan missing values gaps impute imputation interpolate
- Needs: nothing
- Script name: fittedImputerStep

## GaussianSmoother

- Title: Gaussian smoothing
- Stage: preprocess
- Purpose: Smooths with a Gaussian window.
- Also called: smoothing noise blur
- Needs: nothing

## GLSW

- Title: GLSW
- Stage: preprocess
- Purpose: Down-weights the directions in which samples with equal response differ.
- Also called: generalized least squares weighting clutter interference temperature day effect
- Needs: response

## GroupCenter

- Title: Centre within groups
- Stage: preprocess
- Purpose: Subtracts from each spectrum the mean spectrum of its own batch, day or instrument.
- Use it when: Batches differ by a constant shape that has nothing to do with the response.
- Not when: The batches differ in the response itself; the step then removes what you want to predict. A new batch has no mean yet: such rows are refused, or centred by the mean of the batch means.
- Also called: batch effect, lot, day, instrument difference, drift, centring
- Needs: batches, response
- Compare with: GLSW, EPO, MeanCenter
- Evidence: scalers_reference.json#groupCenter[GroupCenter within pooled=False unseen=centroid]; prep_patworks.json#pipelines[GroupCenter in a Pipeline: fold-local group means]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| mode | "within": the mean of the row's own group. "centroid": one mean for all, each group with equal weight | | "within" |
| pooledScale | Also divides by the standard deviation within groups | | false |
| unseenGroup | What to do with a group the calibration has not seen: refuse, or use the mean of the group means | | "centroid" to predict new batches |

<!-- expect: leaving whole batches out: RMSECV \d+\.\d{4} without, \d+\.\d{4} with -->
```js
// Does centring within batches help to predict a batch the model has not seen?
const batches = [...new Set(cal.groups)];
const largest = Math.max(...batches.map((batch) => cal.groups.filter((other) => other === batch).length));
const components = Math.min(3, cal.rows - largest); // no more than there are samples without the largest batch
const scheme = { method: "groups", folds: Math.min(5, batches.length) };
const without = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components })), cal, scheme);
const within = await pw.crossValidate(pw.pipeline(pw.snv(), pw.groupCenterStep({ unseenGroup: "centroid" }), pw.pls({ components })), cal, scheme);
print(`leaving whole batches out: RMSECV ${without.rmse.toFixed(4)} without, ${within.rmse.toFixed(4)} with (${batches.length} batches, ${components} components)`);
```

## IModPolyBaseline

- Title: Modified polynomial baseline
- Stage: preprocess
- Purpose: Fits a polynomial under the peaks by repeated clipping.
- Also called: raman fluorescence background modpoly zhao
- Needs: nothing

## LOWESSSmoother

- Title: LOWESS smoothing
- Stage: preprocess
- Purpose: Smooths by local lines, with robust weights if wanted.
- Also called: loess smoothing noise local
- Needs: nothing

## MinMaxScaler

- Title: Min-max scaling of variables
- Stage: preprocess
- Purpose: Scales each wavelength to a range from the calibration rows.
- Also called: range normalization
- Needs: nothing
- Script name: minMaxScale

## ModifiedSincFilter

- Title: Modified-sinc smoothing
- Stage: preprocess
- Purpose: Smooths with a flatter pass band than Savitzky-Golay.
- Also called: smoothing noise schmid savitzky
- Needs: nothing

## normalizationReport

- Title: What did the normalisation divide by?
- Stage: preprocess
- Purpose: Lists the divisor of every scan and flags the ones to review.
- Also called: snv check divisor quality scan report
- Needs: nothing

## OPLEC

- Title: OPLEC
- Stage: preprocess
- Purpose: Estimates each sample's path length from the response, then corrects for it.
- Also called: optical path length estimation correction
- Needs: response

## OPLSFilter

- Title: OPLS filter
- Stage: preprocess
- Purpose: Removes variation orthogonal to the response, so that one predictive component is easier to read.
- Also called: orthogonal pls trygg wold osc filter
- Needs: response

## OSC

- Title: OSC
- Stage: preprocess
- Purpose: Removes variation in the spectra that is unrelated to the response.
- Also called: orthogonal signal correction filter wold fearn
- Needs: response

## PoissonScaler

- Title: Poisson scaling
- Stage: preprocess
- Purpose: Scales counts by the square root of their mean.
- Also called: counts shot noise raman imaging
- Needs: nothing
- Script name: poissonScale

## PQN

- Title: PQN
- Stage: preprocess
- Purpose: Corrects dilution by the median quotient against a reference spectrum.
- Also called: probabilistic quotient normalization dilution metabolomics
- Needs: nothing

## PSplineSmoother

- Title: P-spline smoothing
- Stage: preprocess
- Purpose: Smooths with penalised splines; can choose its own strength.
- Also called: penalized spline smoothing noise
- Needs: nothing

## ReferenceBaseline

- Title: Subtract a reference spectrum
- Stage: preprocess
- Purpose: Subtracts a measured blank, scaled to each spectrum if wanted.
- Also called: background blank solvent water probe subtraction
- Needs: external spectra

## SIMCADerivative

- Title: Derivative as in SIMCA software
- Stage: preprocess
- Purpose: Quadratic derivative with the window rules of that program.
- Also called: umetrics derivative savitzky
- Needs: nothing

## SNIPBaseline

- Title: SNIP baseline
- Stage: preprocess
- Purpose: Finds the smooth background under sharp peaks by repeated clipping, and subtracts it.
- Use it when: Many narrow peaks sit on a slow background, as in Raman or XRF. You need one number only, the width of the widest peak.
- Not when: The bands are as broad as the background, as in most NIR spectra. It then removes part of the signal. Use a derivative, MSC or detrending there.
- Also called: raman, fluorescence, background, peak clipping, xrf, drift
- Needs: nothing
- Compare with: AsLS, ArPLS, TopHatBaseline
- Evidence: smoothers_patworks.json#cases[snip_keeps_peaks_flat_baseline]; smoothers_reference.json#cases[snip_beer_axis_units]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| maxHalfWidth | Half the width of the widest peak; larger keeps more of the peaks | axis units, or points | half the widest peak |
| decreasing | Clips with wide windows first; gives a smoother baseline | | true for noisy spectra |
| transform | "lls" evens out very large peaks of count data; needs values above -1 | | "lls" for counts |
| positionUnits | How maxHalfWidth is read: axis units or points | | "index" when the axis is uneven |

<!-- expect: subtracted background: mean -?\d+\.\d{4}, largest \d+\.\d{4} -->
```js
// Subtract the background and draw the first spectrum before and after.
const halfWidth = Math.max(3, Math.round(cal.cols / 30)); // in points; change to half your widest peak
const fitted = await pw.fitSteps([pw.snipBaseline({ maxHalfWidth: halfWidth, positionUnits: "index" })], cal);
const after = await fitted.transform(cal);
const background = cal.X.map((v, k) => v - after.X[k]);
print(`subtracted background: mean ${(background.reduce((a, b) => a + b, 0) / background.length).toFixed(4)}, largest ${background.reduce((a, b) => Math.max(a, b)).toFixed(4)} (half-width ${halfWidth} points)`);
const row = (X) => Array.from(X.subarray(0, cal.cols));
plot.line({ x: Array.from(cal.axis), ys: [row(cal.X), row(background), row(after.X)], names: ["measured", "background", "corrected"], xLabel: cal.axisUnit || "axis", title: `SNIP on ${cal.ids[0]}` });
```

## SpectralBandFeatures

- Title: Band areas, heights and positions
- Stage: preprocess
- Purpose: Turns spectra into a few band measures.
- Also called: peak area height position integrate univariate
- Needs: nothing

## SplineBaseline

- Title: Spline baseline
- Stage: preprocess
- Purpose: Subtracts a spline through points you choose.
- Also called: anchor points background manual
- Needs: nothing

## SubsetSNV

- Title: SNV from part of the spectrum
- Stage: preprocess
- Purpose: Scales by the mean and SD of selected variables only.
- Also called: local snv scatter region
- Needs: nothing

## TopHatBaseline

- Title: Top-hat baseline
- Stage: preprocess
- Purpose: Removes slow background by a moving opening.
- Also called: morphological background rolling ball
- Needs: nothing

## VastScaler

- Title: Robust and VAST scaling
- Stage: preprocess
- Purpose: Centres and scales variables by a statistic you choose.
- Also called: median mad iqr scaling stability
- Needs: nothing
- Script name: vastScale

## WaveletDenoiser

- Title: Wavelet denoising
- Stage: preprocess
- Purpose: Removes noise by shrinking wavelet coefficients.
- Also called: smoothing noise wavelets donoho
- Needs: nothing

## estimateDetectorNoise

- Title: Noise of the detector
- Stage: preprocess
- Purpose: Estimates the gain and the read noise of a detector from repeated dark scans or from scans at several light levels.
- Also called: raman photon transfer ccd read noise gain electrons counts dark
- Needs: repeats

## removeCosmicRays

- Title: Cosmic rays in repeat scans
- Stage: preprocess
- Purpose: Finds spikes that only one of several scans of the same sample has, and repairs them from the other scans.
- Also called: raman spike cosmic ray replicate ccd despike
- Needs: repeats
