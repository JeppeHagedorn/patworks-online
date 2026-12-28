// PATworks' example studies by name, as datasets (pw.datasets.load) and as plain
// arrays (pw.datasets.loadStudy), those of chemotools (pw.datasets.loadCoffee,
// loadFermentationTrain and loadFermentationTest), the granules of M. Bjerring,
// which PATworks has not either (pw.datasets.loadBjerringGranules), and MAT files
// (pw.datasets.readMAT; the reader is mat.js). patworks.js loads this file with
// the first of these calls, but not for load("beer"). No DOM.
//
// A study that is on the page has `here`: the address of each of its files,
// which tools/convert_studies.py makes. The CSV files of chemotools are packed,
// and with nothing changed in them, so their SHA-256 is that of `file` and
// `others`; the file of iris has one of its own. `by` is the function that gives
// the study where PATworks has one for it alone: load() and loadStudy() then
// name it. Of the other studies nothing is here but their names, sizes, SHA-256
// and terms: a file of data is added only once it is settled that it may be.
// `why` is the reason, as the refusal says it. To put one on the page: its file
// by that script, `here` in the place of `why`, and its notice in
// third_party/NOTICE.md. Large files go to data/on-demand/, which no offline
// copy has. A file of the offline copy is not packed: where a server says that
// a .gz file is packed for the way, the service worker gets it unpacked, and
// refuses the whole version, whose hashes are of the files as they are.
//
// A .mat file of the user's own opens as arrays, and those in ROWS as datasets.
// It has to be PATworks' file, bit for bit (its SHA-256): with it, what is said
// of a study here is true of what was read, and none of PATworks' checks of the
// content can fail.
//
// The files are those of PATworks (commit 004e1f4); its catalog.json has the
// sizes and hashes of the .mat files, tools/check_example_studies.mjs compares
// them. (One name has a damaged letter there and is written out here.)

/** Where PATworks is: the address of its repository, and the folders of its files there. */
export const PATWORKS = "https://github.com/JeppeHagedorn/patworks";
const MAT_FOLDER = "+patworks/+datasets/data/studies";
const CSV_FOLDER = "+patworks/+datasets/data";
const READ_AS_IT_IS = "pw.datasets.readMAT() reads it as it is.";
const NO_TERMS = "its source gives no terms for passing it on";
const CHEMOTOOLS = {
  folder: CSV_FOLDER,
  credit: "Pau Cabaneros, chemotools",
  citation: "chemotools, https://github.com/paucablop/chemotools, commit d6e26c5bd5e652722e74d242021f8b327de34599",
  sourceURL: "https://github.com/paucablop/chemotools",
  terms: "MIT licence, Copyright (c) 2026 Pau Cabaneros, https://github.com/paucablop/chemotools/blob/d6e26c5bd5e652722e74d242021f8b327de34599/LICENSE; its text is on this page too, in data/CHEMOTOOLS_LICENSE.txt",
};
/** The article that chemotools names beside the data of the fermentation; the other two are in PUBLISHED. */
const FERMENTATION = { ...CHEMOTOOLS, citation: `${CHEMOTOOLS.citation}; P. Cabaneros Lopez, I. A. Udugama, S. T. Thomsen, C. Roslander, H. Junicke, M. M. Iglesias, K. V. Gernaey (2021), Transforming data to information: A parallel hybrid model for real-time state estimation in lignocellulosic ethanol fermentation, Biotechnology and Bioengineering 118(2), 579-591, https://doi.org/10.1002/bit.27586` };

/** What is known of each study. `others`: files that belong to `file`. */
export const STUDIES = {
  barley: {
    what: "near-infrared spectra of milled barley with protein in %, 308 with a reference value and 80 without",
    why: NO_TERMS, folder: MAT_FOLDER, file: "barley.mat", bytes: 1060563, sha256: "31c2d77c4bf48066e317542be0b5c56319cd4ff51d840361a787bb52cbb10407",
    credit: "Lars Munck and Birthe Møller Jespersen, University of Copenhagen",
    citation: "Lars Munck and Birthe Møller Jespersen, University of Copenhagen. Distributed in OneButtonChemometrics benchmark collection.",
    sourceURL: "https://github.com/kris302/OneButtonChemometrics",
    terms: "none stated; credit the authors",
  },
  coffee: {
    ...CHEMOTOOLS,
    what: "60 infrared spectra of brewed coffee, 20 of each of three coffees: from Ethiopia, Brazil and Vietnam",
    by: "loadCoffee",
    here: [{ url: new URL("./data/on-demand/coffee_spectra.csv.gz", import.meta.url) }, { url: new URL("./data/on-demand/coffee_labels.csv", import.meta.url) }],
    file: "coffee_spectra.csv", bytes: 2206147, sha256: "540fac378bb4842e6200b951c71923f8af3b2f3ddbde69941c124fa035f27212",
    others: [{ file: "coffee_labels.csv", bytes: 487, sha256: "6574164087fc7da2c78dd9c77d1a177f1311e7a92af50d4118f641910ca11a56" }],
  },
  corn: {
    what: "near-infrared spectra of 80 corn samples, each on three instruments, with moisture, oil, protein and starch",
    why: NO_TERMS, folder: MAT_FOLDER, file: "corn.mat", bytes: 1367151, sha256: "6efb03015533d37b066679a9065f6660a155f92693fbf893a444a13a877c6979",
    credit: "Cargill (measurements), Mike Blackburn (for making them available), Eigenvector Research (distribution)",
    citation: "Data acquired at Cargill; distribution courtesy of Mike Blackburn; hosted by Eigenvector Research, Inc.",
    sourceURL: "https://eigenvector.com/resources/data-sets/",
    terms: "none stated for passing it on; everybody can download it there",
  },
  dorrit: {
    what: "fluorescence of 23 mixtures of four substances, at 116 emission and 18 excitation wavelengths",
    multiway: true,
    why: "its site allows public use, but the text that comes with the data reserves all rights",
    folder: MAT_FOLDER, file: "dorrit.mat", bytes: 152806, sha256: "da27dd8d7fd4fbbc75f9c00db1030916685c7c5d1cc2d05ef969c0b10fc0ca40",
    credit: "Dorrit Baunsgaard (measurements), Rasmus Bro and the University of Copenhagen Chemometrics group (distribution)",
    citation: "Jordi Riu and Rasmus Bro (2003), Jack-knife technique for outlier detection and estimation of standard errors in PARAFAC models, Chemometrics and Intelligent Laboratory Systems 65(1), 35-49.",
    sourceURL: "https://ucphchemometrics.com/dorrit-eem/",
    terms: "public use as is, says the site; Copyright 1996-2002 Rasmus Bro, all rights reserved, says the text with the data",
  },
  fermentationTest: {
    ...FERMENTATION,
    what: "1629 infrared spectra taken during one fermentation, and 34 samples analysed by HPLC at times of their own",
    by: "loadFermentationTest",
    here: [{ url: new URL("./data/on-demand/fermentation_spectra.csv.gz", import.meta.url) }, { url: new URL("./data/on-demand/fermentation_hplc.csv", import.meta.url) }],
    file: "fermentation_spectra.csv", bytes: 15237508, sha256: "31a68d3103f49728098056c4a145f4394a9d03e89df261792e5bdffef8fdb499",
    others: [{ file: "fermentation_hplc.csv", bytes: 2140, sha256: "00c9a2150c70697ac7f1a377d74fb78756100e20eb4fc24d46fd510ef844be0e" }],
  },
  fermentationTrain: {
    ...FERMENTATION,
    what: "21 synthetic infrared spectra with glucose, made to calibrate for a fermentation",
    by: "loadFermentationTrain",
    here: [{ url: new URL("./data/train_spectra.csv", import.meta.url) }, { url: new URL("./data/train_hplc.csv", import.meta.url) }],
    file: "train_spectra.csv", bytes: 203244, sha256: "895175f56e7634795baaaf016cba269fc9f8ee448f4f443126fef0b505f8ca34",
    others: [{ file: "train_hplc.csv", bytes: 249, sha256: "0e3b66aa278f39607e17a4ec386167804d692b25e46fb5e6b22fb508bc6c4e71" }],
  },
  glucose: {
    what: "728 Raman spectra from bioreactors, of 37 batches, with glucose in g/L",
    why: "it is its author's own data, given out with PATworks for use with that toolbox",
    folder: MAT_FOLDER, file: "glucose.mat", bytes: 8962518, sha256: "daf1ba540bdbf3b183972d997ae180f4238c08e010322f00e43b4f1f0fef3d24",
    credit: "JeppeHagedorn (the author of PATworks)",
    citation: "Bioreactor glucose dataset (XY_glc) contributed by the PATworks author; also distributed in OneButtonChemometrics.",
    sourceURL: "https://github.com/kris302/OneButtonChemometrics",
    terms: "the author's own data, redistributed with PATworks for use with the toolbox",
  },
  iris: {
    what: "four lengths and widths in cm, measured on 150 flowers of three species; no spectra",
    here: [{ url: new URL("./data/iris.json", import.meta.url), bytes: 5286, sha256: "42d634055da0a787eda385b1919f024227387f8160023b601b6fb1cf18218861" }],
    folder: MAT_FOLDER, file: "iris.mat", bytes: 2179, sha256: "5914b182ff74bf09f88dc7f0b96ec33fb44bb558c8743644808227f2cdcc7f91",
    credit: "R. A. Fisher and Edgar Anderson",
    citation: "Fisher, R. (1936). Iris [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C56C76",
    sourceURL: "https://archive.ics.uci.edu/dataset/53/iris",
    terms: "Creative Commons Attribution 4.0 International, https://creativecommons.org/licenses/by/4.0/; written as JSON here, no measurement changed",
  },
  straw: {
    what: "visible and near-infrared spectra of straw with the sugar an enzyme sets free, 909 with a reference value and 203 without",
    why: NO_TERMS, folder: MAT_FOLDER, file: "straw.mat", bytes: 8069262, sha256: "4f38e05ed6adfb266120e81ca666cfe0650f39a518092362296d778353f5c751",
    credit: "Jane Lindedam, University of Copenhagen",
    citation: "Jane Lindedam, University of Copenhagen. Enzymatic sugar-release Vis-NIR straw study distributed in OneButtonChemometrics.",
    sourceURL: "https://github.com/kris302/OneButtonChemometrics",
    terms: "none stated; credit the author",
  },
  tablets: {
    what: "near-infrared spectra of 655 tablets on two instruments, with the active substance in mg",
    why: NO_TERMS, folder: MAT_FOLDER, file: "tablets.mat", bytes: 11689975, sha256: "893860d8ce643fbba86dee54f574b0e7e760c94917958e4104ea450f73bb8320",
    credit: "Foss NIRSystems and the organizers of the IDRC 2002 shootout in Chambersburg (measurements), Eigenvector Research (distribution)",
    citation: "IDRC 2002 (Chambersburg) Pharmaceutical Tablet NIR Shootout Dataset; Foss NIRSystems Multitab diffuse transmission measurements distributed via Eigenvector Research and OneButtonChemometrics.",
    sourceURL: "https://eigenvector.com/resources/data-sets/",
    terms: "none stated for passing it on",
  },
};

/**
 * What loadStudy() says of a study beside its arrays: its authors, as PATworks'
 * catalogue lists them, and which rows are which, by the names that the arrays
 * have there. `what` is there where the arrays are not as load() gives them.
 * Beer, which is not among the STUDIES, has the rest here too.
 */
const COPENHAGEN = "University of Copenhagen Chemometrics";
export const ARRAYS = {
  barley: { authors: ["Lars Munck", "Birthe Møller Jespersen", COPENHAGEN], split: "X, y: 308 spectra with their protein, 10 samples twice (see sampleIds); XUnassayed: 80 others, without" },
  beer: {
    authors: ["Lars Nørgaard", `${COPENHAGEN} (formerly KVL)`, "Carlsberg A/S"],
    split: "X, y: 40 samples for calibration; XTest, yTest: 20 others for test, as the authors chose them",
    what: "visible and near-infrared spectra of 60 beers, with their original extract",
    file: "beer.mat",
    sha256: "a07c00fb7a3938e0a7e2359cbc9e8bfefb1902b5dbc8a0430ff2fe2f7a35120f",
    sourceURL: "https://ucphchemometrics.com/186-2/algorithms/",
    terms: "public use as is, with the credit and the citation",
  },
  corn: { authors: ["Cargill", "Mike Blackburn", "Eigenvector Research"], split: "none in the file. blocks: the same 80 samples, in the same order, on the instruments m5, mp5 and mp6; X is blocks.m5, and y is the moisture, the first column of responses" },
  dorrit: { authors: ["Dorrit Baunsgaard", "Rasmus Bro", COPENHAGEN], split: "none in the file. The first index of tensor is the sample; originalRows are the samples of the source that it has" },
  glucose: { authors: ["JeppeHagedorn (PATworks author)"], what: "786 stored Raman spectra from bioreactors, 728 of them different, of 37 batches, with glucose in g/L", split: "none in the file. A sample id begins with its batch, 37 in all; batchId numbers five sets of batches, and the sets 1 and 2 hold the same ones. 58 spectra are there twice: load() gives each once, and the batches as groups" },
  iris: { authors: ["R. A. Fisher", "Edgar Anderson"], split: "none in the file: 50 flowers of one species, then 50 of the next" },
  straw: { authors: ["Jane Lindedam", COPENHAGEN], split: "X, y: 909 spectra with their sugar release; XUnassayed: 203 others, without. The channel at 2498 nm had gaps and is left out (droppedNaNWavelengthsNm)" },
  tablets: {
    authors: ["Foss NIRSystems (Silver Spring, MD)", "IDRC 2002 Chambersburg Shootout Organizers", "Eigenvector Research (archive distribution)"],
    split: "X, y: 195 tablets for calibration, on instrument 1; XTest, yTest: 460 others for test, on instrument 1; XTest2: the same 460 on instrument 2; transferStandards: the rows 156 to 195 of X on both. blocks: the spectra by their first names; calibrate2, the rows 1 to 155 of X on instrument 2, is only there",
  },
};

/** The names of fields in loadStudy(), where a small first letter is not all. */
const NAMES = { X: "X", XTest: "XTest", XTest2: "XTest2", XUnassayed: "XUnassayed", SampleIDs: "sampleIds", TestSampleIDs: "testSampleIds", BatchID: "batchId", NIRRangeNm: "nirRangeNm" };
/** Fields that are a list also when they have one text (loadStudy.m, 77 to 82). */
const LISTS = ["ClassNames", "SampleIDs", "TestSampleIDs", "GrowthLocation", "FeatureNames", "FeatureUnits", "ResponseNames", "ResponseUnits", "ModeNames", "AxisUnits"];

/**
 * A value of readMAT() as loadStudy() gives it: one number as that, a row or a
 * column as a list (numbers in a Float64Array), a larger array as { data, shape },
 * a struct as an object whose fields have the names they have here.
 */
function plainOf(value) {
  if (typeof value === "string") return value;
  const { data, cells, shape } = value;
  if (data?.length === 1) return data[0];
  const items = data ?? cells?.map(plainOf);
  if (items) return shape.filter((size) => size !== 1).length > 1 ? { data: items, shape } : items;
  return Object.fromEntries(Object.entries(value).map(([field, inside]) => [NAMES[field] ?? field[0].toLowerCase() + field.slice(1), LISTS.includes(field) ? [plainOf(inside)].flat() : plainOf(inside)]));
}

/** Ids that repeat, told apart as { repeatedIds: "number" } of a table does: S1 twice is S1#1 and S1#2. */
function numbered(ids) {
  const [total, met] = [new Map(), new Map()];
  for (const id of ids) total.set(id, (total.get(id) ?? 0) + 1);
  return ids.map((id) => {
    if (total.get(id) === 1) return id;
    met.set(id, (met.get(id) ?? 0) + 1);
    return `${id}#${met.get(id)}`;
  });
}

/** Blocks of rows under each other, as the X, y, ids, roles and rows (from 0, each in its block) of a dataset. A block: { X, y, ids, role }. */
function stacked(blocks) {
  const X = new Float64Array(blocks.reduce((sum, block) => sum + block.X.data.length, 0));
  let at = 0;
  for (const block of blocks) {
    X.set(block.X.data, at);
    at += block.X.data.length;
  }
  const names = blocks.flatMap((block) => block.ids);
  return {
    X,
    y: Float64Array.from(blocks.flatMap((block) => Array.from(block.y))),
    ids: numbered(names),
    roles: blocks.flatMap((block) => block.ids.map(() => block.role)),
    sourceRows: blocks.flatMap((block) => block.ids.map((_, i) => i)),
    names,
  };
}

/** Column k of a matrix of readMAT(), at all its rows or at some (from 0). */
const columnOf = ({ data, shape: [rows, cols] }, k, at = Array.from({ length: rows }, (_, i) => i)) => at.map((i) => data[i * cols + k]);

/** The texts of a string array of MATLAB or of a cell. */
const textsOf = ({ data, cells }) => data ?? cells;

/** The axis of a study, and its name by the unit, as in load.m. */
const axisOf = ({ XAxis, XAxisUnits: unit }) => ({ axis: XAxis.data, axisName: /cm/i.test(unit) && /-1|⁻¹/.test(unit) ? "Wavenumber" : "Wavelength", axisUnit: unit });

/** Barley and straw: the rows with a reference value, and under them those without one. */
function assayedOrNot(study) {
  const without = study.XUnassayed.shape[0];
  const { names, ...rows } = stacked([
    { X: study.X, y: study.y.data, ids: textsOf(study.SampleIDs), role: "calibration" },
    { X: study.XUnassayed, y: Array(without).fill(NaN), ids: Array.from({ length: without }, (_, i) => `U${i + 1}`), role: "unassayed" },
  ]);
  return { ...rows, ...axisOf(study), responseName: study.ResponseNames, responseUnit: study.ResponseUnits, samples: [{ name: "SampleID", values: names }] };
}
const WITHOUT_REFERENCE = 'The rows without a reference value have the role "unassayed" and NaN as their response: a calibration takes data.role("calibration").';

/**
 * The studies as datasets: from the variable `study` of their file, as
 * readMAT() gives it, the fields of the Dataset, in the order of rows and with
 * the roles and columns of PATworks' load.m. `source`: what is known of the
 * study beside its file.
 */
export const ROWS = {
  barley(study) {
    const { samples, ...fields } = assayedOrNot(study);
    const where = textsOf(study.GrowthLocation);
    return {
      ...fields,
      samples: [...samples, { name: "GrowthLocation", values: fields.ids.map((_, i) => where[i] ?? null) }],
      source: {
        split: "calibration: 308 spectra with their protein; unassayed: 80 others, without",
        signalLabel: "Absorbance",
        notes: [
          WITHOUT_REFERENCE,
          '10 samples were measured twice, which gives two rows with one SampleID: validate by sample, with withGroups("SampleID").',
          'Only scripts know the role "unassayed": a CSV file and the page have calibration and test.',
        ],
      },
    };
  },
  corn(study) {
    const instruments = ["m5", "mp5", "mp6"];
    const { data, shape: [rows, q] } = study.Responses;
    const { y: _, ids: __, names, ...blocks } = stacked(instruments.map((name) => ({ X: study.Blocks[name], y: [], ids: textsOf(study.SampleIDs), role: "calibration" })));
    const instrument = instruments.flatMap((name) => Array(rows).fill(name));
    const Y = new Float64Array(instruments.length * rows * q);
    instruments.forEach((_, k) => Y.set(data, k * rows * q));
    return {
      ...blocks,
      ...axisOf(study),
      Y,
      responseNames: [...textsOf(study.ResponseNames)],
      responseUnits: Array.from(textsOf(study.ResponseUnits), (unit) => (unit === "dataset units" ? "" : unit)),
      ids: names.map((name, i) => `${name} ${instrument[i]}`),
      samples: [{ name: "SampleID", values: names }, { name: "Instrument", values: instrument }],
      source: {
        split: "none in the file: the same 80 samples, in the same order, on the instruments m5, mp5 and mp6",
        signalLabel: "Absorbance",
        notes: [
          'Each sample has three rows, one for each instrument, with the same reference values: take one instrument, with where("Instrument", "m5"), or validate by sample, with withGroups("SampleID").',
          "The file gives no unit for the four responses; each is an amount of the same samples, and they differ in size.",
        ],
      },
    };
  },
  glucose(study, Dataset) {
    const [file, set] = [textsOf(study.SampleIDs), study.BatchID.data];
    const { names, ...rows } = stacked([{ X: study.X, y: study.y.data, ids: file, role: "calibration" }]);
    // Each spectrum once: the file has 58 of them twice, bit for bit the same, and most of those with two reference values.
    const once = new Dataset({
      ...rows,
      ...axisOf(study),
      responseName: study.ResponseNames,
      responseUnit: study.ResponseUnits,
      groups: file.map((id) => id.replace(/^([A-Za-z]+\d+).*$/, "$1").toLowerCase()),
      groupName: "Batch",
      samples: [{ name: "SampleID", values: names }, { name: "Set", values: set }],
    }).average();
    const entries = (name) => once.samples.column(name).values;
    const places = new Map(once.ids.map((id) => [id, []]));
    file.forEach((id, row) => places.get(id).push(row));
    return {
      ...once,
      samples: [{ name: "SampleID", values: entries("SampleID") }, { name: "Set", values: entries("Set") }, { name: "NumReferences", values: entries("NumReplicates") }],
      source: {
        split: "none in the file: hold whole batches out, such as those of the sets 4 and 5, which share none with the others",
        signalLabel: "Raman intensity",
        // (`rows` count from 1, as MATLAB counts those of the file.)
        averagedReferences: [...places].filter(([, at]) => at.length > 1).map(([id, at]) => ({ id, rows: at.map((row) => row + 1), references: at.map((row) => study.y.data[row]), sets: at.map((row) => set[row]) })),
        notes: [
          'A bioreactor was measured day after day, so the groups are the batches: validate with { method: "groups" }. The column Set is no batch: every batch of set 2 is also in set 1, so leaving out either of them tests on batches that the model has seen.',
          "The file has 58 spectra twice, 54 of them with two different reference values. Each is here once, with the mean of its two; NumReferences is then 2, and averagedReferences has both.",
          "A spectrum that the file has in two sets is in the lower one here.",
        ],
      },
    };
  },
  iris(study) {
    const { names: _, ...rows } = stacked([{ X: study.X, y: study.y.data, ids: textsOf(study.SampleIDs), role: "calibration" }]);
    const [numbers, names] = [Array.from(study.ClassValues.data), textsOf(study.ClassNames)];
    return {
      ...rows,
      axis: study.XAxis.data.map((k) => k + 1), // (the file counts the four measures from 0, PATworks from 1)
      axisName: "Feature",
      axisUnit: "cm",
      responseName: "Class",
      responseUnit: "",
      classes: Array.from(study.y.data, (number) => names[numbers.indexOf(number)]),
      className: "Class",
      source: {
        split: "none in the file: 50 flowers of one species, then 50 of the next",
        featureNames: [...textsOf(study.FeatureNames)],
        classNames: [...names],
        notes: [
          "These are no spectra: the axis numbers four measures (featureNames) and has no order, so derivatives, smoothing and baselines make no sense here.",
          "The response numbers the species 1 to 3, in the order of classNames; it is no amount. Use a classifier, which takes the classes.",
          'The flowers stand species by species: with { method: "contiguous", folds: 3 } each species would be predicted by a model that has never seen it.',
        ],
      },
    };
  },
  straw(study) {
    return {
      ...assayedOrNot(study),
      source: {
        split: "calibration: 909 spectra with their sugar release; unassayed: 203 others, without",
        signalLabel: "Absorbance",
        notes: [
          WITHOUT_REFERENCE,
          '3 samples have two rows with one SampleID: validate by sample, with withGroups("SampleID"). One of them, in the rows 631 and 632, is one spectrum stored twice, with two different reference values; both rows are here, as in PATworks.',
          'Only scripts know the role "unassayed": a CSV file and the page have calibration and test.',
        ],
      },
    };
  },
  tablets(study) {
    const { TransferStandards: pairs } = study;
    const standards = Array.from(pairs.CalibrationRowsInX.data, (row) => row - 1);
    const [ids, testIds] = [study.SampleIDs, study.TestSampleIDs].map(textsOf);
    const pairIds = standards.map((row) => ids[row]);
    const blocks = [
      { X: study.X, y: study.y.data, ids, role: "calibration", instrument: 1 },
      { X: study.XTest, y: study.yTest.data, ids: testIds, role: "test", instrument: 1 },
      { X: study.XTest2, y: study.yTest.data, ids: testIds, role: "test", instrument: 2 },
      { X: pairs.Primary, y: pairs.y.data, ids: pairIds, role: "transfer", instrument: 1 },
      { X: pairs.Secondary, y: pairs.y.data, ids: pairIds, role: "transfer", instrument: 2 },
    ];
    const { names, ...rows } = stacked(blocks);
    /** Column k of the reference values (weight, hardness, assay), for the rows of each block. */
    const measured = (k) => {
      const [own, test, pair] = [columnOf(study.Responses, k), columnOf(study.TestResponses, k), columnOf(study.Responses, k, standards)];
      return [...own, ...test, ...test, ...pair, ...pair];
    };
    return {
      ...rows,
      ...axisOf(study),
      responseName: "API",
      responseUnit: "mg",
      samples: [
        { name: "SampleID", values: names },
        { name: "Instrument", values: blocks.flatMap((block) => block.ids.map(() => block.instrument)) },
        { name: "Weight", unit: "mg", values: measured(0) },
        { name: "Hardness", unit: "kp", values: measured(1) },
      ],
      source: {
        split: "calibration: 195 tablets on instrument 1; test: 460 other tablets on instrument 1 and again on instrument 2; transfer: 40 tablets on both",
        signalLabel: "Absorbance",
        referenceUncertainty: study.ReferenceUncertainty.data[0], // mg, as the reference values
        nominalAssay: study.NominalAssay.data[0], // mg
        notes: [
          'The transfer spectra of instrument 1 are those of rows 156 to 195 of the calibration, not measured again: use one role at a time, or validate by tablet, with withGroups("SampleID").',
          "A test tablet has two rows, one for each instrument, with the same reference value.",
          'Only scripts know the role "transfer": a CSV file and the page have calibration and test.',
        ],
      },
    };
  },
};

const PUBLISHED = "For more about the fermentation chemotools names the article in the citation and two others: https://doi.org/10.1002/bbb.2108 and https://doi.org/10.1186/s13068-020-01829-2. Its tutorial says that the data in the first differ from these.";

/** What the files of chemotools hold beside the rows, and what to beware of. */
const OF_CHEMOTOOLS = {
  coffee: {
    split: "none in the files: all 60 are for calibration",
    notes: [
      "There is one coffee from each country, and they were not brewed alike: the Ethiopian and the Brazilian as espresso, the Vietnamese in a moka pot (chemotools' tutorial). A model that tells them apart may tell the coffee or the brewing, and not the country.",
      'The spectra of a country stand together: C1 to C20 Ethiopia, C21 to C40 Brasil, C41 to C60 Vietnam. If they were measured in this order, a drift of the instrument looks like a country too. { method: "contiguous", folds: 3 } would leave out a whole country, and no cross-validation of these rows tells what another coffee from there would give.',
      "The axis is the place in the spectrum, 0 to 1840: the files give no wavenumbers. That the values are absorbances is what chemotools' tutorial says.",
    ],
  },
  fermentationTest: {
    split: "none in the files: the whole run is for test, and loadFermentationTrain() has the spectra for calibration",
    notes: [
      "The spectra and the HPLC samples are not paired: hplc.columns.time has the hours of the samples, and the files give no time for the spectra. chemotools says one was taken every 1.25 minutes, and in one place of its tutorial about every 1.5. With 1.25 the run ends at 33.9 hours, as the samples do; with 1.5 at 40.6.",
      "T1627 to T1629 are no spectra: every value in them is 1, and a model predicts something for them all the same. Leave them out: spectra.take(spectra.ids.map((_, i) => i).slice(0, 1626)).",
      "The glucose of the samples falls to 4.00004 g/L and is exactly 4 in the last 10, from 23.9 hours on, as if 4 had been added to every value. The files do not say so, and chemotools' tutorial adds another 4 before it draws them: what a model is off by may not all be its own error.",
      "Use 950 to 1500 cm^-1, as that tutorial does: spectra.window(950, 1500). Between 600 and 800 cm^-1 the values run from -4064 to 2401. Also in the range to use the run lies higher (0.62 to 1.02) than the spectra of loadFermentationTrain() (0.44 to 0.64), so a model of these needs a baseline step or a derivative.",
      "The files name no unit: wavenumbers in cm^-1, absorbance, hours and glucose in g/L are what that tutorial says. It gives none for the other four substances.",
      PUBLISHED,
    ],
  },
  fermentationTrain: {
    split: "none in the files: all 21 are for calibration, and loadFermentationTest() has a real fermentation for test",
    notes: [
      "chemotools calls these spectra synthetic and says that they were measured off-line; its tutorial calls them spiked. That reads as measurements of samples made for the calibration, perhaps with glucose added, and not as computed spectra; what was in the samples it does not say. None was taken during a run, so an error among them, cross-validated or not, is not the error in a real one.",
      "Use 950 to 1500 cm^-1, as chemotools' tutorial does: data.window(950, 1500). Between 600 and 800 cm^-1 the values run from -147.5 to 18.3, and from 1799 cm^-1 on they are 0 in every spectrum.",
      "The files name no unit: wavenumbers in cm^-1, glucose in g/L and absorbance are what chemotools' tutorial says.",
      PUBLISHED,
    ],
  },
};

/** The spectra in a CSV file of chemotools: the axis is its first line, and each other line a spectrum. (These files have no gap and no quotes.) */
function spectraOf(text) {
  const [first, ...lines] = text.trimEnd().split("\n");
  const axis = Float64Array.from(first.split(","), Number);
  const X = new Float64Array(lines.length * axis.length);
  lines.forEach((line, i) => X.set(line.split(",").map(Number), i * axis.length));
  return { X, axis, rows: lines.length };
}

/**
 * The granules: near-infrared spectra of 216 vials, three scans of each, taken
 * before and after the vials stood at a controlled humidity. Each state has two
 * files, of the spectra and of the reference values, with one variable each that
 * is called as the file. PATworks has no hash of them, so they are known by what
 * is in them, which loadBjerringGranules.m checks.
 */
const GRANULES = {
  states: { ambient: "ambient_moisture", controlled: "moisture_controlled" },
  source: {
    credit: "Mathias Bjerring (MSc thesis) and the University of Copenhagen Chemometrics group",
    citation: "Granules in glass vials analysed by NIR, https://ucphchemometrics.com/granulesnir/",
    sourceURL: "https://ucphchemometrics.com/granulesnir/",
    terms: "public use as is, says the site; the text that comes with the data names no licence",
    description: "near-infrared spectra of granules in glass vials, each the mean of three scans, with the content of the model substance (BSA) in % w/w",
    split: "calibration and test as in the file of the controlled state, for both states",
    notes: [
      'The two datasets have the same vials in the same order: ambient is before, controlled after they stood at the humidity of HumidityCode. For a model of both, each row needs an id of its own, and SampleID keeps the vial: pw.datasets.stack([ambient, controlled].map((d, k) => new pw.Dataset({ ...d, samples: d.samples.columns, ids: d.ids.map((id) => id + [" ambient", " controlled"][k]) }))). A vial then has two rows: validate with these together, by vial, with withGroups("SampleID"), or by make.',
      'Vials whose names differ only in the number at the end hold granules of one make: validate with these together. data.withSamples([{ name: "Granules", values: data.column("SampleID").values.map((id) => id.replace(/_v\\d+$/, "")) }]).withGroups("Granules") makes them the groups, in one state or in both.',
      "As supplied, every make has vials for calibration and for test, so the test says nothing about granules of a new make.",
    ],
  },
};

/** The item of a cell at these places (from 0), undefined where there is none. */
const itemOf = (cell, ...at) => (cell?.cells && at.every((k, axis) => k < (cell.shape[axis] ?? 1)) ? cell.cells[cell.shape.reduce((sum, size, axis) => sum * size + (at[axis] ?? 0), 0)] : undefined);
/** The rows of a char matrix, or the texts of a cell, without the blanks around them. */
const linesOf = (value) => (typeof value === "string" ? [value] : Array.isArray(value) ? value : (value && textsOf(value)) || []).map((text) => String(text).trim());
const alike = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} kB` : `${(bytes / 1e6).toFixed(1)} MB`);

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, PatworksError, WEB_PAGE, datasets, isPlainObject, isWebPage, sha256Hex, viewOf }) {
  /** What opens a study, for the end of a refusal of `asked`, load or loadStudy: a copy of its file, where it is not on this page. */
  function howToRead(name, asked) {
    if (name === "beer") return `Beer is on this page, and await pw.datasets.${asked}("beer") takes no file`;
    const { file, here, by } = STUDIES[name];
    if (here) return `await pw.datasets.${by ? `${by}()` : `${asked}("${name}")`} gives it without a file`;
    const rows = asked === "load" && name in ROWS;
    return `await pw.datasets.${rows ? "load" : "loadStudy"}("${name}", { file: files["${file}"] }) ${rows ? "opens it" : "gives its arrays"}`;
  }

  /** Why a study is not here, and which file it is. */
  function notHere(name, asked) {
    const { what: rows, why, multiway, ...study } = STUDIES[name];
    const what = asked === "load" ? rows : (ARRAYS[name]?.what ?? rows);
    const { file, bytes, others = [] } = study;
    const files = [`${file} (${size(bytes)})`, ...others.map((other) => other.file)].join(" with ");
    const where = `PATworks has it as ${files}, in the folder ${study.folder} of its repository (${PATWORKS}).`;
    const own = ` Attach your own copy: ${howToRead(name, asked)}.`;
    if (multiway && asked === "load") {
      return new PatworksError("MULTIWAY", `The ${name} study (${what}) is an array of three dimensions, not a table of spectra, so load() cannot give it. It is not on this page either: ${why}. ${where}${own}`, { id: "patworks:datasets:Multiway", study: name, repository: PATWORKS, ...study });
    }
    return new PatworksError("STUDY_NOT_HOSTED", `The ${name} study (${what}) is not on this page: ${why}. ${where}${own}`, { study: name, repository: PATWORKS, ...study });
  }

  /** The study that `asked` (load or loadStudy) was given the name of, in any case, as it is written here. One that has a function of its own is refused by that name, as PATworks refuses it. */
  function named(given, asked) {
    if (typeof given !== "string") throw new PatworksError("INVALID_OPTION", `${asked}() takes the name of a study as text, such as "beer"; it was given ${given == null ? given : Array.isArray(given) ? "a list" : `a value of type ${typeof given}`}.`);
    const names = ["beer", ...Object.keys(STUDIES)];
    const name = names.find((known) => known.toLowerCase() === given.toLowerCase());
    const own = STUDIES[name]?.by;
    if (own) throw new PatworksError("UNKNOWN_STUDY", `The ${name} study is on this page, with a function of its own, as in PATworks: await pw.datasets.${own}() gives it, not ${asked}().`, { id: "patworks:datasets:UnknownStudy", study: name, names });
    if (!name) {
      const [here, away] = [true, false].map((wanted) => names.filter((known) => !STUDIES[known]?.why === wanted));
      const called = here.map((known) => (STUDIES[known]?.by ? `${known} (by pw.datasets.${STUDIES[known].by}())` : known));
      throw new PatworksError("UNKNOWN_STUDY", `There is no study called "${given}". Those on this page: ${called.join(", ")}. For these ${asked}() says why they are not, and where they are: ${away.join(", ")}.`, { id: "patworks:datasets:UnknownStudy", names });
    }
    return name;
  }

  /** The variable `study` of a study: from the page, or from the file in `options`; a refusal when there is no file, or when the study takes none. */
  async function studyOf(name, options, asked) {
    // (A file that is not there is named as such by bytesOf: files["tablets.mat"] of a file with another name is undefined.)
    const { here } = STUDIES[name] ?? {};
    if ((here || name === "beer") && "file" in options) throw new PatworksError("STUDY_FILE", `The ${name} study is on this page, so ${asked}("${name}") takes no file.`, { study: name });
    if (here) {
      const [text] = await fromPage(name, options);
      const { study } = JSON.parse(text);
      return Object.fromEntries(Object.entries(study).map(([field, value]) => [field, value.data ? { ...value, data: Float64Array.from(value.data) } : value]));
    }
    if (!("file" in options) || (asked === "load" && STUDIES[name].multiway)) throw notHere(name, asked);
    return ownCopy(name, options.file, asked);
  }

  /** pw.datasets.load() for every name but "beer", which patworks.js opens itself unless it is given a file. */
  async function load(given, options = {}) {
    const name = named(given, "load");
    const { source, ...fields } = ROWS[name](await studyOf(name, options, "load"), Dataset);
    const { file, sha256, credit, citation, sourceURL, terms, what } = STUDIES[name];
    return new Dataset({ name, ...fields, source: { file, sha256, credit, citation, sourceURL, terms, description: what, ...source } });
  }

  /** pw.datasets.loadStudy(): a study as the arrays of its file. */
  async function loadStudy(given, options = {}) {
    const name = named(given, "loadStudy");
    const { authors, split, ...rest } = ARRAYS[name] ?? {};
    let fields;
    let about;
    if (name === "beer" && !("file" in options)) {
      const beer = await datasets.load(name, options);
      const [cal, test] = ["calibration", "test"].map((role) => beer.role(role));
      const spectra = ({ X, rows, cols }) => ({ data: X, shape: [rows, cols] });
      fields = { X: spectra(cal), y: cal.y, XTest: spectra(test), yTest: test.y, xAxis: beer.axis, xAxisUnits: beer.axisUnit, responseNames: ["original extract"], responseUnits: [beer.responseUnit] };
      about = { ...rest, ...beer.source };
    } else {
      fields = plainOf(await studyOf(name, options, "loadStudy"));
      about = { ...STUDIES[name], ...rest };
      if (name === "iris") fields.xAxis = fields.xAxis.map((_, k) => k + 1); // (the file counts the four measures from 0)
    }
    const { what, citation, sourceURL, terms, sha256 } = about;
    const none = { X: null, y: null, XTest: null, yTest: null, xAxis: null, classValues: null, classNames: null };
    return { name, task: about.multiway ? "multiway" : fields.classValues ? "classification" : "regression", ...none, ...fields, description: what, splitDescription: split, authors: [...authors], citation, sourceURL, terms, sha256 };
  }

  /** The texts of the files of a study on this page. Each must be the one this file was written for; one that is packed is unpacked first, unless the server did that. */
  function fromPage(name, { fetch: get = globalThis.fetch }) {
    const { here, others = [], ...study } = STUDIES[name];
    return Promise.all(here.map(async ({ url, ...own }, k) => {
      const known = own.sha256 ? own : [study, ...others][k];
      const failed = (why) => new PatworksError("LOAD_FAILED", `The ${name} study did not load: ${url.pathname.split("/").at(-1)} ${why}`, { study: name });
      const another = () => failed("is not the file that belongs to this version of the page (an update is under way; open the page again in a minute).");
      const asText = (some) => new TextDecoder().decode(some);
      let bytes;
      try {
        const response = await get(url);
        if (!response.ok) throw failed(`answered HTTP ${response.status}.`);
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        throw error instanceof PatworksError ? error : failed(`did not come; is the device offline? (${error.message})`);
      }
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        if (typeof DecompressionStream !== "function") throw failed("is packed, and this browser cannot unpack it; Safari 16.4 or later can.");
        const whole = new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        bytes = new Uint8Array(await whole.catch(() => Promise.reject(another())));
      }
      if (isWebPage(asText(bytes.subarray(0, 200)))) throw failed(`is ${WEB_PAGE}`);
      const hash = await sha256Hex(bytes); // (null where the browser has no way to tell: a page that was not opened over https)
      // (Then the size tells another file from this one.)
      if (hash === null ? bytes.length !== known.bytes : hash !== known.sha256) throw another();
      return asText(bytes);
    }));
  }

  /** A study of chemotools as a dataset: every spectrum in the order of the file, all with one `role`, and the `fields` that differ from one study to the next. */
  function ofChemotools(name, text, fields, role = "calibration") {
    const { file, sha256, others, credit, citation, sourceURL, terms, what } = STUDIES[name];
    const { X, axis, rows } = spectraOf(text);
    const each = (of) => Array.from({ length: rows }, (_, i) => of(i));
    const { split, notes } = OF_CHEMOTOOLS[name];
    return new Dataset({
      name,
      X,
      y: new Float64Array(rows).fill(NaN),
      axis,
      ids: each((i) => `${role === "test" ? "T" : "C"}${i + 1}`),
      roles: each(() => role),
      sourceRows: each((i) => i),
      ...fields,
      source: { file, sha256, referenceFile: others[0].file, credit, citation, sourceURL, terms, description: what, split, signalLabel: "Absorbance", notes: [...notes] },
    });
  }

  /** pw.datasets.loadCoffee(): the spectra with their countries, in the words of the file; no response. */
  async function loadCoffee(options = {}) {
    const [spectra, labels] = await fromPage("coffee", options);
    const classes = labels.trimEnd().split("\n").slice(1);
    return ofChemotools("coffee", spectra, { responseName: "", responseUnit: "", classes, className: "Origin", axisName: "Variable", axisUnit: "" });
  }

  /** pw.datasets.loadFermentationTrain(): the spectra with their glucose. */
  async function loadFermentationTrain(options = {}) {
    const [spectra, hplc] = await fromPage("fermentationTrain", options);
    const [responseName, ...values] = hplc.trimEnd().split("\n");
    return ofChemotools("fermentationTrain", spectra, { y: Float64Array.from(values, Number), responseName, responseUnit: "g/L", axisName: "Wavenumber", axisUnit: "cm^-1" });
  }

  /**
   * pw.datasets.loadFermentationTest(): { spectra, hplc, aligned: false }. The
   * spectra are a dataset without a response, and `hplc` the table of the
   * samples: { rows, names, units, columns }, each column by its name in the
   * file, "" for a unit that nobody states. They are not put together here:
   * the files do not say when a spectrum was taken.
   */
  async function loadFermentationTest(options = {}) {
    const [text, table] = await fromPage("fermentationTest", options);
    const [names, ...lines] = table.trimEnd().split("\n").map((line) => line.split(","));
    const units = { time: "h", glucose: "g/L" };
    const spectra = ofChemotools("fermentationTest", text, { responseName: "", responseUnit: "", axisName: "Wavenumber", axisUnit: "cm^-1" }, "test");
    return {
      spectra,
      hplc: { rows: lines.length, names, units: names.map((name) => units[name] ?? ""), columns: Object.fromEntries(names.map((name, k) => [name, Float64Array.from(lines, (line) => Number(line[k]))])) },
      aligned: false,
    };
  }

  /** The study in a file of the user's own, which must be PATworks'. */
  async function ownCopy(name, given, asked) {
    const { file, bytes, sha256, folder } = STUDIES[name];
    const { name: called, held } = bytesOf(given, `${asked}("${name}")`);
    const hash = await sha256Hex(held);
    const refuse = (message) => {
      throw new PatworksError("STUDY_FILE", message, { study: name, repository: PATWORKS, file, bytes, sha256, folder, given: { file: called, bytes: held.length, sha256: hash } });
    };
    const it = called ?? "The file";
    if (hash === null) refuse(`Whether ${called ?? "the file"} is PATworks' ${file} cannot be checked here, because this page was not opened over https. ${READ_AS_IT_IS}`);
    if (hash !== sha256) {
      const all = { beer: ARRAYS.beer, ...STUDIES };
      const other = Object.keys(all).find((one) => [all[one], ...(all[one].others ?? [])].some((its) => its.sha256 === hash));
      if (other) refuse(`${it} belongs to the ${other} study; the ${name} study is in ${file}. ${howToRead(other, asked)}.`);
      if (/^\s*<(!doctype|html)/i.test(new TextDecoder().decode(held.subarray(0, 200)))) refuse(`${it} is a web page and not ${file} itself. On the page of the file at GitHub, take "Download raw file".`);
      refuse(`${it} is not PATworks' ${file}: it has ${held.length} bytes and the SHA-256 ${hash.slice(0, 12)}..., that file has ${bytes} and ${sha256.slice(0, 12)}... What is known of the study here holds for that file alone, which is in the folder ${folder} of PATworks' repository (${PATWORKS}). ${READ_AS_IT_IS}`);
    }
    return (await variablesOf(it, held)).study;
  }

  /** pw.datasets.loadBjerringGranules(): the vials in both states, from the four files of the study by name. */
  async function loadBjerringGranules(files) {
    const states = Object.entries(GRANULES.states).map(([state, called]) => ({ state, spectra: `Granules_NIR_data_${called}`, references: `Granules_API_reference_${called}` }));
    const names = states.flatMap(({ spectra, references }) => [spectra, references]).map((name) => `${name}.mat`);
    if (!isPlainObject(files)) throw new PatworksError("INVALID_OPTION", `loadBjerringGranules() takes the four files of the study by their names, as the script cell has them in files: { "${names[0]}": its bytes, ... }.`);
    const missing = names.filter((name) => files[name] === undefined || files[name] === null);
    if (missing.length) {
      const others = Object.keys(files).filter((name) => !names.includes(name));
      throw new PatworksError("MISSING_FILE", `loadBjerringGranules() needs four files under their own names; missing: ${missing.join(", ")}.${others.length ? ` (${others.join(", ")} is none of these names.)` : ""} They are in Granules.zip, at ${GRANULES.source.sourceURL}.`, { id: "patworks:datasets:File", missing });
    }
    const held = Object.fromEntries(names.map((name) => [name, bytesOf({ ...(isPlainObject(files[name]) ? files[name] : { bytes: files[name] }), name }, "loadBjerringGranules()").held]));
    const [ambient, controlled] = [await vialsOf(states[0], held), await vialsOf(states[1], held)];

    const unlike = (message) => {
      throw new PatworksError("PAIRING_MISMATCH", `The two states of the granules do not belong together: ${message}.`, { id: "patworks:datasets:Pairing" });
    };
    const { ids, y, axis } = controlled;
    if (!alike(ambient.ids, ids)) unlike(`${[...ids.filter((id) => !ambient.ids.includes(id)), ...ambient.ids.filter((id) => !ids.includes(id))].slice(0, 5).join(", ")} is only in one of them`);
    const other = ids.findIndex((_, i) => ambient.y[i] !== y[i]);
    if (other >= 0) unlike(`${ids[other]} has the reference value ${ambient.y[other]} in one and ${y[other]} in the other`);
    if (!alike(ambient.axis, axis)) unlike("their wavenumbers differ");
    const none = controlled.roles.findIndex((role) => role !== "Cal" && role !== "Test");
    if (none >= 0) unlike(`the controlled one gives ${ids[none]} the role "${controlled.roles[none]}" and not Cal or Test`);

    const hashes = Object.fromEntries(await Promise.all(states.map(async ({ state, spectra }) => [state, await sha256Hex(held[`${spectra}.mat`])])));
    const dataset = ({ state, spectra, references }, { X, first }) => new Dataset({
      name: `granules, ${state}`,
      X,
      y: Float64Array.from(y),
      ids: [...ids],
      roles: controlled.roles.map((role) => (role === "Cal" ? "calibration" : "test")),
      sourceRows: first,
      axis: Float64Array.from(axis),
      axisName: "Wavenumber",
      axisUnit: "cm^-1",
      responseName: "API",
      responseUnit: "% w/w",
      samples: [{ name: "SampleID", values: [...ids] }, { name: "HumidityCode", values: controlled.humidity }],
      source: { file: `${spectra}.mat`, sha256: hashes[state], referenceFile: `${references}.mat`, ...GRANULES.source, notes: [...GRANULES.source.notes] },
    });
    return { ambient: dataset(states[0], ambient), controlled: dataset(states[1], controlled), scansPerVial: 3 };
  }

  /** The vials of one state of the granules, by name: readView() of loadBjerringGranules.m. Everything is in the order of `ids`. */
  async function vialsOf({ spectra, references }, held) {
    const wrong = (id, message) => {
      throw new PatworksError("STUDY_FORMAT", `${message}.`, { id });
    };
    /** The variable that a file is named after. */
    const variable = async (name) => {
      const all = await variablesOf(`${name}.mat`, held[`${name}.mat`], { file: `${name}.mat` });
      return name in all ? all[name] : wrong("patworks:datasets:Variable", `${name}.mat has no variable ${name}; it has ${Object.keys(all).join(", ")}`);
    };
    const object = await variable(spectra);
    const reference = (await variable(references))?.data;
    // (An object of PLS_Toolbox's class dataset, or the same as a struct. Labels, include and axis scale are cells: the first index is 1 for the rows and 2 for the columns, the third is the set of labels.)
    const { data, include, label, axisscale } = object?.fields ?? object ?? {};
    const layout = (message) => wrong("patworks:datasets:DatasetLayout", `${spectra}.mat is not laid out as the study's: ${message}`);
    const lacking = Object.entries({ data, include, label, axisscale }).filter(([, field]) => !(field?.data ?? field?.cells)).map(([field]) => field);
    if (lacking.length) layout(`its variable has no ${lacking.join(", ")}`);
    if (!(data.data instanceof Float64Array) || data.shape.length !== 2) layout("data is no matrix of numbers");
    const [scans, channels] = data.shape;
    /** The rows or columns that are included, from 0. */
    const [rows, cols] = [[0, scans], [1, channels]].map(([axis, count]) => {
      const chosen = Array.from(itemOf(include, axis, 0)?.data ?? [], (place) => place - 1);
      return chosen.length && chosen.every((place) => Number.isInteger(place) && place >= 0 && place < count) ? chosen : layout(`include does not say which ${axis ? "columns" : "rows"} of data count`);
    });
    const [labels, roles] = [0, 1].map((set) => linesOf(itemOf(label, 0, 0, set)));
    const scale = itemOf(axisscale, 1, 0)?.data ?? [];
    if (labels.length !== scans) layout(`it has ${labels.length} labels for ${scans} rows`);
    if (scale.length !== channels) layout(`it has ${scale.length} wavenumbers for ${channels} columns`);
    const [called = ""] = linesOf(itemOf(label, 0, 1, 1));
    if (called.toLowerCase() !== "role") wrong("patworks:datasets:Role", `The second set of labels in ${spectra}.mat is called "${called}", and not "Role"`);
    if (roles.length !== scans) layout(`it has ${roles.length} roles for ${scans} rows`);
    if (!(reference instanceof Float64Array) || reference.length !== scans) layout(`${references}.mat has ${reference?.length ?? "no"} numbers for its ${scans} rows`);

    const vials = new Map();
    for (const row of rows) {
      const [, humidity, vial, scan] = /^(RH[^_]+)_(.+_v[0-9]+)\.([0-9]+)$/.exec(labels[row]) ?? wrong("patworks:datasets:Identity", `The label "${labels[row]}" in ${spectra}.mat is not that of a scan, such as RH11p0_API02p00_RW1p0_v12.0: a humidity, a vial and the number of the scan`);
      if (!vials.has(vial)) vials.set(vial, []);
      vials.get(vial).push({ row, scan: Number(scan), y: reference[row], role: roles[row], humidity });
      const gap = cols.find((col) => !Number.isFinite(data.data[row * channels + col]));
      if (gap !== undefined) wrong("MATLAB:validators:mustBeFinite", `The scan "${labels[row]}" in ${spectra}.mat has no number at ${scale[gap]}`);
    }
    const ids = [...vials.keys()].sort((a, b) => (a < b ? -1 : 1));
    const mean = new Float64Array(ids.length * cols.length);
    const each = ids.map((id, k) => {
      const three = vials.get(id);
      const [first] = three;
      const odd = ["y", "role", "humidity"].find((key) => three.some((scan) => scan[key] !== first[key]));
      const numbers = three.map(({ scan }) => scan).sort((a, b) => a - b);
      const refuse = (message) => wrong("patworks:datasets:Replicates", `The vial ${id} in ${spectra}.mat ${message}`);
      if (!alike(numbers, [0, 1, 2])) refuse(`has the scans ${numbers.join(", ")}, and needs 0, 1 and 2`);
      if (!Number.isFinite(first.y)) refuse("has no reference value");
      if (odd) refuse(`has not the same ${{ y: "reference value", role: "role", humidity: "humidity" }[odd]} in its three scans`);
      cols.forEach((col, j) => (mean[k * cols.length + j] = three.reduce((sum, { row }) => sum + data.data[row * channels + col], 0) / 3));
      return first;
    });
    return { ids, X: mean, axis: cols.map((col) => scale[col]), first: each.map(({ row }) => row), y: each.map((scan) => scan.y), roles: each.map(({ role }) => role), humidity: each.map((scan) => scan.humidity) };
  }

  /** The bytes of a file that `asked` was given, as they are now, and its name (null when it has none). */
  function bytesOf(file, asked) {
    const { name = null, bytes } = isPlainObject(file) ? file : { bytes: file };
    if (name !== null && (typeof name !== "string" || name.trim() === "")) throw new PatworksError("INVALID_OPTION", "A file's name must be a non-empty string.");
    if (typeof bytes === "string") throw new PatworksError("NO_BYTES", `${asked} needs the bytes of a .mat file (a Uint8Array; under Node, readFileSync without an encoding); it was given text. The script cell gives a file as bytes when its name ends in .mat.`);
    const view = bytes === undefined || bytes === null ? null : viewOf(bytes);
    if (!view) throw new PatworksError("NO_BYTES", `${asked} needs the bytes of a .mat file (ArrayBuffer or Uint8Array) or { name, bytes }; it was given ${bytes === undefined ? "undefined (is the file attached, under that exact name?)" : bytes === null ? "null" : Array.isArray(bytes) ? "a list" : `a value of type ${typeof bytes}`}.`);
    return { name, held: new Uint8Array(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)) }; // (a copy: reading waits between two variables)
  }

  /** pw.datasets.readMAT(): what a MAT file holds, as mat.js gives it. */
  async function readMAT(file) {
    const { name, held } = bytesOf(file, "readMAT");
    return variablesOf(name ?? "The file", held, name === null ? undefined : { file: name });
  }

  /** The variables of the MAT file `it`, from bytes that nobody else holds. */
  async function variablesOf(it, held, details) {
    const { MatError, readMat } = await import("./mat.js").catch((error) => {
      throw new PatworksError("LOAD_FAILED", `The reader of MAT files did not load; is the device offline? (${error.message})`);
    });
    try {
      return await readMat(held);
    } catch (error) {
      if (error instanceof RangeError) throw new PatworksError("TOO_LARGE", `${it} needs more memory than there is; save fewer variables in it, or fewer rows.`);
      if (!(error instanceof MatError)) throw error;
      throw new PatworksError(error.code, `${it} ${error.message}.`, details);
    }
  }

  return { load, loadBjerringGranules, loadCoffee, loadFermentationTest, loadFermentationTrain, loadStudy, readMAT };
}
