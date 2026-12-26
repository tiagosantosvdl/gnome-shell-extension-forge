const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// The tab bar's layout with Clutter's box layout and actor boxes stubbed
function load() {
  const calls = [];
  class ActorBox {
    x1 = 0;
    y1 = 0;
    x2 = 0;
    y2 = 0;
    get_width() {
      return this.x2 - this.x1;
    }
    get_height() {
      return this.y2 - this.y1;
    }
  }
  const context = vm.createContext({
    GObject: { registerClass() {} },
    Clutter: {
      BoxLayout: class {
        orientation = 0;
        spacing = 0;
        vfunc_allocate(container, box) {
          calls.push(["box-layout", container, box]);
        }
      },
      Orientation: { HORIZONTAL: 0, VERTICAL: 1 },
      TextDirection: { LTR: 1, RTL: 2 },
      ActorBox,
    },
  });
  const source = fs
    .readFileSync(path.join(__dirname, "..", "lib/extension/tab-bar-layout.js"), "utf8")
    .replace(/^import[\s\S]*?;\n/gm, "")
    .replace(/^export /gm, "");
  vm.runInContext(`${source}\nObject.assign(globalThis, { tabWidths, TabBarLayout });`, context);
  const box = (x1, y1, x2, y2) => Object.assign(new ActorBox(), { x1, y1, x2, y2 });
  // (arrays from the vm context have its own Array prototype, which deepEqual tells apart)
  const tabWidths = (...args) => Array.from(context.tabWidths(...args));
  return { tabWidths, TabBarLayout: context.TabBarLayout, calls, box };
}

const { tabWidths } = load();
// Tabs with the same smallest width (icon and "…") and titles of these natural widths
const tabs = (...naturals) => naturals.map((nat) => ({ min: 60, nat }));
const total = (widths) => widths.reduce((a, b) => a + b, 0);

for (const [bar, naturals] of [
  [1800, [100, 100, 1000]],
  [900, [150, 1200, 400]],
  [900, [200, 250, 300]],
  [1000, [61, 62, 2000, 2000]],
  [1200, [80, 400, 90, 3000, 150]],
  [640, [100, 100]],
  [301, [70, 500]],
]) {
  test(`tabs of ${naturals.join(
    "/"
  )} px titles in ${bar} px: fill it, within 1.5 of each other, longer titles never narrower`, () => {
    const widths = tabWidths(tabs(...naturals), bar);
    assert.equal(total(widths), bar);
    // whole pixels: the ratio may be off by the pixel a width was rounded by
    assert.ok(Math.max(...widths) <= Math.min(...widths) * 1.5 + 1, widths.join("/"));
    for (let i = 0; i < naturals.length; i++)
      for (let j = 0; j < naturals.length; j++)
        if (naturals[i] > naturals[j]) assert.ok(widths[i] >= widths[j], widths.join("/"));
  });
}

test("tabs already within 1.5 of each other keep the box layout's widths", () => {
  // 750 px of titles in 900 px: each tab gets its title and a third of the 150 px left
  assert.deepEqual(tabWidths(tabs(200, 250, 300), 900), [250, 300, 350]);
  assert.deepEqual(tabWidths(tabs(100, 100, 100), 900), [300, 300, 300]);
});

test("a long title is held to 1.5 times the others", () => {
  // the box layout would give 300/300/1200; with the cap, 2w + 1.5w = 1800
  assert.deepEqual(tabWidths(tabs(100, 100, 1000), 1800), [514, 514, 772]);
  // titles that do not fit: the short one gets its whole title (150), the others 375 each; with
  // the cap, w + 1.5w + 1.5w = 900
  const widths = tabWidths(tabs(150, 1200, 400), 900);
  assert.equal(widths[0], 225);
  assert.deepEqual([widths[1], widths[2]].sort(), [337, 338]);
});

test("when even the smallest widths do not fit, the tabs share the bar equally", () => {
  assert.deepEqual(tabWidths(tabs(300, 300, 900), 100), [34, 33, 33]);
});

test("a single tab takes the whole bar, and no tabs take nothing", () => {
  assert.deepEqual(tabWidths(tabs(100), 500), [500]);
  assert.deepEqual(tabWidths([], 500), []);
});

function child(min, nat, visible = true) {
  return {
    visible,
    get_preferred_width: () => [min, nat],
    allocate(box) {
      this.box = { x1: box.x1, x2: box.x2, y1: box.y1, y2: box.y2 };
    },
  };
}

test("the bar places its tabs side by side with those widths, after its padding", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  const children = [child(60, 100), child(60, 100), child(60, 1000), child(60, 400, false)];
  const container = { get_children: () => children, get_text_direction: () => 1 };
  layout.vfunc_allocate(container, box(14, 0, 1814, 35));
  assert.deepEqual(children[0].box, { x1: 14, x2: 528, y1: 0, y2: 35 });
  assert.deepEqual(children[1].box, { x1: 528, x2: 1042, y1: 0, y2: 35 });
  assert.deepEqual(children[2].box, { x1: 1042, x2: 1814, y1: 0, y2: 35 });
  assert.equal(children[3].box, undefined); // hidden
});

test("the bar keeps its spacing between tabs and mirrors them right to left", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  layout.spacing = 10;
  const children = [child(60, 100), child(60, 100)];
  const container = { get_children: () => children, get_text_direction: () => 2 };
  layout.vfunc_allocate(container, box(0, 0, 410, 30));
  assert.deepEqual(children[0].box, { x1: 210, x2: 410, y1: 0, y2: 30 });
  assert.deepEqual(children[1].box, { x1: 0, x2: 200, y1: 0, y2: 30 });
});

test("a stack's rows keep the box layout's own allocation", () => {
  const { TabBarLayout, calls, box } = load();
  const layout = new TabBarLayout();
  layout.orientation = 1;
  const container = { get_children: () => [child(60, 100)] };
  const area = box(0, 0, 400, 100);
  layout.vfunc_allocate(container, area);
  assert.deepEqual(calls, [["box-layout", container, area]]);
});

/** The tabs' boxes from a laid-out bar, as plain arrays, in order. */
const bases = (layout, children) => children.map((c) => Array.from(layout.tabBases.get(c)));

test("tabs overlap their neighbours by the bar's overlap and fill the bar between its padding", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  layout.overlap = 9;
  const children = [child(60, 100), child(60, 100), child(60, 100)];
  const container = { get_children: () => children, get_text_direction: () => 1 };
  layout.vfunc_allocate(container, box(26, 0, 626, 35));
  const shapes = bases(layout, children);
  assert.equal(shapes[0][0], 26);
  assert.equal(shapes[2][1], 626);
  for (let i = 1; i < shapes.length; i++) assert.equal(shapes[i - 1][1] - shapes[i][0], 9);
  // the same titles, the same widths
  assert.equal(new Set(shapes.map(([x1, x2]) => x2 - x1)).size, 1);
  // the tabs' actors share the bar: each ends where the next starts, inside their overlap, so
  // that a click goes to one tab only
  const actors = children.map((c) => c.box);
  for (let i = 1; i < actors.length; i++) {
    assert.equal(actors[i - 1].x2, actors[i].x1);
    assert.ok(actors[i].x1 >= shapes[i][0] && actors[i].x1 <= shapes[i - 1][1]);
  }
  // and every actor, the first and last too, sits at the same place in its box, so that every
  // tab's contents do
  assert.equal(new Set(actors.map((a, i) => a.x1 - shapes[i][0])).size, 1);
  assert.equal(new Set(actors.map((a, i) => shapes[i][1] - a.x2)).size, 1);
  assert.equal(actors[0].x1 - shapes[0][0] + (shapes[0][1] - actors[0].x2), 9);
});

test("right to left, the overlapping tabs are mirrored", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  layout.overlap = 9;
  const children = [child(60, 100), child(60, 100)];
  const ltr = [child(60, 100), child(60, 100)];
  layout.vfunc_allocate(
    { get_children: () => ltr, get_text_direction: () => 1 },
    box(0, 0, 409, 35)
  );
  const left = bases(layout, ltr);
  layout.vfunc_allocate(
    { get_children: () => children, get_text_direction: () => 2 },
    box(0, 0, 409, 35)
  );
  assert.deepEqual(
    bases(layout, children),
    left.map(([x1, x2]) => [409 - x2, 409 - x1])
  );
});

/** What draws the tabs: as St's drawing area, it draws at once when allocated a new size. */
function drawingArea(layout) {
  const drawn = [];
  const area = Object.assign(child(0, 0), {
    _forgeTabShapes: true,
    queue_repaint() {
      // what it would draw: each tab's box, as the layout last gave them
      drawn.push(new Map([...(layout.tabBases ?? [])].map(([tab, b]) => [tab, Array.from(b)])));
    },
    allocate(box) {
      const resized = !this.box || this.box.x2 - this.box.x1 !== box.x2 - box.x1;
      this.box = { x1: box.x1, x2: box.x2, y1: box.y1, y2: box.y2 };
      if (resized) this.queue_repaint(); // (st_drawing_area_allocate)
    },
  });
  return { area, drawn };
}

test("what draws the tabs spans the whole bar and redraws when the tabs move", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  layout.overlap = 9;
  const { area, drawn } = drawingArea(layout);
  const tabs = [child(60, 100), child(60, 100)];
  const container = {
    get_children: () => [area, ...tabs],
    get_text_direction: () => 1,
    // the bar's own box, its padding included
    get_allocation_box: () => box(0, 0, 461, 35),
  };
  layout.vfunc_allocate(container, box(26, 0, 435, 35));
  assert.deepEqual(area.box, { x1: 0, x2: 461, y1: 0, y2: 35 });
  assert.equal(layout.tabBases.has(area), false);
  // whenever it draws, it draws the tabs where they are now
  const current = () => new Map([...layout.tabBases].map(([tab, b]) => [tab, Array.from(b)]));
  assert.ok(drawn.length >= 1);
  assert.deepEqual(drawn.at(-1), current());
  const count = drawn.length;
  layout.vfunc_allocate(container, box(26, 0, 435, 35));
  assert.equal(drawn.length, count); // nothing moved
  layout.vfunc_allocate(container, box(26, 0, 535, 35));
  assert.deepEqual(drawn.at(-1), current());
});

test("tabs that trade places, or a tab replaced by another as wide, are drawn again", () => {
  const { TabBarLayout, box } = load();
  const layout = new TabBarLayout();
  layout.overlap = 9;
  const { area, drawn } = drawingArea(layout);
  let tabs = [child(60, 100), child(60, 100)];
  const container = {
    get_children: () => [area, ...tabs],
    get_text_direction: () => 1,
    get_allocation_box: () => box(0, 0, 461, 35),
  };
  const current = () => new Map([...layout.tabBases].map(([tab, b]) => [tab, Array.from(b)]));
  layout.vfunc_allocate(container, box(26, 0, 435, 35));
  // the same boxes, the tabs swapped
  tabs = [tabs[1], tabs[0]];
  let count = drawn.length;
  layout.vfunc_allocate(container, box(26, 0, 435, 35));
  assert.equal(drawn.length, count + 1);
  assert.deepEqual(drawn.at(-1), current());
  // the same boxes, one tab another
  tabs = [tabs[0], child(60, 100)];
  count = drawn.length;
  layout.vfunc_allocate(container, box(26, 0, 435, 35));
  assert.equal(drawn.length, count + 1);
  assert.ok(drawn.at(-1).has(tabs[1]));
});
