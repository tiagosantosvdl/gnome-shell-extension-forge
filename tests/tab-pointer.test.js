const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// connectTabPointer() (lib/extension/tab-pointer.js) with a tab, its window, the Shell and Mutter
// faked. Clutter hands the tab each event before its icon's and title's buttons (captured-event);
// EVENT_STOP ends their click.
const PRESS = "press";
const RELEASE = "release";
const MOTION = "motion";
const PRIMARY = 1;
const MIDDLE = 2;
const SECONDARY = 3;
const BUTTON1 = 1 << 8;
const BUTTON3 = 1 << 10;
const THRESHOLD = 8;

function harness({ sprites = true, context: stageContext = true } = {}) {
  const calls = [];
  let modalCount = 0;
  const backend = sprites
    ? {
        get_sprite: (stage, event) => {
          calls.push(["sprite", stage, event]);
          return { spriteOf: event };
        },
      }
    : {};
  const stage = stageContext
    ? { get_context: () => ({ get_backend: () => backend }) }
    : {
        get_context: () => {
          throw new TypeError("not a function");
        },
      };
  const context = vm.createContext({
    Clutter: {
      EventType: {
        BUTTON_PRESS: PRESS,
        BUTTON_RELEASE: RELEASE,
        MOTION,
        ENTER: "enter",
        LEAVE: "leave",
        SCROLL: "scroll",
        TOUCH_BEGIN: "touch-begin",
      },
      BUTTON_PRIMARY: PRIMARY,
      BUTTON_MIDDLE: MIDDLE,
      BUTTON_SECONDARY: SECONDARY,
      ModifierType: { BUTTON1_MASK: BUTTON1, BUTTON3_MASK: BUTTON3 },
      EVENT_STOP: true,
      EVENT_PROPAGATE: false,
    },
    Graphene: {
      Point: class {
        constructor({ x, y }) {
          Object.assign(this, { x, y });
        }
      },
    },
    Meta: { GrabOp: { MOVING: "moving" }, WindowMenuType: { WM: "wm" } },
    Mtk: {
      Rectangle: class {
        constructor(props) {
          Object.assign(this, props);
        }
      },
    },
    St: { Settings: { get: () => ({ drag_threshold: THRESHOLD }) } },
    Main: {
      get modalCount() {
        return modalCount;
      },
    },
    global: {
      stage,
      window_manager: { emit: (...args) => calls.push(["emit", ...args]) },
    },
  });
  for (const [file, exports] of [
    ["mutter-safe.js", "isWindowAlive, safeActivate, safeRaise"],
    ["tab-pointer.js", "connectTabPointer"],
  ]) {
    const code = fs
      .readFileSync(path.join(__dirname, "../lib/extension", file), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, "");
    vm.runInContext(`${code}\nObject.assign(globalThis, {${exports}});`, context);
  }

  function window({ alive = true, begins = true } = {}) {
    const actor = { get_name: () => "actor" };
    const meta = {
      get_compositor_private: () => (alive ? actor : null),
      activate: (time) => calls.push(["activate", meta, time]),
      raise: () => calls.push(["raise", meta]),
      begin_grab_op: (...args) => {
        calls.push(["grab", meta, ...args]);
        return begins;
      },
    };
    return meta;
  }
  function tab(target) {
    const handlers = new Map();
    const actor = {
      connect: (name, callback) => {
        if (!handlers.has(name)) handlers.set(name, []);
        handlers.get(name).push(callback);
        return handlers.size;
      },
    };
    context.connectTabPointer(actor, target);
    assert.equal(handlers.get("captured-event").length, 1);
    return {
      send: (event) => handlers.get("captured-event")[0](actor, event),
      destroy: () => handlers.get("destroy").forEach((callback) => callback(actor)),
    };
  }
  return {
    calls,
    stage,
    window,
    tab,
    setModal: (count) => (modalCount = count),
    grabs: () => calls.filter((call) => call[0] === "grab"),
    menus: () => calls.filter((call) => call[0] === "emit"),
  };
}

function event(type, { x = 0, y = 0, button = 0, state = 0, time = 0 } = {}) {
  return {
    type: () => type,
    get_button: () => button,
    get_coords: () => [x, y],
    get_state: () => state,
    get_time: () => time,
  };
}
const press = (x, y, button = PRIMARY, time = 1) => event(PRESS, { x, y, button, time });
const move = (x, y, state = BUTTON1, time = 2) => event(MOTION, { x, y, state, time });
const release = (x, y, button = PRIMARY) => event(RELEASE, { x, y, button });

test("a tab dragged past the drag threshold moves its window, from where it was pressed", () => {
  for (const [dx, dy] of [
    [THRESHOLD + 1, 0],
    [-(THRESHOLD + 1), 0],
    [0, THRESHOLD + 1],
    [0, -(THRESHOLD + 1)],
  ]) {
    const h = harness();
    const meta = h.window();
    const tab = h.tab({ window: () => meta, draggable: true });
    // the press and short moves are the click's: the tab's buttons get them
    assert.equal(tab.send(press(100, 10)), false);
    assert.equal(tab.send(move(100 + THRESHOLD, 10 - THRESHOLD)), false);
    assert.deepEqual(h.grabs(), []);
    // past the threshold the window moves as from its title bar, and no click follows
    const passed = move(100 + dx, 10 + dy, BUTTON1, 7);
    assert.equal(tab.send(passed), true);
    assert.equal(h.grabs().length, 1);
    const [, window, op, sprite, time, from] = h.grabs()[0];
    assert.equal(window, meta);
    assert.equal(op, "moving");
    // the sprite of the event that started it, the time of that event, and the press point
    assert.deepEqual(
      h.calls.filter((call) => call[0] === "sprite"),
      [["sprite", h.stage, passed]]
    );
    assert.equal(sprite.spriteOf, passed);
    assert.equal(time, 7);
    assert.deepEqual({ ...from }, { x: 100, y: 10 });
    // Mutter has the pointer from here: no second move starts
    assert.equal(tab.send(move(150, 60)), false);
    assert.equal(h.grabs().length, 1);
    assert.deepEqual(h.menus(), []);
  }
});

test("a press let go without a drag is left to the tab's click", () => {
  const h = harness();
  const meta = h.window();
  const tab = h.tab({ window: () => meta, draggable: true });
  assert.equal(tab.send(press(100, 10)), false);
  assert.equal(tab.send(move(104, 12)), false);
  assert.equal(tab.send(release(104, 12)), false);
  assert.deepEqual(h.calls, []);
});

test("crossing between a tab's icon and title keeps its drag", () => {
  const h = harness();
  const meta = h.window();
  const tab = h.tab({ window: () => meta, draggable: true });
  tab.send(press(100, 10));
  for (const type of ["leave", "enter", "scroll", "touch-begin"])
    assert.equal(tab.send(event(type, { x: 103, y: 10 })), false);
  assert.equal(tab.send(move(120, 10)), true);
  assert.equal(h.grabs().length, 1);
});

test("a release, a release the tab did not see, or the tab's end ends its press", () => {
  const ends = {
    release: (tab) => tab.send(release(101, 10)),
    "lost release": (tab) => assert.equal(tab.send(move(140, 10, 0)), false),
    destroy: (tab) => tab.destroy(),
  };
  for (const [name, end] of Object.entries(ends)) {
    const h = harness();
    const meta = h.window();
    const tab = h.tab({ window: () => meta, draggable: true });
    tab.send(press(100, 10));
    end(tab);
    assert.equal(tab.send(move(140, 10)), false, name);
    assert.deepEqual(h.grabs(), [], name);
  }
});

test("a window whose move began is raised (Mutter does it only with raise-on-click)", () => {
  for (const begins of [true, false]) {
    const h = harness();
    const meta = h.window({ begins });
    const tab = h.tab({ window: () => meta, draggable: true });
    tab.send(press(100, 10));
    tab.send(move(140, 10));
    assert.deepEqual(
      h.calls.filter((call) => call[0] !== "sprite").map((call) => call.slice(0, 2)),
      begins
        ? [
            ["grab", meta],
            ["raise", meta],
          ]
        : [["grab", meta]]
    );
  }
});

test("a move that cannot begin still ends the click, and is not tried again", () => {
  const h = harness();
  const meta = h.window({ begins: false });
  const tab = h.tab({ window: () => meta, draggable: true });
  tab.send(press(100, 10));
  assert.equal(tab.send(move(120, 10)), true);
  assert.equal(tab.send(move(130, 10)), false);
  assert.equal(h.grabs().length, 1);
});

test("a split's tab is not dragged, nor any tab before GNOME 49", () => {
  const cases = {
    "a split's tab": { harness: {}, draggable: false },
    "no sprites (GNOME 47 and 48)": { harness: { sprites: false }, draggable: true },
    "no stage context (GNOME 45 and 46)": { harness: { context: false }, draggable: true },
  };
  for (const [name, { harness: options, draggable }] of Object.entries(cases)) {
    const h = harness(options);
    const meta = h.window();
    const tab = h.tab({ window: () => meta, draggable });
    tab.send(press(100, 10));
    // (the drag is the click's, which ignores it)
    assert.equal(tab.send(move(140, 10)), false, name);
    assert.deepEqual(h.calls, [], name);
  }
});

test("a closed window is not moved and opens no menu", () => {
  for (const meta of [null, harness().window({ alive: false })]) {
    const h = harness();
    const tab = h.tab({ window: () => meta, draggable: true });
    tab.send(press(100, 10));
    tab.send(move(140, 10));
    assert.equal(tab.send(press(100, 10, SECONDARY)), false);
    assert.deepEqual(h.calls, []);
  }
});

test("a right press focuses the tab's window and opens its window menu there, once", () => {
  const h = harness();
  const meta = h.window();
  const tab = h.tab({ window: () => meta, draggable: true });
  assert.equal(tab.send(press(100.7, 10.2, SECONDARY, 9)), true);
  // focused first, as a right click on a title bar focuses its window, then the Shell's menu
  // opens at the pointer: the signal Mutter emits for a title bar
  assert.deepEqual(
    h.calls.map((call) => call.slice(0, 2)),
    [
      ["activate", meta],
      ["emit", "show-window-menu"],
    ]
  );
  assert.equal(h.calls[0][2], 9);
  const [, , window, type, rect] = h.calls[1];
  assert.equal(window, meta);
  assert.equal(type, "wm");
  assert.deepEqual({ ...rect }, { x: 100, y: 10, width: 1, height: 1 });
  // its release and a move with it held change nothing more
  assert.equal(tab.send(move(140, 10, BUTTON3)), false);
  assert.equal(tab.send(release(140, 10, SECONDARY)), false);
  assert.equal(h.calls.length, 2);
});

test("the primary and middle buttons open no menu", () => {
  const h = harness();
  const meta = h.window();
  const tab = h.tab({ window: () => meta, draggable: true });
  tab.send(press(100, 10));
  tab.send(release(100, 10));
  assert.equal(tab.send(press(100, 10, MIDDLE)), false);
  tab.send(release(100, 10, MIDDLE));
  assert.deepEqual(h.calls, []);
});

test("a split's tab opens the menu of the window it shows", () => {
  const h = harness();
  const [first, second] = [h.window(), h.window()];
  let shown = first;
  const tab = h.tab({ window: () => shown });
  tab.send(press(100, 10, SECONDARY));
  shown = second;
  tab.send(press(100, 10, SECONDARY));
  assert.deepEqual(
    h.menus().map((call) => call[2]),
    [first, second]
  );
});

test("nothing happens while a Shell modal holds the pointer", () => {
  const h = harness();
  const meta = h.window();
  const tab = h.tab({ window: () => meta, draggable: true });
  h.setModal(1);
  assert.equal(tab.send(press(100, 10)), false);
  assert.equal(tab.send(move(140, 10)), false);
  assert.equal(tab.send(press(100, 10, SECONDARY)), false);
  // and a modal that comes while the button is down ends the press
  h.setModal(0);
  tab.send(press(100, 10));
  h.setModal(1);
  assert.equal(tab.send(move(140, 10)), false);
  h.setModal(0);
  assert.equal(tab.send(move(150, 10)), false);
  assert.deepEqual(h.calls, []);
});
