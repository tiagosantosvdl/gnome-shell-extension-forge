/*
 * This file is part of the Forge Window Manager extension for Gnome 3
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

/*
 * The shapes of the tabs of a tabbed group, which Forge draws itself with cairo (St cannot draw
 * sloped sides or flares): every tab has sides sloped by TAB_SLOPE, top corners and flares of the
 * window radius, and overlaps its neighbours, the one on the left lying over the one on the
 * right. The selected tab lies over all of them. No GNOME imports: the geometry is tested in Node
 * and the drawing with real cairo in gjs.
 */

/** The slope of a tab's sides, from the vertical. */
export const TAB_SLOPE = (12 * Math.PI) / 180;

// cairo's operators (cairo_operator_t)
const OPERATOR_CLEAR = 0;
const OPERATOR_SOURCE = 1;
const OPERATOR_OVER = 2;

/**
 * The largest radius the top corners and the flares can take in a bar `height` px high whose
 * focus border stands `outset` px out of the windows: both fit above the border, beside a tab
 * that starts `step` px lower and has a `border` px edge.
 */
export function tabRadius(radius, height, outset, step = 1, border = 1) {
  const room = height - outset - step - border;
  return Math.max(0, Math.min(radius, room / 2));
}

/**
 * How far neighbouring tabs overlap, in whole px: their sides cross where the top corners
 * begin. `height` is the height of a tab that is not selected, from its top to the line where
 * the sides meet the tabs' boxes, `radius` that of its top corners.
 */
export function tabOverlap(height, radius, slope = TAB_SLOPE) {
  return Math.max(0, Math.round(2 * Math.max(0, height - radius) * Math.tan(slope)));
}

/**
 * The commands that trace a tab's outline, as [name, ...arguments] for a cairo context: its
 * sides meet the line y = `anchor` at `x1` and `x2` and slope inwards upwards by `slope`; its
 * top is at `top`, its top corners have `radius` and its flares `flare`, which end on the line
 * y = `base`; it is closed along y = `bottom`. With `inset`, the inner edge of a border that
 * wide: concentric corners and flares, and sides and top moved in. Without flares the sides end
 * in sharp corners on `bottom`.
 */
export function tabOutline({ x1, x2, top, anchor, base, bottom, radius, flare, slope, inset = 0 }) {
  const s = Math.sin(slope);
  const c = Math.cos(slope);
  const k = inset;
  // the left side through (x1, anchor); n = (c, s) points into the tab
  const sideX = (y, left) => {
    // the side moved in by k, at height y
    const px = x1 + k * c;
    const py = anchor + k * s;
    const x = px - ((y - py) / c) * s;
    return left ? x : x2 - (x - x1);
  };
  const cornerX = x1 + (radius + (anchor - top - radius) * s) / c;
  const cornerY = top + radius;
  const flareX = x1 - (flare + (base - flare - anchor) * s) / c;
  const flareY = base - flare;
  const mirror = (x) => x2 - (x - x1);
  const corner = radius - k;
  const commands = [["newSubPath"]];
  if (flare > 0) {
    commands.push(["moveTo", flareX, bottom]);
    commands.push(["arcNegative", flareX, flareY, flare + k, Math.PI / 2, slope]);
  } else {
    commands.push(["moveTo", sideX(bottom, true), bottom]);
  }
  if (corner > 0) {
    commands.push(["arc", cornerX, cornerY, corner, Math.PI + slope, 1.5 * Math.PI]);
    commands.push(["arc", mirror(cornerX), cornerY, corner, 1.5 * Math.PI, 2 * Math.PI - slope]);
  } else {
    commands.push(["lineTo", sideX(top + k, true), top + k]);
    commands.push(["lineTo", sideX(top + k, false), top + k]);
  }
  if (flare > 0) {
    commands.push(["arcNegative", mirror(flareX), flareY, flare + k, Math.PI - slope, Math.PI / 2]);
    commands.push(["lineTo", mirror(flareX), bottom]);
  } else {
    commands.push(["lineTo", sideX(bottom, false), bottom]);
  }
  commands.push(["closePath"]);
  return commands;
}

function traceOutline(cr, commands) {
  for (const [name, ...args] of commands) cr[name](...args);
}

function setSourceColour(cr, color) {
  cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
}

/** `top` composited over `bottom`: colours with 8-bit channels and straight alpha. */
export function overColour(top, bottom) {
  const topAlpha = top.alpha / 255;
  const bottomAlpha = (bottom.alpha / 255) * (1 - topAlpha);
  const alpha = topAlpha + bottomAlpha;
  if (alpha <= 0) return { red: 0, green: 0, blue: 0, alpha: 0 };
  const mix = (a, b) => (a * topAlpha + b * bottomAlpha) / alpha;
  return {
    red: mix(top.red, bottom.red),
    green: mix(top.green, bottom.green),
    blue: mix(top.blue, bottom.blue),
    alpha: alpha * 255,
  };
}

/**
 * Draw one tab: its border over its fill (as St draws a widget's border over its background),
 * along the top and the sides, none at the bottom. The whole shape takes the border's colour
 * over the fill, then the inside the fill, so that each edge is drawn once: a fill under the
 * border's outer edge showed through its antialiasing. Both replace what lies beneath, so that a
 * tab hides the ones under it even when the theme's fill is translucent.
 */
function drawTab(cr, scene, tab) {
  const shape = {
    x1: tab.x1,
    x2: tab.x2,
    top: tab.top,
    anchor: scene.anchor,
    base: tab.bottom - tab.borderWidth,
    bottom: tab.bottom,
    radius: scene.radius,
    flare: scene.radius,
    slope: scene.slope,
  };
  const bordered = tab.borderWidth > 0 && tab.border.alpha > 0;
  cr.setOperator(OPERATOR_SOURCE);
  traceOutline(cr, tabOutline(shape));
  setSourceColour(cr, bordered ? overColour(tab.border, tab.fill) : tab.fill);
  cr.fill();
  if (bordered) {
    traceOutline(cr, tabOutline({ ...shape, inset: tab.borderWidth }));
    setSourceColour(cr, tab.fill);
    cr.fill();
  }
  cr.setOperator(OPERATOR_OVER);
}

/**
 * Draw a bar's tabs (`scene.tabs`, in the group's order): the ones that are not selected as one
 * layer at `scene.inactiveAlpha`, each over the next, so that a tab lying over another hides it
 * and does not show through; then the selected tab over them.
 */
export function drawTabShapes(cr, scene) {
  cr.save();
  cr.setOperator(OPERATOR_CLEAR);
  cr.paint();
  cr.restore();
  cr.setOperator(OPERATOR_OVER);
  const tabs = scene.tabs ?? [];
  const others = tabs.filter((tab) => !tab.selected);
  if (others.length > 0) {
    cr.pushGroup();
    for (const tab of [...others].reverse()) drawTab(cr, scene, tab);
    cr.popGroupToSource();
    cr.paintWithAlpha(scene.inactiveAlpha);
  }
  for (const tab of tabs) if (tab.selected) drawTab(cr, scene, tab);
}

/**
 * The shapes of a bar's tabs, from their boxes (`bases`, [x1, x2] in the group's order) and the
 * bar: `height` px high, with its focus border `outset` px out of the windows, `borderShown` if
 * the group's focus border shows. The other tabs start `step` px lower and end on the border's
 * outer edge while it shows (else on the window), with the theme's `border`; the selected tab
 * starts at the top and, with an `outline` ({ width, color }), takes the focus border's width and
 * colour and reaches down over it. Fills are the theme's (`hoverFill` under the pointer), and
 * the selected tab's `selectedFill` when given.
 */
export function tabScene({
  bases,
  selected,
  hovered = [],
  height,
  outset,
  borderShown,
  outline = null,
  radius,
  step = 1,
  fill,
  hoverFill,
  border,
  borderWidth,
  selectedFill = null,
  inactiveAlpha,
  slope = TAB_SLOPE,
}) {
  const reach = borderShown ? height - outset : height;
  const tabs = bases.map(([x1, x2], i) => {
    const isSelected = i === selected;
    const theme = hovered[i] ? hoverFill : fill;
    if (!isSelected)
      return {
        x1,
        x2,
        top: step,
        bottom: reach,
        borderWidth,
        border,
        fill: theme,
        selected: false,
      };
    const own = selectedFill ?? theme;
    if (outline)
      return {
        x1,
        x2,
        top: 0,
        bottom: height,
        borderWidth: outline.width,
        border: outline.color,
        fill: own,
        selected: true,
      };
    return { x1, x2, top: 0, bottom: reach, borderWidth, border, fill: own, selected: true };
  });
  return {
    tabs,
    anchor: height - outset,
    radius: tabRadius(radius, height, outset, step, borderWidth),
    slope,
    inactiveAlpha,
  };
}

/**
 * The outline of a selected tab as tabScene() draws it in a group without focus: its box
 * [`x1`, `x2`] in a bar `height` px high, with the focus border `outset` px out of the windows.
 */
export function selectedTabOutline({ x1, x2, height, outset, radius, border, slope = TAB_SLOPE }) {
  const [anchor, base] = [height - outset, height - border];
  const flare = radius;
  return tabOutline({ x1, x2, top: 0, anchor, base, bottom: height, radius, flare, slope });
}

/** The outline of a stack's row: a box with rounded corners. */
export function rowOutline({ x1, x2, y1, y2, radius }) {
  const r = Math.max(0, Math.min(radius, (x2 - x1) / 2, (y2 - y1) / 2));
  return [
    ["newSubPath"],
    ["arc", x1 + r, y1 + r, r, Math.PI, 1.5 * Math.PI],
    ["arc", x2 - r, y1 + r, r, 1.5 * Math.PI, 2 * Math.PI],
    ["arc", x2 - r, y2 - r, r, 0, 0.5 * Math.PI],
    ["arc", x1 + r, y2 - r, r, 0.5 * Math.PI, Math.PI],
    ["closePath"],
  ];
}

/** Draw `outline` filled with `color`, and nothing else. */
export function drawOutline(cr, outline, color) {
  cr.save();
  cr.setOperator(OPERATOR_CLEAR);
  cr.paint();
  cr.restore();
  cr.setOperator(OPERATOR_OVER);
  if (!outline || !color) return;
  traceOutline(cr, outline);
  setSourceColour(cr, color);
  cr.fill();
}

/** A colour's relative luminance (WCAG 2), from 8-bit channels. */
export function luminance({ red, green, blue }) {
  const linear = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** The contrast ratio of two opaque colours (WCAG 2), from 1 to 21. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * The text colour for a tab filled with `fill`: null to keep the theme's `foreground` if it
 * reads well on it (a ratio of at least 4.5), else white or black, whichever reads better.
 */
export function readableText(fill, foreground) {
  if (foreground && contrast(fill, foreground) >= 4.5) return null;
  const white = { red: 255, green: 255, blue: 255, alpha: 255 };
  const black = { red: 0, green: 0, blue: 0, alpha: 255 };
  return contrast(fill, white) >= contrast(fill, black) ? white : black;
}
