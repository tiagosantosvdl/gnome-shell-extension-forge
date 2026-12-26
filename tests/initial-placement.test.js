const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function harness() {
  let time = 1000000;
  let nextSignal = 0;
  const timers = new Map();
  const calls = [];
  const errors = [];
  class Signals {
    constructor() {
      this.signals = new Map();
    }
    connect(name, callback) {
      const id = ++nextSignal;
      this.signals.set(id, { name, callback });
      return id;
    }
    disconnect(id) {
      this.signals.delete(id);
    }
    emit(name) {
      for (const signal of [...this.signals.values()])
        if (signal.name === name) signal.callback(this);
    }
  }
  class Actor extends Signals {
    get opacity() {
      return this.alpha ?? 255;
    }
    set opacity(value) {
      if (this.opacity === value) return;
      this.alpha = value;
      this.emit("notify::opacity");
    }
  }
  const wm = {
    enabled: true,
    ext: { settings: { get_boolean: () => wm.enabled } },
    focusMetaWindow: { id: "previous focus" },
    layouts: { profile: {} },
    launchPlacement: { waitingForIdentity: (window) => window.waitingForApp },
    isActiveWindowWorkspaceTiled: (window) => !window.skipped,
    isFloatingExempt: (window) => window.floating || !window.get_wm_class() || !window.get_title(),
    trackWindow(_display, window, state) {
      calls.push({ window, restore: state.restore, focusWindow: state.focusWindow });
      window.forgePendingFrame = { x: 0, y: 0, width: 800, height: 600 };
      return {};
    },
  };
  const context = vm.createContext({
    GLib: {
      get_monotonic_time: () => time,
      PRIORITY_DEFAULT: 0,
      SOURCE_CONTINUE: true,
      SOURCE_REMOVE: false,
      timeout_add(_priority, _delay, callback) {
        const id = ++nextSignal;
        timers.set(id, callback);
        return id;
      },
      Source: { remove: (id) => timers.delete(id) },
    },
    Meta: { WindowType: { NORMAL: 0 } },
    global: { display: {} },
    windowIdentity: (window) => window.identity,
    Logger: { error: (message) => errors.push(message) },
  });
  vm.runInContext(
    fs
      .readFileSync(path.join(__dirname, "../lib/extension/initial-placement.js"), "utf8")
      .replace(/^import .*;\n/gm, "")
      .replace(/^export /gm, "") + "\nglobalThis.InitialPlacement = InitialPlacement;",
    context
  );
  const placement = new context.InitialPlacement(wm);
  function window(identity = "editor") {
    return Object.assign(new Signals(), {
      identity,
      actor: new Actor(),
      frame: { x: 100, y: 100, width: 640, height: 480 },
      get_window_type() {
        return this.type || 0;
      },
      get_transient_for() {
        return this.transient;
      },
      get_compositor_private() {
        return this.actor;
      },
      get_frame_rect() {
        return this.frame;
      },
      get_wm_class() {
        return this.identity;
      },
      get_title() {
        return this.title ?? "Application";
      },
      allows_resize() {
        return !this.fixedSize;
      },
    });
  }
  function advance(ms = 16) {
    time += ms * 1000;
    for (const [id, callback] of [...timers]) if (!callback()) timers.delete(id);
  }
  return { wm, placement, calls, errors, window, advance, timers, Actor };
}

test("a known app is placed immediately and revealed only at its final geometry", () => {
  const h = harness();
  const window = h.window();
  const originalFocus = h.wm.focusMetaWindow;
  assert.equal(h.placement.windowCreated(window), true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].restore, true);
  assert.equal(h.calls[0].focusWindow, originalFocus);
  assert.equal(window.actor.opacity, 0);
  window.actor.opacity = 255; // Shell map animation must not expose the provisional size.
  assert.equal(window.actor.opacity, 0);
  h.advance();
  assert.equal(window.actor.opacity, 0);
  window.frame = { ...window.forgePendingFrame };
  h.advance();
  assert.equal(window.actor.opacity, 255);
  assert.equal(h.placement.windows.size, 0);
  assert.equal(window.signals.size, 0);
  assert.equal(window.actor.signals.size, 0);
  assert.equal(h.timers.size, 0);
});

test("a late identity stays outside the tree while other launches proceed independently", () => {
  const h = harness();
  const slow = h.window(null);
  h.placement.windowCreated(slow);
  h.advance(300);
  assert.equal(h.calls.length, 0);
  assert.equal(h.placement.waiting(slow), true);
  const fast = h.window("files");
  h.placement.windowCreated(fast);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].window, fast);
  h.wm.focusMetaWindow = fast;
  slow.identity = "editor";
  h.advance();
  assert.equal(h.calls.length, 2);
  assert.notEqual(h.calls[1].focusWindow, fast);
  slow.frame = { ...slow.forgePendingFrame };
  fast.frame = { ...fast.forgePendingFrame };
  h.advance();
  assert.equal(h.placement.windows.size, 0);
});

test("Shell launch matching can finish after the window class becomes available", () => {
  const h = harness();
  const window = h.window();
  window.waitingForApp = true;
  h.placement.windowCreated(window);
  h.advance(200);
  assert.equal(h.calls.length, 0);
  window.waitingForApp = false;
  h.advance();
  assert.equal(h.calls[0].restore, true);
  h.placement.disable();
});

test("an initially empty title can resolve without using Forge's temporary floating classification", () => {
  const h = harness();
  const window = h.window();
  window.title = "";
  h.placement.windowCreated(window);
  h.advance(200);
  assert.equal(h.calls.length, 0);
  window.title = "Ready";
  h.advance();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].restore, true);
  h.placement.disable();
});

test("fractional requested frames accept Mutter's integer coordinate rounding", () => {
  const h = harness();
  const window = h.window();
  h.placement.windowCreated(window);
  window.forgePendingFrame.width = 800.4;
  window.frame = { x: 0, y: 0, width: 800, height: 600 };
  h.advance();
  assert.equal(window.actor.opacity, 255);
  assert.equal(h.timers.size, 0);
});

test("unknown identities and unresponsive resize clients become visible within one second", () => {
  for (const identity of [null, "editor"]) {
    const h = harness();
    const window = h.window(identity);
    h.placement.windowCreated(window);
    h.advance(1000);
    assert.equal(window.actor.opacity, 255);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].restore, identity !== null);
    assert.equal(h.placement.windows.size, 0);
    window.identity = "editor";
    h.advance(1000);
    assert.equal(h.calls.length, 1); // No later relocation after fallback.
  }
});

test("dialogs, floating rules, skipped workspaces and disabled tiling are not staged", () => {
  for (const exemption of ["transient", "type", "floating", "skipped", "fixedSize", "disabled"]) {
    const h = harness();
    const window = h.window();
    if (exemption === "disabled") h.wm.enabled = false;
    else window[exemption] = 1;
    assert.equal(h.placement.windowCreated(window), false);
    assert.equal(window.actor.opacity, 255);
    assert.equal(window.signals.size, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("tracking errors release the actor even if the fallback also fails", () => {
  const h = harness();
  const window = h.window();
  h.wm.trackWindow = () => {
    throw new Error("Synthetic tracking failure");
  };
  h.placement.windowCreated(window);
  assert.equal(window.actor.opacity, 255);
  assert.equal(window.signals.size, 0);
  assert.equal(window.actor.signals.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.errors.length, 1);
});

test("a late floating rule or turning tiling off immediately releases a staged window", () => {
  for (const change of ["floating", "disabled"]) {
    const h = harness();
    const window = h.window(null);
    h.placement.windowCreated(window);
    if (change === "floating") {
      window.identity = "editor";
      window.floating = true;
    } else h.wm.enabled = false;
    h.advance();
    assert.equal(window.actor.opacity, 255);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].restore, false);
    assert.equal(h.timers.size, 0);
  }
});

test("a drag or monitor transition delays tree mutation but cannot hide a window indefinitely", () => {
  for (const operation of ["drag", "transition", "restore"]) {
    const h = harness();
    const window = h.window();
    const block = (value) => {
      h.wm.isDraggingWindow = operation === "drag" && value;
      h.wm.layouts.transitioning = operation === "transition" && value;
      h.wm.layouts.restoring = operation === "restore" && value;
    };
    block(true);
    h.placement.windowCreated(window);
    h.advance(1000);
    assert.equal(window.actor.opacity, 255);
    assert.equal(h.calls.length, 0);
    block(false);
    h.advance();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].restore, false);
    assert.equal(h.timers.size, 0);
  }
});

test("late actors are guarded on map, and closing or disabling cleans up every hold", () => {
  for (const cleanup of ["unmanaged", "destroy", "disable"]) {
    const h = harness();
    const window = h.window(null);
    window.actor = null;
    h.placement.windowCreated(window);
    window.actor = new h.Actor();
    h.placement.watchActor(window, window.actor);
    assert.equal(window.actor.opacity, 0);
    assert.equal(h.placement.windowCreated(window), true); // Repeated notification.
    if (cleanup === "disable") h.placement.disable();
    else if (cleanup === "unmanaged") window.emit("unmanaged");
    else window.actor.emit("destroy");
    h.advance();
    assert.equal(window.actor.opacity, 255);
    assert.equal(window.signals.size, 0);
    assert.equal(window.actor.signals.size, 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.placement.windows.size, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("an actor arriving after the deadline is tracked visibly without a second saved placement", () => {
  const h = harness();
  const window = h.window();
  window.actor = null;
  h.placement.windowCreated(window);
  h.advance(1000);
  assert.equal(h.calls.length, 0);
  window.actor = new h.Actor();
  h.placement.watchActor(window, window.actor);
  h.advance();
  assert.equal(window.actor.opacity, 255);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].restore, false);
  assert.equal(h.timers.size, 0);
});
