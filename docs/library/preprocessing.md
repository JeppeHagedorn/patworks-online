# Preprocessing

## AirPLS

- Title: airPLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background; points above the baseline lose all weight.
- Use it when: Peaks stand on a curved background, such as fluorescence, and you want one number to set. Raise λ until the baseline no longer rises into the bands.
- Not when: The bands are as broad as the background, as in most NIR spectra: the baseline follows them and takes signal away. A background that is highest in the middle can stay when λ is large, because points above the baseline count for nothing; try arPLS. The baseline runs along the lower edge of the noise. λ counts points: with twice as many points over the same range it must be 16 times as large.
- Also called: background, fluorescence, drift, adaptive, reweighted, asymmetric, raman, zhang, baseline correction, background removal
- Needs: nothing
- On the page: prep-card
- Compare with: ArPLS, AsLS, SNIPBaseline, fitSteps
- Evidence: upstream_preprocessing.json#cases[airpls_default]; baseline_reference.json#cases[airpls_raman_l100000]

## ArPLS

- Title: arPLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background, with weights taken from the noise below the baseline.
- Use it when: Noisy spectra have peaks on a curved background, as in Raman with fluorescence. The baseline runs through the middle of the noise, so regions without a band end near zero.
- Not when: The bands are as broad as the background, as in most NIR spectra: signal goes with it. With λ too large for the bend of the background, the baseline ends far below the spectrum and leaves most of it there: lower λ. On spectra with almost no noise it can do so at any λ, because the weights come from the noise: use airPLS or AsLS there. λ counts points: with twice as many points over the same range it must be 16 times as large.
- Also called: background, fluorescence, drift, asymmetric, reweighted, raman, baek, baseline correction, background removal
- Needs: nothing
- On the page: prep-card
- Compare with: AirPLS, AsLS, SNIPBaseline, IModPolyBaseline, fitSteps
- Evidence: upstream_preprocessing.json#cases[arpls_default]; baseline_reference.json#cases[arpls_raman_l100000_r0.01]

## AsLS

- Title: AsLS baseline
- Stage: preprocess
- Purpose: Removes a smooth background by asymmetric least squares.
- Use it when: Peaks stand on a curved background and you want a simple rule that is easy to describe: p is the weight of a point above the baseline, 1 - p of one below it. Start with p = 0.01 and λ = 10⁵, then change λ.
- Not when: The bands are as broad as the background, as in most NIR spectra: signal goes with it. With λ too small the baseline rises into the bands: 1000 takes a fifth of the height of a band that is 20 points wide at half height. With λ too large it leaves a part of the background. λ counts points: with twice as many points over the same range it must be 16 times as large.
- Also called: als, background, fluorescence, drift, eilers, boelens, asymmetric, raman, baseline correction, background removal
- Needs: nothing
- On the page: prep-card
- Compare with: ArPLS, AirPLS, SNIPBaseline, PolynomialBaseline, fitSteps
- Evidence: upstream_preprocessing.json#cases[asls_default]; baseline_reference.json#cases[asls_raman_l100000_p0.01]

## BandNormalizer

- Title: Normalise to a band
- Stage: preprocess
- Purpose: Divides each spectrum by the mean or area of a reference band.
- Use it when: One band must be equally strong in every sample, such as an internal standard, the solvent or the polymer itself. Dividing by it takes away path length, amount of sample and power of the source.
- Not when: The band changes with the content, or lies under another band that does: its changes then spread over the whole spectrum. An offset or a background under the band counts as signal, so remove it first; in a script, baselineCorrection subtracts a line under the band. A band whose mean is near zero, as after SNV or in a derivative, gives huge values without meaning; only one that is zero is named, in a script's warnings, and that spectrum stays as it is.
- Also called: internal standard, reference band, area, ratio, normalization
- Needs: nothing
- On the page: prep-card
- Script name: bandNormalize
- Compare with: PeakNormalizer, VectorNormalizer, PQN, normalizationReport
- Evidence: upstream_preprocessing.json#cases[band_mean_with_baseline]; baseline_reference.json#cases[band_raman_area_baseline]

## EMSC

- Title: EMSC
- Stage: preprocess
- Purpose: Corrects scatter, baseline and known interferents in one least-squares fit.
- Use it when: Scatter adds a slope or a bend along the axis as well as an offset and another size, and SNV or MSC leaves it. Order 0 is MSC; order 1 or 2 is usual. In a script, interferences takes the spectra of disturbing substances, such as water, and removes them too.
- Not when: You want a high order: the polynomial then follows broad bands. Order 5, possible in a script, almost doubled the error on beer from 1100 to 1328 nm. An interferent that looks like the analyte takes signal with it. Where the composition varies much, the fit to the mean spectrum takes chemistry for scatter. That mean comes from the calibration spectra, not from the reference values; a pipeline takes it anew in every fold.
- Also called: extended multiplicative scatter correction, interferent, path length, martens, stark
- Needs: nothing
- On the page: prep-card
- Compare with: MSC, SNV, EISC, PolynomialBaseline
- Evidence: upstream_preprocessing.json#cases[emsc_mean]; baseline_reference.json#cases[emsc_raman_default]

## HampelFilter

- Title: Hampel spike filter
- Stage: preprocess
- Purpose: Replaces single points that stand out from their neighbours by the local median.
- Use it when: A few points stick out, such as a cosmic ray or a dead pixel, and nearly all other points should stay as they are. It finds spikes narrower than half the window: up to 3 points with a window of 7. It comes first, because smoothing or a derivative spreads a spike.
- Not when: Real bands are as narrow as the spikes: a band only 2 points wide at half height is cut. With repeat scans use removeCosmicRays: a band is in every scan, a spike in one. In noisy regions it replaces a good point now and then, about 1 in 50 on beer from 1100 nm; raise k to 5 if that matters.
- Also called: spike, cosmic ray, despike, outlier, pixel, dead pixel
- Needs: nothing
- On the page: prep-card
- Script name: hampel
- Compare with: MedianFilter, removeCosmicRays
- Evidence: raman_patworks.json#hampel; baseline_reference.json#cases[hampel_raman_w7_t3_m0]

## IntensityConverter

- Title: Convert intensity units
- Stage: preprocess
- Purpose: Converts between absorbance, transmittance, reflectance and Kubelka-Munk.
- Use it when: The file holds transmittance or reflectance. Absorbance is close to linear in the content; for scattering samples measured in reflectance use log(1/R) or Kubelka-Munk. Make it the first step.
- Not when: The spectra are absorbance already, as many instruments export them. Values in percent must be divided by 100 first; nothing warns you. A transmittance or reflectance of zero or below has no logarithm and is refused; a negative reflectance gives Kubelka-Munk a wrong value: a fitted pipeline and fitSteps() name the sample in warnings, preprocess() does not. Noise from a band that lets no light through stays noise in any unit.
- Also called: absorbance, transmittance, reflectance, log 1/r, kubelka munk, unit, percent
- Needs: nothing
- Script name: convertIntensity
- Compare with: NonNegativeClip, EMSC
- Evidence: upstream_preprocessing.json#cases[physics_absorbance_to_transmittance]; upstream_preprocessing.json#cases[physics_transmittance_to_absorbance]; upstream_preprocessing.json#cases[physics_reflectance_to_kubelka_munk]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| inputUnit | What the spectra are now: "absorbance", "transmittance", "reflectance", "pseudoabsorbance", which is log(1/R), or "kubelka_munk" | | "transmittance" or "reflectance" |
| outputUnit | What they become. The pairs, in both directions: absorbance and transmittance; reflectance and pseudoabsorbance; reflectance and kubelka_munk | | "absorbance", or "pseudoabsorbance" from reflectance |

<!-- expect: transmittance from \d+\.\d{4} to \d+\.\d{4}; \d+\.\d % of the readings let less than 0\.1 % of the light through -->
<!-- expect: percent read as fractions: every absorbance is 2\.000 too low -->
```js
// For spectra in absorbance: how much light came through, and what a forgotten division by 100 does.
const toLight = pw.convertIntensity({ inputUnit: "absorbance", outputUnit: "transmittance" });
const toAbsorbance = pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" });
const most = cal.X.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
if (most > 10) print(`values up to ${most.toPrecision(3)} are no absorbances: for this example the spectra are scaled down to 2`);
const spectra = most > 10 ? new pw.Dataset({ ...cal, X: cal.X.map((v) => (2 * v) / most) }) : cal;
const light = pw.preprocess(spectra, [toLight]);
const dark = light.X.filter((v) => v < 0.001).length / light.X.length;
print(`transmittance from ${light.X.reduce((a, b) => Math.min(a, b)).toFixed(4)} to ${light.X.reduce((a, b) => Math.max(a, b)).toFixed(4)}; ${(100 * dark).toFixed(1)} % of the readings let less than 0.1 % of the light through`);
const percent = new pw.Dataset({ ...light, X: light.X.map((v) => 100 * v) });
const wrong = pw.preprocess(percent, [toAbsorbance]);
print(`percent read as fractions: every absorbance is ${(spectra.X[0] - wrong.X[0]).toFixed(3)} too low`);
```

## LinearBaseline

- Title: Straight-line baseline
- Stage: preprocess
- Purpose: Subtracts the line through the first and last point.
- Use it when: A straight slope lies under the spectrum, and neither end of the window has a band. Set the wavelength window so that this is true.
- Not when: One of the ends absorbs, as often in NIR: the line then carries that band into the whole spectrum. Each end is one reading, so its noise goes into every channel; detrending with order 1 uses all points. A second derivative removes a straight line by itself.
- Also called: two point, offset, slope, tilt, remove slope, remove offset
- Needs: nothing
- On the page: prep-card
- Compare with: PolynomialBaseline, ConstantBaseline, SplineBaseline
- Evidence: upstream_preprocessing.json#cases[linear]; preprocessing_reference.json#cases[linear_baseline]

## MeanCenter

- Title: Mean-centre
- Stage: preprocess
- Purpose: Subtracts the mean calibration spectrum.
- Use it when: You want to see how spectra differ from the average, or, in a script, a method follows that does not centre by itself.
- Not when: PLS, PCR or PCA follows: they centre by themselves and stay exactly the same. That is why "Mean-centre" on the page means no scaling step. Do not put it in front of SNV, a normalisation or MCR: they need the spectra themselves, not differences from a mean.
- Also called: centering, centring, centre, average
- Needs: nothing
- On the page: prep-card
- Compare with: StandardScaler, GroupCenter, fitSteps
- Evidence: preprocessing_reference.json#cases[mean_center]

## MeanFilter

- Title: Moving mean
- Stage: preprocess
- Purpose: Smooths with a moving average.
- Use it when: You want quick, simple smoothing and the bands are much wider than the window. Noise that differs from point to point falls with the square root of the window: 5 points leave 45 % of it.
- Not when: The bands are narrow: a window as wide as the band at half height takes a fifth of its height, where Savitzky-Golay of degree 2 takes 2 %. It spreads a spike over the window; remove spikes first. In front of a derivative use one Savitzky-Golay step that does both.
- Also called: boxcar, smoothing, noise, average, rolling mean, denoise, remove noise, noise reduction
- Needs: nothing
- On the page: prep-card
- Compare with: SavGol, GaussianSmoother, MedianFilter, WhittakerFilter
- Evidence: upstream_preprocessing.json#cases[mean_nearest_width3]; preprocessing_reference.json#cases[mean_w5_nearest]

## MedianFilter

- Title: Moving median
- Stage: preprocess
- Purpose: Smooths with a moving median; removes narrow spikes.
- Use it when: There are many spikes, and some smoothing is welcome. It removes spikes narrower than half the window: up to 2 points with a window of 5.
- Not when: There are few spikes: it changes every point, where the Hampel filter changes only the spikes. It cuts the tops of narrow bands: with a window of 5, a tenth of a band 5 points wide. It leaves small steps, which a derivative brings out. Against plain noise a moving mean does more.
- Also called: spike, cosmic ray, smoothing, noise, despike
- Needs: nothing
- On the page: prep-card
- Compare with: HampelFilter, SavGol, MeanFilter
- Evidence: upstream_preprocessing.json#cases[median_nearest]; preprocessing_reference.json#cases[median_w5_nearest]

## MSC

- Title: MSC
- Stage: preprocess
- Purpose: Removes offset and scale of each spectrum against a reference spectrum.
- Use it when: Particle size, packing or path length changes from sample to sample, as with powders, tablets and grain, and the corrected spectra should still look like the measured ones. The reference is the mean of the calibration. SNV usually gives almost the same model.
- Not when: The composition varies much, or new samples are of another kind than the calibration: the fit to the mean spectrum then takes chemistry for scatter. It leaves a slope or a bend; use EMSC. In a script, weights of 0 keep the band of the analyte out of the fit. The mean comes from the calibration spectra, not from the reference values; a pipeline takes it anew in every fold.
- Also called: multiplicative scatter correction, scattering, particle size, path length, geladi, scatter correction
- Needs: nothing
- On the page: prep-card
- Compare with: SNV, EMSC, EISC, normalizationReport
- Evidence: upstream_preprocessing.json#cases[msc_mean]; preprocessing_reference.json#cases[msc_mean]

## NonNegativeClip

- Title: Clip negative values
- Stage: preprocess
- Purpose: Sets negative values to zero, or takes their size.
- Use it when: The next step cannot take negative values, such as MCR, and a baseline step left small negative ones where there is no signal.
- Not when: A PLS or PCA model follows. It takes negative values as they are, and clipping turns noise around zero into a small positive signal. Never clip derivatives, SNV or mean-centred spectra: about half of their values are negative and belong there. Large negative values point to a wrong baseline or blank; correct that.
- Also called: negative, zero, absolute, nonnegative
- Needs: nothing
- Script name: nonNegative
- Compare with: MCR, AsLS, ReferenceBaseline
- Evidence: upstream_preprocessing.json#cases[nonnegative_default]; upstream_preprocessing.json#cases[nonnegative_abs]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| mode | "zero" sets negative values to 0. "abs" takes away their sign, which raises noise around zero twice as much | | "zero" |

<!-- expect: after the baseline \d+\.\d % of the readings are negative; the lowest is -?\d+\.\d % of the highest -->
<!-- expect: clipping raises the average reading by \d+\.\d{4} -->
```js
// What a baseline leaves below zero, and what clipping adds.
const flat = pw.preprocess(cal, [pw.asls({ lambda: 1e4, asymmetry: 0.01 })]);
const clipped = pw.preprocess(flat, [pw.nonNegative()]);
const [lowest, highest] = [flat.X.reduce((a, b) => Math.min(a, b)), flat.X.reduce((a, b) => Math.max(a, b))];
const negative = flat.X.filter((v) => v < 0).length / flat.X.length;
print(`after the baseline ${(100 * negative).toFixed(1)} % of the readings are negative; the lowest is ${((100 * lowest) / highest).toFixed(1)} % of the highest`);
const average = (X) => X.reduce((a, b) => a + b, 0) / X.length;
print(`clipping raises the average reading by ${(average(clipped.X) - average(flat.X)).toFixed(4)}`);
```

## NorrisWilliamsDerivative

- Title: Norris-Williams derivative
- Stage: preprocess
- Purpose: Averages over a segment, then takes the first or second difference across a gap.
- Use it when: You repeat a calibration that was made with a gap-segment derivative, or your laboratory is used to it.
- Not when: You are free to choose: a Savitzky-Golay derivative of about the same width gives nearly the same curve and is easier to describe. A short segment with a short gap makes noise larger than the signal. Programs count the gap and scale the result differently: here a gap of 5 compares points that are 4 apart and divides by 5, so coefficients from another program may not fit.
- Also called: gap segment, first, second, derivative, nw, norris gap, first derivative, second derivative
- Needs: nothing
- On the page: prep-card
- Script name: norrisWilliams
- Compare with: SavGol, SIMCADerivative
- Evidence: upstream_preprocessing.json#cases[norris_first_nearest]; preprocessing_reference.json#cases[norris_w5_g5_d1_nearest]

## ParetoScaler

- Title: Pareto scaling
- Stage: preprocess
- Purpose: Divides each variable by the square root of its standard deviation.
- Use it when: The variables are peaks of very different size, as in mass spectra, NMR or chromatograms, and small ones should count for more, but noise not for as much as after autoscaling. A variable that is constant in the calibration is not scaled; in a script, warnings names it.
- Not when: The variables have different units; autoscale them. For spectra, plain mean-centring is often enough: channels that hold only noise gain weight here too, so let the cross-validation decide. Loadings and coefficients are then in scaled units and no longer look like spectra.
- Also called: scaling, umetrics, simca, metabolomics, square root
- Needs: nothing
- On the page: prep-card
- Script name: paretoScale
- Compare with: StandardScaler, VastScaler, PoissonScaler, MeanCenter
- Evidence: upstream_preprocessing.json#cases[pareto_default]; preprocessing_reference.json#cases[pareto_0.5]

## PeakNormalizer

- Title: Normalise to a peak
- Stage: preprocess
- Purpose: Divides each spectrum by its value at one position.
- Use it when: An internal standard or another constant band has a clear top that stays in its place.
- Not when: That one reading is noisy: its noise goes into the size of the whole spectrum. A band takes the mean of many points; 21 of them cut this error to about a fifth. If the peak moves, you divide by its flank. An offset or a background under it counts as signal, so remove it first. The peak must not change with the content. A spectrum that is zero there stays as it is; in a script, warnings names it.
- Also called: internal standard, ratio, normalization, height
- Needs: nothing
- On the page: prep-card
- Script name: peakNormalize
- Compare with: BandNormalizer, VectorNormalizer, normalizationReport
- Evidence: scalers_patworks.json#reports[PeakNormalizer: small, zero and malformed scans]; baseline_reference.json#cases[peak_raman_axis]

## PolynomialBaseline

- Title: Detrend (polynomial baseline)
- Stage: preprocess
- Purpose: Subtracts a low-order polynomial from each spectrum.
- Use it when: The whole spectrum slopes (order 1) or bends gently (order 2), as NIR spectra of powders and grain do. It is the usual partner of SNV; on the page it comes before SNV, so that the slope does not enter the size SNV divides by.
- Not when: Peaks stand on a curved background: the polynomial is fitted through all points, so strong peaks pull it up, lose height and get a dip beside them. Use arPLS or airPLS there. Broad bands lose the part that looks like the polynomial, more with a higher order. In a script, indices limits the fit to points without bands. In front of EMSC of the same order it adds nothing.
- Also called: detrending, baseline, background, slope, curvature, barnes, offset, snv and detrend, remove slope, background removal
- Needs: nothing
- On the page: prep-card
- Script name: detrend
- Compare with: LinearBaseline, EMSC, ArPLS, SplineBaseline
- Evidence: upstream_preprocessing.json#cases[polynomial_quadratic]; preprocessing_reference.json#cases[polynomial_order2]

## RangeNormalizer

- Title: Scale to 0-1
- Stage: preprocess
- Purpose: Scales each spectrum to its own minimum and maximum.
- Use it when: You want to compare the shapes of spectra of very different strength, above all in a plot.
- Not when: You calibrate: only two readings, the lowest and the highest, set the scale, so noise, one spike or a saturated band changes the whole spectrum. SNV and vector normalisation use all points. "max 1" divides by the highest reading only, and is for spectra whose zero is a true zero.
- Also called: min max, normalization, 0-1, maximum
- Needs: nothing
- On the page: prep-card
- Script name: rangeNormalize
- Compare with: VectorNormalizer, SNV, MinMaxScaler
- Evidence: scalers_patworks.json#reports[report = transform: range]; preprocessing_reference.json#cases[range_minmax]

## RNV

- Title: RNV
- Stage: preprocess
- Purpose: Like SNV, but takes the centre and the size from the lowest readings of each spectrum.
- Use it when: A few strong bands differ so much between samples that they decide the mean and SD of SNV, while the low part of the spectrum changes with scatter only. The percentile is the share of the readings that is used.
- Not when: The lowest readings are an empty, flat baseline, as in many IR and Raman spectra: their spread is only noise (in a script, warnings names a spectrum where it is zero), and dividing by it gives each spectrum a random size. In a made-up test, copies of one spectrum then differed by 16 %, against 0.2 % after SNV. Otherwise use a higher percentile, or name the region yourself with SNV from part of the spectrum.
- Also called: robust normal variate, scatter, percentile, guo
- Needs: nothing
- On the page: prep-card
- Compare with: SNV, SubsetSNV, MSC
- Evidence: upstream_preprocessing.json#cases[rnv_default]; baseline_reference.json#cases[rnv_raman_p25_e1e-10]

## RubberbandBaseline

- Title: Rubber-band baseline
- Stage: preprocess
- Purpose: Subtracts the lower convex hull of each spectrum.
- Use it when: The background sags in the middle or runs straight, as in many IR and Raman spectra, there are points without signal between the bands, and you want no number to set.
- Not when: The background is highest in the middle: the band is stretched straight below it, and the background stays; use arPLS. It touches the lowest readings: noise leaves a small positive rest, and one reading that is far too low pulls it down over a wide stretch. Where no point is free of signal, the hull rests on signal and takes it away.
- Also called: convex hull, background, raman, ir
- Needs: nothing
- On the page: prep-card
- Script name: rubberband
- Compare with: ArPLS, SplineBaseline, TopHatBaseline, fitSteps
- Evidence: upstream_preprocessing.json#cases[rubberband_default]; baseline_reference.json#cases[rubberband_raman]

## SavGol

- Title: Savitzky-Golay
- Stage: preprocess
- Purpose: Smooths or differentiates by fitting a polynomial in a moving window.
- Use it when: You smooth, or want a derivative of NIR spectra. The first derivative removes an offset, the second also a straight slope, and both separate overlapping bands better. Try windows up to the width of your narrowest band at half height; a derivative of degree 2 ("ord." on the page) has then lost about a quarter of its height. Degree 3 is the same as degree 2 for smoothing and for the second derivative.
- Not when: The window is short: a derivative makes noise larger, the second much more than the first. On beer from 1100 to 1328 nm the second derivative gave RMSECV 0.44 with 5 points and 0.10 with 15. A derivative does not remove differences in size; keep SNV or MSC. Half a window at each end is distorted, because the end value is repeated there. The axis must have even steps.
- Also called: sg, derivative, smoothing, first, second, noise, golay, first derivative, second derivative, denoise, noise reduction
- Needs: nothing
- On the page: prep-card
- Compare with: NorrisWilliamsDerivative, WhittakerFilter, ModifiedSincFilter, SIMCADerivative
- Evidence: upstream_preprocessing.json#cases[sg_derivative_odd_nearest]; preprocessing_reference.json#cases[savgol_w15_p2_d0_nearest]

## SNV

- Title: SNV
- Stage: preprocess
- Purpose: Removes scatter by centring and scaling each spectrum on its own.
- Use it when: Particle size, packing or path length changes from sample to sample, as with powders, tablets, grain and turbid liquids. It is the usual first choice in NIR. There is nothing to set and nothing is learned, so a new spectrum is treated exactly like the old ones.
- Not when: The path length is fixed and the sample clear, so that the size of the spectrum carries content: compare with no correction. One strong band that changes moves all other wavelengths. Noisy or saturated ends count in the mean and the SD: cut them off with the wavelength window. It leaves a slope or a bend; detrend first or use EMSC. MSC does nearly the same: take one of them.
- Also called: standard normal variate, scatter, scattering, particle size, path length, normalization, barnes, scatter correction
- Needs: nothing
- On the page: prep-card
- Compare with: MSC, EMSC, SubsetSNV, VSN, RNV, normalizationReport
- Evidence: upstream_preprocessing.json#cases[snv]; preprocessing_reference.json#cases[snv]

## StandardScaler

- Title: Autoscale
- Stage: preprocess
- Purpose: Centres each variable and divides it by its standard deviation.
- Use it when: The variables have different units or sizes, such as process values, a table of peaks, or the outputs of several branches.
- Not when: The variables are the wavelengths of a spectrum, unless the cross-validation says it helps: a channel that holds only noise then counts as much as one with a band. Loadings and coefficients are in scaled units and no longer look like spectra. One extreme calibration sample makes the SD too large; see VastScaler. A variable that is constant in the calibration is only centred. The means and SDs are in stepDetails.
- Also called: standardize, unit variance, uv, scaling, z-score
- Needs: nothing
- On the page: prep-card
- Script name: standardScale
- Compare with: ParetoScaler, VastScaler, BlockScaler, MeanCenter
- Evidence: upstream_preprocessing.json#cases[standard_default]; preprocessing_reference.json#cases[standard_true_true]

## VectorNormalizer

- Title: Vector normalisation
- Stage: preprocess
- Purpose: Divides each spectrum by its length.
- Use it when: Spectra differ in amount of sample or path length but have no offset, and you compare or classify them. Norm 2 is the length of the spectrum, in which strong bands weigh more; norm 1 is the sum of the readings without their sign, the area.
- Not when: The spectra have an offset or a background: it counts in the length and stays. Remove it first or use SNV. The size of the spectrum carries the content: it is divided away. A few strong bands that change much move all other points; use PQN.
- Also called: unit length, l1, l2, area, norm, normalization
- Needs: nothing
- On the page: prep-card
- Script name: vectorNormalize
- Compare with: SNV, CenteredVectorNormalizer, PQN, BandNormalizer
- Evidence: upstream_preprocessing.json#cases[norm_l2]; preprocessing_reference.json#cases[vector_l2]

## WhittakerFilter

- Title: Whittaker smoother
- Stage: preprocess
- Purpose: Smooths by penalised least squares; can choose its own strength.
- Use it when: You want to smooth with one number, up to the ends of the spectrum. λ halves waves of a certain length and takes more of shorter ones: 20 points for λ = 100, 35 for 1000, 112 for 10⁵. For twice the length, λ must be 16 times as large.
- Not when: Your bands are as narrow as those waves: a band 20 points wide at half height loses 4 % of its height with λ = 100 and 17 % with 1000. "GCV" and "CV" choose λ from the noise and take it as independent from point to point; an instrument that smooths its spectra breaks that, and they smooth too little. In front of a model choose one λ for the calibration set, or noisy spectra are smoothed more than others. In a script, details() of fitStep() gives the λ of each spectrum and the criterion.
- Also called: penalized, smoothing, noise, eilers, gcv, denoise, remove noise, noise reduction
- Needs: nothing
- On the page: prep-card
- Script name: whittaker
- Compare with: SavGol, PSplineSmoother, GaussianSmoother, MeanFilter
- Evidence: upstream_preprocessing.json#cases[whittaker_default]; baseline_reference.json#cases[whittaker_raman_l10000]

## BackgroundFit

- Title: Measured background
- Stage: preprocess
- Purpose: Takes a measured spectrum of glass, container or solvent out of each spectrum, by the amount found in it.
- Use it when: You measured what stands in front of or around the sample: the empty vial, the window, the solvent. Each spectrum gets its own amount, so a vial that sits differently does not matter. A smooth baseline is fitted beside it. Look at the amounts (details): they should be plausible, and one that is far off marks a bad scan.
- Not when: The background has a band where the sample has one: part of the sample then goes with it. Or the background is almost as smooth as the baseline: a warning says that its amount means little. Broad bands of the sample are taken for glass too: on beer, amounts of -0.4 were found without any. If you did not measure the background, use AsLS or SNIPBaseline. It needs values of its own at every channel: cut the axis first, then the background too.
- Also called: glass, vial, container, solvent, blank, subtraction, raman, substrate, window, fluorescence
- Needs: external spectra
- Compare with: SNIPBaseline, AsLS, PolynomialBaseline, EPO
- Evidence: raman_patworks.json#backgroundFit[two_backgrounds]; raman_reference.json#backgroundFit.cases[polynomial]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| background | The measured background: one spectrum, one row per background, or a dataset | | your scan of the empty vial |
| backgroundAxis | The axis it was measured on; it must be that of the spectra. A dataset brings its own | axis units | leave out |
| baseline | The smooth curve beside it: "polynomial", "whittaker" (a stiff curve) or "none" | | "polynomial" |
| order (only with baseline: "polynomial") | Degree of the polynomial, up to 15 | | 1 to 3 |
| lambda (only with baseline: "whittaker") | Stiffness of the curve; it counts points, as in AsLS. From 1e11 on it costs digits, and a warning says how many | | 1e6 |
| asymmetry | Weight of the points above the fit; the peaks lie there. Exactly 0 or 1 is for spectra without noise only: with noise, rounding decides the result | | 0.01 |
| nonNegativeScale | Keeps every amount at 0 or above | | true |
| removeBaseline | false takes out the background only and leaves the baseline | | true |
| maxIterations | Most rounds for one spectrum; a warning says when they were not enough | | 50 |

<!-- expect: glass put in: 0\.10, 0\.15, 0\.20 of the highest value -->
<!-- expect: found with it: -?\d+\.\d\d, .*; without it: -?\d+\.\d\d, .*; the difference: 0\.10, 0\.15, 0\.20 -->
```js
// Put a known amount of a made-up glass band into each spectrum, and let the step find it again.
const p = cal.cols;
const glass = Array.from({ length: p }, (_, j) => Math.exp(-(((j / (p - 1) - 0.4) / 0.15) ** 2))); // yours: a scan of the empty vial
const height = cal.X.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
const amounts = cal.ids.map((_, i) => 0.1 + 0.05 * (i % 3)); // parts of the highest value
const behindGlass = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v + height * amounts[Math.floor(k / p)] * glass[k % p]) });
const step = pw.backgroundFit({ background: glass, order: p > 8 ? 2 : 0, nonNegativeScale: false }); // false, to see what the samples give by themselves
const amountsIn = async (spectra) => (await (await pw.fitStep(step, spectra)).details(spectra)).scale.map((found) => found[0] / height);
const [without, found] = [await amountsIn(cal), await amountsIn(behindGlass)];
const show = (values) => values.slice(0, 3).map((v) => v.toFixed(2)).join(", ");
print(`glass put in: ${show(amounts)} of the highest value`);
print(`found with it: ${show(found)}; without it: ${show(without)}; the difference: ${show(found.map((v, i) => v - without[i]))}`);
// What is found without glass is the samples' own: the more their bands look like the glass, the further it is from 0.
const clean = await (await pw.fitStep(step, behindGlass)).transform(behindGlass);
const row = (X) => Array.from(X.subarray(0, p));
plot.line({ x: Array.from(cal.axis), ys: [row(behindGlass.X), row(clean.X)], names: ["with glass", "glass and baseline removed"], xLabel: cal.axisUnit || "axis", title: `Measured background on ${cal.ids[0]}` });
```

## BEADS

- Title: BEADS: baseline and noise by sparsity
- Stage: preprocess
- Purpose: Splits each spectrum into a smooth baseline, sharp peaks and noise in one fit.
- Use it when: Separate peaks stand on a drifting baseline, as in chromatograms and many Raman spectra, and you want the noise gone too. "corrected" takes out the baseline only; "denoised" returns the peaks alone. Set the weights (lambdas) first: about 0.04, 0.4 and 0.32 times the height of the spectra. Then raise or lower the cutoff until the baseline follows the drift and not the peaks.
- Not when: The bands are broad and overlap, as in NIR: they go with the baseline. The weights are in the units of the spectra. Too large and the peaks shrink; too small and background stays, most at both ends. On counts the defaults are far too small, and only fitStep warns of it. On spectra divided by their height they are ten times too large, and nothing warns of that. It is slow, and AsLS or SNIPBaseline often do as well.
- Also called: baseline estimation and denoising with sparsity, chromatogram, chromatography, raman, drift, denoise, ning, selesnick
- Needs: nothing
- Compare with: AsLS, SNIPBaseline, WaveletDenoiser, IModPolyBaseline
- Evidence: raman_patworks.json#beads; raman_reference.json#beads.cases[order_1]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| lambdas | Three weights that keep the signal small, flat and straight between the peaks; larger removes more noise and more of the peaks | units of the spectra | 0.04, 0.4 and 0.32 times their height |
| cutoff | How fast the baseline may change; lower is smoother | cycles per variable | 0.006 |
| asymmetry | How much more a peak below 0 costs than one above | | 6 |
| output | "corrected" is the spectrum minus its baseline, "denoised" the peaks alone | | "corrected" |
| solver | "pcg" is right or stops with an error; "original" is quicker, but on counts, at a low cutoff or with filterOrder 2 it stops with an error or is off: usually by less than 0.001 of the height, at times by several times that, also without a warning. On large counts it helps to divide the spectra by their height, with lambdas of 0.04, 0.4 and 0.32 | | "pcg" on counts, for filterOrder 2, or for a cutoff below 0.002 |
| filterOrder | 1, or 2 for a sharper division between baseline and peaks | | 1 |
| padding | Variables mirrored onto each end, to soften the ends | points | leave out |
| maxIterations | Rounds; there is no early stop | | 30 |

<!-- expect: (peak of \d.* put in at .*\n.* is left with lambdas .*\n.* is left with lambdas .*|BEADS needs at least 5 variables; these spectra have \d) -->
```js
// Put a sharp peak into the first spectra and see how much of it two sets of weights leave.
const p = cal.cols;
const some = cal.select(cal.ids.slice(0, 3));
const heights = some.ids.map((_, i) => some.X.subarray(i * p, (i + 1) * p).reduce((most, v) => Math.max(most, Math.abs(v)), 0));
const height = Number(Math.max(...heights).toPrecision(2)), at = Math.floor(p / 2);
const peak = (j) => 0.5 * height * Math.exp(-(((j - at) / Math.max(1, p / 200)) ** 2));
const withPeak = new pw.Dataset({ ...some, X: some.X.map((v, k) => v + peak(k % p)) });
if (p < 5) print(`BEADS needs at least 5 variables; these spectra have ${p}`);
else {
  print(`peak of ${Number((0.5 * height).toPrecision(2))} put in at ${Number(cal.axis[at].toPrecision(6))} ${cal.axisUnit}`);
  let clean;
  for (const share of [0.4, 0.04]) {
    const lambdas = [1, 10, 8].map((weight) => Number((share * weight * height).toPrecision(2)));
    const apply = async (spectra) => (await pw.fitStep(pw.beads({ lambdas, solver: "pcg" }), spectra)).transform(spectra);
    clean = await apply(withPeak);
    const before = await apply(some);
    print(`${((100 * (clean.X[at] - before.X[at])) / peak(at)).toFixed(0)} % is left with lambdas ${lambdas.join(", ")}`);
  }
  const row = (X) => Array.from(X.subarray(0, p));
  plot.line({ x: Array.from(cal.axis), ys: [row(withPeak.X), row(clean.X)], names: ["with the peak", "corrected"], xLabel: cal.axisUnit || "axis", title: `BEADS on ${some.ids[0]}` });
}
```

## BlockScaler

- Title: Block scaling
- Stage: preprocess
- Purpose: Gives every block of variables the same total variance.
- Use it when: One table holds two kinds of variables, such as two spectrometers, or spectra beside temperatures and pressures. Without it the block with more variables or larger numbers decides the model.
- Not when: You have one spectrum: a single block is divided by one number, and PLS and PCA stay the same. Equal variance is not equal information: a block that holds only noise gets as much weight as the good one. Inside a block the variables keep their own scale, so a block in mixed units needs autoscaling first.
- Also called: fusion, block weighting, multi block, data fusion
- Needs: blocks
- Script name: blockScale
- Compare with: MultiBlockRegressor, StandardScaler, SPORT
- Evidence: scalers_patworks.json#steps[BlockScaler: noncontiguous blocks]; scalers_reference.json#steps[BlockScaler str withMean=True]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| variableGroups | The block of each variable, one label per variable; without it all are one block | | one label per variable |
| withMean | Subtracts the calibration mean first | | true |

<!-- expect: the first third holds \d+\.\d % of the variance before, 50\.0 % after -->
```js
// Two blocks made from your own spectra: the first third of the axis and the rest.
const cut = Math.floor(cal.cols / 3);
const variableGroups = Array.from(cal.axis, (_, j) => (j < cut ? "first third" : "the rest"));
const share = async (step) => {
  const { X } = await (await pw.fitSteps([step], cal)).transform(cal); // centred by both steps
  const energy = (keep) => X.reduce((sum, v, k) => (keep(k % cal.cols) ? sum + v * v : sum), 0);
  return ((100 * energy((j) => j < cut)) / energy(() => true)).toFixed(1);
};
print(`the first third holds ${await share(pw.meanCenter())} % of the variance before, ${await share(pw.blockScale({ variableGroups }))} % after`);
```

## CenteredVectorNormalizer

- Title: Centred vector normalisation
- Stage: preprocess
- Purpose: Centres each spectrum, then scales it to length one.
- Use it when: You compare spectra with each other. After this step the product of two spectra, summed over the axis, is their correlation, and the distance between them follows from it.
- Not when: You calibrate. It is SNV divided by the square root of the number of variables, so a PLS model predicts the same; take SNV, which is better known. Like SNV it removes the size of the spectrum, also when the size carries the content, and a change in one strong band moves all other points.
- Also called: snv, unit length, normalization, correlation, library search
- Needs: nothing
- Script name: centeredVectorNormalize
- Compare with: SNV, VectorNormalizer, SubsetSNV, spectralDistance
- Evidence: scalers_patworks.json#reports[report = transform: centered]; scalers_reference.json#steps[CenteredVectorNormalizer all]
- Time: 5 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| variables | The variables that give the mean and the length: numbers from 0, or true and false for each. All variables are scaled | | leave out; a stable region if one band varies much |
| zeroScale | A spectrum without any variation: "error" refuses it, "zero" returns zeros | | "error" |

<!-- expect: least alike: \S+ and \S+, correlation -?\d\.\d{4} -->
```js
// Which two calibration spectra are least alike?
const { X } = await (await pw.fitSteps([pw.centeredVectorNormalize()], cal)).transform(cal);
let least = { correlation: Infinity };
for (let i = 0; i < cal.rows; i++) {
  for (let k = 0; k < i; k++) {
    let correlation = 0;
    for (let j = 0; j < cal.cols; j++) correlation += X[i * cal.cols + j] * X[k * cal.cols + j];
    if (correlation < least.correlation) least = { correlation, ids: `${cal.ids[k]} and ${cal.ids[i]}` };
  }
}
print(`least alike: ${least.ids}, correlation ${least.correlation.toFixed(4)}`);
```

## ConstantBaseline

- Title: Offset correction
- Stage: preprocess
- Purpose: Subtracts the mean of a flat region from each spectrum.
- Use it when: Whole spectra move up and down, and there is a region where neither the sample nor the solvent absorbs.
- Not when: SNV, MSC or a derivative follows; they remove a constant offset themselves, so the model stays the same. When no region is free of signal, as often in NIR, the step subtracts a part of a band and puts its changes into every wavelength. For a sloping background use the straight line or detrending.
- Also called: offset, shift, zero, baseline, single point
- Needs: nothing
- Compare with: LinearBaseline, PolynomialBaseline, ReferenceBaseline
- Evidence: scalers_patworks.json#steps[upstream constant_axis]; scalers_reference.json#steps[ConstantBaseline 1050.0-1080.0 auto]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| start | One end of the flat region | axis units, or points from 0 | always give both ends; the default is the first two points only, which is noisy |
| end | The other end, included | axis units, or points from 0 | wide enough to average the noise |

<!-- expect: lowest region: -?\d+(\.\d)? to -?\d+(\.\d)? \S+; between -?\d+\.\d{4} and -?\d+\.\d{4} was subtracted -->
<!-- expect: spread between the spectra: \d+\.\d{4} before, \d+\.\d{4} after -->
```js
// Take the region where the spectra are lowest on average. Do they come closer to each other?
const width = Math.max(2, Math.round(cal.cols / 40));
const column = (X, j) => cal.ids.map((_, i) => X[i * cal.cols + j]);
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const level = Array.from(cal.axis, (_, j) => mean(column(cal.X, j)));
const regions = level.slice(width - 1).map((_, k) => mean(level.slice(k, k + width)));
const first = regions.indexOf(Math.min(...regions));
const [start, end] = [cal.axis[first], cal.axis[first + width - 1]];
const after = await (await pw.fitSteps([pw.constantBaseline({ start, end })], cal)).transform(cal);
const offsets = cal.ids.map((_, i) => cal.X[i * cal.cols] - after.X[i * cal.cols]);
print(`lowest region: ${+start.toFixed(1)} to ${+end.toFixed(1)} ${cal.axisUnit || "points"}; between ${Math.min(...offsets).toFixed(4)} and ${Math.max(...offsets).toFixed(4)} was subtracted`);
const spread = (X) => mean(level.map((_, j) => Math.sqrt(mean(column(X, j).map((v, i, list) => (v - mean(list)) ** 2))))).toFixed(4);
print(`spread between the spectra: ${spread(cal.X)} before, ${spread(after.X)} after`);
```

## DirectOrthogonalization

- Title: DO: direct orthogonalisation
- Stage: preprocess
- Purpose: Removes the largest variation in the spectra that the reference values do not explain.
- Use it when: Particle size, temperature or another large effect fills the first components, and you want a model with fewer components that is easier to read. Of several responses, it keeps what explains any of them.
- Not when: You only want a lower error. PLS deals with such variation itself, with a few more components. DO learns from the reference values, so it must be fitted again in every fold, as a pipeline does; fitted once on all samples it makes a model look far too good. With many directions, or when the large effect follows the content, it also removes signal.
- Also called: orthogonal, do, filter, andersson, osc
- Needs: response
- Compare with: OSC, OPLSFilter, EPO
- Evidence: orthogonal_patworks.json#cases[projection_do_default]; orthogonal_reference.json#crossValidations[cv_do_1]; responses_reference.json#steps.filters

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Directions that are removed | directions | 1 |

<!-- expect: without DO: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: DO refitted in every fold: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: DO fitted once on all samples: RMSECV \d+\.\d{4} with \d+ components?, not a fair number: it has seen the samples left out -->
```js
// After SNV: does DO help, and what does it seem to do when it is fitted outside the cross-validation?
const spectra = pw.preprocess(cal, [pw.snv()]); // each spectrum on its own, so this may stay outside
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), spectra, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const components = Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 2)); // fewer where a training set is small
const best = async (rows, ...steps) => {
  const cv = await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components })), rows, folds);
  return `RMSECV ${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents} component${cv.bestComponents > 1 ? "s" : ""}`;
};
const step = pw.directOrthogonalization({ numComponents: 1 });
print(`without DO: ${await best(spectra)}`);
print(`DO refitted in every fold: ${await best(spectra, step)}`);
const [direction] = (await pw.pipeline(step, pw.pls({ components: 1 })).fit(spectra)).filters[0].loadings;
const removed = spectra.ids.map((_, i) => direction.reduce((sum, v, j) => sum + v * spectra.X[i * cal.cols + j], 0));
const once = new pw.Dataset({ ...spectra, X: spectra.X.map((v, k) => v - removed[Math.floor(k / cal.cols)] * direction[k % cal.cols]) });
print(`DO fitted once on all samples: ${await best(once)}, not a fair number: it has seen the samples left out`);
```

## EISC

- Title: EISC
- Stage: preprocess
- Purpose: Inverse scatter correction with wavelength terms; uses the response unless pure spectra are given.
- Use it when: Scatter changes along the axis, as with powders and whole grains, and SNV or MSC leaves a slope or a curve. The spectrum of the constituent is taken into account, so that chemical differences are not corrected away. Of several responses it estimates a spectrum for each; it needs more wavelengths than order + 1 + responses.
- Not when: You have no reference values and no pure spectra. Without pure spectra it learns from the reference values, so it must be fitted again in every fold, as a pipeline does. A high order bends into broad bands and removes signal; try 1 before 2, and compare with EMSC, which needs no reference values.
- Also called: extended inverted signal correction, inverse msc, scatter, pedersen
- Needs: response
- Compare with: EMSC, MSC, OPLEC, SNV
- Evidence: smoothers_patworks.json#cases[eisc_known_constituent]; smoothers_reference.json#pipelines[eisc_pls_beer]; responses_reference.json#moreSteps.eisc

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| order | Degree of the polynomial along the axis: 0 an offset, 1 also a slope, 2 also a curve | | 1 |
| method | The spectrum that all are corrected towards: the mean or the median of the calibration | | "median" when there are outliers |
| reference | Your own spectrum in its place | | leave out |
| constituentSpectra | Spectra of the pure constituents, one per row; then the reference values are not used | | your pure spectra, if you have them |

<!-- expect: SNV: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: EMSC, order 1: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: EISC, order 1(: RMSECV \d+\.\d{4} with \d+ components?| is left out: .+) -->
<!-- expect: EISC, order 2(: RMSECV \d+\.\d{4} with \d+ components?| is left out: .+) -->
```js
// Scatter corrections in front of PLS, each fitted again in every fold and with its best number of components.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const components = Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 1)); // fewer where a training set is small
const corrections = { SNV: pw.snv(), "EMSC, order 1": pw.emsc({ order: 1 }) };
for (const order of [1, 2]) {
  if (cal.cols > order + 2) corrections[`EISC, order ${order}`] = pw.eisc({ order });
  else print(`EISC, order ${order} is left out: its terms and the constituent need more than ${order + 2} wavelengths`);
}
for (const [name, step] of Object.entries(corrections)) {
  const cv = await pw.crossValidate(pw.pipeline(step, pw.pls({ components })), cal, folds);
  print(`${name}: RMSECV ${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents} component${cv.bestComponents > 1 ? "s" : ""}`);
}
```

## EPO

- Title: EPO
- Stage: preprocess
- Purpose: Removes the directions that an external disturbance, such as temperature or moisture, moves the spectra in.
- Use it when: You know the disturbance and can measure it: the same few samples at several temperatures, moisture levels or probes. New spectra taken under those conditions then change the prediction much less. It does not use the reference values.
- Not when: You have no such spectra; without them the step does nothing. When the disturbance looks like the content, as water and temperature do, signal goes with it: check that RMSECV does not rise much. It helps only for the conditions you measured.
- Also called: external parameter orthogonalisation, temperature, moisture, humidity, robust, interference, roger, remove water, water band
- Needs: response, external spectra
- Compare with: GLSW, TransferOrthogonalProjection, DirectOrthogonalization
- Evidence: orthogonal_patworks.json#cases[projection_epo_grouped]; orthogonal_reference.json#crossValidations[cv_epo_2]
- Model: crossValidate

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Directions that are removed; fewer when the spectra show fewer | directions | 1 or 2 |
| xExternal | The spectra that show the disturbance. They must have had the steps that stand before EPO in the pipeline; best from samples you do not validate with | | a few samples under 3 or more conditions |
| externalSampleIDs | Which sample each of these spectra is of. Only the differences within a sample are used; without the names also the differences between samples, which are signal | | always give them |

<!-- expect: without EPO: 15 degrees move a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
<!-- expect: with EPO: 15 degrees move a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
```js
// A made-up effect of temperature: every 100 degrees move the bands by one point. With real data: measure a few other samples cold and warm.
const warmer = (rows, degrees) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => ((k + 1) % rows.cols ? v + (degrees / 100) * (rows.X[k + 1] - v) : v)) });
const few = cal.select(cal.ids.filter((_, i) => i % Math.ceil(cal.rows / 6) === 0));
const series = [0, 10, 20].map((degrees) => warmer(few, degrees));
const xExternal = series.flatMap(({ X }) => few.ids.map((_, i) => Array.from(X.subarray(i * cal.cols, (i + 1) * cal.cols))));
const epo = pw.epo({ numComponents: 2, xExternal, externalSampleIDs: series.flatMap(({ ids }) => ids) });
for (const [name, model] of Object.entries({ without: template, with: pw.pipeline(epo, ...template.steps) })) {
  const fitted = await model.fit(cal);
  const [cold, warm] = [await fitted.predict(cal), await fitted.predict(warmer(cal, 15))];
  const moved = cold.values.reduce((sum, v, i) => sum + Math.abs(warm.values[i] - v), 0) / cal.rows;
  const { rmse } = await pw.crossValidate(model, cal, folds);
  print(`${name} EPO: 15 degrees move a prediction by ${moved.toFixed(4)}; RMSECV ${rmse.toFixed(4)}`);
}
```

## FeatureModeScaler

- Title: Scale one mode of a data cube
- Stage: preprocess
- Purpose: Centres or scales unfolded multiway data along one mode.
- Use it when: Each row is a table laid out as one line, such as a fluorescence landscape of emission by excitation, and some levels of one mode are far stronger than the rest. The step divides each level by one number from the calibration samples, so the shape inside a level stays.
- Not when: You have ordinary spectra. With one mode the default only takes from each spectrum its own mean. Centring takes the level of each line out of each sample by itself, and with it content that shows as intensity; choose center "none" to keep it, and centre across the samples with a mean-centring step.
- Also called: multiway, tensor, unfold, eem, excitation emission, three-way, parafac
- Needs: nothing
- Script name: featureModeScale
- Compare with: BlockScaler, MeanCenter, MultiwayPCA
- Evidence: scalers_patworks.json#steps[FeatureModeScaler: level scales and fiber centres]; constant_reference.json#featureMode

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| featureShape | The sizes of the table, such as [emission points, excitation points]; the first runs fastest along the row. Their product is the number of variables | points | the shape of your data; without it the row is one mode |
| mode | Which of these sizes is scaled and centred along: 1 for the first | | the one whose levels differ in strength |
| center | Subtracts from each line along that mode its own mean or median, sample by sample | | "none" |
| scaling | The number each level is divided by, from the calibration: root mean square, standard deviation, or the square root of the mean for counts | | "rms" |

<!-- expect: the [234] levels are divided by (\d+\.\d{4}(, )?){2,4} -->
```js
// Each spectrum read as a table of 4 levels that follow each other: what is each level divided by?
const levels = Math.min(4, cal.cols);
const points = Math.floor(cal.cols / levels);
const table4 = pw.preprocess(cal, [pw.selectFeatures({ features: Array.from({ length: levels * points }, (_, j) => j) })]);
const step = pw.featureModeScale({ featureShape: [points, levels], mode: 2, scaling: "rms", center: "none" });
const scaled = await (await pw.fitSteps([step], table4)).transform(table4);
const divisors = Array.from({ length: levels }, (_, k) => table4.X[k * points] / scaled.X[k * points]);
print(`the ${levels} levels are divided by ${divisors.map((v) => v.toFixed(4)).join(", ")}`);
```

## FittedImputer

- Title: Fill missing readings
- Stage: preprocess
- Purpose: Fills missing readings (NaN) with calibration averages, or from the neighbouring points.
- Use it when: Some spectra lack a few readings and the model needs all of them. Put it first in the pipeline, so that the averages come from the training samples of each fold.
- Not when: Readings are missing because of their value, as in a saturated band: any filling is then wrong in one direction. If a region is missing in many spectra, leave the region out. An average pulls a sample towards the middle; "interpolate" fits smooth spectra with narrow gaps, and is poor for a filter instrument with a few channels.
- Also called: nan, missing values, gaps, impute, imputation, interpolate
- Needs: nothing
- Script name: fittedImputerStep
- Compare with: imputedCrossValidate, XAxisInterpolator, RangeSelector
- Evidence: scalers_patworks.json#imputer[training means fill, observed values kept]; scalers_reference.json#imputer[FittedImputer interpolate on the axis]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| strategy | "mean" and "median": of the calibration at that point. "interpolate": a straight line between the readings on both sides, from the same spectrum; at the ends the nearest reading. "constant": fillValue | | "interpolate" for spectra, "mean" for a few channels |
| allMissing | A point without any calibration reading, or for "interpolate" a spectrum without any: refuse it, or use fillValue | | "error" |
| fillValue (only with strategy: "constant") | The constant; allMissing: "constant" uses it too | signal | leave out |

<!-- expect: mean: typical error \d+\.\d{4} at \d+ gaps -->
<!-- expect: median: typical error \d+\.\d{4} at \d+ gaps -->
<!-- expect: interpolate: typical error \d+\.\d{4} at \d+ gaps -->
```js
// Take away 2 % of the readings, fill them, and compare with what was measured.
const X = Float64Array.from(cal.X);
const gaps = Array.from(X.keys()).filter((k) => (31 * Math.floor(k / cal.cols) + 17 * (k % cal.cols)) % 50 === 0);
for (const k of gaps) X[k] = NaN;
const gappy = new pw.Dataset({ ...cal, X });
for (const strategy of ["mean", "median", "interpolate"]) {
  const filled = await (await pw.fitSteps([pw.fittedImputerStep({ strategy })], gappy)).transform(gappy);
  const squares = gaps.reduce((sum, k) => sum + (filled.X[k] - cal.X[k]) ** 2, 0);
  print(`${strategy}: typical error ${Math.sqrt(squares / gaps.length).toFixed(4)} at ${gaps.length} gaps`);
}
```

## GaussianSmoother

- Title: Gaussian smoothing
- Stage: preprocess
- Purpose: Smooths with a Gaussian window.
- Use it when: You want plain smoothing with a width in nm or cm-1, also on an axis with uneven steps.
- Not when: Your bands are about as narrow as the window: they become lower and broader. A Gaussian band three times as wide as the window loses 5 % of its height, one just as wide 29 %. Savitzky-Golay keeps the heights better. It does not remove spikes but spreads them; use the Hampel filter first.
- Also called: smoothing, noise, blur, kernel, low-pass
- Needs: nothing
- Compare with: SavGol, WhittakerFilter, LOWESSSmoother, ModifiedSincFilter
- Evidence: smoothers_patworks.json#cases[gaussian_direct_kernel]; smoothers_reference.json#cases[gaussian_beer_nm]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| sigma | Width of the window as a standard deviation; its width at half height is 2.35 times this. Much less than the distance between two points does nothing | axis units, or points | 1 or 2 points |
| truncate | Where the window is cut off | sigmas | 4 |

<!-- expect: sigma 1: removed \d+\.\d{5}, neighbours -?\d\.\d\d -->
<!-- expect: sigma 8: removed \d+\.\d{5}, neighbours -?\d\.\d\d -->
<!-- expect: noise gives neighbours about 0 or below; near 1, bands were removed too, and only the RMSECV can tell whether that matters -->
```js
// How strong may it be? What is removed should look like noise: neighbouring points unlike each other.
let removed;
for (const sigma of [1, 2, 4, 8]) {
  const after = await (await pw.fitSteps([pw.gaussianSmoother({ sigma, positionUnits: "index" })], cal)).transform(cal);
  removed = cal.X.map((v, k) => v - after.X[k]);
  const energy = removed.reduce((sum, v) => sum + v * v, 0);
  const alike = removed.reduce((sum, v, k) => ((k + 1) % cal.cols ? sum + v * removed[k + 1] : sum), 0) / energy;
  print(`sigma ${sigma}: removed ${Math.sqrt(energy / removed.length).toFixed(5)}, neighbours ${alike.toFixed(2)}`);
}
print("noise gives neighbours about 0 or below; near 1, bands were removed too, and only the RMSECV can tell whether that matters");
plot.line({ x: Array.from(cal.axis), ys: [Array.from(removed.subarray(0, cal.cols))], names: ["removed"], xLabel: cal.axisUnit || "axis", title: `Removed from ${cal.ids[0]} with sigma 8` });
```

## GLSW

- Title: GLSW
- Stage: preprocess
- Purpose: Shrinks, without removing them, the directions in which a measured disturbance moves the spectra.
- Use it when: You have spectra that show the disturbance: the same samples on two instruments, on two days, or as repeat scans. It is gentler than EPO, and alpha sets how gentle. It does not use the reference values.
- Not when: You have neither such spectra nor groups. It then shrinks the largest variation of the calibration itself, which may be your signal. In mode "grouped" everything that differs inside a group counts as disturbance: the group must be one sample, or samples of equal content, and not a batch in which the content varies. If SNV already takes most of the disturbance away, GLSW may only cost signal: compare both numbers, as the example does.
- Also called: generalized least squares weighting, clutter, interference, temperature, day effect, instrument, calibration transfer
- Needs: response, external spectra
- Compare with: EPO, GroupCenter, PiecewiseDirectStandardization
- Evidence: orthogonal_patworks.json#cases[pairedFilterRemovesOnlyMeasuredDifferenceDirections]; orthogonal_reference.json#filters[glsw_paired_covariance]
- Time: 21 s
- Model: crossValidate

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| alpha | Strength: smaller shrinks more | | 0.1, 0.02 and 0.005, and compare |
| mode | Where the disturbance is: "single" in xExternal as it is; "paired" in xExternal minus xReference, row by row; "grouped" in the differences inside each group | | "paired" for two instruments, "grouped" for repeat scans |
| normalization | "relative": alpha counts from the largest direction. "covariance": alpha is in the units of the spectra | | "relative" |
| center | Subtracts the mean disturbance before its directions are found; that mean is then not shrunk. Between two instruments it is often the largest part, such as an offset or a shift of the axis, so take false. Inside a group it is the sample itself, so keep true | | false for "paired", true for "grouped" |
| numComponents | Most directions that are used | directions | leave out for all |
| applyMean (only with mode: "paired") | Also subtracts the mean difference between the pairs. A pipeline takes it from every spectrum alike; it corrects an instrument only when the step is fitted alone and given the spectra of that instrument | | false |
| xExternal | The spectra that show the disturbance. They must have had the steps that stand before GLSW in the pipeline; best from samples you do not validate with | | standards on the second instrument |
| externalSampleIDs (only with mode: "grouped") | The group of each of these spectra; without xExternal the batches of the study are the groups | | the name of the sample |
| xReference (only with mode: "paired") | The same samples, in the same order, without the disturbance | | standards on the first instrument |

<!-- expect: without GLSW: the second instrument moves a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
<!-- expect: alpha 0\.005: the second instrument moves a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
```js
// A second instrument made up from your own spectra: a gain that varies along the axis and an offset.
// With real data, `there` holds the same standards, in the same order, measured on the other instrument; best not samples of the cross-validation, as here.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const here = cal.select(cal.ids.filter((_, i) => i % 3 === 0));
const there = second(here);
const others = cal.select(cal.ids.filter((_, i) => i % 3 !== 0));
const measure = async (name, filter) => {
  const [rows, first, moved] = await Promise.all([cal, others, second(others)].map((set) => (filter ? filter.transform(set) : set)));
  const fitted = await template.fit(rows);
  const [a, b] = [await fitted.predict(first), await fitted.predict(moved)];
  const shift = a.values.reduce((sum, v, i) => sum + Math.abs(b.values[i] - v), 0) / others.rows;
  const { rmse } = await pw.crossValidate(template, rows, folds);
  print(`${name}: the second instrument moves a prediction by ${shift.toFixed(4)}; RMSECV ${rmse.toFixed(4)}`);
};
await measure("without GLSW");
// The filter comes from the pairs alone, so it is the same in every fold: fitting it once saves time. In a recipe it is the first step.
// center: false, because the mean difference between the instruments must be shrunk too.
for (const alpha of [0.1, 0.02, 0.005]) await measure(`alpha ${alpha}`, await pw.fitSteps([pw.glsw({ alpha, mode: "paired", center: false, xReference: here, xExternal: there })], cal));
```

## GroupCenter

- Title: Centre within groups
- Stage: preprocess
- Purpose: Subtracts from each spectrum the mean spectrum of its own batch, day or instrument.
- Use it when: Batches differ by a constant shape that has nothing to do with the response.
- Not when: The batches differ in the response itself; the step then removes what you want to predict. A new batch has no mean yet: such rows are refused, or centred by the mean of the batch means. With whole batches left out in cross-validation, and one mean for each instrument, name the column of the instruments in groupField. That column cannot be the classes that a model behind the step is to predict, unless the mode is "centroid".
- Also called: batch effect, lot, day, instrument difference, drift, centring
- Needs: batches, response
- Script name: groupCenterStep
- Compare with: GLSW, EPO, MeanCenter
- Evidence: scalers_reference.json#groupCenter[GroupCenter within pooled=False unseen=centroid]; prep_patworks.json#pipelines[GroupCenter in a Pipeline: fold-local group means]; columns_patworks.json#groups.within; columns_reference.json#groups.cases; uncert2_reference.json#bootstrapGroups

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| mode | "within": the mean of the row's own group. "centroid": one mean for all, each group with equal weight | | | "within" |
| pooledScale | Also divides by the standard deviation within groups | | | false |
| unseenGroup | What to do with a group the calibration has not seen: refuse, or use the mean of the group means | | | "centroid" to predict new batches |
| groupField | Column about the samples that says the groups, in place of the batches of the data | | none | the batches |

<!-- expect: leaving whole batches out: RMSECV \d+\.\d{4} without, \d+\.\d{4} with|all samples are of one batch, \S.*: no other is there to leave out -->
```js
// Does centring within batches help to predict a batch the model has not seen?
const batches = [...new Set(cal.groups)];
if (batches.length < 2) print(`all samples are of one batch, ${batches[0]}: no other is there to leave out, and centring within it is the same as mean centring`);
else {
  const largest = Math.max(...batches.map((batch) => cal.groups.filter((other) => other === batch).length));
  const components = Math.min(3, cal.rows - largest); // no more than there are samples without the largest batch
  const scheme = { method: "groups", folds: Math.min(5, batches.length) };
  const without = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components })), cal, scheme);
  const within = await pw.crossValidate(pw.pipeline(pw.snv(), pw.groupCenterStep({ unseenGroup: "centroid" }), pw.pls({ components })), cal, scheme);
  print(`leaving whole batches out: RMSECV ${without.rmse.toFixed(4)} without, ${within.rmse.toFixed(4)} with (${batches.length} batches, ${components} components)`);
}
```

## IModPolyBaseline

- Title: Modified polynomial baseline
- Stage: preprocess
- Purpose: Fits a polynomial under the peaks by repeated clipping.
- Use it when: Narrow Raman peaks stand on a broad fluorescence background without sharp bends. You choose one number, the degree.
- Not when: The bands are as broad as the background, as in most NIR spectra: the polynomial follows the bands and takes signal away. The same happens with a high degree. When the background bends too much for a polynomial, use a penalised baseline such as arPLS.
- Also called: raman, fluorescence, background, modpoly, i-modpoly, zhao, vancouver raman algorithm
- Needs: nothing
- Compare with: SNIPBaseline, ArPLS, AsLS, PolynomialBaseline
- Evidence: smoothers_patworks.json#cases[imodpoly_recovers_polynomial]; smoothers_reference.json#cases[imodpoly_raman_order5]
- Time: 6 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| order | Degree of the polynomial | | 3 to 5 |
| tolerance | Stops when the spread around the polynomial changes by a smaller share than this | | 0.05 |
| maxIterations | Most rounds for one spectrum | rounds | 100 |

<!-- expect: degree [1-5]: corrected spectra from -?\d+\.\d{3} to -?\d+\.\d{3} -->
```js
// Values far below zero after the correction mean that the polynomial cuts through a band: try another degree, or another baseline.
const row = (X) => Array.from(X.subarray(0, cal.cols));
const backgrounds = [];
const orders = [...new Set([3, 5].map((order) => Math.min(order, cal.cols - 2)))]; // fewer channels carry no higher degree
for (const order of orders) {
  const after = await (await pw.fitSteps([pw.imodpolyBaseline({ order })], cal)).transform(cal);
  print(`degree ${order}: corrected spectra from ${after.X.reduce((a, b) => Math.min(a, b)).toFixed(3)} to ${after.X.reduce((a, b) => Math.max(a, b)).toFixed(3)}`);
  backgrounds.push(row(cal.X.map((v, k) => v - after.X[k])));
}
plot.line({ x: Array.from(cal.axis), ys: [row(cal.X), ...backgrounds], names: ["measured", ...orders.map((order) => `degree ${order}`)], xLabel: cal.axisUnit || "axis", title: `Background of ${cal.ids[0]}` });
```

## LOWESSSmoother

- Title: LOWESS smoothing
- Stage: preprocess
- Purpose: Smooths by local lines, with robust weights if wanted.
- Use it when: The steps of the axis are uneven, or single wild points must not pull the curve; then set robustIterations to 2 or 3.
- Not when: Your bands are narrow. A straight line through a band lowers its top, and with robust weights a real peak narrower than the window can be taken for a wild point. On an even axis Savitzky-Golay with degree 2 or more is faster and keeps the bands better.
- Also called: loess, smoothing, noise, local regression, robust, cleveland, spike
- Needs: nothing
- Compare with: SavGol, GaussianSmoother, HampelFilter, PSplineSmoother
- Evidence: smoothers_patworks.json#cases[lowess_reproduces_lines]; smoothers_reference.json#cases[lowess_spikes_robust3]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| span | Share of all points in each local line. The same share is a wider window after you add wavelengths. Below 4 points nothing is smoothed: 0.05 needs a spectrum of at least 70 points | | 5 to 15 points divided by the number of points |
| robustIterations | Rounds in which points far from the curve lose weight | rounds | 0; 2 with wild points |
| positionUnits | Whether distances are taken on the axis or counted in points | | "auto" |

<!-- expect: robustIterations 0: \d+\.\d % of the spike is left -->
<!-- expect: robustIterations 3: \d+\.\d % of the spike is left -->
```js
// Put a spike as high as the whole spectrum on one point, and see how much of it stays in the smoothed spectrum.
const one = Float64Array.from(cal.X.subarray(0, cal.cols));
const height = Math.max(...one) - Math.min(...one);
const X = Float64Array.from(cal.X);
X[Math.floor(cal.cols / 2)] += height;
const spiked = new pw.Dataset({ ...cal, X });
const span = Math.min(1, 9 / cal.cols);
for (const robustIterations of [0, 3]) {
  const fitted = await pw.fitSteps([pw.lowessSmoother({ span, robustIterations })], cal);
  const [clean, hit] = [await fitted.transform(cal), await fitted.transform(spiked)];
  const left = Math.max(...one.map((_, j) => Math.abs(hit.X[j] - clean.X[j])));
  print(`robustIterations ${robustIterations}: ${((100 * left) / height).toFixed(1)} % of the spike is left`);
}
```

## MinMaxScaler

- Title: Min-max scaling of variables
- Stage: preprocess
- Purpose: Scales each wavelength to a range from the calibration rows.
- Use it when: The variables are not a spectrum but have different units, and the method that follows wants them all in one range.
- Not when: One extreme calibration sample may be there: it alone sets the range. For spectra, every wavelength then counts the same, those with only noise too; compare with plain mean-centring before you keep it. To scale each spectrum by itself, use "Scale to 0-1".
- Also called: range, normalization, feature scaling, 0-1
- Needs: nothing
- Script name: minMaxScale
- Compare with: RangeNormalizer, StandardScaler, VastScaler
- Evidence: scalers_patworks.json#steps[MinMaxScaler clipped (scikit-learn)]; scalers_reference.json#crossValidation[MinMaxScaler + PLS]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| featureRange | The range the calibration samples get | | [0, 1] |
| clip | Cuts new samples off at that range. This hides that they lie outside the calibration | | false |

<!-- expect: \d+\.\d % of the later readings lie outside 0 to 1; they run from -?\d+\.\d\d to -?\d+\.\d\d -->
```js
// Learn the range from the first half of the samples: how much of the second half falls outside it?
const rows = cal.ids.map((_, i) => i);
const half = Math.floor(cal.rows / 2);
const fitted = await pw.fitSteps([pw.minMaxScale()], cal.take(rows.slice(0, half)));
const later = await fitted.transform(cal.take(rows.slice(half)));
const outside = later.X.filter((v) => v < -1e-9 || v > 1 + 1e-9).length / later.X.length;
print(`${(100 * outside).toFixed(1)} % of the later readings lie outside 0 to 1; they run from ${later.X.reduce((a, b) => Math.min(a, b)).toFixed(2)} to ${later.X.reduce((a, b) => Math.max(a, b)).toFixed(2)}`);
```

## ModifiedSincFilter

- Title: Modified-sinc smoothing
- Stage: preprocess
- Purpose: Smooths like Savitzky-Golay, but lets almost none of the fastest noise through.
- Use it when: You would smooth with Savitzky-Golay, and a derivative or another step that enlarges fast noise comes after it.
- Not when: You need the derivative itself; this step only smooths. For ordinary noise the gain over Savitzky-Golay is small. The window has to be about twice as long for the same smoothing, so there are more points at the two ends that rest on extrapolation.
- Also called: smoothing, noise, schmid, savitzky, low-pass, sinc
- Needs: nothing
- Compare with: SavGol, WhittakerFilter, GaussianSmoother
- Evidence: smoothers_patworks.json#cases[sinc_kernel_symmetric_N6]; smoothers_reference.json#cases[sinc_beer_W21_N6_interp]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| window | Length of the window, an odd number. Longer smooths more | points | twice your Savitzky-Golay window |
| n | Order, an even number, like the degree of Savitzky-Golay; higher keeps narrower bands and more noise | | 6; 4 or 2 for more smoothing |
| alpha | Shape of the ends of the window | | 4 |
| useCorrections | A small published correction that keeps heights better. Only for n of 6, 8 and 10 with a window of at least n + 5 points | | true |
| paddingMode | How the spectrum goes on beyond its ends; "interp" carries on the slope | | "interp" |
| dimension | 2 smooths along each spectrum, 1 smooths each wavelength over the samples, which makes sense only in the order of time | | 2 |

<!-- expect: roughness left: Savitzky-Golay \(\d+ points\) \d+\.\d %, modified sinc \(\d+ points\) \d+\.\d % -->
```js
// The same order and about the same smoothing: which leaves less fast noise? Roughness is the size of the second differences.
const points = cal.cols > 200 ? 21 : 9;
const roughness = (X) => {
  let sum = 0;
  for (let k = 0; k < X.length; k++) if (k % cal.cols > 1) sum += (X[k] - 2 * X[k - 1] + X[k - 2]) ** 2;
  return Math.sqrt(sum);
};
const left = async (step) => ((100 * roughness((await (await pw.fitSteps([step], cal)).transform(cal)).X)) / roughness(cal.X)).toFixed(1);
const golay = await left(pw.savgol({ window: points, polyOrder: 6, derivative: 0 }));
const sinc = await left(pw.modifiedSincFilter({ window: 2 * points - 1, n: 6 }));
print(`roughness left: Savitzky-Golay (${points} points) ${golay} %, modified sinc (${2 * points - 1} points) ${sinc} %`);
```

## normalizationReport

- Title: What did the normalisation divide by?
- Stage: preprocess
- Purpose: Lists the divisor of every scan and flags the ones to review.
- Use it when: New scans go into a routine model. SNV and the other normalisations blow up an empty cell or a probe in air until it is as large as a real spectrum; the divisor still shows it. Set the limits from the divisors of your calibration.
- Not when: You want to know whether a spectrum looks right: a normal divisor says nothing about its shape. Look at Q residuals and T² for that. Steps that do not divide each scan by one number, such as derivatives and baselines, are refused.
- Also called: snv, check, divisor, quality, scan report, empty cell, air
- Needs: nothing
- Compare with: SNV, VSN, QResiduals, sampleDiagnostics
- Evidence: scalers_patworks.json#reports[report = transform: snv]; scalers_reference.json#reports[SNV]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| absDivisorLimits | Lowest and highest divisor that pass, without their sign | signal | none | half the lowest and twice the highest of the calibration |
| step | Which of several steps is the normalisation, counted from 0 | | 0 | leave out for a single step |
| fitOn | The calibration samples. MSC, EMSC, PQN and VSN learn from them; without them such a step is fitted on the scans themselves | | none | your calibration, for steps that learn |
| scanIds | Names of the scans | | none | leave out: the sample names |

<!-- expect: divisors of the calibration: \d+\.\d{3} to \d+\.\d{3} -->
<!-- expect: \S+: outside divisor limits, divisor \d+\.\d{4} -->
```js
// Limits from the calibration, then the same scans with one that is almost empty.
const calibration = await pw.normalizationReport([pw.snv()], cal);
const divisors = calibration.scans.map((scan) => scan.divisor);
const [low, high] = [Math.min(...divisors), Math.max(...divisors)];
print(`divisors of the calibration: ${low.toFixed(3)} to ${high.toFixed(3)}`);
const scans = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (k < cal.cols ? 0.01 * v : v)) }); // the first scan at 1 % of its signal
const report = await pw.normalizationReport([pw.snv()], scans, { absDivisorLimits: [low / 2, 2 * high] });
for (const scan of report.scans.filter((s) => s.needsReview)) print(`${scan.scanId}: ${scan.reason}, divisor ${scan.divisor.toFixed(4)}`);
```

## OPLEC

- Title: OPLEC
- Stage: preprocess
- Purpose: Estimates each sample's path length with help of the reference values, and divides the spectrum by it.
- Use it when: The light travels further in one sample than in the next, SNV and MSC take a part of the composition for path length, and the contents of everything that absorbs add up to the same total in every sample. A PLS model must follow.
- Not when: The spectra have an offset or a sloping background: remove it first. The contents do not add up to a constant: path length and content then look alike. Path lengths of zero or below stop a pipeline: it does not suit your spectra. Path lengths that are all positive prove nothing: on beer from 1100 to 1328 nm they are, and the error is 16 times as large. Compare RMSECV with and without the step. It learns from the reference values, so it must be fitted again in every fold.
- Also called: optical path length estimation and correction, thickness, multiplicative, scatter, chen, morris, martin
- Needs: response
- Compare with: SNV, MSC, EMSC, EISC
- Evidence: smoothers_patworks.json#cases[oplec_path_lengths]; smoothers_reference.json#cases[oplec_mixtures]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | How many shapes the spectra are made of; at least the number of absorbing species | components | the number of absorbing species |

<!-- expect: made-up mixture: path lengths of 0\.70 to 1\.30, found within \d+\.\d % -->
<!-- expect: your spectra: path lengths from -?\d+\.\d\d to -?\d+\.\d\d, \d+ of \d+ of them zero or below -->
<!-- expect: RMSECV without OPLEC \d+\.\d{4}, with it (\d+\.\d{4}|none: ) -->
```js
// First a made-up clear mixture of three species that suits the method. Then your own spectra: is the model better with it?
const channels = 100;
const mixture = cal.ids.map((_, i) => [0.2 + 0.3 * ((0.618 * i) % 1), 0.2 + 0.3 * ((0.414 * i) % 1)]);
const path = cal.ids.map((_, i) => 0.7 + (0.6 * i) / (cal.rows - 1));
const band = (at, k) => Math.exp(-(((k % channels) / channels - at) ** 2) / 0.02);
const spectrum = ([a, b], k) => a * band(0.2, k) + b * band(0.5, k) + (1 - a - b) * band(0.8, k);
const X = Float64Array.from({ length: cal.rows * channels }, (_, k) => path[Math.floor(k / channels)] * spectrum(mixture[Math.floor(k / channels)], k));
const made = new pw.Dataset({ ...cal, axis: Float64Array.from({ length: channels }, (_, j) => j), y: Float64Array.from(mixture, ([a]) => a), X });
const found = (await (await pw.fitStep(pw.oplec({ numComponents: 3 }), made)).details(made)).pathLengths;
const scale = found.reduce((a, b) => a + b, 0) / path.reduce((a, b) => a + b, 0); // only their ratios can be known
print(`made-up mixture: path lengths of 0.70 to 1.30, found within ${(100 * Math.max(...found.map((v, i) => Math.abs(v / scale / path[i] - 1)))).toFixed(1)} %`);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const training = cal.rows - Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const oplec = pw.oplec({ numComponents: Math.max(1, Math.min(3, cal.cols - 1, training - 1)) });
const own = (await (await pw.fitStep(oplec, cal)).details(cal)).pathLengths;
print(`your spectra: path lengths from ${Math.min(...own).toFixed(2)} to ${Math.max(...own).toFixed(2)}, ${own.filter((v) => !(v > 0)).length} of ${cal.rows} of them zero or below`);
const model = pw.pls({ components: Math.max(1, Math.min(8, cal.cols - 1, training - 2)) });
const rmsecv = async (...steps) => Math.min(...(await pw.crossValidate(pw.pipeline(...steps, model), cal, folds)).rmsecv).toFixed(4);
const stopped = ({ message }) => `none: ${/path-length/.test(message) ? "a path length of zero or below stops it" : message}`;
print(`RMSECV without OPLEC ${await rmsecv()}, with it ${await rmsecv(oplec).catch(stopped)}`);
```

## OPLSFilter

- Title: OPLS filter
- Stage: preprocess
- Purpose: Removes variation orthogonal to the response, so that one predictive component is easier to read.
- Use it when: You want to show or discuss a model: after the filter one PLS component carries everything that predicts, and you can look at what was removed by itself. With several responses it keeps the direction that they share most, and the one with the largest numbers decides that.
- Not when: You want a lower error. For one response, a filter with 2 components and a PLS model with 1 give the same predictions as a PLS model with 3, and must be counted as 3 components. It learns from the reference values, so it must be fitted again in every fold, as a pipeline does; the scores of the calibration samples look better than those of new samples will.
- Also called: orthogonal pls, o-pls, trygg, wold, osc, filter
- Needs: response
- Compare with: PLS, DirectOrthogonalization, OSC, plsInnerRelations
- Evidence: orthogonal_patworks.json#cases[projection_opls_default]; orthogonal_reference.json#crossValidations[cv_opls_2]; responses_reference.json#steps.filters

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Orthogonal components that are removed | components | one less than your PLS model has |

<!-- expect: removed \d+\.\d % of the variation in the spectra -->
<!-- expect: filter and 1 PLS component against [23] PLS components: predictions differ by at most 0\.0000 -->
```js
// After SNV: two orthogonal components out (one, if there are 3 channels), one PLS component left. Is that another model than PLS with all three?
const spectra = pw.preprocess(cal, [pw.snv()]);
const out = Math.min(2, cal.cols - 2);
const filtered = await pw.pipeline(pw.oplsFilter({ numComponents: out }), pw.pls({ components: 1 })).fit(spectra);
const plain = await pw.pipeline(pw.pls({ components: out + 1 })).fit(spectra);
const [filter] = filtered.filters;
print(`removed ${(100 * filter.removedVarianceRatio).toFixed(1)} % of the variation in the spectra`);
const [a, b] = [await filtered.predict(spectra), await plain.predict(spectra)];
print(`filter and 1 PLS component against ${out + 1} PLS components: predictions differ by at most ${Math.max(...a.values.map((v, i) => Math.abs(v - b.values[i]))).toFixed(4)}`);
plot.line({ x: Array.from(cal.axis), ys: filter.loadings.map((line) => Array.from(line)), names: ["first removed", "second removed"].slice(0, out), xLabel: cal.axisUnit || "axis", title: "Loadings of what was removed" });
```

## OSC

- Title: OSC
- Stage: preprocess
- Purpose: Removes variation in the spectra that is unrelated to the response.
- Use it when: One large effect without interest fills the first components, and you want a model with fewer of them. Of several responses, what goes is unrelated to every one, whatever their units.
- Not when: You want a lower error; count on the same error with fewer components, and check it. What is removed is unrelated to the reference values of the calibration samples only: in new samples it may be related, and then signal is lost. The more components you remove and the fewer samples you have, the worse it gets. It learns from the reference values, so it must be fitted again in every fold, as a pipeline does. To look at the filtered spectra: fitted.preprocessed(dataset).
- Also called: orthogonal signal correction, filter, wold, fearn, sjoblom
- Needs: response
- Compare with: OPLSFilter, DirectOrthogonalization, EPO
- Evidence: orthogonal_patworks.json#cases[woldOscFirstComponentMatchesClosedForm]; orthogonal_reference.json#crossValidations[cv_osc_fearn_1]; responses_reference.json#steps.filters

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components that are removed | components | 1 |
| method | How they are found. "wold" and "fearn" are exactly unrelated to the reference values of the calibration; "sjoblom" is not and can remove much of the signal | | "fearn" |
| maxIterations | Most rounds for one component; "fearn" needs none | rounds | 500 |
| tolerance | Stops when a component changes by a smaller share than this | | 1e-6 |

<!-- expect: wold: removed \d+\.\d %; its correlation with the response is (0\.000|unknown) in the samples of the fit and (0\.\d{3}|unknown) in the others -->
<!-- expect: fearn: removed \d+\.\d %; its correlation with the response is (0\.000|unknown) in the samples of the fit and (0\.\d{3}|unknown) in the others -->
<!-- expect: sjoblom: removed \d+\.\d %; its correlation with the response is (0\.\d{3}|unknown) in the samples of the fit and (0\.\d{3}|unknown) in the others -->
```js
// Fit on every second sample, or every second batch where batches are kept whole, after SNV. Is what is removed unrelated to the response in the other samples too?
const spectra = pw.preprocess(cal, [pw.snv()]);
const batches = whole ? cal.groups : cal.ids;
const turn = [...new Set(batches)];
const [half, others] = [0, 1].map((k) => spectra.take(cal.ids.map((_, i) => i).filter((i) => turn.indexOf(batches[i]) % 2 === k)));
if (turn.length < 6) print(`${turn.length} ${whole ? "batches" : "samples"} in all: a correlation of fewer than 3 is called unknown, because two always lie on a line`);
const correlation = (rows, weights) => {
  if (new Set(whole ? rows.groups : rows.ids).size < 3) return "unknown"; // batches count, not scans: a batch may be one sample
  const t = rows.ids.map((_, i) => weights.reduce((sum, w, j) => sum + w * rows.X[i * rows.cols + j], 0));
  const [u, v] = [t, Array.from(rows.y)].map((list) => list.map((x) => x - list.reduce((a, b) => a + b, 0) / list.length));
  const product = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  return Math.abs(product(u, v) / Math.sqrt(product(u, u) * product(v, v))).toFixed(3); // its size; the sign says nothing here
};
for (const method of ["wold", "fearn", "sjoblom"]) {
  const [filter] = (await pw.pipeline(pw.osc({ numComponents: 1, method }), pw.pls({ components: 1 })).fit(half)).filters;
  const [here, there] = [half, others].map((rows) => correlation(rows, filter.weights[0]));
  print(`${method}: removed ${(100 * filter.removedVarianceRatio).toFixed(1)} %; its correlation with the response is ${here} in the samples of the fit and ${there} in the others`);
}
```

## PoissonScaler

- Title: Poisson scaling
- Stage: preprocess
- Purpose: Divides counts by the square root of their mean, so that all channels have about the same noise.
- Use it when: The data are raw counts, as from Raman, XRF or mass spectrometry, and PCA, MCR or PLS follows. The noise of a count grows with the square root of the signal, so without the step the strongest channels decide by their noise.
- Not when: The spectra are absorbances, or were normalised or had a large background subtracted: their noise does not follow the square root of what is left. It does not centre. After PCA or MCR the loadings are in scaled units: multiply them back to read them as spectra.
- Also called: counts, shot noise, raman, imaging, tof-sims, keenan, kotula, square root
- Needs: nothing
- Script name: poissonScale
- Compare with: ParetoScaler, StandardScaler, MCR
- Evidence: scalers_patworks.json#steps[PoissonScaler per variable]; scalers_reference.json#steps[PoissonScaler variables 3%]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| offsetPercent | A share of the largest mean that is added before the root, so that empty channels are not blown up. 0 is the published method; more leaves weak channels with less weight | % of the largest mean | 3; 0 when no channel is near zero |
| dimension | "variables" gives each channel one divisor from the calibration. "samples" divides each spectrum by the root of its own mean | | "variables" |

<!-- expect: noise of the strongest channels divided by that of the weakest: \d+\.\d\d before, \d+\.\d\d with an offset of 3 %, \d+\.\d\d with none -->
```js
// Counts made up from the shape of your spectra, with the noise of counting: how unequal is the noise of the strongest and the weakest tenth of the channels?
const lowest = cal.X.reduce((a, b) => Math.min(a, b));
const counts = new pw.Dataset({ ...cal, X: cal.X.map((v) => 100 + 1000 * (v - lowest)) });
const noisy = await pw.augmentation.addNoise({ distribution: "poisson", scale: 1, seed: 1 }).fitTransform(counts);
const level = Array.from(cal.axis, (_, j) => cal.ids.reduce((sum, _, i) => sum + counts.X[i * cal.cols + j], 0));
const order = level.map((_, j) => j).sort((a, b) => level[a] - level[b]);
const tenth = Math.ceil(cal.cols / 10);
const noise = (a, b, channels) => Math.sqrt(channels.reduce((sum, j) => cal.ids.reduce((part, _, i) => part + (a.X[i * cal.cols + j] - b.X[i * cal.cols + j]) ** 2, sum), 0));
const ratio = (a, b) => (noise(a, b, order.slice(-tenth)) / noise(a, b, order.slice(0, tenth))).toFixed(2);
const scaled = async (offsetPercent) => {
  const fitted = await pw.fitSteps([pw.poissonScale({ offsetPercent })], noisy);
  return ratio(await fitted.transform(noisy), await fitted.transform(counts));
};
print(`noise of the strongest channels divided by that of the weakest: ${ratio(noisy, counts)} before, ${await scaled(3)} with an offset of 3 %, ${await scaled(0)} with none`);
```

## PQN

- Title: PQN
- Stage: preprocess
- Purpose: Corrects dilution: divides each spectrum by the median of its ratios to a reference spectrum.
- Use it when: The amount or dilution of the sample changes from one to the next, as with NMR, mass or Raman spectra of extracts and body fluids, and a few strong bands change so much that the total area is no measure of it.
- Not when: The amount itself is what you want to know; it is divided away. More than about half of the variables change with the composition: the median then follows the composition. The spectra hold an offset, a background or negative values: a ratio needs a true zero, so correct the baseline first. Derivatives and SNV spectra give factors without meaning, and nothing warns you.
- Also called: probabilistic quotient normalization, dilution, metabolomics, nmr, dieterle, urine
- Needs: no negative values
- Compare with: VectorNormalizer, BandNormalizer, SNV
- Evidence: scalers_patworks.json#steps[PQN: median of L1 spectra, dilution factors]; scalers_reference.json#steps[PQN l1=True variables=all reference=False]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| initialNormalization | "l1" divides each calibration spectrum by its area before the reference is made, so that strong samples do not decide it | | "l1" |
| variables | The variables that give the ratios: numbers from 0, or true and false for each. All are scaled | | leave out; or without the bands of your analyte |
| reference | Your own reference spectrum. Without it the median of the calibration | | leave out |
| relativeTolerance | Leaves out variables where the reference is below this share of its largest value | | 0.01 when much of the axis is empty |

<!-- expect: diluted to half, and one band three times as high: the area says \d+\.\d %, PQN says \d+\.\d % -->
```js
// Dilute the first sample to half and make its strongest band three times as high. Who finds the dilution?
const one = Array.from(cal.X.subarray(0, cal.cols));
const top = one.indexOf(Math.max(...one));
const near = (k) => Math.abs((k % cal.cols) - top) < cal.cols / 20;
const changed = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (k < cal.cols ? (near(k) ? 3 : 1) * 0.5 * v : v)) });
const pqn = await pw.fitSteps([pw.pqn()], cal);
const [before, after] = [(await pqn.dilutionFactors(cal))[0], (await pqn.dilutionFactors(changed))[0]];
const area = (X) => X.subarray(0, cal.cols).reduce((a, b) => a + b, 0);
print(`diluted to half, and one band three times as high: the area says ${((100 * area(changed.X)) / area(cal.X)).toFixed(1)} %, PQN says ${((100 * after) / before).toFixed(1)} %`);
```

## PSplineSmoother

- Title: P-spline smoothing
- Stage: preprocess
- Purpose: Smooths with penalised splines; can choose its own strength.
- Use it when: The steps of the axis are uneven, or the spectra have far more points than their bands need. With lambda "gcv" you need not choose how strongly to smooth.
- Not when: Bands are narrower than about two distances between the knots: they are flattened whatever lambda is, so count your knots first. "gcv" and "cv" take the noise of neighbouring points as independent; an instrument that smooths or interpolates its spectra breaks that, and they then smooth too little.
- Also called: penalized spline, smoothing, noise, eilers, marx, gcv
- Needs: nothing
- Compare with: WhittakerFilter, SavGol, LOWESSSmoother, WaveletDenoiser
- Evidence: smoothers_patworks.json#cases[pspline_large_lambda_line]; smoothers_reference.json#cases[pspline_gcv_per_spectrum]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numKnots | Knots spread evenly over the axis, at most one per point. More follow narrower bands | knots | two or more for each width of your narrowest band |
| degree | Degree of the pieces, 0 to 5 | | 3 |
| order | What a very large lambda leads to: 1 a constant, 2 a straight line, 3 a parabola | | 2 |
| lambda | Strength of the smoothing; larger is smoother. "gcv" or "cv" chooses it. A value for one number of knots does not fit another | | "gcv", then a fixed number near what it found |
| lambdaGrid | The values "gcv" and "cv" choose from | | leave out |
| lambdaScope | "spectrum" chooses for each spectrum by itself; "calibration" one value for all, so that all spectra are smoothed alike | | "calibration" in front of a model |
| positionUnits | Whether the knots lie evenly on the axis or evenly in points | | "auto" |

<!-- expect: noise added: \d+\.\d{5} -->
<!-- expect: lambda 1: \d+\.\d{5} from the spectra without it -->
<!-- expect: lambda 1000: \d+\.\d{5} from the spectra without it -->
<!-- expect: lambda gcv: \d+\.\d{5} from the spectra without it; it chose \S+ -->
```js
// Add known noise to the first samples and smooth it away again: how far from the spectra before the noise do we end?
const clean = cal.take(cal.ids.map((_, i) => i).slice(0, 10));
const scale = 0.01 * (clean.X.reduce((a, b) => Math.max(a, b)) - clean.X.reduce((a, b) => Math.min(a, b)));
const noisy = await pw.augmentation.addNoise({ scale, seed: 1 }).fitTransform(clean);
const distance = ({ X }) => Math.sqrt(X.reduce((sum, v, k) => sum + (v - clean.X[k]) ** 2, 0) / X.length).toFixed(5);
print(`noise added: ${distance(noisy)}`);
for (const lambda of [1, 1000, "gcv"]) {
  const fitted = await pw.fitStep(pw.psplineSmoother({ lambda, lambdaScope: "calibration" }), noisy);
  const chosen = lambda === "gcv" ? `; it chose ${fitted.properties.FittedLambda.toPrecision(3)}` : "";
  print(`lambda ${lambda}: ${distance(await fitted.transform(noisy))} from the spectra without it${chosen}`);
}
```

## ReferenceBaseline

- Title: Subtract a reference spectrum
- Stage: preprocess
- Purpose: Subtracts a measured blank, scaled to each spectrum if wanted.
- Use it when: You have measured the background by itself, such as the solvent, the empty cuvette or the glass, and there is more of it in one spectrum than in the next. With scaleReference and a region where only the background has a band, each spectrum gets its own amount.
- Not when: The sample absorbs in that region too: a part of the content is then taken for background. Without scaleReference the same spectrum is taken from all; if only mean-centring follows, PLS and PCA stay exactly the same. Water in the sample is not pure water: temperature and solutes move its bands, so a residue stays.
- Also called: background, blank, solvent, water, probe, subtraction, cuvette, difference spectrum
- Needs: external spectra
- Compare with: ConstantBaseline, EMSC, EPO, subtractReference
- Evidence: scalers_patworks.json#steps[ReferenceBaseline scalingAxisIntervalKeepsValuesInside]; scalers_reference.json#steps[ReferenceBaseline scale=True 1020.0-1090.0 auto]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| reference | The spectrum that is subtracted, one value per variable; without it nothing happens | signal | the mean of several scans, since its noise goes into every spectrum |
| scaleReference | Fits for each spectrum how much of the reference is in it | | true with a region of its own |
| start | One end of the region where that amount is found | axis units, or points from 0 | always give both ends |
| end | The other end: included on the axis, not included when points are counted | axis units, or points from 0 | around a band that only the background has |

<!-- expect: typical error before: \d+\.\d{4} -->
<!-- expect: the same amount from all: \d+\.\d{4} -->
<!-- expect: scaled in the first tenth of the axis: \d+\.\d{4} -->
<!-- expect: scaled over the whole axis: \d+\.\d{4} -->
```js
// Add a made-up background with a strong band at the start of the axis, 0.5 to 1.5 times as much of it, and take it away again.
const height = 3 * cal.X.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
const reference = Array.from(cal.axis, (_, j) => height * (Math.exp(-((j / cal.cols / 0.1) ** 2)) + 0.05));
const amount = cal.ids.map((_, i) => 0.5 + i / (cal.rows - 1));
const mixed = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v + amount[Math.floor(k / cal.cols)] * reference[k % cal.cols]) });
const rest = Math.ceil(cal.cols / 10); // the error is taken behind the band
const error = ({ X }) => Math.sqrt(X.reduce((sum, v, k) => (k % cal.cols < rest ? sum : sum + (v - cal.X[k]) ** 2), 0) / (cal.rows * (cal.cols - rest))).toFixed(4);
const after = async (options) => error(await (await pw.fitSteps([pw.referenceBaseline({ reference, ...options })], mixed)).transform(mixed));
print(`typical error before: ${error(mixed)}`);
print(`the same amount from all: ${await after({ scaleReference: false })}`);
print(`scaled in the first tenth of the axis: ${await after({ scaleReference: true, start: cal.axis[0], end: cal.axis[rest] })}`);
print(`scaled over the whole axis: ${await after({ scaleReference: true })}`);
```

## SIMCADerivative

- Title: Derivative as in SIMCA software
- Stage: preprocess
- Purpose: First derivative from a parabola in a moving window, with the window and the ends as in that program.
- Use it when: You must repeat a model that was made in SIMCA with this derivative.
- Not when: You are free to choose. It is the Savitzky-Golay first derivative with degree 2, and Savitzky-Golay offers other degrees and the second derivative, and keeps the ends, though less exactly. A derivative makes noise larger: a short window can leave more noise than signal.
- Also called: umetrics, sartorius, derivative, savitzky, golay, first derivative, second derivative
- Needs: nothing
- Compare with: SavGol, NorrisWilliamsDerivative
- Evidence: smoothers_patworks.json#cases[simca_quadratic_derivative]; smoothers_reference.json#cases[simca_beer_W17_crop]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| window | Length of the window; an even number is raised by one | points | as in the model you repeat; else about the width of your narrowest band |
| paddingMode | "crop" leaves out half a window at each end, so the spectrum becomes shorter. "nan" keeps the length and leaves the ends empty, which no model takes | | "crop" |

<!-- expect: \d+ of \d+ points are left; the largest difference from Savitzky-Golay there is 0\.0000000 -->
```js
// The same as Savitzky-Golay with degree 2 and first derivative, but for the ends?
const width = Math.max(3, Math.min(17, 2 * Math.floor((cal.cols - 1) / 4) + 1));
const cropped = await (await pw.fitSteps([pw.simcaDerivative({ window: width })], cal)).transform(cal);
const golay = pw.preprocess(cal, [pw.savgol({ window: width, polyOrder: 2, derivative: 1 })]);
const half = (width - 1) / 2;
const differences = cropped.X.map((v, k) => Math.abs(v - golay.X[Math.floor(k / cropped.cols) * cal.cols + half + (k % cropped.cols)]));
print(`${cropped.cols} of ${cal.cols} points are left; the largest difference from Savitzky-Golay there is ${differences.reduce((a, b) => Math.max(a, b)).toFixed(7)}`);
```

## SNIPBaseline

- Title: SNIP baseline
- Stage: preprocess
- Purpose: Finds the smooth background under sharp peaks by repeated clipping, and subtracts it.
- Use it when: Many narrow peaks sit on a slow background, as in Raman or XRF. You need one number only, the width of the widest peak.
- Not when: The bands are as broad as the background, as in most NIR spectra. It then removes part of the signal. Use a derivative, MSC or detrending there.
- Also called: raman, fluorescence, background, peak clipping, xrf, drift, baseline correction, background removal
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
- Use it when: You know which bands matter and want a model that can be explained from them, with multiple linear regression on a few areas; or you follow the height or the position of one peak over time.
- Not when: Bands overlap, as nearly always in NIR: an area then holds the neighbour too, and PLS on the whole spectrum separates them better. The measures still carry scatter and path length, so normalise first or divide by a reference band. "position" stops at a spectrum without one single highest point in the band.
- Also called: peak area, peak height, peak position, integrate, integration, univariate, trapezoid
- Needs: nothing
- Compare with: BandNormalizer, MLR, ColumnTransformer, movingBlockSD
- Evidence: smoothers_patworks.json#cases[bands_interpolated_endpoints]; smoothers_reference.json#cases[bands_beer]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| bands | The limits of each band, the lower one first; both must lie on the axis | axis units | the feet of the band |
| bandNames | A name for each band | | the names of the vibrations |
| measures | What is measured of each band. A position comes in steps of the axis | area in signal x axis units, position in axis units | ["area"] in front of a model |
| baselineCorrection | Subtracts the straight line between the two limits first | | true |

<!-- expect: in \d+ of \d+ spectra a band has its highest point at a limit, so it is no peak -->
```js
// Two bands: around the highest point of the mean spectrum, and in the middle of the axis.
const level = Array.from(cal.axis, (_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0));
const wide = Math.max(Math.min(2, Math.floor((cal.cols - 1) / 2)), Math.round(cal.cols / 12)); // points to each side
const around = (j) => {
  const middle = Math.min(Math.max(j, wide), cal.cols - 1 - wide);
  return [cal.axis[middle - wide], cal.axis[middle + wide]].sort((a, b) => a - b);
};
const bands = [around(level.indexOf(Math.max(...level))), around(Math.floor(cal.cols / 2))];
const step = pw.spectralBandFeatures({ bands, bandNames: ["highest", "middle"], measures: ["area", "height"], baselineCorrection: true });
const fitted = await pw.fitStep(step, cal);
const [features, { atEdge, peakDefined }] = [await fitted.transform(cal), await fitted.details(cal)];
print(`in ${cal.ids.filter((_, i) => atEdge[i].some(Boolean) || !peakDefined[i].every(Boolean)).length} of ${cal.rows} spectra a band has its highest point at a limit, so it is no peak`);
table(cal.ids.slice(0, 8).map((id, i) => ({ id, ...Object.fromEntries(fitted.featureNames.map((name, k) => [name, +features.X[i * features.cols + k].toPrecision(4)])) })));
```

## SplineBaseline

- Title: Spline baseline
- Stage: preprocess
- Purpose: Subtracts a smooth curve through points of the spectrum that you choose.
- Use it when: You know points where the spectrum should be zero, between the bands, and the background bends too much for a line or a parabola.
- Not when: There are no such points, as in most NIR spectra: the curve then goes through bands and takes signal away. Each anchor is a single reading, so its noise bends the curve on both sides; smooth first. Far from the anchors the curve can swing widely, so put one near each end.
- Also called: anchor points, background, manual, cubic spline, multi point
- Needs: nothing
- Compare with: PolynomialBaseline, RubberbandBaseline, ArPLS, LinearBaseline
- Evidence: smoothers_patworks.json#cases[cubic_spline_four_anchors]; smoothers_reference.json#cases[spline_beer]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| indices | The points of the spectrum that become zero, counted from 0, in rising order. Without them the first and the last, which is a straight line | points | the two ends and the lowest points between the bands |

<!-- expect: 2 anchors: corrected spectra from -?\d+\.\d{3} to -?\d+\.\d{3} -->
<!-- expect: \d+ anchors: corrected spectra from -?\d+\.\d{3} to -?\d+\.\d{3} -->
```js
// Anchors at both ends and at the lowest points in between of the mean spectrum. Values far below zero mean that the curve cuts through a band.
const level = Array.from(cal.axis, (_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0));
const valleys = level.flatMap((v, j) => (j > 0 && j < cal.cols - 1 && v === Math.min(...level.slice(Math.max(0, j - Math.ceil(cal.cols / 12)), j + Math.ceil(cal.cols / 12) + 1)) ? [j] : []));
const row = (X) => Array.from(X.subarray(0, cal.cols));
const backgrounds = [];
for (const indices of [[0, cal.cols - 1], [0, ...valleys, cal.cols - 1]]) {
  const after = await (await pw.fitSteps([pw.splineBaseline({ indices })], cal)).transform(cal);
  print(`${indices.length} anchors: corrected spectra from ${after.X.reduce((a, b) => Math.min(a, b)).toFixed(3)} to ${after.X.reduce((a, b) => Math.max(a, b)).toFixed(3)}`);
  backgrounds.push(row(cal.X.map((v, k) => v - after.X[k])));
}
plot.line({ x: Array.from(cal.axis), ys: [row(cal.X), ...backgrounds], names: ["measured", "line", "spline"], xLabel: cal.axisUnit || "axis", title: `Background of ${cal.ids[0]}` });
```

## SubsetSNV

- Title: SNV from part of the spectrum
- Stage: preprocess
- Purpose: Centres and scales each spectrum by the mean and SD of selected variables only.
- Use it when: One strong band, such as water, changes so much that plain SNV moves every other wavelength with it, and another region shows scatter but little chemistry.
- Not when: You cannot name such a region: a choice made by trying regions until the error is low must be part of the cross-validation. A narrow or flat region gives a small SD, and its noise is then spread over the whole spectrum.
- Also called: snv, local snv, scatter, region, partial, standard normal variate
- Needs: nothing
- Compare with: SNV, RNV, CenteredVectorNormalizer, BandNormalizer
- Evidence: scalers_patworks.json#reports[report = transform: subset]; scalers_reference.json#steps[SubsetSNV 30 indices]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| variables | The variables that give the mean and the SD: numbers from 0, or true and false for each. All variables are scaled | | the region without your strongest changing band |
| zeroScale | A spectrum without any variation there: "error" refuses it, "zero" returns zeros | | "error" |

<!-- expect: SNV: the rest of the spectrum moves by \d+\.\d{4} -->
<!-- expect: SNV without that band: the rest of the spectrum moves by 0\.0000 -->
```js
// Make the strongest band of every spectrum a fifth higher. How much does the rest of the spectrum move after scaling?
const one = Array.from(cal.X.subarray(0, cal.cols));
const top = one.indexOf(Math.max(...one));
const inBand = Array.from(cal.axis, (_, j) => Math.abs(j - top) <= cal.cols / 10);
const height = Math.max(...one) - Math.min(...one);
const changed = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (inBand[k % cal.cols] ? v + 0.2 * height : v)) });
for (const [name, step] of [["SNV", pw.snv()], ["SNV without that band", pw.subsetSNV({ variables: inBand.map((band) => !band) })]]) {
  const fitted = await pw.fitSteps([step], cal);
  const [a, b] = [await fitted.transform(cal), await fitted.transform(changed)];
  const moves = Array.from(a.X.keys()).filter((k) => !inBand[k % cal.cols]).map((k) => (a.X[k] - b.X[k]) ** 2);
  print(`${name}: the rest of the spectrum moves by ${Math.sqrt(moves.reduce((x, y) => x + y, 0) / moves.length).toFixed(4)}`);
}
```

## TopHatBaseline

- Title: Top-hat baseline
- Stage: preprocess
- Purpose: Removes everything that is broader than a moving window.
- Use it when: Narrow peaks stand on a slow background, as in Raman or XRF, and you want a quick method with one number, the width of the widest peak.
- Not when: The bands are broad, as in NIR: they are cut away with the background. A window narrower than a peak cuts into the peak too, and on a steep slope a peak loses height whatever the window is. The background follows the lowest readings, so noise leaves a small positive rest under every spectrum; smooth first.
- Also called: morphological, opening, background, rolling ball, raman, top hat
- Needs: nothing
- Compare with: SNIPBaseline, RubberbandBaseline, AsLS
- Evidence: smoothers_patworks.json#cases[tophat_keeps_peaks]; smoothers_reference.json#cases[tophat_raman_smoothFalse]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| halfWidth | Half the length of the window | axis units, or points | a little more than half the width of your widest peak at its foot |
| smoothBaseline | Smooths the background over the same window; it may then lie above the spectrum here and there | | true when steps in the background show |

<!-- expect: half-width \d+: \d+\.\d % of the peak is left, and \d+\.\d % of the spectrum itself -->
```js
// Put a narrow peak of known height on every spectrum. How much of it, and of the spectra themselves, is left?
const foot = Math.max(1, Math.round(cal.cols / 40)); // half the width of the peak at its foot
const slope = (j) => cal.ids.reduce((sum, _, i) => sum + Math.abs(cal.X[i * cal.cols + j + foot] - cal.X[i * cal.cols + j - foot]), 0);
const places = Array.from(cal.axis, (_, j) => j).slice(foot, cal.cols - foot);
const middle = places.reduce((a, b) => (slope(b) < slope(a) ? b : a)); // where the spectra are flattest
const spread = (X) => Math.sqrt(X.reduce((sum, v) => sum + v * v, 0) / X.length);
const peak = Array.from(cal.axis, (_, j) => Math.max(0, 1 - ((j - middle) / (foot + 1)) ** 2));
const peaked = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v + peak[k % cal.cols]) });
for (const halfWidth of [Math.max(1, Math.round(foot / 2)), foot + 1, 4 * foot]) {
  const fitted = await pw.fitSteps([pw.topHatBaseline({ halfWidth, positionUnits: "index" })], cal);
  const [plain, withPeak] = [await fitted.transform(cal), await fitted.transform(peaked)];
  print(`half-width ${halfWidth}: ${(100 * (withPeak.X[middle] - plain.X[middle])).toFixed(1)} % of the peak is left, and ${((100 * spread(plain.X)) / spread(cal.X)).toFixed(1)} % of the spectrum itself`);
}
```

## VastScaler

- Title: Robust and VAST scaling
- Stage: preprocess
- Purpose: Centres each variable and divides it by a statistic you choose.
- Use it when: The variables are peaks, metabolites or process values in different units, and you want to compare ways to weigh them; or a few extreme samples would spoil the mean and SD of autoscaling ("median" with "mad" or "iqr").
- Not when: Many of the variables hold only noise: divided by their own spread they count as much as the bands. For the wavelengths of a spectrum that can go either way, so let the cross-validation decide. "level" and "vast" divide by the mean, so they are for positive values and make no sense after centring, SNV or a derivative. The centre does not change a PLS model, which subtracts the mean itself.
- Also called: median, mad, iqr, range scaling, level scaling, vast, stability, metabolomics, pareto, autoscaling, van den berg
- Needs: response
- Script name: vastScale
- Compare with: StandardScaler, ParetoScaler, MinMaxScaler, PoissonScaler
- Evidence: scalers_patworks.json#steps[VastScaler Scaling=vast]; scalers_reference.json#steps[VastScaler median mad]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| center | What is subtracted: the calibration mean, median or nothing | | "median" with "mad" or "iqr", else "mean" |
| scaling | What it is divided by, from the calibration. "mad" is the median distance from the median, "iqr" the middle half, "level" the mean, "vast" the variance divided by the mean, which favours stable variables. "log-decay" does not look at the data: the weight rises along the axis | | "sample-std", then "iqr" |
| decayConstant (only with scaling: "log-decay") | How fast that weight rises: the last variable counts exp(1 / decayConstant) times as much as the first | | 1 |

<!-- expect: none: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: sample-std: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: iqr: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: vast: RMSECV \d+\.\d{4} with \d+ components? -->
```js
// Four ways to weigh the variables in front of PLS, each fitted again in every fold and with its best number of components.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const components = Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 1)); // fewer where a training set is small
for (const scaling of ["none", "sample-std", "iqr", "vast"]) {
  const cv = await pw.crossValidate(pw.pipeline(pw.vastScale({ center: "mean", scaling }), pw.pls({ components })), cal, folds);
  print(`${scaling}: RMSECV ${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents} component${cv.bestComponents > 1 ? "s" : ""}`);
}
```

## VSN

- Title: VSN: an SNV that finds its own variables
- Stage: preprocess
- Purpose: Learns which variables carry only scatter and scales each spectrum by those.
- Use it when: Scatter must go, but strong bands that change with the content move the whole spectrum after SNV, and you cannot name a quiet region yourself. It compares many random pairs of calibration spectra and gives weight to the variables where one is just the other times a number plus an offset.
- Not when: SNV predicts as well: this is slower and is fitted again in every fold. It draws at random: try a second seed, and raise numCouples if the model changes. Look at the weights (Weights of fitStep): if nearly all are 0 or all are 1, it has found nothing to choose. Spectra on different baselines or with spikes: remove those first. The tolerance is in the units of the spectra.
- Also called: variable sorting for normalization, weighted snv, scatter, ransac, rabatel, roger, standard normal variate
- Needs: response
- Compare with: SNV, SubsetSNV, MSC, RNV, normalizationReport
- Evidence: raman_patworks.json#vsn.cases[chemical_band]; raman_reference.json#vsn.cases[defaults]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numParameters | What may differ between two spectra by scatter alone: 1 a scale, 2 also an offset, 3 also a slope, more a curve. A list, or "auto" for 1 to 5, tries each and keeps the one that divides the variables best | | 2 |
| residualTolerance | How far a variable may miss and still count as scatter. A list tries each; "auto" tries seven around the spread of the spectra | units of the spectra | "auto" |
| numCouples | Pairs of spectra compared; more makes the weights steadier | | "auto" |
| numIterations | Tries for each pair | | "auto" |
| zeroScale | A spectrum without any variation on those variables: "error" refuses it, "zero" returns zeros | | "error" |

<!-- expect: SNV: RMSECV \d+\.\d{4} -->
<!-- expect: VSN, seed 2300: RMSECV \d+\.\d{4} -->
<!-- expect: VSN, seed 1: RMSECV \d+\.\d{4} -->
<!-- expect: least weight at \S+ -->
```js
// SNV against VSN with two seeds, each fitted again in every fold. If the seeds disagree, raise numCouples.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const components = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // fewer where a training set is small
const vsn = (seed) => pw.vsn({ numCouples: 60, numIterations: 60, seed });
for (const [name, step] of [["SNV", pw.snv()], ["VSN, seed 2300", vsn(2300)], ["VSN, seed 1", vsn(1)]]) {
  const cv = await pw.crossValidate(pw.pipeline(step, pw.pls({ components })), cal, folds);
  print(`${name}: RMSECV ${Math.min(...cv.rmsecv).toFixed(4)}`);
}
const { Weights } = (await pw.fitStep(vsn(2300), cal)).properties;
print(`least weight at ${Number(cal.axis[Weights.indexOf(Math.min(...Weights))].toPrecision(6))} ${cal.axisUnit}`);
plot.line({ x: Array.from(cal.axis), ys: [Weights], names: ["weight"], xLabel: cal.axisUnit || "axis", title: "Weights of VSN: 1 is scatter alone" });
```

## WaveletDenoiser

- Title: Wavelet denoising
- Stage: preprocess
- Purpose: Removes noise by shrinking wavelet coefficients.
- Use it when: A spectrum has both sharp and broad bands, so that one window is too long for some and too short for others. It finds the strength from the noise itself.
- Not when: The noise of neighbouring points is alike, because the instrument smooths or interpolates: the noise is then judged too low and little happens; try noiseEstimate "level". Spikes count as signal and stay: use the Hampel filter first. With fewer than about 50 points there is little to work with. Small ripples beside sharp peaks can come from the method.
- Also called: smoothing, noise, wavelets, donoho, johnstone, sureshrink, visushrink, symlet, daubechies, remove noise, noise reduction
- Needs: nothing
- Compare with: SavGol, WhittakerFilter, PSplineSmoother, HampelFilter
- Evidence: smoothers_patworks.json#cases[wavelet_haar_piecewise_constant]; smoothers_reference.json#cases[wavelet_beer_sym8]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| wavelet | Shape of the building block: "sym2" to "sym8", "db1" to "db8", or "haar", which leaves steps | | "sym8"; "sym4" for short spectra |
| level | How many times the spectrum is halved; 0 takes the most that is useful | | 0 |
| threshold | "sure" sets the limit for each level from the data. "visu" sets one higher limit: smoother, and lower peaks | | "sure" |
| thresholdRule | "soft" shrinks every coefficient. "hard" keeps the large ones as they are: higher peaks, more ripples | | "soft" |
| extension | How the spectrum goes on beyond its ends: "symmetric" mirrors it; "periodic" joins the two ends, which makes a step when they differ | | "symmetric" |
| noiseEstimate | "finest" takes the noise from the fastest changes and uses it everywhere; "level" takes it from each level | | "finest" |

<!-- expect: noise added: \d+\.\d{5} -->
<!-- expect: sure: \d+\.\d{5} from the spectra without it -->
<!-- expect: visu: \d+\.\d{5} from the spectra without it -->
<!-- expect: Savitzky-Golay: \d+\.\d{5} from the spectra without it -->
```js
// Add known noise and take it away again: how far from the spectra before the noise do we end?
const scale = 0.01 * (cal.X.reduce((a, b) => Math.max(a, b)) - cal.X.reduce((a, b) => Math.min(a, b)));
const noisy = await pw.augmentation.addNoise({ scale, seed: 1 }).fitTransform(cal);
const distance = ({ X }) => Math.sqrt(X.reduce((sum, v, k) => sum + (v - cal.X[k]) ** 2, 0) / X.length).toFixed(5);
print(`noise added: ${distance(noisy)}`);
const steps = { sure: pw.waveletDenoiser(), visu: pw.waveletDenoiser({ threshold: "visu" }), "Savitzky-Golay": pw.savgol({ window: 7, polyOrder: 2, derivative: 0 }) };
for (const [name, step] of Object.entries(steps)) {
  const after = await (await pw.fitSteps([step], noisy)).transform(noisy);
  print(`${name}: ${distance(after)} from the spectra without it`);
}
```

## estimateDetectorNoise

- Title: Noise of the detector
- Stage: preprocess
- Purpose: Estimates the gain and the read noise of a detector from repeated dark scans or from scans at several light levels.
- Use it when: Before removeCosmicRays, which needs both numbers. First "darks": two or more scans without light, at the exposure time and temperature of the samples, for the read noise. Then "photonTransfer": repeat scans of a stable material at several light levels, a weak one among them, for the gain.
- Not when: The spectra are absorbances, normalised, smoothed or averaged: only raw counts have this noise. Give the dark signal in "dark", so that it is subtracted first; left in, it counts as light: the gain comes out too low, or, when the read variance is fitted too, that one does, even below zero. A source that flickers, or a sample that bleaches or moves between the scans, makes the gain too high. Too low a number is the dangerous side: removeCosmicRays then refuses every scan, or replaces good channels.
- Also called: raman, photon transfer, ccd, read noise, gain, electrons, counts, dark, signal to noise, snr
- Needs: repeats
- Compare with: removeCosmicRays, PoissonScaler
- Evidence: raman_patworks.json#detectorNoise.transfer; raman_reference.json#detectorNoise.darks

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | "darks" gives the read noise from scans without light; "photonTransfer" gives the gain from scans with light | | "darks" | "darks", then "photonTransfer" |
| groups (only with method: "photonTransfer") | Which scans are repeats at one light level: a name for each scan, or the name of a column of the samples that says it | | none | a name for each level |
| dark (only with method: "photonTransfer") | The dark signal, one value per channel; it is subtracted first | counts | none | meanDark of the "darks" result |
| readVariance (only with method: "photonTransfer") | The read noise squared, if it is known. Without it both numbers are fitted | counts squared | none | readVariance of the "darks" result |
| threshold | Leaves out channels that lie further than this from the others, such as a cosmic ray | robust SDs | 5 | 5 |
| saturationLevel | Leaves out channels at or above this level; leave it out when no scan is near it | counts | none | the level at which your detector is full |

<!-- expect: read noise 6\.\d\d counts \(made with 6\) -->
<!-- expect: gain (1\.9|2\.0)\d \+- 0\.\d\d counts per electron \(made with 2\) -->
<!-- expect: dark signal left in: gain 1\.\d\d -->
```js
// Made-up scans of a detector with 2 counts per electron, a read noise of 6 counts and a dark signal of 300.
const channels = 200;
const axis = Float64Array.from({ length: channels }, (_, j) => 400 + 5 * j);
const about = { name: "made up", axis, axisName: "Raman shift", axisUnit: "cm-1", responseName: "", responseUnit: "", source: {} };
const made = (rows, X) => {
  const scans = Array.from({ length: rows }, (_, i) => i);
  const none = new Float64Array(rows).fill(NaN); // no reference values
  return new pw.Dataset({ ...about, X, y: none, ids: scans.map((i) => `scan ${i + 1}`), roles: scans.map(() => "calibration"), sourceRows: scans });
};
const read = (X, seed) => pw.augmentation.addNoise({ scale: 6, seed }).fitTransform(made(X.length / channels, X));
const levels = Array.from({ length: 12 }, (_, i) => `level ${1 + Math.floor(i / 4)}`);
const electrons = Float64Array.from({ length: 12 * channels }, (_, k) => [100, 1000, 4000][Math.floor(k / channels / 4)] * (1 + 0.3 * Math.sin((k % channels) / 20)));
const caught = await pw.augmentation.addNoise({ distribution: "poisson", scale: 1, seed: 10 }).fitTransform(made(12, electrons));
const lit = await read(caught.X.map((e) => 300 + 2 * e), 2);
const dark = await pw.estimateDetectorNoise(await read(new Float64Array(6 * channels).fill(300), 3), { method: "darks", threshold: 5 });
print(`read noise ${dark.readNoise.toFixed(2)} counts (made with 6)`);
const light = await pw.estimateDetectorNoise(lit, { method: "photonTransfer", groups: levels, dark: dark.meanDark, readVariance: dark.readVariance });
print(`gain ${light.gain.toFixed(2)} +- ${light.gainSE.toFixed(2)} counts per electron (made with 2)`);
const without = await pw.estimateDetectorNoise(lit, { method: "photonTransfer", groups: levels, readVariance: dark.readVariance });
print(`dark signal left in: gain ${without.gain.toFixed(2)}`);
```

## removeCosmicRays

- Title: Cosmic rays in repeat scans
- Stage: preprocess
- Purpose: Finds spikes that only one of several scans of the same sample has, and repairs them from the other scans.
- Use it when: You have two or more raw Raman scans of each sample. A narrow band is in every scan and stays; a cosmic ray is in one. Subtract the dark signal first, and take gain and read noise from estimateDetectorNoise. They fit your scans when noiseRatio, given for each scan, is near 1. Look at the hits with detectOnly before you change anything. Keep all scans of a sample in one fold afterwards: repaired scans share values.
- Not when: The background changes by about 20 % or more between the scans of a sample, as when fluorescence fades: a real narrow band can then be cut like a cosmic ray, with 3 to 5 scans too. Subtracting the dark signal does not help; noiseRatio does not show it. The scans are absorbances, normalised, averaged or of different samples. A noise value far too low refuses all scans; a little too low replaces good channels. A hit at one place in both scans of a pair stays.
- Also called: raman, spike, cosmic ray, replicate, ccd, despike
- Needs: repeats
- Compare with: estimateDetectorNoise, HampelFilter
- Evidence: raman_patworks.json#cosmicRays.cases[pair_with_five_spikes]; raman_reference.json#cosmicRays[pair]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| groups | Which scans are of one sample: a name for each scan, the name of a column of the samples that says it, or true for the groups of the data | | must be given | "SampleID", the column that fromTable makes with repeatedIds: "number" |
| method | "pair" for two scans, "replicates" for three or more; "auto" takes the one that fits. "ubs" is an older rule for two scans | | "auto" | "auto" |
| threshold | How far one scan must be above the others to be a hit | noise SDs | 5 | 5 |
| gain | Counts per electron | counts | 1 | from estimateDetectorNoise |
| readNoise | Read noise of the detector. Give this, readVariance or sigNu, not two of them | counts | 0 | from estimateDetectorNoise |
| readVariance | The read noise squared, in place of readNoise | counts squared | none | from estimateDetectorNoise |
| sigNu | Another name for readVariance, as "ubs" writes it | counts squared | none | leave out |
| noiseModel | The whole result of estimateDetectorNoise, in place of gain and readNoise | | none | the "photonTransfer" result |
| width | Channels that are replaced on each side of a hit | channels | 1 | 1 |
| maxEventWidth | A wider hit is left for you to judge, since it may be a band | channels | 5 | the width of your widest cosmic ray |
| maxNoiseRatio | A scan is refused when it differs from its group by more than this many times the noise | | 3 | 3 |
| maxFlagFraction | A scan is refused when more than this share of its channels are hits | | 0.05 | 0.05 |
| offset | Lets the scans of a sample differ by an offset as well as in strength | | true | true |
| saturationLevel | Channels at or above this level are not used for a repair; leave it out when no scan is near it | counts | none | the level at which your detector is full |
| detectOnly | Lists the hits and changes nothing | | false | true the first time |
| scanIds | The order of the scans within a sample; without it the order of the rows | | none | leave out |

<!-- expect: as measured: noise ratio (0\.9|1\.0)\d; 2 hits, at 700, 1400 cm-1; the band at 1000 cm-1 loses 0 counts -->
<!-- expect: gain set 20 times too low: noise ratio 4\.\d\d; 0 channels replaced; refused: scan 1, scan 2 -->
<!-- expect: background of scan 2 at 80 %: noise ratio (0\.9|1\.0)\d; the band at 1000 cm-1 loses \d{3,} counts -->
```js
// Two made-up scans of one sample: a narrow band at 1000 cm-1 in both, and a cosmic ray in each.
const channels = 150;
const axis = Float64Array.from({ length: channels }, (_, j) => 400 + 10 * j);
const scans = async (secondBackground) => {
  const X = Float64Array.from({ length: 2 * channels }, (_, k) => (k < channels ? 2000 : secondBackground) + 8000 * Math.exp(-(((axis[k % channels] - 1000) / 10) ** 2)));
  const about = { name: "made up", axis, axisName: "Raman shift", axisUnit: "cm-1", responseName: "", responseUnit: "", source: {} };
  const rows = { ids: ["scan 1", "scan 2"], roles: ["calibration", "calibration"], sourceRows: [0, 1], groups: ["sample a", "sample a"], groupName: "sample" };
  const made = new pw.Dataset({ ...about, ...rows, X, y: new Float64Array(2).fill(NaN) });
  const counted = await pw.augmentation.addNoise({ distribution: "poisson", scale: 1, seed: 1 }).fitTransform(made);
  counted.X[30] += 2500; // the cosmic rays
  counted.X[channels + 100] += 1800;
  return counted;
};
const lost = (before, { dataset }) => Math.max(...before.X.map((v, k) => (Math.abs(axis[k % channels] - 1000) <= 20 ? v - dataset.X[k] : 0))).toFixed(0);
const ratio = ({ scans }) => scans[0].noiseRatio.toFixed(2);
const [level, changed] = [await scans(2000), await scans(1600)];
const good = await pw.removeCosmicRays(level, { groups: true, gain: 1, readNoise: 0 });
print(`as measured: noise ratio ${ratio(good)}; ${good.events.length} hits, at ${good.events.map((event) => event.peakAxis).join(", ")} cm-1; the band at 1000 cm-1 loses ${lost(level, good)} counts`);
const low = await pw.removeCosmicRays(level, { groups: true, gain: 0.05, readNoise: 0 });
print(`gain set 20 times too low: noise ratio ${ratio(low)}; ${low.scans.reduce((sum, scan) => sum + scan.replaced, 0)} channels replaced; refused: ${low.scans.filter((scan) => scan.reason === "GlobalMismatch").map((scan) => scan.id).join(", ")}`);
const cut = await pw.removeCosmicRays(changed, { groups: true, gain: 1, readNoise: 0 });
print(`background of scan 2 at 80 %: noise ratio ${ratio(cut)}; the band at 1000 cm-1 loses ${lost(changed, cut)} counts`);
```
