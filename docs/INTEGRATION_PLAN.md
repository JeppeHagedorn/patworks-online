# Integrating all of PATworks: the code and the pages

**For:** the owner of PATworks Online. **Date:** 22 December 2026.
**Compared:** the port at commit 3308913 with PATworks at commit 432f9a3. Wave 9 is assumed to land as planned.

**Status:** wave 10 was approved in its larger form on 22 December 2026: packages A1 to A4 and page steps B0 to B2 (decision 3 in section 7). Later waves are proposals.

**Corrected while doing A1:** 133 public functions had no row, not 134. The 134th file, `Contents.m`, is a help text without a function. The totals that depend on it are corrected below (21 exclusions instead of 22, 379 rows instead of 380). Every function now has a row in `docs/PORTING.md`.

**How to read the claims.** *Checked* means read in the files, or run as a small probe in desktop Node. *Judgement* means my estimate. All sizes (S, M, L, XL) and all "after wave" counts are judgement. MATLAB was not available, and nothing new here has been tested on a real iPad.

**Mock-up:** [the clickable page design](https://claude.ai/artifact/K4VwPeCPuWyPuS6NbFNYFY) (private: on 22 December 2026 the link opens for the owner only). Open it beside Part B. Two things to try: in *Splits*, choose Venetian blinds and see the scores withheld; in *Validate*, lock the model, show the test result, then change the model and lock it again. The code it prints is not invented: I ran it in the current engine on made-up data, for every step and selector the mock-up can add. One combination was refused (OSC before k-NN), which is the gap package A2 closes.

**Short of time?** Read sections 1, 6 and 7. The large tables in sections 4 and 5 are for looking things up.

## 1. The plan in short

1. **Code:** finish the foundations first, then add the missing methods in families. The foundations are one common contract for steps and models, a table of information per sample, several responses, and missing values.
2. **Pages:** turn today's long page into one workspace with ten stages in the order you work. Add a searchable **Library** for every other method. Keep today's one-page view while the change is made.
3. **First page improvement:** cross-validation that keeps whole batches together. The page cannot do this today, and it is the largest scientific gap.
4. **Checkpoint:** you try the new layout on your iPad after wave 11, before most of the page work is done. Rejecting it there is cheap.
5. **End point:** the computing is complete after wave 14 and the pages after wave 15. By then every PATworks function is available, replaced by a page feature, waiting for a real need, or excluded with a written reason.

I need seven decisions from you, listed in section 7. The first three matter most; the third is answered.

## 2. What "the entire PATworks" means

A method counts as integrated when all five are true:

1. **Listed.** Every public PATworks function has a row in `docs/PORTING.md`, and a check fails if one is missing.
2. **Computed** in the engine, on your device.
3. **Combinable.** It works before or after the other methods wherever PATworks allows it.
4. **Checked,** with the evidence named. We can never write "equals MATLAB", because MATLAB has not been run.
5. **Reachable** from the page at one of three levels:
   - **Stage control:** designed controls for everyday work.
   - **Library form:** a form generated from the method's description.
   - **Script:** a tested example, for methods that need your own function or unusual input.

**What stays out**

| Out | Functions | Why |
|---|---|---|
| MATLAB installation and adapters | 11 | They inspect or wrap MATLAB itself (`doctor`, `setup`, `MatlabEstimator`, the MathWorks explain adapter). |
| Bookkeeping the port does not need | 4 | Other functions already do the job. |
| Neural networks | 6 | They can be ported, but need far more spectra than a typical calibration has. I recommend leaving them out. |
| Multiway, imaging, forests, Gaussian processes and similar | 18 | Portable. They wait for a real study that needs them. |

Two limits remain whatever we build. Methods that draw random numbers will use the same method but not always MATLAB's draws. And PATworks keeps moving (71 commits between the last two versions we followed), so "complete" always refers to a named commit.

### Where this differs from your handoff

| Handoff | This plan |
|---|---|
| Defer "comprehensive feature parity"; a concrete use case first | Your new request replaces the first part. The use-case rule still decides the *order* |
| Full notebook with cells, text and equations (M3) | **Not included.** The Script cell stays, and controls and script share one recipe. This is a real reduction; see decision 7 |
| Portable method file and a small program outside the browser (M6) | Only the Python and Java exports. No `.patmethod` file and no native program are scheduled |
| "Challenge" as its own stage (drift, noise, no-call rates) | A part of Validate |
| Continue only if the pilot works on a real iPad | Kept, as decision 2 |

## 3. Where things stand

**The code is well ahead of the page** (checked):

| | Number |
|---|---|
| Capabilities listed in `PORTING.md` | 246 |
| – ported / partly ported / waiting / not planned | 141 / 52 / 3 / 50 |
| Public functions in PATworks (409, in 410 files) that have **no row at all** | 133, plus 5 old names of functions that are listed |
| Functions exported by `web/patworks.js` | 203 |
| – of which the page uses, approximately | 53 |

- **The 133 unlisted functions** are 105 plots and app windows, 18 pieces of real computing or data, and 10 MATLAB-only helpers. The 18 include `+explain`, reports, example studies, `SpectralData` and `Curation`.
- **Most "not planned" rows could be ported.** I judge 45 of the 50 possible. Some written reasons are wrong; for example, the neural networks do not need MATLAB's Deep Learning Toolbox.
- **Three causes explain most partly ported rows:** one response only, a step refused by some kinds of model, and no information per sample. Each affects roughly 14 to 19 rows, by my reading of the notes, and some rows have more than one cause.

**Good news for the page** (checked by probes, which I re-ran):

- The page's main fit and the public API use different code, but agree exactly. The difference was 0 in all 24 PLS and PCR cases tried on beer. We can move to one route with little risk for those models. PLS-DA and excluded wavelength ranges were not compared, so that comparison is the first task of B2.
- A pipeline can be written to a file, read back and refitted with identical predictions in all 15 pipelines tried, including repeated steps in any order. What is missing is a function that *opens* a recipe.
- Whole-batch validation already works in the engine, with any number of folds and all three ways of scoring batches. Only the page lacks it.
- If the test references are blanked, the model and its predictions do not change. That makes a proper lock on test data practical.

## 4. Part A: the code

### Work packages

| Wave | Content | Size | Depends on | Finished when |
|---|---|---|---|---|
| **9** (running) | RPD and stable metrics; strict cross-validation options; searches with gaps; missing-data fixes; first Python export | as planned | – | The wave 9 plan's own checks pass |
| **10** (approved in full, 22 December 2026) | **A1** List the 133 functions, correct the reasons, add the check | S | – | A public function without a row fails the check; each plot and window names the page view that replaces it, or "not yet" |
| | **A2** One contract for every step and model: what it needs, and how it refits in each fold | L | wave 9 | A table of every step against every model: each pair runs, or is refused with the reason written down |
| | **A3** Missing values in PLS and PLS-DA; imputer and GroupCenter before every model | L | A2 | Cross-validation and grid search give the same score for the same gapped data; a gap in a held-out row never changes the fitted model |
| | **A4** PCA and band features as steps; `ColumnTransformer`, `FeatureUnion`, `screenPLSDA` | M | A2 | Each works in a cross-validated pipeline, and equals doing its parts by hand |
| **11** | **A5** Information per sample: batch, specimen, time, temperature, any column | XL | A2 | Old scripts and files give identical results; every row keeps its own information when rows are reordered, left out or split into folds |
| | **A6** Raman: cosmic rays, `BackgroundFit`, `BEADS`, detector noise, `VSN` | L | A5 for repeat scans within batches | PATworks' stored values for cosmic rays and detector noise are met; the others against NumPy |
| | **A7** Experimental design: `design`, `designSpaceMC` | M | – | Factorial and mixture plans match by hand; D-optimal plans reach the same quality score as an independent search |
| **12** | **A8** Several responses, with missing references allowed | XL | A5's file format | One-response results stay identical to the last digit; several responses together match NumPy |
| | **A9** Robust PCA and PLS, with their diagnostics | L | A2 | With no samples trimmed they equal ordinary PCA and PLS; planted outliers are found; shifting or rotating the data changes nothing |
| | **A10** Explain: permutation importance, partial dependence, accumulated effects, Shapley | M | A2 | Shapley parts add up to the prediction; exact values on a linear model |
| **13** | **A11** Method performance (ICH Q2 style evidence) | L | A5 | Intervals and conclusions match an independent calculation, on data that pass and data that fail |
| | **A12** Calibration, classification and validation reports | L | A5, A10, A11 | Every number in a report equals the result it came from; a sealed test set prints as "sealed" |
| | **A13** PATworks example studies as downloads on demand | M | A5, A8 | Terms and file hash recorded for each. Only studies whose terms allow it are hosted; the others open from your own copy |
| | **A17** Search leftovers: repeated, hold-out and time splits in every search; classifiers in grid search; `genetic` interval search | L | A2, A5 | A time split never trains on later rows; a one-candidate search equals plain cross-validation |
| **14** | **A14** Support vector models (`SVR`, `SVMDA`, one-class) | L | A2 | The solution satisfies the optimality conditions |
| | **A15** Export, the rest: Java, SVM, EMSC, PCA limits | L | wave 9, A14 | The exported program, run outside the browser, reproduces the page's predictions and refuses a wrong axis |
| | **A16** Rotations, sparse and kernel PCA, t-SNE, UMAP | M | – | Rotations keep the fit unchanged; the maps keep neighbours as well as the scikit-learn or umap-learn versions |
| **On demand** | Multiway; imaging; Gaussian processes, forests, boosting, envelopes, paired views, Bayesian CLS | L each | A8 for `NPLS` | A real study asks for it |

**Three rules**

- **One large change at a time in the central file,** `patworks.js` (21,771 lines). A5 and A8 both rewrite its middle, so they never share a wave. In wave 10, A2 is merged alone before A3, A4 and the page's B2 start.
- **If a wave runs long, the last package moves on,** not the checks. In wave 10 that is A4.
- **One new file format for both.** Its design is agreed at the start of wave 11, so saved work is converted once. Until then, new settings use the "this file needs…" list that version 4 files already have, so an older page refuses the file with a clear message.

New method families load as separate files when first used. The optional engine module is already 2.5 MB (about 0.87 MB compressed).

### How the counts move

This counts the original 246 rows. A row closes when every reason for "partly" is gone or accepted as a documented difference.

| After wave | Ported | Partly | Waiting | Not planned |
|---|---|---|---|---|
| Today | 141 | 52 | 3 | 50 |
| 9 | 144 | 51 | 1 | 50 |
| 10 | 157 | 39 | 0 | 50 |
| 11 | 171 | 32 | 0 | 43 |
| 12 | 193 | 12 | 0 | 41 |
| 13 | 204 | 2 | 0 | 40 |
| 14 | 216 | 1 | 0 | 29 |

The 29 left are the 18 on-demand rows and 11 of the 21 exclusions. The other 10 exclusions are among the 133 unlisted functions. One row stays "partly": a smoothing option in `replayReferenceRun` with no values to check against.

With the 133 added, the final account is:

| Outcome after wave 14 | Functions |
|---|---|
| Ported (216 rows plus the 18) | 234 |
| Replaced by a page view or stage (complete after wave 15) | 105 |
| Waiting for a real need | 18 |
| Excluded, with reason | 21 |
| Partly ported | 1 |
| **Total** (246 rows + 133) | **379** |

The wave for each row is worked out by `tools/porting_ledger.py`, which recounts from `PORTING.md`. Its counts for waves 9 to 11 differ a little from this table, because wave 9 closed other rows than expected; from wave 12 on they agree. Expect individual rows to move. The 5 old names are left out of the count.

### How we check without MATLAB

Strongest evidence first:

1. **Numbers written in PATworks' own tests** and fixtures.
2. **An independent calculation** in NumPy, scikit-learn or exact arithmetic, written without copying our code.
3. **Properties that must hold,** such as an SVM's optimality conditions or no change when data are shifted.
4. **Two routes to the same answer,** such as a grid search score and the same pipeline's cross-validation.

The last column of the table names the main check for each package. Every row in `PORTING.md` also names its evidence. PATworks' own tests for the robust, support vector and embedding methods mostly state properties, not numbers, so for those we rely on 2 and 3. Beer's RMSEP of 0.7921665930 must never change, and no tolerance is widened to make a check pass.

## 5. Part B: the pages

### The structure

**One study, one recipe, ten stages.** Three designs were compared: a guided workspace, a page generated from method descriptions, and a notebook of cells. I recommend the guided workspace, with the generated Library underneath it. The notebook puts preprocessing in one place and its effect in another, which is wrong for everyday work on an iPad. The Script cell stays.

| Group | Stage | The question it answers |
|---|---|---|
| **Data** | 1 Data | Did the right scans arrive, and what is left out? |
| | 2 Explore | Which samples or regions look odd? |
| **Build** | 3 Splits | What is genuinely independent? |
| | 4 Preprocess | What did each step change? |
| | 5 Select | Which wavelengths matter, and how stably? |
| | 6 Model | Which model, how complex, and where does it fail? |
| | 7 Compare | Does another recipe do better on the same folds? |
| **Judge** | 8 Validate | Is the locked model good enough? |
| **Use** | 9 Predict | Which new predictions can I trust? |
| | 10 Monitor | Is the process on track? |

- Any stage opens at any time. Explore, Select and Compare are optional.
- Each stage shows whether it is *not started*, *done*, *out of date* or *skipped*.
- The plot stays beside its controls in landscape and above them in portrait. A bottom bar always shows the model and its scores. Today the first spectrum starts below most of the first screen, and the full page is eight to nine screens long.
- When the response is a class instead of a number, the same stages show balanced accuracy and the confusion table in place of RMSE. The page has this view today; the mock-up does not draw it.
- Three drawers open from anywhere: **Library**, **Code**, and **Runs and record**.
- **Studies** holds work that is not a calibration stage: transfer, mixtures, experiments, multiway and detection.

### Where everything lives

*Italic* means the engine work is still to come.

| PATworks family | Place | Stage control | Library form or script |
|---|---|---|---|
| File readers, `SpectralData`, `Curation`, example studies | Data | files, roles, exclusions, *sample table*, *examples* | reference arithmetic, axis interpolation, axis check (`FeatureSchema`), *cosmic-ray repair*, *detector noise* |
| PCA, outliers, distances | Explore | scores, loadings, T² and Q, contributions | distances, kernel test, variogram, *robust PCA*, *rotations*, *UMAP* |
| Splits and sample selection | Splits | all split designs, batch map, leakage, scoring unit, Kennard-Stone, DUPLEX | next-assay choice, own split function |
| Preprocessing, orthogonal filters, imputer, `compose` | Preprocess | about 15 common steps, OSC, OPLS, imputer, GroupCenter | all other steps; DO, EPO, GLSW; *`BackgroundFit`, `BEADS`, `VSN`*; *branches* |
| Augmentation | Preprocess, "Training only" | – | all |
| Variable selection | Select | VIP, interval PLS, CARS, MC-UVE | SPA, CovSel, rPLS, SR, stability |
| Regression | Model | PLS, PCR, LS-SVM, k-NN, *several responses* | MLR, Huber, kernel, local, SPORT, multiblock, ensembles; *robust*, *SVR* |
| Classification | Model | PLS-DA, SIMCA, k-NN | discriminant analysis, *SVM-DA* |
| Diagnostics, `explain` | Model: Diagnose, Explain | sample map, influence, contributions, *importance* | *partial dependence*, *Shapley* |
| Searches and screening | Compare | leaderboard, component rules, van der Voet, nested check | grids, random search, *PLS-DA screening*, *time and repeated splits* |
| Metrics | every stage | RMSE, bias, SEP, R², RPD | full `regressionStatistics` |
| Validation and uncertainty | Validate | permutation, prediction intervals, *method performance*, *report* | bootstrap, detection limit, challenges, precision, paired comparison |
| Model export | Validate, "Hand over" | recipe, Python, *Java* | – |
| Monitoring | Predict, Monitor | control chart, blend end point, batch monitor | Kalman, alignment, run replay |
| Transfer | Studies | DS, PDS, SST, slope and bias | TOP, DOP, CCA, LSS, registration |
| CLS, PACLS, MCR | Studies | CLS, MCR | PACLS, net analyte signal |
| Experimental design | Studies | *design builder*, response surface | ASCA, desirability, *design space* |
| Multiway | Studies | – | multiway PCA; the rest on demand |
| Detection and imaging | Studies | – | detection performance; the rest on demand |
| Plots, app windows, inspectors | the stages themselves | – | – |

### One study, start to finish

1. **Data.** Open the files. Exclude one spectrum and give a reason. The test references are sealed on arrival.
2. **Splits.** The page sees five scans per batch and warns that venetian blinds put the same batch on both sides. You choose whole batches.
3. **Preprocess.** Add SNV, then a derivative. Raw and processed spectra sit one above the other.
4. **Model.** The curve suggests a number of latent variables, and you press *Use*. You tap the worst sample and see its spectrum.
5. **Compare.** Nine recipes run on the same folds. The page also shows *how many* were tried, because trying many finds lucky winners.
6. **Validate.** You lock the model. Only then does *Show test result* work, and the moment is logged.
7. **Predict and Monitor** use that locked model. You no longer save a file and reopen it on another page.
8. **Hand over.** Save the project, the script, the report or the Python bundle.

Cosmic-ray repair sits in Data because PATworks repairs spikes by comparing repeat scans before modelling. It cannot be a step in the recipe.

If you go back and change a step, later results stay visible but are marked *out of date*. Undo makes them current again.

### One recipe, one script

- Controls edit a **recipe**. The engine runs that recipe, and the Code drawer prints the same recipe as JavaScript, so the two cannot drift apart.
- The Code drawer shows one script for the whole session. *Run it here* still runs the printed text separately and compares every prediction with the screen.
- A recipe file can be opened as well as saved. Opening one never runs code.
- Your own JavaScript can hand a pipeline back to the Model stage, labelled "custom code". The page will not claim to turn free code back into controls.

### Blind mode everywhere

Today every card must remember to hide test results, and the Monitoring page does not take part. I would move the rule into the data:

1. **Sealed.** Test references are blanked before any stage receives the data.
2. **Locked.** One model is chosen in Validate.
3. **Seen.** The log entry is written first, then the score is shown. A later model can be locked and judged too, but it carries the mark "chosen after the test set was seen". Undo and reopening a file do not remove the mark.

If sealed spectra are opened again in Predict or Monitor, their references stay hidden there too. This is a record, not a lock: you always hold the original file, and a script can read it.

### The code behind the pages

- **One description per method,** held as data. It drives the form, the script, the Library text and the coverage check. It contains no calculations.
- **Seven shared result views** (figures, table, lines, scatter, heatmap, spectra, split map) instead of a new card for each method. Forms come nearly free; about 57 analysis functions each still need a small hand-written link to these views.
- **One study store,** with separate marks for rows, wavelengths, responses and groups. Cutting a range does not make the split out of date.
- **One client for background work** in place of six, with one lasting worker and one that Stop can end. A result that arrives after the recipe changed is kept as a run but never shown as current. Before a large job the page estimates its memory, and offers a smaller job if it is too big.
- **`app.js`** (7,503 lines) is taken apart by moving code unchanged first and improving it later.
- **Old files always open.** Versions 1–4 are tested for good against a frozen set. Existing blind-mode logs keep matching their models.
- Still plain JavaScript on a static site: no framework, no server. A security policy that limits connections to the site itself is added; there is none today. Example studies are therefore served from the same site.

## 6. How the two halves interleave

| Wave | Code | Page | What you can do afterwards |
|---|---|---|---|
| **9** | metrics, gaps, Python export | upgraded Predict and Compare cards | see flagged predictions with reasons; compare recipes with RPD |
| **10** | A1–A4 | **B0** Tidy: clipped wavelength field, WebKit tests, frozen old files, automatic offline list (S). **B1** Whole-batch validation, split map, leakage check, scoring unit, in today's page (M). **B2** Open and run recipes, one route for the main fit (M) | validate honestly on batches; reopen a recipe |
| **11** | A5–A7 | **B3** Stages and bottom bar around today's cards (M). **B4** Library as a searchable list that inserts tested code (M). **B5** Move the record code out of `app.js` (M). Spectra with gaps open | work stage by stage; find any method |
| | | ***iPad checkpoint: keep or reject the layout*** | |
| **12** | A8–A10 | **B6** Seal, Validate stage, Predict and Monitor join it (L). **B7** Study store, runs, undo (L) | trust that test data stay hidden; undo |
| **13** | A11–A13, A17 | **B8** Free step list, sample table, several responses (L). **B9** Library forms for steps and models; autosave (L) | build any pipeline without code; survive a reload |
| **14** | A14–A16 | **B10** More models and selectors in their stages; Compare with saved runs; remaining Library forms, one family at a time (XL) | reach every ported method, by control, form or script |
| **15** | on demand only | **B11** Predict and Monitor inside the workspace; project file; reports; Studies areas; lessons (L) | do the whole job in one place |

- **B1 comes early on purpose.** It needs no redesign and no engine work.
- **The stages in wave 11 hold what exists today.** Explore gets the PCA cards, Select gets interval PLS, Compare gets the wave 9 leaderboard, Studies gets the transfer card, and Predict and Monitor open today's Monitoring page. No empty stage is shown.
- **If the iPad checkpoint fails or is not done,** B6 and later page steps wait. The code packages can continue, and new methods stay reachable by script.
- **Wave numbers in the mock-up** say when the computing arrives. The page part can follow a wave or two later; reports, for example, reach the page in B11.
- **B2 follows A2** within wave 10, because both edit `patworks.js`.
- **The seal comes before missing references reach the page,** so "hidden" and "not measured" are never confused.
- **Good places to stop:** after wave 10 (honest validation), after wave 12 (a sound workspace), or after wave 15 (everything in one place).

A page step is finished when its generated code matches the screen exactly, old files still open, and its tests pass at 1024 × 768 and 768 × 1024 in Chromium and WebKit. Today the tests run in Chromium only, so WebKit starts with B0. WebKit on a server is still not Safari on your iPad.

## 7. Decisions for you

| # | Question | My recommendation | Needed by |
|---|---|---|---|
| 1 | Does a generated Library form, or a tested script, count as "integrated" for less common methods? | **Yes.** Designing a screen for every method would cost several times more, and the page would be harder to use. | wave 10 |
| 2 | Will you run the iPad checklist (handoff section 9.3) now, and again after wave 11? | **Yes.** Only you can, and your handoff makes it the condition for going further. | now |
| 3 | May wave 10 grow beyond the missing-value work you approved, by A1, A2, A4 and B0–B2? **Approved on 22 December 2026.** | **Yes.** A2 makes the approved work simpler, and B1 is the most useful page change. If not, A3 goes ahead alone and the rest moves back one wave. | wave 10 |
| 4 | When a split puts one batch on both sides, should the page refuse? | **Yes,** unless you type a reason, which is saved with the result. | wave 10, B1 |
| 5 | Which score comes first when there are batches: every row equal, every batch equal, or the mean of the batch errors? | **Every batch equal,** with the other two shown. This is a scientific choice and can change the ranking. | wave 10, B1 |
| 6 | Should test results be sealed by default for studies you open? | **Yes,** with beer left open and labelled as a demonstration. | wave 12, B6 |
| 7 | Is the Script cell enough, instead of the full notebook in your handoff? | **Yes, for now.** Decide again at the checkpoint, when you have used stages and script together. | after wave 11 |

One more comes later, before B9 in wave 13: may the browser keep your spectra between visits? I suggest asking for each study, off by default. The recipe is kept either way.

I will assume these unless you say otherwise:

- Neural networks stay out.
- "Same method, own random draws" is acceptable, as it already is for the bootstraps.
- Raman comes before fluorescence and imaging. Tell me if your instruments suggest another order.

If you ever get an hour with MATLAB, one export of reference values (random streams, robust PCA, SVM, VSN) would settle most of what we cannot verify now.

## 8. Risks

| Risk | What we do about it |
|---|---|
| **The iPad checklist has never been run.** You reported that the page works well in Safari, but limits and long sessions are unchecked, and memory with two workers is unmeasured | Your two checklist runs; one-page view kept; a cap on stored results |
| **A5 and A8 change results or break saved files** | Tests that one-response results do not change in the last digit; frozen old files; never in the same wave |
| **Easy access invites picking a lucky method** | Comparisons use calibration rows only; the number of recipes tried is shown; nested validation is offered. This reduces the risk but does not remove it |
| **Generated forms are plain** | Everyday stages stay hand-designed. If that is cut to save effort, the page becomes a list of settings |
| **The method descriptions drift from the engine** | A check compares every default with the engine's own |
| **The page tests slow everything** (`check_page.mjs` is 9,159 lines) | Element names stay the same when cards move; short tests per stage are added |
| **Wave 14's page work is the largest** | It ships one family at a time, so it can stop anywhere |
| **Robust, support vector and random methods cannot be compared with MATLAB** | They are labelled "checked by properties" in the Library, not presented as equal |
| **PATworks moves on** | Each wave starts by checking what changed upstream |

## 9. Next step

Decision 3 is answered; decisions 1 and 2 come next. When wave 9 is merged, wave 10 starts with the function list (A1), the common contract (A2) and whole-batch validation in today's page (B1).
