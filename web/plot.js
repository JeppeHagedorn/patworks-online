// A small canvas chart: axes, gridlines, pointer events and a cached base
// layer, so hover highlights repaint without redrawing every spectrum.
// The page supplies what to draw; colours come from the CSS custom properties
// of the page, so charts follow the light and dark themes.

/** Tick positions at 1, 2 or 5 times a power of ten. */
export function niceTicks(min, max, target = 6) {
  // A reversed domain (wavenumbers, high to low) has the same ticks.
  if (min > max) [min, max] = [max, min];
  const span = max - min || 1;
  const raw = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / magnitude;
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * magnitude;
  const ticks = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) {
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return { ticks, step };
}

/**
 * Label for a tick: as many decimals as the step resolves. Exponent
 * notation when the step is above 1e6, or below 1e-6 on an axis whose
 * ticks are all below 1e-3 in size (`extent`, the largest |tick|), as for
 * the Q residuals of a near-exact fit; narrow ranges at an offset
 * (1234.500002) keep fixed notation.
 */
export function formatTick(value, step, extent = Math.abs(value)) {
  const stepPower = Math.floor(Math.log10(step) + 1e-9);
  if (stepPower > 6 || (stepPower < -6 && extent < 1e-3)) {
    if (value === 0) return "0";
    // One digit count for the whole axis, from its largest tick.
    const digits = Math.floor(Math.log10(Math.max(extent, Math.abs(value))) + 1e-9) - stepPower;
    return value.toExponential(Math.max(0, Math.min(6, digits)));
  }
  return value.toFixed(Math.min(20, Math.max(0, -stepPower)));
}

/** Pad a [min, max] range by a fraction of its span. */
export function padded(min, max, fraction = 0.06) {
  const span = max - min || Math.abs(max) || 1;
  return [min - span * fraction, max + span * fraction];
}

export function readTheme(element) {
  const css = getComputedStyle(element);
  const value = (name) => css.getPropertyValue(name).trim();
  return {
    dark: value("--scheme") === "dark",
    surface: value("--surface"),
    ink: value("--ink"),
    ink2: value("--ink-2"),
    grid: value("--grid"),
    axis: value("--axis"),
    wash: value("--wash"),
    series1: value("--series-1"),
    series2: value("--series-2"),
    series3: value("--series-3"),
    font: css.fontFamily,
  };
}

// Sequential blue ramp (one hue, light to dark). On the light surface low
// values take the light steps; on the dark surface the order is reversed, so
// low values recede toward the surface in both themes.
const RAMP_LIGHT = ["#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];
const RAMP_DARK = ["#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#519ced", "#6aabf1", "#84b9f3", "#9dc8f7", "#b6d5f8", "#cce3fd"];

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Colour for a fraction in [0, 1] on the sequential ramp. */
export function rampColor(fraction, dark) {
  const steps = dark ? RAMP_DARK : RAMP_LIGHT;
  const position = Math.min(1, Math.max(0, fraction)) * (steps.length - 1);
  const index = Math.min(steps.length - 2, Math.floor(position));
  const a = hexToRgb(steps[index]);
  const b = hexToRgb(steps[index + 1]);
  const t = position - index;
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(",")})`;
}

export function rampGradient(dark) {
  return `linear-gradient(to right, ${(dark ? RAMP_DARK : RAMP_LIGHT).join(",")})`;
}

/** Circle or diamond marker with a surface-coloured ring. */
export function marker(ctx, shape, x, y, radius, fill, ring) {
  ctx.beginPath();
  if (shape === "diamond") {
    const r = radius * 1.25;
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else {
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
  }
  ctx.fillStyle = fill;
  ctx.fill();
  if (ring) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = ring;
    ctx.stroke();
  }
}

export class Chart {
  /**
   * options: {
   *   xLabel, yLabel, margin, integerX,
   *   draw(ctx, chart)       static layer, clipped to the plot area
   *   overlay(ctx, chart)    hover layer, repainted on every pointer move
   *   onMove(position), onLeave(), onClick(position)
   *   brush: true, onBrush(xFrom, xTo), onDoubleClick()
   * }
   */
  constructor(canvas, options) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.base = document.createElement("canvas");
    this.options = { margin: { left: 58, right: 16, top: 12, bottom: 42 }, ...options };
    this.x = [0, 1];
    this.y = [0, 1];
    this.width = 0;
    this.height = 0;
    this.drag = null;
    this.theme = readTheme(canvas);
    new ResizeObserver(() => this.render()).observe(canvas);
    canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
    canvas.addEventListener("pointerleave", () => {
      if (!this.drag) this.options.onLeave?.();
    });
    canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
    canvas.addEventListener("pointerup", (event) => this.pointerUp(event));
    canvas.addEventListener("pointercancel", () => {
      this.drag = null;
      this.paint();
    });
    canvas.addEventListener("dblclick", () => this.options.onDoubleClick?.());
  }

  setDomain(x, y) {
    this.x = x;
    this.y = y;
  }

  get plot() {
    const m = this.options.margin;
    return { x: m.left, y: m.top, w: Math.max(10, this.width - m.left - m.right), h: Math.max(10, this.height - m.top - m.bottom) };
  }

  sx(value) {
    const p = this.plot;
    return p.x + ((value - this.x[0]) / (this.x[1] - this.x[0])) * p.w;
  }

  sy(value) {
    const p = this.plot;
    return p.y + p.h - ((value - this.y[0]) / (this.y[1] - this.y[0])) * p.h;
  }

  invX(px) {
    const p = this.plot;
    return this.x[0] + ((px - p.x) / p.w) * (this.x[1] - this.x[0]);
  }

  invY(py) {
    const p = this.plot;
    return this.y[0] + ((p.y + p.h - py) / p.h) * (this.y[1] - this.y[0]);
  }

  position(event) {
    const rect = this.canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const p = this.plot;
    return {
      px,
      py,
      x: this.invX(px),
      y: this.invY(py),
      inside: px >= p.x && px <= p.x + p.w && py >= p.y && py <= p.y + p.h,
      clientX: event.clientX,
      clientY: event.clientY,
    };
  }

  pointerMove(event) {
    const position = this.position(event);
    if (this.drag) {
      const p = this.plot;
      this.drag.to = Math.min(p.x + p.w, Math.max(p.x, position.px));
      this.paint();
      return;
    }
    this.options.onMove?.(position);
  }

  pointerDown(event) {
    if (!this.options.brush || event.button !== 0) return;
    const position = this.position(event);
    if (!position.inside) return;
    this.canvas.setPointerCapture(event.pointerId);
    this.drag = { from: position.px, to: position.px };
    this.options.onLeave?.();
  }

  pointerUp(event) {
    const position = this.position(event);
    const drag = this.drag;
    this.drag = null;
    if (drag && Math.abs(drag.to - drag.from) > 4) {
      const a = this.invX(Math.min(drag.from, drag.to));
      const b = this.invX(Math.max(drag.from, drag.to));
      this.options.onBrush?.(a, b);
      return;
    }
    this.paint();
    if (position.inside) this.options.onClick?.(position);
  }

  /** Redraw everything: frame, data layer, then the hover layer. */
  /** `rect`: the canvas's box, when the caller measured every chart before drawing any (one layout instead of one per chart). */
  render(rect = this.canvas.getBoundingClientRect()) {
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    for (const target of [this.canvas, this.base]) {
      target.width = Math.round(rect.width * dpr);
      target.height = Math.round(rect.height * dpr);
    }
    this.theme = readTheme(this.canvas);
    // Some charts set their range while they draw, after their axes were drawn: then all of it once more, in that range.
    const range = () => [...this.x, ...this.y].join();
    const before = range();
    this.drawBase(dpr);
    if (range() !== before) this.drawBase(dpr);
    this.paint();
  }

  /** The base layer: the frame, then the data. */
  drawBase(dpr) {
    const ctx = this.base.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.frame(ctx);
    const p = this.plot;
    ctx.save();
    ctx.beginPath();
    ctx.rect(p.x, p.y, p.w, p.h);
    ctx.clip();
    this.options.draw?.(ctx, this);
    ctx.restore();
  }

  /** Repaint the cached base layer and the hover layer. */
  paint() {
    if (!this.width) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = this.ctx;
    // Pixel by pixel: drawn at this.width, which need not be a whole number of pixels, the copy would be stretched by a part of one, and every edge blurred.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.options.overlay?.(ctx, this);
    if (this.drag) {
      const p = this.plot;
      const left = Math.min(this.drag.from, this.drag.to);
      ctx.fillStyle = this.theme.wash;
      ctx.fillRect(left, p.y, Math.abs(this.drag.to - this.drag.from), p.h);
      ctx.strokeStyle = this.theme.series1;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, p.y + 0.5, Math.abs(this.drag.to - this.drag.from), p.h - 1);
    }
  }

  frame(ctx) {
    const p = this.plot;
    const t = this.theme;
    ctx.font = `12px ${t.font}`;
    ctx.lineWidth = 1;

    const xt = this.options.integerX
      ? { ticks: integerTicks(this.x[0], this.x[1]), step: 1 }
      : niceTicks(this.x[0], this.x[1], Math.max(3, Math.floor(p.w / 90)));
    const yt = niceTicks(this.y[0], this.y[1], Math.max(3, Math.floor(p.h / 48)));

    ctx.strokeStyle = t.grid;
    ctx.beginPath();
    for (const v of yt.ticks) {
      const y = Math.round(this.sy(v)) + 0.5;
      ctx.moveTo(p.x, y);
      ctx.lineTo(p.x + p.w, y);
    }
    ctx.stroke();

    ctx.strokeStyle = t.axis;
    ctx.beginPath();
    ctx.moveTo(p.x, Math.round(p.y + p.h) + 0.5);
    ctx.lineTo(p.x + p.w, Math.round(p.y + p.h) + 0.5);
    ctx.stroke();

    ctx.fillStyle = t.ink2;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const extentOf = (ticks) => ticks.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const xExtent = extentOf(xt.ticks);
    const yExtent = extentOf(yt.ticks);
    for (const v of xt.ticks) {
      const x = this.sx(v);
      if (x < p.x - 1 || x > p.x + p.w + 1) continue;
      ctx.fillText(formatTick(v, xt.step, xExtent), x, p.y + p.h + 7);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of yt.ticks) {
      const y = this.sy(v);
      if (y < p.y - 1 || y > p.y + p.h + 1) continue;
      ctx.fillText(formatTick(v, yt.step, yExtent), p.x - 8, y);
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    if (this.options.xLabel) ctx.fillText(resolve(this.options.xLabel), p.x + p.w / 2, this.height - 6);
    if (this.options.yLabel) {
      ctx.save();
      ctx.translate(13, p.y + p.h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(resolve(this.options.yLabel), 0, 0);
      ctx.restore();
    }
  }
}

const resolve = (label) => (typeof label === "function" ? label() : label);

function integerTicks(min, max) {
  const span = max - min;
  const step = span > 24 ? 5 : span > 12 ? 2 : 1;
  const ticks = [];
  for (let v = Math.ceil(min); v <= max; v++) if (v % step === 0 || step === 1) ticks.push(v);
  return ticks;
}
