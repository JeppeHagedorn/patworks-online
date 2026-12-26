# Reports

## writeMethodPerformanceReport

- Title: Report of a method's performance
- Stage: validate
- Purpose: Writes accuracy, precision and range of a method, with your limits and the verdict, as one page to send, its tables inside it.
- Use it when: You have done assessMethodPerformance, and others must see and check the evidence. The page is one file that loads nothing: a browser shows it without a network, and prints it on A4. It has the tables of the result as links, each a CSV file with all digits, the rows of your study among them, so that a reader can do the sums again; settings.json has the limits and the seed.
- Not when: You want to hide a level or a limit that failed: all of them are in it, and in settings.json. It does not say how the samples were chosen or when the limits were set: write that beside it. There are no pictures in it yet. Whether its links save a table on an iPad was not tried, and a table above 2 MB is not in the page: save those of report.files too. It holds every row of your study, with your own columns: look before you send it.
- Also called: report, validation report, ich q2, html, csv, print, pdf, document, export, record
- Needs: repeats
- Compare with: assessMethodPerformance, writeSpectralPrecisionReport, writePairedModelReport, exportModel
- Evidence: performance_patworks.json#assessments

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "Analytical method performance" | the method, the sample and the month |

<!-- expect: outside criterion: [\w ,]+ -->
<!-- expect: method-performance\.html, \d+ kB, with 15 files in it -->
```js
// A made-up study: 3 levels in 3 laboratories, 4 results each; the highest level reads 1.6 too low. Put your own here, see assessMethodPerformance.
const study = [];
[80, 100, 120].forEach((level, l) => ["A", "B", "C"].forEach((lab, m) => [1, 2, 3, 4].forEach((day) => {
  const error = [0.1, 0, -1.6][l] + [0.2, -0.1, -0.1][m] + [-0.15, 0.05, 0.15, -0.05][(day + l + m) % 4];
  study.push({ Reference: level, Result: level + error, Lab: lab, Day: `${lab}${day}` });
})));
const a = await pw.assessMethodPerformance(study, { units: "mg", scope: "intermediate", independentUnit: "Lab", biasLimit: 1, linearityLimit: 0.4 });
const failed = a.criteria.filter((c) => c.status === "outside criterion");
print(`${a.conclusion}: ${failed.map((c) => (Number.isNaN(c.reference) ? c.characteristic : `${c.characteristic} at ${c.reference} mg`)).join(", ") || "none"}`);
const report = await pw.writeMethodPerformanceReport(a, { title: "Content of tablets, March" });
save(report.name, report.html); // one file: open it, print it, or send it
const parts = report["files"]; // the same page and its tables, each by itself
print(`${report.name}, ${Math.round(report.html.length / 1000)} kB, with ${Object.keys(parts).length - 1} files in it`);
print(parts["testedlevels.csv"]);
```
