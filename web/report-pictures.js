// Puts the pictures into a report that a script saves in the Script cell. A
// report (reports.js) holds its figures and, where each belongs, a sentence between
// two marks; a script's worker and Node have no canvas for them, and the page has.
// So script-cell.js loads this file with the first report that has figures, and
// offers the file when every picture is in it: as PNG in the text of the page
// itself, so that the saved file asks for nothing from anywhere. They are light in
// both themes of the page, as the paper of a report is.

import { figurePNG } from "./figure.js";

const escapeHTML = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** How wide a figure is drawn, in px, that may take `width` percent of the page: its letters are then about as large as those of the report, on a tablet and on paper. */
export const widthOf = (width) => Math.round(Math.min(720, Math.max(460, 7.2 * width)));

/** The bytes of a picture as an address that holds them. */
function dataURL(blob) {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => fail(reader.error ?? new Error("the picture could not be read"));
    reader.readAsDataURL(blob);
  });
}

/**
 * On paper a picture is at most 150 mm high (FIGURE_STYLE in reports.js), and
 * panels under each other would become a narrow strip with letters of 2 pt.
 * So a figure of several panels that is higher than PAPER px, which leaves
 * its letters of 12 px about 6.5 pt, has others for paper: PAPER_WIDTH px wide, two
 * panels beside each other, and as many of them as it takes.
 */
const PAPER = 785;
const PAPER_WIDTH = 1000;
/** How high a PNG is in px that is shown `width` px wide: its size stands in its first bytes. */
async function heightAt(blob, width) {
  const head = new DataView(await blob.slice(16, 24).arrayBuffer());
  return (head.getUint32(4) / head.getUint32(0)) * width;
}

/** The pictures of a figure for paper, as PNG; none where that of the page will do. */
async function forPaper(figure, onPage, px) {
  const { panels, title } = figure;
  if (panels.length < 2 || (await heightAt(onPage, px)) <= PAPER) return [];
  const rows = Math.ceil(panels.length / 2);
  for (let count = 1; ; count++) {
    const each = 2 * Math.ceil(rows / count);
    const parts = Array.from({ length: Math.ceil(panels.length / each) }, (_, k) => panels.slice(k * each, (k + 1) * each));
    const pictures = [];
    let fit = true;
    for (const [k, some] of parts.entries()) {
      // (The numbers below the panels are those of the first of them, or of all: they stand below the first picture, and the note that speaks of them with them.)
      const part = parts.length > 1 ? { ...figure, panels: some, title: `${title ?? ""} (${k + 1} of ${parts.length})`.trim(), ...(k ? { card: undefined, note: undefined } : {}) } : figure;
      const picture = await figurePNG(part, { width: PAPER_WIDTH, theme: "light" });
      fit &&= (await heightAt(picture, PAPER_WIDTH)) <= PAPER;
      if (!fit && each > 2) break;
      pictures.push(picture);
    }
    if (fit || each <= 2) return pictures;
  }
}

/**
 * `html`, the page of a report, with the pictures of `figures` in it: [{ id,
 * caption, width, figure, dataFiles, why }]; `why`: that there is no figure to draw,
 * and the reason. One after the other, so that the page answers meanwhile;
 * before each `goOn(k)` is asked, and false ends it all. Gives { html, missing: how
 * many have none }, or null when it was ended. A figure that cannot be drawn does not lose
 * the report: its place says why.
 */
export async function withPictures(html, figures, goOn = () => true) {
  const parts = [];
  let missing = 0;
  let rest = html;
  for (const [k, { id, caption = "", width = 100, figure, dataFiles = [], why }] of figures.entries()) {
    if (!goOn(k)) return null;
    const [open, close] = [`<!--${id}-->`, `<!--/${id}-->`];
    const [from, to] = [rest.indexOf(open), rest.indexOf(close)];
    if (from < 0 || to < from) continue; // (a script took it out)
    let place;
    try {
      if (why) throw new Error(why);
      const px = widthOf(width);
      const picture = await figurePNG(figure, { width: px, theme: "light" });
      const alt = [caption && `${caption}.`, figure.says].filter(Boolean).join(" ");
      const image = (source, wide, name, words) => `<img src="${source}" width="${wide}"${name && ` class="${name}"`} alt="${escapeHTML(words)}">`;
      const paper = await forPaper(figure, picture, px).catch(() => []); // (that of the page then goes on paper too)
      place = image(await dataURL(picture), px, paper.length ? "pw-screen" : "", alt);
      for (const [n, one] of paper.entries()) place += image(await dataURL(one), PAPER_WIDTH, "pw-paper", n ? `${caption} (${n + 1} of ${paper.length})`.trim() : alt);
    } catch (error) {
      missing++;
      const numbers = dataFiles.length ? ` Its numbers are in ${dataFiles.join(", ")}.` : "";
      place = `<p class="pw-note">${escapeHTML(`This picture could not be drawn: ${String(error?.message ?? error).replace(/\.$/, "")}.${numbers}`)}</p>`;
    }
    parts.push(rest.slice(0, from), place);
    rest = rest.slice(to + close.length);
  }
  return goOn(figures.length) ? { html: [...parts, rest].join(""), missing } : null;
}
