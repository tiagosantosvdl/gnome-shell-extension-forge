const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// TitleColours (lib/extension/title-colours.js) with GLib's timers, the screen and windows faked
function harness() {
  class Signals {
    constructor(props = {}) {
      Object.assign(this, props);
      this.handlers = new Map();
      this.sequence = 0;
    }
    connect(name, callback) {
      const id = ++this.sequence;
      this.handlers.set(id, { name, callback });
      return id;
    }
    disconnect(id) {
      this.handlers.delete(id);
    }
    emit(name) {
      for (const [id, entry] of [...this.handlers])
        if (this.handlers.has(id) && entry.name === name) entry.callback(this);
    }
    connected(name) {
      return [...this.handlers.values()].filter((entry) => entry.name === name).length;
    }
  }
  let now = 0;
  let source = 0;
  const timers = new Map();
  const workspace = {};
  const actors = [];
  const context = vm.createContext({
    GLib: {
      PRIORITY_DEFAULT: 0,
      SOURCE_REMOVE: false,
      timeout_add: (_, delay, callback) => {
        const id = ++source;
        timers.set(id, { at: now + delay, callback });
        return id;
      },
      Source: { remove: (id) => timers.delete(id) },
      get_monotonic_time: () => now * 1000,
    },
    global: {
      workspace_manager: { get_active_workspace: () => workspace },
      get_window_actors: () => actors,
    },
  });
  for (const [file, exports] of [
    ["mutter-safe.js", "isWindowAlive"],
    [
      "title-colours.js",
      "TitleColours, samplePoints, agreedColour, pickColour, onStageView, SAMPLE_COUNT, SAMPLE_DELAY, SAMPLE_INTERVAL, REDRAW_WAIT, FOLLOW_TIME, SETTLE_TIME",
    ],
  ]) {
    const code = fs
      .readFileSync(path.join(__dirname, "../lib/extension", file), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, "");
    vm.runInContext(`${code}\nObject.assign(globalThis, {${exports}});`, context);
  }

  // What the screen shows: each window's title bar colour in the focus state it last drew a frame
  // in (draw()), unless a test paints something else at a point
  const painted = new Map();
  const picks = [];
  let windowAt = () => null;
  // the points a screen shows (setView()); a pixel read anywhere else crashes the Shell
  let viewAt = () => true;
  const offViewPicks = [];
  // while held (hold()), the pixels being read come only once let go
  let held = null;
  const pick = async (x, y) => {
    picks.push([x, y]);
    if (!viewAt(x, y)) offViewPicks.push([x, y]);
    if (held) await held.promise;
    const at = painted.get(`${x},${y}`);
    if (at) return at;
    const window = windowAt(x, y);
    return window ? window.shows() : null;
  };
  const main = { overview: { visible: false }, sessionMode: { isLocked: false }, modalCount: 0 };
  const changes = [];
  const wm = { titleSampleGeometry: () => ({ radius: 12, inset: 2 }) };
  // org.gnome.desktop.interface
  const interfaceSettings = new Signals();
  const colours = new context.TitleColours(wm, {
    onChange: (window) => changes.push(window),
    pick,
    onView: (x, y) => viewAt(x, y),
    main,
    interfaceSettings,
  });

  function window({ focused, unfocused, x = 0, width = 800, appearsFocused = true }) {
    const actor = new Signals({
      visible: true,
      mapped: true,
      get_name: () => "actor",
      get_paint_opacity: () => 255,
      get_transformed_position: () => [x, 100],
      get_transformed_size: () => [width, 600],
    });
    const meta = new Signals({
      appears_focused: appearsFocused,
      minimized: false,
      colours: { focused, unfocused },
      // the focus state of the last frame drawn: until its app redraws, a window shows its old look
      drawnFocused: appearsFocused,
      shows() {
        return this.colours[this.drawnFocused ? "focused" : "unfocused"];
      },
      get_compositor_private: () => actor,
      get_frame_rect: () => ({ x, y: 100, width, height: 600 }),
      get_buffer_rect: () => ({ x, y: 100, width, height: 600 }),
      located_on_workspace: (ws) => ws === workspace,
    });
    actor.get_meta_window = () => meta;
    actors.push(actor);
    windowAt = (px, py) =>
      [...actors]
        .reverse()
        .map((a) => a.get_meta_window())
        .find((w) => {
          const r = w.get_frame_rect();
          return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
        }) ?? null;
    return { meta, actor };
  }

  /** Focus moves to `w` or away from it. */
  function focus(w, focused) {
    w.meta.appears_focused = focused;
    w.meta.emit("notify::appears-focused");
  }

  /** `w`'s app draws a frame, in its current focus state. */
  function draw(w) {
    w.meta.drawnFocused = w.meta.appears_focused;
    w.actor.emit("damaged");
  }

  /** `w`'s app draws a frame that still shows its look from before its focus changed. */
  function drawOld(w) {
    w.actor.emit("damaged");
  }

  /** Hold the pixels being read until the function returned is called. */
  function hold() {
    let release;
    held = { promise: new Promise((resolve) => (release = resolve)) };
    return () => {
      held = null;
      release();
    };
  }

  /** Let `ms` pass: due timers run in order, and the samples they start finish. */
  async function wait(ms) {
    const end = now + ms;
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0) break;
      const [id, timer] = due[0];
      timers.delete(id);
      now = timer.at;
      timer.callback();
    }
    now = end;
    await new Promise((resolve) => setImmediate(resolve));
  }

  return {
    context,
    colours,
    window,
    focus,
    draw,
    drawOld,
    hold,
    wait,
    picks,
    offViewPicks,
    setView: (at) => (viewAt = at),
    painted,
    changes,
    main,
    timers,
    interfaceSettings,
  };
}

const DARK = { red: 34, green: 34, blue: 38, alpha: 255 };
const LIGHT = { red: 240, green: 240, blue: 240, alpha: 255 };
const BLUE = { red: 0, green: 0, blue: 200, alpha: 255 };
const plain = (value) => (value ? JSON.parse(JSON.stringify(value)) : value);

test("points are sampled across the top edge, clear of the rounded corners", () => {
  const h = harness();
  const points = h.context
    .samplePoints({ x: 100, y: 50, width: 1000 }, { radius: 12, inset: 2 })
    .map((p) => [...p]);
  assert.equal(points.length, h.context.SAMPLE_COUNT);
  for (const [x, y] of points) {
    assert.equal(y, 52);
    assert.ok(x >= 100 + 12 && x <= 1100 - 12);
  }
  assert.deepEqual([...h.context.samplePoints({ x: 0, y: 0, width: 30 }, { radius: 12 })], []);
});

test("a colour counts when more than half the samples share it", () => {
  const h = harness();
  const agreed = (samples) => plain(h.context.agreedColour(samples, 5));
  assert.deepEqual(agreed([DARK, DARK, DARK, LIGHT, null]), DARK);
  assert.equal(agreed([DARK, DARK, LIGHT, LIGHT, null]), null);
  // within a few units they agree, as their average
  const near = { red: 36, green: 34, blue: 38, alpha: 255 };
  assert.deepEqual(agreed([DARK, near, DARK, LIGHT, LIGHT]), { ...DARK, red: 35 });
});

test("a window's tab takes the colour along its top once sampled", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  assert.equal(h.colours.colourFor(w.meta), null);
  h.colours.watch(w.meta);
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  assert.deepEqual(h.changes, [w.meta]);
});

test("each window keeps one colour with focus and one without", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  // focus leaves: until the window has redrawn, the colour known (the focused one) stays
  h.focus(w, false);
  assert.equal(h.changes.at(-1), w.meta); // shown at once
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  // the window redraws, and is sampled again
  h.draw(w);
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  await h.wait(1000);
  // focus comes back: the focused colour shows at once, without waiting for a sample
  const picks = h.picks.length;
  h.focus(w, true);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  assert.equal(h.picks.length, picks);
});

test("a window that does not redraw is sampled after a while anyway", async () => {
  const h = harness();
  h.colours.enable();
  // an app whose title bar looks the same with and without focus, and does not redraw
  const w = h.window({ focused: DARK, unfocused: DARK });
  h.colours.watch(w.meta);
  await h.wait(1000);
  const picks = h.picks.length;
  h.focus(w, false);
  await h.wait(h.context.REDRAW_WAIT - 10);
  assert.equal(h.picks.length, picks);
  await h.wait(20);
  assert.ok(h.picks.length > picks);
  assert.deepEqual(plain(h.colours.windows.get(w.meta).unfocused), DARK);
  // and once the sampling has ended, nothing is due
  await h.wait(h.context.FOLLOW_TIME);
  assert.equal(h.timers.size, 0);
});

test("an app slow to redraw is sampled once it does, even after the sampling has ended", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.focus(w, false);
  await h.wait(1500);
  assert.equal(h.timers.size, 0);
  h.draw(w);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  // then only its focus is followed
  await h.wait(h.context.FOLLOW_TIME);
  assert.equal(h.timers.size, 0);
  assert.equal(w.actor.connected("damaged"), 0);
});

test("a window whose tab is selected is sampled only once it has redrawn in its new focus state", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: BLUE, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  // another tab is selected: the window keeps its tab, is no longer sampled, and loses focus
  h.colours.retain(new Set(), new Set([w.meta]));
  h.focus(w, false);
  h.draw(w);
  await h.wait(1000);
  // its tab is selected again, with focus: its colour with focus shows at once...
  h.focus(w, true);
  h.colours.watch(w.meta);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  // ...and stays while the window still shows its look without focus, also past REDRAW_WAIT
  const picks = h.picks.length;
  await h.wait(h.context.REDRAW_WAIT + 100);
  assert.equal(h.picks.length, picks);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  // once it has redrawn, it is sampled within a frame
  h.draw(w);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.ok(h.picks.length > picks);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
});

test("when a selected window redraws in a new colour, its tab takes it within a frame", async () => {
  const h = harness();
  h.colours.enable();
  // its colour is known only without focus
  const w = h.window({ focused: BLUE, unfocused: LIGHT, appearsFocused: false });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.colours.retain(new Set(), new Set([w.meta]));
  h.focus(w, true);
  h.colours.watch(w.meta);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  await h.wait(100);
  h.draw(w);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
});

test("an app that fades between its colours is followed frame by frame to its last one", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  w.meta.colours.unfocused = { red: 120, green: 120, blue: 120, alpha: 255 }; // halfway
  h.focus(w, false);
  h.draw(w);
  await h.wait(50);
  assert.equal(plain(h.colours.colourFor(w.meta)).red, 120);
  w.meta.colours.unfocused = LIGHT;
  h.draw(w);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
});

test("frames that still show the old look do not replace the colour known", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: BLUE, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.colours.retain(new Set(), new Set([w.meta]));
  h.focus(w, false);
  h.draw(w);
  await h.wait(1000);
  // selected again, with focus: the app draws twice more in its old look before its new one
  const changes = h.changes.length;
  h.focus(w, true);
  h.colours.watch(w.meta);
  h.drawOld(w);
  await h.wait(60);
  h.drawOld(w);
  await h.wait(60);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  h.draw(w);
  await h.wait(h.context.SAMPLE_INTERVAL);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  assert.equal(h.changes.length, changes); // the tab never changed colour
});

test("an app that keeps drawing its old look past SETTLE_TIME takes its colour within SETTLE_TIME of showing it", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: BLUE, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.colours.retain(new Set(), new Set([w.meta]));
  h.focus(w, false);
  h.draw(w);
  await h.wait(1000);
  h.focus(w, true);
  h.colours.watch(w.meta);
  // its old look for 400 ms, then its look with focus, frame after frame
  for (let t = 0; t < 400; t += 16) {
    h.drawOld(w);
    await h.wait(16);
  }
  const shown = 400 + h.context.SETTLE_TIME + h.context.SAMPLE_DELAY + 16;
  for (let t = 400; t < shown; t += 16) {
    h.draw(w);
    await h.wait(16);
  }
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  for (let t = shown; t < h.context.FOLLOW_TIME + 100; t += 16) {
    h.draw(w);
    await h.wait(16);
  }
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  await h.wait(h.context.FOLLOW_TIME);
  assert.equal(h.timers.size, 0);
});

/**
 * A window whose tab is selected again without focus, a state whose colour is not known, before
 * it has redrawn: what it shows (its old look, DARK) is taken after REDRAW_WAIT.
 */
async function reselectedUnknown(h) {
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.colours.retain(new Set(), new Set([w.meta]));
  h.focus(w, false);
  h.colours.watch(w.meta);
  await h.wait(h.context.REDRAW_WAIT + 10);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  return w;
}

test("a frame drawn just before FOLLOW_TIME is still sampled", async () => {
  const h = harness();
  h.colours.enable();
  const w = await reselectedUnknown(h);
  // it redraws 10 ms before FOLLOW_TIME
  await h.wait(h.context.FOLLOW_TIME - h.context.REDRAW_WAIT - 20);
  h.draw(w);
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  assert.equal(h.timers.size, 0);
});

test("a frame drawn before FOLLOW_TIME while a sample is being taken is sampled after it", async () => {
  const h = harness();
  h.colours.enable();
  const w = await reselectedUnknown(h);
  // it redraws 40 ms before FOLLOW_TIME, and again while that frame is being sampled
  await h.wait(h.context.FOLLOW_TIME - h.context.REDRAW_WAIT - 50);
  h.draw(w);
  const release = h.hold();
  await h.wait(h.context.SAMPLE_DELAY);
  await h.wait(14);
  h.draw(w);
  await h.wait(20); // (past FOLLOW_TIME)
  release();
  await h.wait(1);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  w.meta.colours.unfocused = BLUE; // (what that second frame shows, read by the next sample)
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  assert.equal(h.timers.size, 0);
});

test("a window that keeps redrawing is sampled at most every SAMPLE_INTERVAL, until its colour is settled", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  const samples = () => h.picks.length / h.context.SAMPLE_COUNT;
  const frames = async (ms, draw = () => h.draw(w)) => {
    for (let t = 0; t < ms; t += 16) {
      draw();
      await h.wait(16);
    }
  };
  const bound = h.context.SETTLE_TIME / h.context.SAMPLE_INTERVAL + 3;
  // focus leaves, and its colour without focus is not known: sampled until SETTLE_TIME, then
  // once more at FOLLOW_TIME
  let before = samples();
  h.focus(w, false);
  await frames(h.context.FOLLOW_TIME + 100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
  assert.ok(samples() - before <= bound, `${samples() - before} samples`);
  before = samples();
  await frames(500);
  assert.equal(samples(), before);
  // focus comes back, to the colour known: one sample; a title change too
  h.focus(w, true);
  await frames(300);
  assert.equal(samples() - before, 1);
  w.meta.emit("notify::title");
  await frames(300);
  assert.equal(samples() - before, 2);
  // a colour that varies by a unit from frame to frame counts as one
  let odd = false;
  const flicker = () => {
    odd = !odd;
    w.meta.colours.unfocused = { ...BLUE, blue: BLUE.blue + (odd ? 1 : 0) };
    h.draw(w);
  };
  h.colours.windows.get(w.meta).unfocused = null; // (not known)
  before = samples();
  h.focus(w, false);
  await frames(h.context.FOLLOW_TIME + 100, flicker);
  assert.ok(samples() - before <= bound, `${samples() - before} samples`);
  assert.equal(plain(h.colours.colourFor(w.meta)).red, BLUE.red);
});

test("a window with no colour to be found is sampled twice, and again only once its look changes", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  // three of the five points show something else, each a different colour
  const points = h.context.samplePoints(w.meta.get_frame_rect(), { radius: 12, inset: 2 });
  // (none of them a colour of the window's own)
  const green = { red: 0, green: 200, blue: 0, alpha: 255 };
  [green, BLUE, { red: 200, green: 0, blue: 0, alpha: 255 }].forEach((colour, i) =>
    h.painted.set(`${points[i][0]},${points[i][1]}`, colour)
  );
  const samples = () => h.picks.length / h.context.SAMPLE_COUNT;
  // it keeps redrawing, and its tab is brought up to date with each frame
  const frames = async (ms) => {
    for (let t = 0; t < ms; t += 16) {
      h.draw(w);
      h.colours.watch(w.meta);
      await h.wait(16);
    }
  };
  h.colours.watch(w.meta);
  await frames(1000);
  assert.equal(samples(), 2);
  assert.equal(h.colours.colourFor(w.meta), null);
  h.focus(w, false);
  await frames(1000);
  assert.equal(samples(), 4);
});

test("a frame drawn while a sample is due is read by it; one drawn while it is being taken is sampled after it", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  const before = h.picks.length;
  h.focus(w, false);
  h.draw(w);
  h.draw(w);
  const release = h.hold();
  await h.wait(h.context.SAMPLE_DELAY);
  assert.equal(h.picks.length - before, 1); // its first pixel is being read
  h.draw(w);
  release();
  await h.wait(h.context.SAMPLE_INTERVAL + 10);
  assert.equal(h.picks.length - before, 2 * h.context.SAMPLE_COUNT);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), LIGHT);
});

test("a sample on the colour known ends the sampling, even with a frame drawn while it was taken", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.focus(w, false);
  h.draw(w);
  await h.wait(1000);
  const before = h.picks.length;
  h.focus(w, true);
  h.draw(w);
  const release = h.hold();
  await h.wait(h.context.SAMPLE_DELAY);
  h.draw(w);
  release();
  await h.wait(h.context.FOLLOW_TIME);
  assert.equal(h.picks.length - before, h.context.SAMPLE_COUNT);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
});

test("a sample being taken when focus changes is dropped", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.focus(w, false);
  h.draw(w);
  const release = h.hold();
  await h.wait(h.context.SAMPLE_DELAY);
  // focus comes back while the pixels without focus are read
  h.focus(w, true);
  release();
  await h.wait(1000);
  assert.equal(h.colours.windows.get(w.meta).unfocused ?? null, null);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
});

test("the windows of the other tabs are tracked for their focus, without being sampled", async () => {
  const h = harness();
  h.colours.enable();
  const shown = h.window({ focused: DARK, unfocused: LIGHT });
  const other = h.window({ focused: BLUE, unfocused: LIGHT, x: 900 });
  h.colours.watch(shown.meta);
  h.colours.retain(new Set([shown.meta]), new Set([shown.meta, other.meta]));
  await h.wait(1000);
  assert.equal(other.meta.connected("notify::appears-focused"), 1);
  assert.equal(other.meta.connected("notify::title"), 0);
  const picks = h.picks.length;
  // its focus changes: only its next frame is waited for
  h.focus(other, false);
  assert.equal(other.actor.connected("damaged"), 1);
  h.draw(other);
  assert.equal(other.actor.connected("damaged"), 0);
  await h.wait(1000);
  assert.equal(h.picks.length, picks);
  assert.equal(h.colours.colourFor(other.meta), null);
  assert.deepEqual(h.changes, [shown.meta]);
  // its tab goes away: nothing is followed for it any more
  h.colours.retain(new Set([shown.meta]), new Set([shown.meta]));
  assert.equal(other.meta.handlers.size, 0);
  assert.equal(other.actor.handlers.size, 0);
});

test("a tab switch, in the order Mutter and Forge go through it, samples only the new window's new frames", async () => {
  const h = harness();
  h.colours.enable();
  const a = h.window({ focused: DARK, unfocused: LIGHT, appearsFocused: false });
  const b = h.window({ focused: BLUE, unfocused: LIGHT, x: 900 });
  const tabs = new Set([a.meta, b.meta]);
  const samplesOf = (w) => {
    const { x, width } = w.meta.get_frame_rect();
    return h.picks.filter(([px]) => px >= x && px < x + width).length / h.context.SAMPLE_COUNT;
  };
  const switchTab = (from, to) => {
    // the old window loses focus first, while no window has it
    h.focus(from, false);
    // the new one's focus signal comes before its appears-focused changes: Forge renders, and
    // brings the tabs up to date
    h.colours.watch(to.meta);
    h.colours.retain(new Set([to.meta]), tabs);
    h.focus(to, true);
    h.colours.retain(new Set([to.meta]), tabs);
  };
  // b's tab is selected, with focus
  h.colours.watch(b.meta);
  h.colours.retain(new Set([b.meta]), tabs);
  await h.wait(1000);
  assert.equal(samplesOf(b), 1);
  // to a, whose colours are not known: nothing is sampled until it redraws
  switchTab(b, a);
  await h.wait(100);
  assert.deepEqual([samplesOf(a), samplesOf(b)], [0, 1]);
  h.draw(a);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.deepEqual(plain(h.colours.colourFor(a.meta)), DARK);
  await h.wait(1000);
  const sampled = samplesOf(a);
  // back to b: its colour with focus shows at once, and stays until b redraws, past REDRAW_WAIT
  switchTab(a, b);
  assert.deepEqual(plain(h.colours.colourFor(b.meta)), BLUE);
  await h.wait(h.context.REDRAW_WAIT + 100);
  assert.deepEqual([samplesOf(a), samplesOf(b)], [sampled, 1]);
  // its first frame is sampled once, on the colour known, and that is all
  h.draw(b);
  await h.wait(h.context.SAMPLE_DELAY);
  assert.equal(samplesOf(b), 2);
  assert.deepEqual(plain(h.colours.colourFor(b.meta)), BLUE);
  assert.equal(h.timers.size, 0);
  // neither was sampled without focus
  assert.equal(h.colours.windows.get(a.meta).unfocused ?? null, null);
  assert.equal(h.colours.windows.get(b.meta).unfocused ?? null, null);
});

test("without agreement, as with content at the top, the known colour stays", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  // three of the five points show something else, each a different colour
  const points = h.context.samplePoints(w.meta.get_frame_rect(), { radius: 12, inset: 2 });
  [LIGHT, BLUE, { red: 200, green: 0, blue: 0, alpha: 255 }].forEach((colour, i) =>
    h.painted.set(`${points[i][0]},${points[i][1]}`, colour)
  );
  h.colours.request(w.meta, false);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
});

test("a window covered at most of its points, hidden or under Shell UI is not sampled", async () => {
  for (const hide of [
    (h) => h.window({ focused: BLUE, unfocused: BLUE, x: 0, width: 800 }),
    (h, w) => (w.meta.minimized = true),
    (h) => (h.main.overview.visible = true),
    (h) => (h.main.modalCount = 1),
    // dimmed by a modal dialog (the Shell's WindowDimmer)
    (h, w) =>
      (w.actor.get_effect = (name) =>
        name === "gnome-shell-window-dimmer" ? { enabled: true } : null),
    // held transparent until it is in place, or fading in
    (h, w) => (w.actor.get_paint_opacity = () => 128),
    // drawn elsewhere or scaled, as while it opens
    (h, w) => (w.actor.get_transformed_position = () => [40, 100]),
    (h, w) => (w.actor.get_transformed_size = () => [700, 525]),
  ]) {
    const h = harness();
    h.colours.enable();
    const w = h.window({ focused: DARK, unfocused: LIGHT });
    hide(h, w);
    h.colours.watch(w.meta);
    await h.wait(1000);
    assert.equal(h.colours.colourFor(w.meta), null);
    assert.deepEqual(h.changes, []);
  }
});

// The window's five points along its top lie at x = 20, 210, 400, 590 and 780.

test("a window mostly off the screen is not read, and is sampled once enough of it is on", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  // a screen ending at x = 300 shows two of the five points
  h.setView((x) => x < 300);
  h.colours.watch(w.meta);
  await h.wait(100);
  assert.deepEqual(h.picks, []);
  assert.equal(h.colours.colourFor(w.meta), null);
  // the window comes three points onto the screen within a second: three points, which agree
  h.setView((x) => x < 500);
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  assert.ok(h.picks.length > 0);
  assert.deepEqual(h.offViewPicks, []);
});

test("points off the screen and covered points count together", async () => {
  for (const [view, sampled] of [
    // 20 and 210 off the screen, 780 covered: two points left
    [(x) => x >= 300, false],
    // 20 off the screen, 780 covered: three points left
    [(x) => x >= 100, true],
  ]) {
    const h = harness();
    h.colours.enable();
    const w = h.window({ focused: DARK, unfocused: LIGHT });
    h.window({ focused: BLUE, unfocused: BLUE, x: 700, width: 300 });
    h.setView(view);
    h.colours.watch(w.meta);
    await h.wait(1000);
    assert.deepEqual(plain(h.colours.colourFor(w.meta)), sampled ? DARK : null);
    if (sampled) assert.ok(h.picks.length > 0);
    else assert.deepEqual(h.picks, []);
    // neither the point off the screen nor the covered one is read
    assert.deepEqual(h.offViewPicks, []);
    assert.ok(h.picks.every(([x]) => x !== 780));
  }
});

test("a screen that goes while a window is read ends the sample; it is tried again", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  const release = h.hold();
  h.colours.watch(w.meta);
  await h.wait(20);
  assert.equal(h.picks.length, 1);
  // the screen goes while the first pixel is read: no other pixel is read
  h.setView(() => false);
  release();
  await h.wait(100);
  assert.equal(h.picks.length, 1);
  assert.equal(h.colours.colourFor(w.meta), null);
  // it comes back within a second: sampled again, with no change of the window's look
  h.setView(() => true);
  await h.wait(200);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  assert.deepEqual(h.offViewPicks, []);
});

/**
 * pickColour() with the Shell's screenshot and the stage faked; `views` are the screens, read as
 * clutter_stage_get_capture_final_size() does: FALSE when none shows any of the rectangle.
 */
function pickHarness(views, stage = null) {
  const { context } = harness();
  const reads = [];
  const asked = [];
  context.Mtk = {
    Rectangle: class {
      constructor(props) {
        Object.assign(this, props);
      }
    },
  };
  context.Shell = {
    Screenshot: class {
      pick_color(x, y, callback) {
        reads.push([x, y]);
        callback(this, {});
      }
      pick_color_finish() {
        return [true, DARK];
      }
    },
  };
  context.global.stage = stage ?? {
    get_capture_final_size(rect) {
      asked.push({ ...rect });
      const shown = views.filter(
        (v) =>
          rect.x < v.x + v.width &&
          rect.x + rect.width > v.x &&
          rect.y < v.y + v.height &&
          rect.y + rect.height > v.y
      );
      if (shown.length === 0) return [false, 0, 0, 0];
      const scale = Math.max(1, ...shown.map((v) => v.scale));
      return [true, Math.round(rect.width * scale), Math.round(rect.height * scale), scale];
    },
  };
  return { context, reads, asked };
}

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080, scale: 1 };

test("a pixel is read only where a screen shows it", async () => {
  const p = pickHarness([SCREEN]);
  assert.deepEqual(plain(await p.context.pickColour(10.4, 20.6)), DARK);
  // the Shell is asked about the 1×1 rectangle of the pixel that is read
  assert.deepEqual(p.asked, [{ x: 10, y: 21, width: 1, height: 1 }]);
  assert.deepEqual(p.reads, [[10, 21]]);
  for (const [x, y] of [
    [-1, 500],
    [1920, 500],
    [500, 1080],
    [500, -3],
  ])
    assert.equal(await p.context.pickColour(x, y), null);
  assert.deepEqual(p.reads, [[10, 21]]);
  // a screen beside the first one (no gap) shows the pixels past its edge
  const two = pickHarness([SCREEN, { ...SCREEN, x: 1920, scale: 2 }]);
  assert.deepEqual(plain(await two.context.pickColour(1920, 500)), DARK);
  assert.deepEqual(two.reads, [[1920, 500]]);
});

test("with no screen, or when the Shell cannot tell, no pixel is read", async () => {
  const stages = [
    null, // no screen at all
    {}, // no such call
    {
      get_capture_final_size() {
        throw new Error("no such call");
      },
    },
    // FALSE, whatever the sizes say (the Shell leaves them unset then)
    { get_capture_final_size: () => [false, 1, 1, 1] },
    { get_capture_final_size: () => [true, 0, 0, 1] },
    { get_capture_final_size: () => [true, 1, 1, 0] },
  ];
  for (const stage of stages) {
    const p = pickHarness([], stage);
    assert.equal(await p.context.pickColour(10, 20), null);
    assert.deepEqual(p.reads, []);
  }
});

test("a sample due before a focus change is dropped", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.focus(w, false);
  h.draw(w);
  // focus comes back before the sample is taken: the unfocused colour is never recorded as
  // the focused one, nor the other way round
  h.focus(w, true);
  w.meta.colours.focused = BLUE;
  h.draw(w);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
  w.meta.appears_focused = false;
  assert.equal(h.colours.colourFor(w.meta).red, BLUE.red); // still none sampled without focus
});

test("a closed window and a disabled preference leave nothing behind", async () => {
  const h = harness();
  h.colours.enable();
  const a = h.window({ focused: DARK, unfocused: LIGHT });
  const b = h.window({ focused: LIGHT, unfocused: DARK, x: 900 });
  h.colours.watch(a.meta);
  h.colours.watch(b.meta);
  a.meta.emit("unmanaged");
  assert.equal(a.meta.handlers.size, 0);
  assert.equal(a.actor.handlers.size, 0);
  await h.wait(1000);
  assert.equal(h.colours.colourFor(a.meta), null);
  assert.deepEqual(plain(h.colours.colourFor(b.meta)), LIGHT);
  h.colours.request(b.meta);
  h.colours.disable();
  assert.equal(h.timers.size, 0);
  assert.equal(b.meta.handlers.size, 0);
  assert.equal(b.actor.handlers.size, 0);
  assert.equal(h.colours.colourFor(b.meta), null);
  // and nothing is watched while disabled
  h.colours.watch(b.meta);
  assert.equal(b.meta.handlers.size, 0);
});

test("when the desktop turns light or dark, every colour is sampled again once its window redraws", async () => {
  const h = harness();
  h.colours.enable();
  const shown = h.window({ focused: DARK, unfocused: LIGHT });
  const hidden = h.window({ focused: DARK, unfocused: LIGHT, x: 900 });
  h.colours.watch(shown.meta);
  h.colours.watch(hidden.meta);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(hidden.meta)), DARK);
  // the apps recolour; one window is minimized meanwhile
  shown.meta.colours.focused = LIGHT;
  hidden.meta.colours.focused = BLUE;
  hidden.meta.minimized = true;
  h.interfaceSettings.emit("changed::color-scheme");
  // the colour known stays until the window has redrawn
  assert.deepEqual(plain(h.colours.colourFor(shown.meta)), DARK);
  h.draw(shown);
  await h.wait(100);
  assert.deepEqual(plain(h.colours.colourFor(shown.meta)), LIGHT);
  // the minimized window is sampled again once it shows and its tab is brought up to date
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(hidden.meta)), DARK);
  hidden.meta.minimized = false;
  h.colours.watch(hidden.meta);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(hidden.meta)), BLUE);
  // a theme change too; and nothing once disabled
  assert.equal(h.interfaceSettings.connected("changed::gtk-theme"), 1);
  h.colours.disable();
  assert.equal(h.interfaceSettings.handlers.size, 0);
});

test("a sample that fails leaves the window to be sampled again", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  const frame = w.meta.get_frame_rect;
  w.meta.get_frame_rect = () => {
    throw new Error("window going away");
  };
  h.colours.watch(w.meta);
  await h.wait(1000);
  assert.equal(h.colours.colourFor(w.meta), null);
  w.meta.get_frame_rect = frame;
  h.colours.watch(w.meta);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
});

test("a window whose tab stops showing its colour is no longer followed, and keeps its colours", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(1000);
  h.colours.retain(new Set());
  assert.equal(w.meta.handlers.size, 0);
  assert.equal(w.actor.handlers.size, 0);
  assert.equal(h.timers.size, 0);
  // nothing is sampled for it any more, not even after the desktop turns light or dark
  const picks = h.picks.length;
  h.interfaceSettings.emit("changed::color-scheme");
  w.meta.colours.focused = BLUE;
  h.colours.request(w.meta);
  await h.wait(1000);
  assert.equal(h.picks.length, picks);
  // selected again: its colour shows at once, and it is followed and sampled again
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  h.colours.watch(w.meta);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), DARK);
  assert.equal(w.meta.connected("notify::appears-focused"), 1);
  await h.wait(1000);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
});

test("the windows still shown stay followed; windows gone are forgotten", async () => {
  const h = harness();
  h.colours.enable();
  const kept = h.window({ focused: DARK, unfocused: LIGHT });
  const gone = h.window({ focused: LIGHT, unfocused: DARK, x: 900 });
  h.colours.watch(kept.meta);
  h.colours.watch(gone.meta);
  await h.wait(1000);
  gone.actor.get_name = () => {
    throw new Error("finalized");
  };
  h.colours.retain(new Set([kept.meta]));
  assert.equal(kept.meta.connected("notify::appears-focused"), 1);
  assert.equal(h.colours.windows.has(gone.meta), false);
  assert.equal(gone.meta.handlers.size, 0);
});

test("a title that keeps changing is sampled at most once a second, and once more after it stops", async () => {
  const h = harness();
  h.colours.enable();
  const w = h.window({ focused: DARK, unfocused: LIGHT });
  h.colours.watch(w.meta);
  await h.wait(3000);
  const picksPerSample = h.context.SAMPLE_COUNT;
  // a terminal that counts in its title, ten times a second, and draws each time
  h.picks.length = 0;
  for (let i = 0; i < 100; i++) {
    w.meta.emit("notify::title");
    h.draw(w);
    await h.wait(100);
  }
  assert.ok(h.picks.length > 0);
  assert.ok(h.picks.length <= 11 * picksPerSample * 2, `${h.picks.length} pixels read`);
  // the last title comes with another look
  await h.wait(3000);
  w.meta.emit("notify::title");
  await h.wait(100);
  w.meta.colours.focused = BLUE;
  w.meta.emit("notify::title");
  h.draw(w);
  await h.wait(3000);
  assert.deepEqual(plain(h.colours.colourFor(w.meta)), BLUE);
});

test("nothing waits for a title once its window is closed or no longer followed", async () => {
  for (const end of ["closed", "retained elsewhere", "disabled"]) {
    const h = harness();
    h.colours.enable();
    const w = h.window({ focused: DARK, unfocused: LIGHT });
    h.colours.watch(w.meta);
    await h.wait(3000);
    w.meta.emit("notify::title");
    w.meta.emit("notify::title");
    if (end === "closed") w.meta.emit("unmanaged");
    else if (end === "disabled") h.colours.disable();
    else h.colours.retain(new Set(), new Set([w.meta]));
    assert.equal(h.timers.size, 0, end);
  }
});
