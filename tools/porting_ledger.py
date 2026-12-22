#!/usr/bin/env python3
"""Count how docs/PORTING.md is expected to move, wave by wave.

    python3 -I tools/porting_ledger.py

The status of every row, and the wave of every planned row, are read from
docs/PORTING.md. The table below adds what a status does not say: the wave
in which each partly ported row is expected to close (docs/INTEGRATION_PLAN.md,
a planning judgement; rows held up only by the search leftovers, package A17,
close in wave 13). It stops when a row that is not finished has no wave, or
when the table names a row that does not exist. Reads only.

Prints two accounts: the 246 rows the plan's table counts, and all rows.
"""
import collections
import pathlib
import re
import sys

DOC = pathlib.Path(__file__).resolve().parent.parent / "docs" / "PORTING.md"
WAVES = range(9, 16)
STAYS = "stays partly ported"

# Partly ported (or under way) -> the wave that closes the row. Names are the
# first name of the row, with its namespace.
CLOSES = {
    10: """preprocessing.EPO preprocessing.GLSW preprocessing.FittedImputer preprocessing.SpectralBandFeatures
        decomposition.PCA classification.PLSDA modelSelection.imputedCrossValidate modelSelection.randomSearch
        modelSelection.screeningPlan modelSelection.selectionStability featureSelection.CARSSelector
        featureSelection.IntervalPLSSelector""",
    11: """preprocessing.GroupCenter modelSelection.bootstrapPCA modelSelection.bootstrapPLS
        modelSelection.plsdaPathSearch adaptation.LoadingSpaceStandardization adaptation.MetadataFunctionTransformer
        Curation""",
    12: """preprocessing.DirectOrthogonalization preprocessing.OPLSFilter preprocessing.OSC regression.PLS
        regression.KernelPLS regression.LocallyWeightedPLS regression.LSSVM regression.MultiBlockRegressor
        regression.PredictionEnsemble regression.SplitConformalRegressor modelSelection.permutationTest
        featureSelection.SRSelector featureSelection.VIPSelector featureSelection.FoldPLSSelector
        featureSelection.MCUVESelector diagnostics.plsInnerRelations diagnostics.sampleDiagnostics io.readTable
        SpectralData""",
    13: """modelSelection.intervalPLSSearch modelSelection.multiIntervalPLSSearch modelSelection.crossValidate
        modelSelection.plsPathSearch modelSelection.gridSearch modelSelection.nestedValidate modelSelection.screenPLS
        metrics.pairedModelComparison validation.writeValidationReport diagnostics.summarizeWorkflow
        datasets.load datasets.loadStudy""",
    14: "io.exportModel",  # its first cut lands in wave 9
    STAYS: "monitoring.replayReferenceRun",
}
# Rows added with the list of public functions (wave 10); the plan's table counts the others.
ADDED_SECTIONS = {"compose", "explain", "report", "datasets", "utils", "plot", "plotting", "inspector", "app"}
ADDED = set("""Curation GettingStarted inspect setup SpectralData version validation.methodPerformanceApp
    validation.plotChallenge validation.plotMethodPerformance validation.plotSpectralPrecision""".split())
VIEWS = ("page view", "page view in part", "no page view yet")


def read_rows():
    """(name, status) of every row; the name is the first of the row, with its namespace."""
    section = ""
    for line in DOC.read_text().splitlines():
        if line.startswith("## "):
            section = re.sub(r"^patworks\.?", "", line[3:].strip())
        elif line.startswith("| `"):
            cells = [cell.strip() for cell in line.split("|")]
            first = re.split(r"[/+(]", cells[1].replace("`", ""))[0].strip()
            yield (f"{section}.{first}" if section else first), cells[2]


def group(status):
    if status in VIEWS:
        return "page views"
    if status.startswith("planned"):
        return "planned"
    return {"partly ported": "partly", "in progress": "partly", "waiting for a real need": "waiting"}.get(status, status)


def main():
    rows = dict(read_rows())
    wave = {name: when for when, names in CLOSES.items() for name in names.split()}
    for name, status in rows.items():
        planned = re.fullmatch(r"planned, wave (\d+)", status)
        if planned:
            wave[name] = int(planned[1])
    unknown = [name for name in wave if name not in rows]
    unscheduled = [name for name, status in rows.items() if group(status) in ("partly", "planned") and name not in wave]
    if unknown or unscheduled:
        sys.exit(f"names without a row: {unknown}; unfinished rows without a wave: {unscheduled}")

    def account(title, names):
        columns = ["ported", "partly", "planned", "waiting", "excluded", "page views"]
        count = collections.Counter(group(rows[name]) for name in names)
        print(f"{title} ({len(names)} rows)")
        print(f"  {'':12}" + "".join(f"{column:>12}" for column in columns))
        print(f"  {'now':12}" + "".join(f"{count[column]:12d}" for column in columns))
        for when in WAVES:
            for name in names:
                at = group(rows[name])
                if name == "io.exportModel" and at == "planned" and when == 9:
                    count["planned"] -= 1
                    count["partly"] += 1
                elif wave.get(name) == when and at in ("partly", "planned"):
                    count["partly" if name == "io.exportModel" else at] -= 1
                    count["ported"] += 1
            print(f"  {f'after {when}':12}" + "".join(f"{count[column]:12d}" for column in columns))
        assert sum(count.values()) == len(names)

    account("The rows the plan's table counts", [n for n in rows if n not in ADDED and n.split(".")[0] not in ADDED_SECTIONS])
    print()
    account("Every row", list(rows))
    print("Page views are PATworks' plots and app windows; the plan completes them with the pages, in wave 15.")


if __name__ == "__main__":
    main()
