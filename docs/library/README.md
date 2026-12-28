# How an entry of the Library is written

Each method of the engine has one entry in this folder. A person writes what a method is for, when to use it, when not, what its options do, and an example. Everything the engine knows is filled in by the build. The files are read by `tools/build_library.mjs`, which refuses what it does not understand, so the form below is exact.

    node tools/build_library.mjs                build web/library-list.json and web/library-data.json
    node tools/check_library.mjs SNIPBaseline   run one example on every study it fits, with what it prints, and with whole batches; several names run one after the other
    node tools/check_library.mjs                everything, as before a release
    node tools/check_library.mjs --time         how long the examples take on 786 spectra of 2729 points; those that cross-validate also with 100 batches left out one at a time

The two built files are committed; the drawer of the page (`web/library.js`) loads them. After any change here, and after any change of an option, a default or a row of `docs/PORTING.md`, build them again.

## The files

One file per family; the order of the entries is the order of the list. `options.md` holds the text of options that mean the same everywhere (`seed`, `onProgress`); an entry's own row wins. The default an entry shows is the engine's own; the `Default` column of `options.md` counts only where the engine prints none. The commit that ports a method, or adds an option, brings the entry or the line with it, written in full. An entry without its advice is refused, and so is one without an example where the page has no control for the method.

## An entry

    ## SNIPBaseline

    - Title: SNIP baseline
    - Stage: preprocess
    - Purpose: Finds the smooth background under sharp peaks by repeated clipping, and subtracts it.
    - Use it when: ...
    - Not when: ...
    - Also called: raman, fluorescence, background, peak clipping, xrf, drift
    - Needs: nothing
    - Compare with: AsLS, ArPLS, TopHatBaseline
    - Evidence: smoothers_patworks.json#cases[snip_keeps_peaks_flat_baseline]

The heading is the name in PATworks (`docs/PORTING.md`). Title, Stage, Purpose, Use it when, Not when, Also called and Needs are always there; the other fields where they apply.

| Field | What to write |
| --- | --- |
| Title | What a person would call it |
| Stage | data, explore, splits, preprocess, select, model, compare, validate, predict or studies |
| Purpose | One sentence: what it does |
| Use it when, Not when | The advice, at most 90 words each, the most important warning first. Run the example and read what it prints on beer before you call it done; no check can tell whether advice is right |
| Also called | Words a person might search for, and abbreviations, with commas between them: also the plain ones ("remove outliers", "train test split"). What is typed must have all its words in an entry to stand first; try some in the drawer and add those that miss to `tools/fixtures/library_searches/<family>.json` (the methods of before wave 12: `library_searches.json` beside it) |
| Needs | What the study must have: response, classes, something to predict (a response or classes; only for an entry without an example, as an example asks for what it uses itself), batches, new spectra, no negative values. What the example makes itself: files, own function, plan, blocks, pure spectra, second instrument, temperatures, repeats, external spectra. Or: nothing, order of time |
| On the page | The id of its control in `web/index.html`, or `monitor.html#id`. Without one, the entry needs an example |
| Script name | Only where it does not follow from the heading. `none` for what only the page does |
| Model | Only where the example uses `template` and the name says nothing: `pls, pcr`, or a route of `web/contract.js` |
| Compare with | Headings of other entries |
| Evidence | Stored results in `crates/patworks-core/tests/fixtures/`, as `file.json#key.key[name]`, or `check_doe.mjs[a text in that script] what it shows`. Several with `; ` between them |
| Time | Only above 5 s in `--time`: `28 s` |

Status, what is missing (without the names of work packages in `docs/PORTING.md`), option names, defaults, choices, lowest values and the level of the evidence are never written. The build refuses them.

## The options

    | Option | What it does | Unit | Start with |
    | --- | --- | --- | --- |
    | maxHalfWidth | Half the width of the widest peak; larger keeps more of the peaks | axis units, or points | half the widest peak |
    | closureTotal (only with closure: true) | That constant | | 1 |

- Every option of the method, or, for a method with a control on the page, no table at all.
- "Start with" is a sensible first value, which is not always the default.
- "only with" is for an option that has no effect unless another one has that value; the value may be `null`. The check tries it, and finds an option without it that does nothing. A result that only repeats the option does not count.
- Where a method needs a least number of batches, or batches of equal size, say so in the row of `groups` or `groupField`.
- Some functions do not tell their defaults. The build then asks for a column `Default` before "Start with": `0.05`, `"auto"`, `true`, `10 / 3.3`, `none`, or `must be given`. The check compares it with PATworks' source and with what the function does.

## The example

    <!-- expect: detection limit \d+\.\d{3} to \d+\.\d{3} -->
    ```js
    // One line that says what this does.
    ...
    print(`...`);
    ```

It runs in the Script cell on the study, the model and the cross-validation on screen, and may use only:

| Name | What it is |
| --- | --- |
| `pw` | the engine |
| `cal` | the calibration samples |
| `fresh` | the test spectra as new ones, without reference values or classes; only with "Needs: new spectra" |
| `template` | the preprocessing and model on screen, not fitted. Say "the model", not "the model on screen": where that one does not fit, it is another, and the first lines of the script say which |
| `folds` | the cross-validation on screen. Every cross-validation of the whole of `cal` is given it, so that batches are never split by accident; one of a part of `cal` has folds of its own, in batches where `whole` is true: see `PACLS` |
| `whole` | true when batches are kept whole. A function with an option `groups` or `groupField`, because it draws or shuffles samples, is then told to keep them together |
| `print`, `table`, `plot`, `save` | the output of the Script cell. `plot(figure)` draws what a function of `pw.plots` gives: a new figure function comes with its entry in `plots.md` |

On the page, `web/example-setup.js` writes the lines before the example, in a function, so that the example can use any other name. `cal` is without the excluded samples, and complete when the study has gaps. Where the model on screen does not fit the routes or models of "Model", the template is SNV and PLS, and the first lines of the script and the entry in the drawer say why; also with PLS-DA on screen, because an example prints errors of numbers. When the study lacks what "Needs" names (a response, classes, batches, new spectra, no negative values), the example runs on built-in data, with the reason. `tools/check_library_page.mjs` runs every example on thirteen kinds of study on screen.

The check watches these calls, on studies of 2 to 8 batches of equal and of unequal size. A permutation test follows the page instead of `whole`: it shuffles whole batches from 7 on, all of one size, whatever the folds are. If a method cannot take so few whole batches, or batches of unequal size, let the example take single samples and print why, with the words "one by one": see `mccvOutlierMap` and `permutationTest`. A training set can hold as few as 2 samples: do not ask for more components than that, nor print the error of a third one that is not there. The whole calibration can be 6 samples: divide it so that each part has what the method needs, or print why not. An example never stops with an error for these reasons.

Where the folds on screen divide batches, an example whose interval, p-value or error is then too good says so: see `WARNS` in `tools/check_library.mjs`. One that divides samples of two kinds divides each kind by itself, or prints that it has too few: see `detectionPerformance`; `ODD` in the check holds such studies.

An example that fits on one part of `cal` and judges on another puts whole batches in one part when `whole` is true: see `OSC`. It also handles a first batch of a single scan, and a single batch: see `TransferOrthogonalProjection`. Where it counts samples or says what chance explains, scans of one batch count as one: see `correctBias`. Where too few batches are divided one by one, it says from how many batches the samples come. The part that judges chooses nothing, not even a number of components: see `PACLS`. The folds on screen do not serve for that choice: a part can lie in a single one of them, as every second sample does with 2 venetian folds. The part that makes the model can be scans of one sample: its reference values are then all the same, and there is no slope. References that are dealt out at random, to show what chance gives, go batch by batch where batches are kept whole, and fewer than 5 batches are too few for it: see `MLR`. Copies made from the spectra, as in `Augmenter`, may train a model; the error that is printed is that of the spectra as measured.

A method that is set beside plain PLS meets PLS at its best: with up to 10 components, and the example prints out of how many. A search that is judged as a whole joins the folds on screen to at most 5 and divides what is left into at most 5 folds of whole batches; one batch at a time takes minutes with a hundred batches: see `screenPLS`. Its number then belongs to other folds than those on screen, so the example says that they are joined, and prints plain PLS and the winner on the same folds beside it; `nestedValidate`, which shows only the search, makes both of its numbers on the joined folds. Another example that takes long with many batches left out one at a time says so in a comment at its top; `--time` tries it with 100 batches of 3 spectra. A class may have a single sample, or lie in a single batch: every example that judges classes says which class is missing from a training set, see `screenPLSDA`, and `detectionPerformance` where the question is one class or the rest; the check has a study for it, and asks each of them. With two classes the training set then holds only one, which most models refuse, see `DiscriminantAnalysis`. A search that is judged as a whole divides the rest again after a fold is left out: where too few samples or batches of a class are left in different folds, joined ones counted as one, it says that three are needed, see `screenPLSDA`.

A sentence of the advice that a run can show, such as "nothing warns you", can be held by the check: see `SAYS` in `tools/check_library.mjs`, where an entry may have several.

It never reads the whole study (`data`), whose test rows hold the test results, nor a file or the network. One exception: the entries of the functions that open an example study of the page, today `loadCoffee`, `loadFermentationTrain` and `loadFermentationTest`. Their examples may call these functions, and no others that load. Where the study is fetched only when it is asked for (`web/data/on-demand/`), the entry says that this needs a network. Such an example leaves the study on screen alone. The folds on screen do not fit its own study: to judge a model there, it fits on some samples and predicts the others. `HOSTED` in `tools/library_engine.mjs` takes the names from `web/example-studies.js`.

Seeds are fixed. `expect` is a regular expression that the printed text must match on every study; write several lines if you need them.

Keep it to what the method is about, about ten lines, and choose values from the data (`Math.round(cal.cols / 30)`), so that it runs on a filter instrument with 3 channels and on raw counts as well as on beer. An example that cross-validates takes the window of a derivative from `cal.cols` too: a window that is too short decides the comparison. A line of code has at most 280 characters. In the files of the models, the selection and the searches an example of more than 25 lines has a comment that begins with "Change" above the lines a person adapts.
