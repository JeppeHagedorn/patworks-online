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
      const source = await dataURL(await figurePNG(figure, { width: px, theme: "light" }));
      const alt = [caption && `${caption}.`, figure.says].filter(Boolean).join(" ");
      place = `<img src="${source}" width="${px}" alt="${escapeHTML(alt)}">`;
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
