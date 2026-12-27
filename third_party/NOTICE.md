# Third-party notices

The MIT licence in `LICENSE` covers the code written for this repository. It
does not relicense the material below, which keeps its original terms.

## PATworks

The Rust code in `crates/patworks-core` is a port of parts of
[PATworks](https://github.com/JeppeHagedorn/patworks) (MIT licence, same
author), written against commit `987286cd818391c054dcce38a0b74b59a87ae216` and
now held to commit `004e1f45ea3ed8004a0a8410982dfc1739e4fd75`. The reference
cases in `crates/patworks-core/tests/fixtures/patworks_reference.json` are
copied from its `tests/fixtures/` folder by
`tools/extract_patworks_fixtures.py`.

## IKPLS

`crates/patworks-core/src/pls.rs` implements the Improved Kernel PLS
recurrence, algorithm 1, and `crates/patworks-core/src/pls2.rs` algorithms 1
and 2 for several responses. Both are Rust ports of PATworks' `fitIKPLS.m`,
which was adapted from IKPLS 6.1.2.

- Upstream author: Ole-Christian Galbo Engstrøm
- Upstream project: https://github.com/sm00thix/ikpls
- Upstream version: 6.1.2
- Licence: Apache License, Version 2.0; see `IKPLS_LICENSE.txt`.

Changes from upstream: rewritten in Rust (`pls.rs` for one response), with row-major
storage, the PATworks stopping rule for unstable components, and explained
variance computed from scores and loadings. The Python package itself is used
only by the tools under `tools/`: `make_beer_reference.py` and
`make_pls2_reference.py` to produce independent reference values, and
`bench_python.py` as the benchmark reference.

## Rotations of loadings and sparse PCA

`crates/patworks-core/src/rotation.rs` (orthomax, rotated PCA and rotated
predictors) and `crates/patworks-core/src/sparse_pca.rs` are ports of
PATworks' versions, which it adapted from the MATLAB algorithms of the
Chemometrics group at the University of Copenhagen (Rasmus Bro et al.),
<https://ucphchemometrics.com/algorithms/>. The page states: "All downloadable
material listed on these pages is available for public use. Please note that
while great care has been taken, the software, code and data are provided "as
is" and that Q&T, LIFE, KU does not accept any responsibility or liability."
PATworks keeps this in its `third_party/KU_PROVENANCE_NOTICE.md` and in the
information `orthomax` returns.

## chemotools

PATworks began as a MATLAB port of
[chemotools](https://github.com/paucablop/chemotools) (MIT licence,
Copyright (c) 2026 Pau Cabaneros). The SNV reference case comes from chemotools at
commit `d6e26c5bd5e652722e74d242021f8b327de34599`. The licence text of that
commit is in `CHEMOTOOLS_LICENSE.txt`, and a second copy is published with the
page, as `web/data/CHEMOTOOLS_LICENSE.txt`; the offline copy has it too, beside
the training files.

These files of the page hold data that chemotools publishes in
`chemotools/datasets/data/` of that commit, by way of PATworks. Under the same
licence:

| Here | What it is | SHA-256 of the file of chemotools |
| --- | --- | --- |
| `web/data/train_spectra.csv` | `train_spectra.csv`: 21 synthetic infrared spectra, 428 to 1833 cm-1 | `895175f56e7634795baaaf016cba269fc9f8ee448f4f443126fef0b505f8ca34` |
| `web/data/train_hplc.csv` | `train_hplc.csv`: their glucose, by HPLC | `0e3b66aa278f39607e17a4ec386167804d692b25e46fb5e6b22fb508bc6c4e71` |
| `web/data/on-demand/coffee_spectra.csv.gz` | `coffee_spectra.csv`: 60 infrared spectra of brewed coffee | `540fac378bb4842e6200b951c71923f8af3b2f3ddbde69941c124fa035f27212` |
| `web/data/on-demand/coffee_labels.csv` | `coffee_labels.csv`: the country of each | `6574164087fc7da2c78dd9c77d1a177f1311e7a92af50d4118f641910ca11a56` |
| `web/data/on-demand/fermentation_spectra.csv.gz` | `fermentation_spectra.csv`: 1629 infrared spectra taken during one fermentation, 428 to 1833 cm-1 | `31a68d3103f49728098056c4a145f4394a9d03e89df261792e5bdffef8fdb499` |
| `web/data/on-demand/fermentation_hplc.csv` | `fermentation_hplc.csv`: glucose, xylose, acetic acid, ethanol and furfural in 34 samples of it, by HPLC | `00c9a2150c70697ac7f1a377d74fb78756100e20eb4fc24d46fd510ef844be0e` |

Credit: Pau Cabaneros, chemotools.

For the four files of the fermentation chemotools names these articles. Its
tutorial says that the data in the first differ from those it gives out:

- P. Cabaneros Lopez, I. A. Udugama, S. T. Thomsen, C. Roslander, H. Junicke,
  M. M. Iglesias and K. V. Gernaey (2021). Transforming data to information: A
  parallel hybrid model for real-time state estimation in lignocellulosic
  ethanol fermentation. *Biotechnology and Bioengineering* 118(2), 579–591.
  <https://doi.org/10.1002/bit.27586>
- P. Cabaneros Lopez et al. (2020). Towards a digital twin: a hybrid data-driven
  and mechanistic digital shadow to forecast the evolution of lignocellulosic
  fermentation. *Biofuels, Bioproducts and Biorefining* 14(5), 1046–1060.
  <https://doi.org/10.1002/bbb.2108>
- P. Cabaneros Lopez et al. (2020). Promoting the co-utilisation of glucose and
  xylose in lignocellulosic ethanol fermentations using a data-driven feed-back
  controller. *Biotechnology for Biofuels* 13, 190.
  <https://doi.org/10.1186/s13068-020-01829-2>

Changes: `tools/convert_studies.py` packs the files of spectra in
`web/data/on-demand/` with gzip. Unpacked they are those of chemotools, byte for
byte, as the others are.

## Beer data

`web/data/beer.json` holds the beer study: visible/near-infrared spectra of 60
beers (400–2250 nm in 2 nm steps) and their original extract in % Plato, with
the authors' split into 40 calibration and 20 test samples. The values are
unchanged from the public iToolbox file `nirbeer.mat`, by way of PATworks'
`beer.mat` (SHA-256
`a07c00fb7a3938e0a7e2359cbc9e8bfefb1902b5dbc8a0430ff2fe2f7a35120f`).

Credit: Lars Nørgaard and the Chemometrics Group at KVL, now the University of
Copenhagen. The reference extract measurements are credited to Carlsberg A/S.

Cite: L. Nørgaard, A. Saudland, J. Wagner, J. P. Nielsen, L. Munck and
S. B. Engelsen (2000). Interval Partial Least-Squares Regression (iPLS): A
Comparative Chemometric Study with an Example from Near-Infrared Spectroscopy.
*Applied Spectroscopy* 54(3), 413–419.
[doi:10.1366/0003702001949500](https://doi.org/10.1366/0003702001949500).

The author distribution permits public use with its citation and as-is terms.
Its original README is kept in `BEER_PUBLIC_README.html.txt`; the source page
is https://ucphchemometrics.com/186-2/algorithms/.

## Iris data

`web/data/iris.json` holds the iris study: length and width of the sepals and
petals of 150 iris flowers in cm, 50 of each of three species. The measurements
are those of `bezdekIris.data` (SHA-256
`0fed2a99db77ec533a62dc66894d3ec6df3b58b6a8f3cf4a6b47e4086b7f97dc`), the file
there in which rows 35 and 38 are corrected to those of Fisher's article, by
way of PATworks' `iris.mat` (SHA-256
`5914b182ff74bf09f88dc7f0b96ec33fb44bb558c8743644808227f2cdcc7f91`).
The same measurements, as scikit-learn has them, are in some of the reference
cases under `crates/patworks-core/tests/fixtures/`.

Credit: R. A. Fisher and Edgar Anderson.

Cite: Fisher, R. (1936). Iris [Dataset]. UCI Machine Learning Repository.
[doi:10.24432/C56C76](https://doi.org/10.24432/C56C76).

Licence: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)
(CC BY 4.0), as the source page
https://archive.ics.uci.edu/dataset/53/iris says.

Changes: written as JSON by `tools/convert_studies.py`, with the species
numbered 1 to 3 and named without the word "Iris". No measurement is changed,
and no row moved. The file itself says so too, with the credit and the licence,
because it is published without this one.
