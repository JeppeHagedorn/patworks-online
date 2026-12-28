# Adding a family of methods

Since wave 12 every new family has files of its own: its engine code is in the third WebAssembly module (`pkg/patworks_more`), its JavaScript in one part file, both loaded with the first call. In the files that all families share, each has a place marked with its name (`---- robust`): write only under your own mark, and two families made at the same time merge without a conflict there (`check_families.mjs` tries it). Rows of `docs/PORTING.md` that stand beside each other are the exception: settle those by hand. The example is the predictor envelope (family `envelope`, one regression model). Marked places: `envelope robust explain impute svm projection maps multiway imaging trees regression`; `plots` has one only where it needs it. A family that is not among them adds its mark at the end of each list.

## Files

| File | What | Example |
| --- | --- | --- |
| `crates/patworks-core/src/<name>.rs` | The numerics, without I/O. Reuse `matrix`, `svd`, `lstsq`, `regressors::linalg`, `mt19937`; sort only with `sort` (`tests/one_sort.rs`). Errors: `Error::new("patworks:family:Id", "text")` | `predictor_envelope.rs` |
| `crates/patworks-core/tests/<family>.rs`, `tests/fixtures/<family>_*.json` | PATworks' own test numbers (`tools/extract_<family>_fixtures.py`), an independent calculation (`tools/make_<family>_reference.py`) | `envelope.rs` |
| `crates/patworks-wasm/src/more/<family>.rs` | Bindings. A model's struct has `fit`, `predict(x, rows)`, `details()` (JSON, PATworks' names in camelCase); a classifier `classes` (a getter, JSON), `classify(x, rows)` (JSON: `labels` as places in `classes`, -1 for none, and lists of numbers) and `details()`. The score of each class that PATworks' `predict` gives second is the list `decision` (rows x classes): `pw.predictionGateway()` explains it, else `scores` of that size, else `probabilities`. Give the number of its columns beside it (`decisionColumns`; of `scores`, `components`), or `predict(dataset, { onError: "row" })` leaves it out | `envelope.rs` |
| `web/<family>.js` | `export function functions(needs)`, see below | `envelope.js` |
| `tools/check_<family>.mjs` | The numbers through the public API, and what every model, step or function must do (`family_checks.mjs`) | `check_envelope.mjs` |
| `docs/library/<family>.md` | One entry per function (`docs/library/README.md`); the family `regression` calls it `more-regression.md` | `envelope.md` |
| `tools/fixtures/library_searches/<family>.json` | Phrases a person might type, with the names they must find (`{ "envelope regression": ["PredictorEnvelope"] }`); not the common `library_searches.json` | `envelope.json` |

## Registrations, each under your mark

- `crates/patworks-core/src/lib.rs`, at its end: `pub mod <name>;`. `crates/patworks-wasm/src/more/mod.rs`: `mod <family>;`. Nothing after the `;`.
- `web/patworks.js`, a part and one line per model or step, with a comment for the caller (start size: the comment counts too):

      const envelopePart = familyPart("The predictor envelope", () => import("./envelope.js"));
      export const predictorEnvelope = later(envelopePart, "predictorEnvelope()", "PredictorEnvelope", { dimension: [2, whole(1)], numBasis: [24, whole(1)], maxIterations: [100, whole(1)] });

  The options are `name: [default, check, "PATworks' name" where camelCase does not give it]`; the checks are `whole(least)`, `number({ positive, nonNegative, below })`, `choice("a", "b")`, `yesNo` or `(f, name, value) => value`. A last argument `(o) => o` judges options together. A default is a value that JSON can hold (`null`, not `Infinity`): recipes are JSON. Lists and objects among the options are copied and frozen for you, typed arrays as plain lists.
- A function that is no model or step: `export async function tsne(...args) { return viaPart(mapsPart, "tsne", args, false); }`; `functions()` returns `tsne`. `false`: without the extras module. A function that waits before it has read its data takes `stable(dataset)` first.
- Two classes of one name (`RandomForest` of `regression` and of `classification`) need two names here, as op and as function, and their rows of `docs/PORTING.md` say which: compare `knn()` and `knnRegression()`.
- What a part file takes from `patworks.js` is in `familyNeeds()`; what only yours needs, name in a third argument of `familyPart`: `() => ({ applySteps })`.
- `web/contract.js`, twice: a model under MODELS (`PredictorEnvelope: laterRegressor` or `laterClassifier`), a step under STEPS. `laterStep` is a step that learns from the spectra and keeps the columns; say what differs (the fields are explained above the table):
  - `RobustPCA: { ...laterStep, output: "features", axis: "gone" }`: new columns, at no wavelength; `output: "chosen"`: some of the columns, chosen by what it learned; `"subset"`: always the same ones; `"resampled"`: read off between the measured ones, each at a place of the axis; `learns: "none"`: every spectrum by itself.
  - `TopColumns: { ...laterStep, learns: "y", response: "numeric", output: "chosen" }`: it learns from the reference values. Both fields: `learns` alone does not give it `y`, and `response` lets the routes that have no reference values (`fitSteps()`, a classifier) refuse it.
  - `response: "labels"`: it learns the classes, which it gets as `dataset.classes`, and stands before a classifier only (`foldPLSSelector()` with a `plsda()` as its supporting model, a step of the engine, is one so far). A regression, and the routes without a classifier, refuse it.
  - `rows: [{ field: "group", at: "fit+predict" }]`: it reads the groups (`at: "fit"`: only when fitted).

  - `responses`: a model or a step that learns from the reference values takes one response (`responses: 1`, which need not be written), and a dataset with several is refused for you, by the name of your function: `huberPls() takes one response, and this dataset has 3 (...)`. Where PATworks takes several, write `responses: SO_FAR`: the sentence then says so. A model that takes several here has `responses: "several"`. If PATworks fits each response by itself, the entry in the part file gets `each: [...]`, the names of what `details()` says of the spectra and so is the same for all: `fit` is called once per response (`response`: its place from 0) and `details` becomes those and `perResponse` (`svm.js`, `regression.js`). If it fits them together, `fit` gets `y` row by row and `responses`, how many a row has, else 1 (`robust.js`, `multiway.js`). `Fitted` is one class for one response and for several; the latter has `responseNames`, and `families` helps to read references and columns. What learns none of them runs on such a dataset, and must not read `dataset.y`, which throws there.

  They decide about leaks: say less than the truth and a fold is fitted on its own test rows.
- `node tools/new_protocol.mjs web/<family>.js`: the offline list.
- `tools/check_long_data.mjs`, only where a call in your file spreads a list among its arguments: what the list holds, as it must be short (`Math.max(...values)` overflows the stack in Safari from 65,536 values).
- `.github/workflows/pages.yml`: the step that runs your check. `README.md`: one section, with evidence, differences from PATworks and the check. The size of the third module there is not yours to write: `tools/build.sh` does. `docs/PORTING.md`: the row, then `node tools/check_porting.mjs --write`.

Nothing else: `pipeline`, `fit`, `predict`, `crossValidate`, `gridSearch`, `nestedValidate`, `permutationTest`, `recipe`, `openRecipe`, ensembles and `splitConformal` read these tables.

## The part file

    export function functions({ FittedRegressor, engine, engineCall, onlyOptions, regressorRows }) {
      return {
        codes: { "patworks:regression:Rank": "COMPONENTS_UNAVAILABLE" }, // the engine's id: the code of the PatworksError
        models: { PredictorEnvelope: { fit: (step, { X, y, rows, cols, axis, dataset }) => engine().EnvelopeModel.fit(...), Fitted: FittedEnvelope } },
        steps: { RobustPCA: { fit: (step, input) => ({ transform: (X, rows, dataset) => ..., names, details, warnings, free }) } },
      };
    }

- `fit` is synchronous and gets the rows of the fold, already preprocessed. `Fitted` is needed only for methods beyond predicting; the default is `FittedRegressor`, or `FittedLaterClassifier` of `families.js`.
- A model that takes seconds tells how far it is: `grows: "trees"` beside its `fit` and `Fitted` (what is counted). Its engine object then has `total` and `grow(count)`, which adds up to `count` and gives how many there are, and `fit(step, input, watched)` leaves that object as it was made when `watched` is true. `pipeline.fit(dataset, { onProgress })` grows it, calls `onProgress({ stage: "trees", done, total })` ten times a second and stops when that throws (`grown()` in `families.js`; example: `trees.js`). Any other model is fitted at once and `onProgress` is not called.
- A step gives `transform`, and where the columns change `names` (new features; with `axis` beside it where they stand at values of the axis) or `kept` (places of the columns it keeps); `transformed` when the fit has the result already; `free` for its engine object. A result of another length or with a value that is not finite is refused for you, in the fit and for new rows.
- A step may give more, as `impute.js` does: `rowWarnings`, what it says of the rows of its last `transform` (they reach the warnings of `predict` and of what refits per fold); `imputation`, how filling by iteration fared, which the cross-validations report per fold; and beside `fit` in `steps`, `notExported`, why `exportModel` cannot write it.
- A step that reads columns about the samples says which in `contract.js` (`columns: (s) => [s.temperatureField]`, and `columnsAt: "fit"` if it reads none of new rows: else `permutationShapley()`, whose mixed spectra have no column, refuses it): the page, which has only the batches and classes to give, then refuses a recipe with it by name. One with spectra of its own among its options (`xExternal`) finds in `measured` of its fit the axis of the data, and in `measured.kept` which of the data's variables reach it, null for computed ones: `column-steps.js`. A step of the engine that reads a column only with one of its options is of this kind with that option alone (`item: (s) => ...`, and `asEngines: (s) => ...`, the step without that option, for the advice in a refusal: `GroupCenter`), and fits the engine's step on the dataset that the column makes.
- What is known of the rows is in `dataset`, in `fit` and in `transform`, where it is of the rows of that call: `dataset.groups`, and `dataset.column(name)` for a column about the samples (it refuses data without it, by name). Its `X` and `axis` are those that reached the step. What is to be predicted is there in the fit alone: `y` with `response: "numeric"` (else NaN), and before a classifier `classes`. A step with `columns` that asks for the classes by their name in `transform`, with or without the unit or note of the header, is then refused in the fit already, with a text of its own; before a regression they are a column as any other.
- An error whose id is in `codes` gets that code, in the fit and for new rows; another is `FIT_FAILED`, `TRANSFORM_FAILED` or `PREDICT_FAILED`. An error thrown in JavaScript ends with its id in parentheses, as the engine's do.
- `warnings` of a fitted model are seen only by who looks at it. What makes its numbers doubtful (a solver that stopped too early) goes in `doubts` too: a list of texts that follow a place, "the solver stopped ...", without the numbers of one fit. crossValidate, the searches, permutationTest, splitConformal and ensembles then say it once, with the folds (`svm.js`).
- A model that `exportModel` can write has in its engine object `portable()`, its stages as numbers (`preprocess/portable.rs`; a sum over kernels: `export_model/kernel.rs`), calls `keepEngine(this, dataset)` last in the constructor of its `Fitted`, and has its PATworks name in `web/model-export.js`: `svm.js`.
- Not there yet: in the main page a recipe that ends with a later model, or with `pls()` or `pcr()` behind a later step (it shows the errors of every number of components, which their cross-validation does not give). It says so; scripts take them.

## Build and check

    CARGO_BUILD_JOBS=2 cargo test -p patworks-core --test <family>
    tools/build.sh                              # commit web/pkg and README.md (its line with the third module's size) with it; the start and extras modules must keep their size
    node tools/check_<family>.mjs
    node tools/check_families.mjs               # the hooks and the marks
    node tools/check_contract.mjs               # two minutes; a new model or step changes no cell of its table (your check tries it)
    node tools/check_explain.mjs                # explains every model and step with its defaults: options that it needs, or a refusal, go into its last two sections
    node tools/build_library.mjs && node tools/check_library.mjs <Name>
    node tools/check_porting.mjs; node tools/check_offline.mjs; node tools/check_split.mjs; node tools/check_held_arguments.mjs

`check_<family>.mjs` calls `model()`, `step()` or `called()` of `tools/family_checks.mjs` for each of its methods, by PATworks' name in quotes: `check_contract.mjs` fails for one that is registered and not tried. They also try a dataset with several responses. A function they do not try, such as one that takes only numbers, gets a word in a list of `tools/check_responses.mjs`, which names it when it is missing. An engine function that both other modules also reach (a private function in `lstsq.rs`, say) grows them: compare the sizes that `tools/build.sh` prints with those in `BENCHMARKS.md`. Keep `web/patworks.js` small: what can wait goes in the part file.

## After a merge

`web/pkg`, the Library's two files, the golden table and the recorded offline lists are written by tools, so git keeps one side of them (`.gitattributes`). The counts in `docs/PORTING.md` and the third module's size in `README.md` are written by tools too: two families give a conflict there, which is not yours to settle. Settle what people wrote, then `node tools/after_merge.mjs` writes all of them anew.
