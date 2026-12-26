const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// The tabs' geometry (lib/extension/tab-shapes.js); tests/tab_shapes_render_test.py draws it with
// real cairo
function load() {
  const context = vm.createContext({});
  const source = fs
    .readFileSync(path.join(__dirname, "..", "lib/extension/tab-shapes.js"), "utf8")
    .replace(/^export /gm, "");
  vm.runInContext(
    `${source}\nObject.assign(globalThis, { TAB_SLOPE, tabRadius, tabOverlap, tabOutline, drawTabShapes, tabScene, contrast, readableText, overColour });`,
    context
  );
  return context;
}

const shapes = load();
const plain = (value) => JSON.parse(JSON.stringify(value));
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`);

test("sides slope by 12 degrees", () => {
  near(shapes.TAB_SLOPE, (12 * Math.PI) / 180, "slope");
});

test("a 35px bar with a 2px focus border and the window radius 12: tabs overlap by 9px", () => {
  // a tab that is not selected starts a pixel lower and ends on the border's outer edge
  assert.equal(shapes.tabOverlap(35 - 2 - 1, 12), 9);
  assert.equal(shapes.tabRadius(12, 35, 2), 12);
});

test("corners and flares get the window radius as far as both fit above the focus border", () => {
  assert.equal(shapes.tabRadius(40, 35, 2), 15.5);
  assert.equal(shapes.tabRadius(0, 35, 2), 0);
  assert.equal(shapes.tabRadius(12, 10, 8), 0);
});

/** A tab's outline: its arcs ({ cx, cy, r, from, to }) and its other commands, in order. */
function outline(shape) {
  const commands = plain(shapes.tabOutline(shape));
  return {
    commands,
    arcs: commands
      .filter(([name]) => name.startsWith("arc"))
      .map(([name, cx, cy, r, from, to]) => ({ name, cx, cy, r, from, to })),
  };
}

const SHAPE = {
  x1: 100,
  x2: 300,
  top: 1,
  anchor: 33,
  base: 32,
  bottom: 33,
  radius: 12,
  flare: 12,
  slope: (12 * Math.PI) / 180,
};

/** How far a point lies inside the left side of SHAPE (moved in by `inset`), along its normal. */
function fromLeftSide([x, y], shape = SHAPE, inset = 0) {
  const s = Math.sin(shape.slope);
  const c = Math.cos(shape.slope);
  return (x - shape.x1) * c + (y - shape.anchor) * s - inset;
}

const point = (arc, angle) => [arc.cx + arc.r * Math.cos(angle), arc.cy + arc.r * Math.sin(angle)];

test("top corners and flares round into the sloped sides without a kink", () => {
  const { arcs } = outline(SHAPE);
  const [flare, corner, rightCorner, rightFlare] = arcs;
  // the top corner touches the top edge and the side
  near(corner.cy - corner.r, SHAPE.top, "corner reaches the top");
  near(fromLeftSide([corner.cx, corner.cy]), SHAPE.radius, "corner centre from the side");
  near(fromLeftSide(point(corner, corner.from)), 0, "corner starts on the side");
  // the flare touches the side from outside and ends on the tab's base
  near(fromLeftSide([flare.cx, flare.cy]), -SHAPE.flare, "flare centre from the side");
  near(fromLeftSide(point(flare, flare.to)), 0, "flare ends on the side");
  near(point(flare, flare.from)[1], SHAPE.base, "flare starts on the base");
  // the tab is symmetric
  near(rightCorner.cx, SHAPE.x1 + SHAPE.x2 - corner.cx, "right corner");
  near(rightFlare.cx, SHAPE.x1 + SHAPE.x2 - flare.cx, "right flare");
  near(rightCorner.cy, corner.cy, "corners level");
  near(rightFlare.cy, flare.cy, "flares level");
});

test("a border's inner edge runs parallel to the outline, with concentric corners and flares", () => {
  const outer = outline(SHAPE).arcs;
  const inner = outline({ ...SHAPE, inset: 2 }).arcs;
  outer.forEach((arc, i) => {
    near(inner[i].cx, arc.cx, `arc ${i} x`);
    near(inner[i].cy, arc.cy, `arc ${i} y`);
  });
  near(inner[1].r, outer[1].r - 2, "corner");
  near(inner[0].r, outer[0].r + 2, "flare");
  near(fromLeftSide(point(inner[1], inner[1].from)), 2, "inner corner starts on the inner side");
  // both outlines close along the tab's bottom, so the border has no bottom edge
  for (const shape of [SHAPE, { ...SHAPE, inset: 2 }]) {
    const { commands } = outline(shape);
    const ys = commands
      .filter(([name]) => name === "moveTo" || name === "lineTo")
      .map((command) => command[2]);
    assert.deepEqual(ys, [SHAPE.bottom, SHAPE.bottom]);
  }
});

test("without a radius the tab has sharp corners", () => {
  const { commands, arcs } = outline({ ...SHAPE, radius: 0, flare: 0 });
  assert.equal(arcs.length, 0);
  const [, [, x0, y0], [, x1, y1], [, x2, y2], [, x3, y3]] = commands;
  assert.deepEqual([y0, y1, y2, y3], [33, 1, 1, 33]);
  near(x0, SHAPE.x1, "left foot");
  near(x1 - x0, 32 * Math.tan(SHAPE.slope), "left side");
  near(x3, SHAPE.x2, "right foot");
  near(x2 + x1, SHAPE.x1 + SHAPE.x2, "symmetric");
});

const THEME = {
  fill: { red: 72, green: 72, blue: 75, alpha: 255 },
  hoverFill: { red: 81, green: 81, blue: 85, alpha: 255 },
  border: { red: 0, green: 0, blue: 0, alpha: 64 },
  borderWidth: 1,
};
const ORANGE = { red: 233, green: 84, blue: 32, alpha: 255 };

function scene(overrides = {}) {
  return plain(
    shapes.tabScene({
      bases: [
        [26, 226],
        [217, 417],
        [408, 608],
      ],
      selected: 1,
      height: 35,
      outset: 2,
      borderShown: true,
      outline: { width: 2, color: ORANGE },
      radius: 12,
      step: 1,
      inactiveAlpha: 0.7,
      ...THEME,
      ...overrides,
    })
  );
}

test("the selected tab starts at the top; the others a pixel lower and on the border's outer edge", () => {
  const { tabs, anchor, radius } = scene();
  assert.equal(anchor, 33);
  assert.equal(radius, 12);
  assert.deepEqual(
    tabs.map((tab) => [tab.top, tab.bottom, tab.selected]),
    [
      [1, 33, false],
      [0, 35, true],
      [1, 33, false],
    ]
  );
  // with an outline, the selected tab takes the focus border's width and colour
  assert.deepEqual([tabs[1].borderWidth, tabs[1].border], [2, ORANGE]);
  assert.deepEqual([tabs[0].borderWidth, tabs[0].border], [1, THEME.border]);
});

test("without an outline the selected tab ends with the others; without a border all reach down", () => {
  assert.deepEqual(
    scene({ outline: null }).tabs.map((tab) => [tab.bottom, tab.borderWidth]),
    [
      [33, 1],
      [33, 1],
      [33, 1],
    ]
  );
  assert.deepEqual(
    scene({ outline: null, borderShown: false }).tabs.map((tab) => tab.bottom),
    [35, 35, 35]
  );
});

test("the selected tab takes the title bar colour; a tab under the pointer the hover colour", () => {
  const title = { red: 34, green: 34, blue: 38, alpha: 255 };
  const { tabs } = scene({ selectedFill: title, hovered: [false, true, true] });
  assert.deepEqual(
    tabs.map((tab) => tab.fill),
    [THEME.fill, title, THEME.hoverFill]
  );
  assert.deepEqual(scene({ hovered: [false, true] }).tabs[1].fill, THEME.hoverFill);
});

/** A cairo context that records what is drawn. */
function recorder() {
  const calls = [];
  return new Proxy(
    { calls },
    {
      get: (target, name) =>
        name === "calls" ? calls : (...args) => calls.push([name, ...plain(args)]),
    }
  );
}

test("the others are one translucent layer, each over the next; the selected tab is drawn last", () => {
  const cr = recorder();
  const bases = [
    [26, 226],
    [217, 417],
    [408, 608],
    [599, 799],
  ];
  shapes.drawTabShapes(cr, scene({ bases, selected: 2 }));
  const calls = cr.calls;
  // the bar is cleared first
  assert.deepEqual(
    calls.slice(0, 5).map(([name]) => name),
    ["save", "setOperator", "paint", "restore", "setOperator"]
  );
  const group = calls.findIndex(([name]) => name === "pushGroup");
  const pop = calls.findIndex(([name]) => name === "popGroupToSource");
  assert.ok(group > 0 && pop > group);
  assert.deepEqual(calls[pop + 1], ["paintWithAlpha", 0.7]);
  // Each tab traces its outline, then its border's inner edge; the first point of an outline is
  // the foot of its left flare, left of its box
  const tabsDrawn = (from, to) =>
    calls
      .slice(from, to)
      .filter(([name], i, all) => name === "moveTo" && all[i - 1]?.[0] === "newSubPath")
      .filter((_, i) => i % 2 === 0)
      .map(([, x]) => bases.findIndex(([x1]) => x < x1 && x > x1 - 20));
  // right to left, so that each tab lies over the one on its right
  assert.deepEqual(tabsDrawn(group, pop), [3, 1, 0]);
  assert.deepEqual(tabsDrawn(pop), [2]);
});

test("text stays the theme's while it reads on the fill, else turns white or black", () => {
  const white = { red: 255, green: 255, blue: 255, alpha: 255 };
  const black = { red: 0, green: 0, blue: 0, alpha: 255 };
  const dark = { red: 34, green: 34, blue: 38, alpha: 255 };
  const light = { red: 240, green: 240, blue: 240, alpha: 255 };
  assert.equal(shapes.readableText(dark, white), null);
  assert.deepEqual(plain(shapes.readableText(light, white)), black);
  assert.deepEqual(plain(shapes.readableText(dark, black)), white);
  assert.deepEqual(plain(shapes.readableText(light, null)), black);
  near(shapes.contrast(white, black), 21, "contrast");
});

test("a border over a fill composites as St draws it", () => {
  const border = { red: 0, green: 0, blue: 0, alpha: 64 };
  const fill = { red: 72, green: 72, blue: 75, alpha: 255 };
  const over = plain(shapes.overColour(border, fill));
  assert.equal(over.alpha, 255);
  near(over.red, 72 * (1 - 64 / 255), "red");
  // over a translucent fill, alpha adds up
  near(
    plain(shapes.overColour(border, { ...fill, alpha: 128 })).alpha,
    64 + 128 * (1 - 64 / 255),
    "alpha"
  );
  assert.deepEqual(
    plain(shapes.overColour({ ...border, alpha: 0 }, { ...fill, alpha: 0 })).alpha,
    0
  );
});
