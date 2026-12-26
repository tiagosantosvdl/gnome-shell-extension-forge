const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function harness(workspaceCount = 3) {
  class Actor {
    constructor() {
      this.children = [];
    }
    contains(actor) {
      return this.children.includes(actor);
    }
    get_parent() {
      return this.parent;
    }
    add_child(actor) {
      actor.parent?.remove_child(actor);
      this.children.push(actor);
      actor.parent = this;
    }
    remove_child(actor) {
      this.children.splice(this.children.indexOf(actor), 1);
      actor.parent = null;
    }
    remove_all_children() {
      for (const child of [...this.children]) this.remove_child(child);
    }
    hide() {}
    connect() {
      return 1;
    }
    add_style_pseudo_class() {}
    get_name() {
      return "test-window";
    }
    set_size(width, height) {
      this.width = width;
      this.height = height;
    }
    set_position(x, y) {
      this.x = x;
      this.y = y;
    }
    destroy() {
      this.destroyed = true;
      for (const child of [...this.children]) child.destroy();
      this.parent?.remove_child(this);
    }
  }
  const timers = new Map();
  let source = 0;
  let contents;
  const errors = [];
  const calls = [];
  const diagnostics = [];
  let now = 100000;
  class TestDate extends Date {
    static now() {
      return now;
    }
  }
  const workspaces = Array.from({ length: workspaceCount }, (_, index) => ({
    index: () => index,
    get_work_area_for_monitor: (index) => ({
      width: monitors[index].width,
      height: monitors[index].height,
    }),
  }));
  let monitors = [];
  const workspaceManager = {
    get_n_workspaces: () => workspaces.length,
    get_workspace_by_index: (index) => workspaces[index],
  };
  class IOError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
    matches(_domain, code) {
      return this.code === code;
    }
  }
  const IOErrorEnum = { NOT_FOUND: "not found", EXISTS: "exists", CANCELLED: "cancelled" };
  // The disk: `disk.finish()` ends the write under way (at once, unless `disk.slow`)
  const disk = { slow: false, loads: 0, writes: 0, blocking: 0, finish: null };
  const file = {
    query_info: () => {
      if (contents === undefined) throw new IOError(IOErrorEnum.NOT_FOUND);
      return { get_size: () => disk.size ?? contents.length };
    },
    load_contents: () => {
      disk.loads++;
      if (contents === undefined) throw new IOError(IOErrorEnum.NOT_FOUND);
      return [true, new TextEncoder().encode(contents)];
    },
    get_parent: () => ({ get_path: () => "/tmp/forge-test/forge" }),
    replace_contents: (value) => {
      disk.blocking++;
      contents = value;
    },
    replace_async: (_etag, _backup, _flags, _priority, _cancellable, callback) => {
      disk.writes++;
      let text = "";
      const stream = {
        write_bytes_async: (bytes, _priority, cancellable, done) => {
          if (!cancellable.cancelled) text += new TextDecoder().decode(bytes.data);
          done(stream, { cancellable, size: bytes.data.length });
        },
        write_bytes_finish: ({ cancellable, size }) => {
          if (cancellable.cancelled) throw new IOError(IOErrorEnum.CANCELLED);
          return size;
        },
        close_async: (_priority, cancellable, done) => {
          if (!cancellable.cancelled) contents = text;
          done(stream, { cancellable });
        },
        close_finish: ({ cancellable }) => {
          if (cancellable.cancelled) throw new IOError(IOErrorEnum.CANCELLED);
          return true;
        },
      };
      disk.finish = () => {
        disk.finish = null;
        callback(file, stream);
      };
      if (!disk.slow) disk.finish();
    },
    replace_finish: (stream) => stream,
  };
  const context = vm.createContext({
    TextDecoder,
    TextEncoder,
    Date: TestDate,
    production: false,
    GObject: { Object: class {}, registerClass() {} },
    Utils: {
      createEnum: (names) => Object.fromEntries(names.map((name) => [name, name])),
      orientationFromLayout: (layout) => (layout === "HSPLIT" ? "HORIZONTAL" : "VERTICAL"),
    },
    Window: {
      WINDOW_MODES: { TILE: "TILE", FLOAT: "FLOAT", GRAB_TILE: "GRAB_TILE", DEFAULT: "DEFAULT" },
    },
    Logger: {
      debug: (value) => diagnostics.push(value),
      info() {},
      warn() {},
      error: (value) => errors.push(value),
    },
    St: { Bin: Actor, BoxLayout: Actor, DrawingArea: Actor, Widget: Actor },
    Clutter: { BoxLayout: class {} },
    Main: {
      layoutManager: {
        get monitors() {
          return monitors;
        },
      },
    },
    global: {
      window_group: new Actor(),
      workspace_manager: workspaceManager,
      display: {
        get_workspace_manager: () => workspaceManager,
        get_n_monitors: () => monitors.length,
        get_monitor_geometry: (index) => monitors[index],
        get_primary_monitor: () => monitors.find((monitor) => monitor.primary).index,
      },
    },
    Gio: {
      File: { new_for_path: () => file },
      IOErrorEnum,
      Cancellable: class {
        cancel() {
          this.cancelled = true;
        }
        is_cancelled() {
          return !!this.cancelled;
        }
      },
      FileCreateFlags: { NONE: 0, PRIVATE: 1, REPLACE_DESTINATION: 2 },
      FileQueryInfoFlags: { NONE: 0 },
      DBusCallFlags: { NONE: 0 },
      DBus: { session: { call: (...args) => calls.push(args.at(-1)) } },
    },
    GLib: {
      get_user_state_dir: () => "/tmp/forge-test",
      mkdir_with_parents: () => 0,
      Bytes: class {
        constructor(data) {
          this.data = data;
        }
        get_size() {
          return this.data.length;
        }
      },
      PRIORITY_DEFAULT: 0,
      SOURCE_REMOVE: false,
      timeout_add: (_, delay, callback) => {
        const id = ++source;
        timers.set(id, callback);
        return id;
      },
      Source: { remove: (id) => timers.delete(id) },
    },
  });
  for (const file of [
    "extension/mutter-safe.js",
    "extension/tab-bar-layout.js",
    "extension/tab-shapes.js",
    "extension/tab-bar.js",
    "extension/tab-pointer.js",
    "extension/tree.js",
    "shared/layout-state.js",
    "shared/file-writer.js",
    "extension/layout-diagnostics.js",
    "extension/layouts.js",
  ]) {
    const code = fs
      .readFileSync(path.join(__dirname, "../lib", file), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, "");
    vm.runInContext(code, context);
  }
  vm.runInContext(
    "Object.assign(globalThis, { Tree, Node, Layouts, NODE_TYPES, LAYOUT_TYPES, configurationKey });",
    context
  );
  const settings = { get_boolean: () => true };
  const wm = {
    ext: { settings },
    bindWorkspaceSignals() {},
    determineSplitLayout: () => "HSPLIT",
    trackCurrentWindows() {},
    focusMetaWindow: null,
    calculateGaps: () => 0,
    floatingWindow: (node) => node.isFloat(),
    renderTree() {
      controller.rendered();
    },
  };
  const tree = new context.Tree(wm);
  wm.tree = tree;
  const controller = new context.Layouts(wm);
  function activate(ids, width = 2500) {
    monitors = ids.map((id, index) => ({
      id,
      index,
      primary: index === 0,
      x: index * width,
      y: 0,
      width,
      height: 1200,
    }));
    controller.activate(monitors);
    assert.deepEqual(errors, []);
  }
  let sequence = 0;
  function add(key, monitor = 0, workspace = 0) {
    const stableSequence = sequence++;
    const window = {
      minimized: false,
      is_above: () => false,
      is_maximized: () => false,
      get_wm_class: () => key,
      get_stable_sequence: () => stableSequence,
      get_monitor: () => monitor,
      get_workspace: () => workspaces[workspace],
      get_min_size: () => [true, 300, 200],
      change_workspace: (ws) => {
        workspace = ws.index();
      },
      move_to_monitor: (index) => {
        monitor = index;
      },
    };
    const actor = new Actor();
    window.get_compositor_private = () => actor;
    const node = Object.create(context.Node.prototype);
    Object.assign(node, {
      _type: "WINDOW",
      _data: window,
      _nodes: [],
      _actor: actor,
      mode: "TILE",
      percent: 0,
      settings,
      tab: new Actor(),
    });
    tree.findNode(`mo${monitor}ws${workspace}`).appendChild(node);
    return node;
  }
  function saved(id, workspace, ...keys) {
    return {
      monitors: [
        {
          id,
          workspaces: [
            {
              index: workspace,
              updatedAt: 1000,
              placements: Object.fromEntries(keys.map((key) => [key, 1000])),
              tree: { layout: "TABBED", children: keys.map((key) => ({ key })) },
            },
          ],
        },
      ],
    };
  }
  function location(node) {
    return [node.nodeValue.get_monitor(), node.nodeValue.get_workspace().index()];
  }
  return {
    context,
    controller,
    tree,
    wm,
    activate,
    add,
    saved,
    location,
    errors,
    timers,
    calls,
    diagnostics,
    workspaces,
    time: (value) => {
      now = value;
    },
    reload: () => new context.Layouts(wm),
    contents: () => contents,
    disk,
  };
}

function openingHarness() {
  const h = harness();
  h.activate(["A", "B"]);
  vm.runInContext(
    fs
      .readFileSync(path.join(__dirname, "../lib/extension/window.js"), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, "") + "\nglobalThis.WindowManager = WindowManager;",
    h.context
  );
  Object.setPrototypeOf(h.wm, h.context.WindowManager.prototype);
  h.wm.layouts = h.controller;
  h.wm._validWindow = () => true;
  h.wm.isFloatingExempt = () => false;
  h.wm.isActiveWindowWorkspaceTiled = () => true;
  h.wm.updateDecorationLayout = () => {};
  h.wm.updateBorderLayout = () => {};
  h.wm.renderTree = h.context.WindowManager.prototype.renderTree;
  h.wm.queueEvent = () => assert.fail("Initial placement must not queue a provisional render");
  // Replace window-tab widgets, retaining the production tree insertion,
  // auto-splitting, saved-group restoration and render/idle scheduling.
  h.context.Node.prototype._initMetaWindow = () => {};
  h.context.Node.prototype._createWindowTab = () => {};
  let idle = 10000;
  h.context.GLib.idle_add = (_priority, callback) => {
    h.timers.set(++idle, callback);
    return idle;
  };
  h.renders = [];
  h.tree.render = () => h.renders.push(h.controller.capture());
  h.flushRender = () => {
    for (const [id, callback] of [...h.timers]) {
      if (id <= 10000) continue;
      h.timers.delete(id);
      callback();
    }
  };
  h.open = (key, focus, restore = true) => {
    const prepared = h.add(key);
    prepared.parentNode.removeChild(prepared);
    const window = prepared.nodeValue;
    const actor = prepared.actor;
    actor.actorSignals = [];
    actor.border = {};
    Object.assign(window, {
      get_title: () => "Test application",
      get_window_type: () => 0,
      get_compositor_private: () => actor,
      make_above() {},
      unmake_above() {},
      windowSignals: [],
    });
    h.tree.attachNode = focus;
    h.wm.focusMetaWindow = window; // Focus can already have changed to the new window.
    return h.wm.trackWindow(null, window, { focusWindow: focus.nodeValue, restore });
  };
  return h;
}

test("a new window joins its saved group before the first render without changing neighbouring shares", () => {
  const h = openingHarness();
  const editor = h.add("editor");
  const files = h.add("files");
  h.controller.profile = h.saved("A", 0, "editor", "calendar", "files");
  h.controller.profile.monitors[0].workspaces[0].tree = {
    layout: "HSPLIT",
    children: [
      { layout: "TABBED", children: [{ key: "editor" }, { key: "calendar" }] },
      { key: "files" },
    ],
  };
  h.controller.apply();
  const group = editor.parentNode;
  const monitor = files.parentNode;
  group.percent = 0.65;
  files.percent = 0.35;
  const opened = h.open("calendar", files);
  assert.equal(opened.parentNode, group);
  assert.equal(editor.parentNode, group);
  assert.equal(files.parentNode, monitor);
  assert.deepEqual([group.percent, files.percent], [0.65, 0.35]);
  assert.equal(h.controller.restoreSource, 0);
  assert.equal(h.controller.pendingWindows.size, 0);
  assert.equal(h.renders.length, 0);
  h.wm.renderTree("focus", true);
  h.flushRender();
  assert.equal(h.renders.length, 1);
  assert.deepEqual([group.percent, files.percent], [0.65, 0.35]);
  assert.deepEqual(h.errors, []);
});

test("another window of a live app joins its existing slot before rendering", () => {
  const h = openingHarness();
  const editor = h.add("editor");
  const files = h.add("files");
  editor.percent = 0.6;
  files.percent = 0.4;
  const monitor = files.parentNode;
  const opened = h.open("editor", files);
  assert.equal(opened.parentNode, editor.parentNode);
  assert.equal(opened.parentNode.layout, "TABBED");
  assert.equal(opened.parentNode.parentNode, monitor);
  assert.deepEqual([opened.parentNode.percent, files.percent], [0.6, 0.4]);
  h.flushRender();
  assert.equal(h.renders.length, 1);
  assert.deepEqual(h.errors, []);
});

test("an unsaved app auto-splits the original focused tile and renders that final split once", () => {
  const h = openingHarness();
  const editor = h.add("editor");
  const files = h.add("files");
  editor.percent = 0.6;
  files.percent = 0.4;
  files.nodeValue.get_frame_rect = () => ({ x: 0, y: 0, width: 800, height: 1200 });
  const monitor = files.parentNode;
  const opened = h.open("new-app", files);
  assert.equal(opened.parentNode, files.parentNode);
  assert.equal(opened.parentNode.layout, "VSPLIT");
  assert.equal(opened.parentNode.parentNode, monitor);
  assert.deepEqual([editor.percent, opened.parentNode.percent], [0.6, 0.4]);
  h.flushRender();
  assert.equal(h.renders.length, 1);
  assert.deepEqual(h.errors, []);
});

test("turning tiling off before fallback keeps the new window floating and preserves existing shares", () => {
  const h = openingHarness();
  const editor = h.add("editor");
  const files = h.add("files");
  editor.percent = 0.6;
  files.percent = 0.4;
  const monitor = files.parentNode;
  h.wm.ext.settings.get_boolean = (key) => key !== "tiling-mode-enabled";
  const timersBefore = [...h.timers.keys()];
  const opened = h.open("new-app", files, false);
  assert.equal(opened.isFloat(), true);
  assert.equal(files.parentNode, monitor);
  assert.deepEqual([editor.percent, files.percent], [0.6, 0.4]);
  assert.equal(h.controller.pendingWindows.size, 0);
  assert.deepEqual([...h.timers.keys()], timersBefore);
  assert.deepEqual(h.errors, []);
});

test("immediate placement leaves other unresolved windows pending instead of forcing their fallback", () => {
  const h = harness();
  h.activate(["A"]);
  const editor = h.add("editor");
  h.controller.profile = h.saved("A", 0, "editor", "calendar");
  h.controller.apply();
  const unresolved = h.add(null);
  unresolved.mode = "FLOAT";
  h.controller.windowTracked(unresolved.nodeValue);
  const timer = h.controller.restoreSource;
  const calendar = h.add("calendar");
  h.controller.windowTracked(calendar.nodeValue, true);
  assert.equal(editor.parentNode, calendar.parentNode);
  assert.equal(h.controller.pendingWindows.size, 1);
  assert.equal(h.controller.pendingWindows.has(unresolved.nodeValue), true);
  assert.equal(h.controller.restoreSource, timer);
  assert.deepEqual(h.errors, []);
});

test("reconnecting arbitrary monitor sets restores monitor, workspace and grouping", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const teams = h.add("teams", 1, 2);
  const calendar = h.add("calendar", 1, 2);
  const editor = h.add("code", 0, 1);
  h.controller.profile = {
    monitors: [
      ...h.saved("A", 1, "code").monitors,
      ...h.saved("B", 2, "teams", "calendar").monitors,
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  const original = JSON.parse(JSON.stringify(h.controller.state.monitors));
  h.activate(["C"], 700);
  assert.deepEqual(h.location(teams), [0, 2]);
  assert.deepEqual(h.location(editor), [0, 1]);
  h.activate(["B", "A"]);
  assert.deepEqual(h.location(teams), [0, 2]);
  assert.deepEqual(h.location(calendar), [0, 2]);
  assert.equal(teams.parentNode, calendar.parentNode);
  assert.equal(teams.parentNode.layout, "TABBED");
  assert.deepEqual(h.location(editor), [1, 1]);
  const restored = JSON.parse(JSON.stringify(h.controller.state.monitors));
  for (const id of ["A", "B"]) assert.deepEqual(restored[id], original[id]);
});

test("display reconfiguration moves saved groups from unavailable workspaces to the last workspace", () => {
  const h = harness(2);
  h.activate(["A"]);
  const node = h.add("teams");
  h.controller.profile = h.saved("A", 7, "teams");
  h.controller.apply({ relocate: true });
  assert.deepEqual(h.location(node), [0, 1]);
  assert.equal(h.tree.nodeWindows.length, 1);
});

test("workspace removal renumbers saved slots in every monitor configuration", () => {
  const h = harness();
  h.activate(["A"]);
  h.controller.profile = h.saved("A", 2, "teams");
  h.controller.state.monitors.A = h.controller.profile.monitors[0];
  h.controller.state.monitors.B = h.saved("B", 2, "calendar").monitors[0];
  h.workspaces.pop();
  h.controller.workspaceRemoved(1);
  assert.equal(h.controller.profile.monitors[0].workspaces[0].index, 1);
  assert.equal(h.controller.state.monitors.B.workspaces[0].index, 1);
});

test("tabbed groups retain their remembered split direction across persistence and restoration", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("teams");
  h.add("calendar");
  h.controller.profile = h.saved("A", 0, "teams", "calendar");
  h.controller.profile.monitors[0].workspaces[0].tree.splitLayout = "VSPLIT";
  h.controller.apply();
  h.controller.rendered();
  h.controller.write();
  const restored = h.reload();
  assert.equal(
    restored.state.monitors.A.workspaces.find((ws) => ws.index === 0).tree.splitLayout,
    "VSPLIT"
  );
  const group = h.tree.nodeWindows[0].parentNode;
  group.restoreSplitLayout("HSPLIT");
  assert.equal(group.layout, "VSPLIT");
});

for (const direction of ["HSPLIT", "VSPLIT"])
  for (const first of ["firefox", "edge", "whatsapp", "teams", "outlook"])
    test(`partially reopened ${direction} groups retain their structure when ${first} opens first`, () => {
      const h = harness();
      h.activate(["A", "B"]);
      const keys = ["firefox", "edge", "whatsapp", "teams", "outlook"];
      const expected = {
        layout: direction,
        children: [
          { layout: "TABBED", children: keys.slice(0, 2).map((key) => ({ key })) },
          { layout: "TABBED", children: keys.slice(2).map((key) => ({ key })) },
        ],
      };
      h.controller.profile = {
        monitors: [{ id: "B", workspaces: [{ index: 0, tree: expected }] }],
      };
      const order = [first, ...keys.filter((key) => key !== first)];
      const opened = new Map([[first, h.add(first, 1)]]);
      h.controller.apply();
      h.controller.rendered();
      const saved = () =>
        JSON.parse(
          JSON.stringify(
            h.controller.profile.monitors
              .find((m) => m.id === "B")
              .workspaces.find((ws) => ws.index === 0).tree
          )
        );
      assert.deepEqual(saved(), expected);
      for (const key of order.slice(1)) {
        const node = h.add(key, 1);
        opened.set(key, node);
        h.controller.windowTracked(node.nodeValue);
        h.controller.cancel("restoreSource");
        h.controller.restoreWindows();
        assert.deepEqual(saved(), expected);
      }
      const left = opened.get("firefox").parentNode;
      const right = opened.get("teams").parentNode;
      assert.notEqual(left, right);
      assert.equal(left, opened.get("edge").parentNode);
      assert.equal(right, opened.get("whatsapp").parentNode);
      assert.equal(right, opened.get("outlook").parentNode);
      assert.equal(left.parentNode, right.parentNode);
      assert.equal(left.parentNode.layout, direction);
      assert.deepEqual([...left.parentNode.childNodes], [left, right]);
      h.controller.write();
      const reloaded = h.reload();
      assert.deepEqual(JSON.parse(JSON.stringify(reloaded.state)), JSON.parse(h.contents()));
      assert.deepEqual(h.errors, []);
    });

test("missing apps reopen in their saved group after other apps have restored", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const teams = h.add("teams", 1, 2);
  h.controller.profile = h.saved("B", 2, "teams", "calendar");
  h.controller.apply();
  h.controller.rendered();
  const calendar = h.add("calendar", 1, 2);
  h.controller.windowTracked(calendar.nodeValue);
  h.controller.restoreWindows();
  assert.deepEqual(h.location(calendar), [1, 2]);
  assert.equal(teams.parentNode, calendar.parentNode);
  assert.equal(teams.parentNode.layout, "TABBED");
  assert.deepEqual(h.errors, []);
});

test("tabs survive destruction of a source group rebuilt after the destination", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const node = h.add("teams", 1);
  const group = new h.context.Node("CON", new h.context.St.Bin());
  h.tree.findNode("mo1ws0").appendChild(group);
  group.appendChild(node);
  group.decoration.add_child(node.tab);
  h.controller.profile = h.saved("A", 0, "teams");
  h.controller.apply({ relocate: true });
  assert.equal(group.decoration.destroyed, true);
  assert.equal(node.tab.destroyed, undefined);
  assert.deepEqual(h.location(node), [0, 0]);
});

test("partially reopened columns use equal shares when the remaining app opens", () => {
  const h = harness();
  h.activate(["A"]);
  const one = h.add("teams");
  h.controller.profile = h.saved("A", 0, "teams", "calendar");
  const saved = h.controller.profile.monitors[0].workspaces[0].tree;
  saved.layout = "HSPLIT";
  saved.children[0].percent = 0.7;
  saved.children[1].percent = 0.3;
  h.controller.apply();
  h.controller.rendered();
  const two = h.add("calendar");
  h.controller.windowTracked(two.nodeValue);
  h.controller.restoreWindows();
  assert.equal(one.parentNode, two.parentNode);
  one.parentNode.rect = { x: 0, y: 0, width: 2000, height: 1000 };
  assert.deepEqual(Array.from(h.tree.computeSizes(one.parentNode, [one, two])), [1000, 1000]);
});

test("opening on another monitor preserves live groups and session sizes despite stale saved weights", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const left = h.add("left", 1);
  const right = h.add("right", 1);
  h.controller.profile = h.saved("B", 0, "left", "right");
  const saved = h.controller.profile.monitors[0].workspaces[0].tree;
  saved.layout = "HSPLIT";
  saved.children[0].percent = 0.5;
  saved.children[1].percent = 0.17647058823529413;
  h.controller.apply();
  const monitor = left.parentNode;
  left.percent = 0.6;
  right.percent = 0.4;
  monitor.rect = { x: 2500, y: 0, width: 2000, height: 1000 };
  const opened = h.add("new-app", 0);
  h.controller.windowTracked(opened.nodeValue);
  h.controller.restoreWindows();
  assert.equal(left.parentNode, monitor);
  assert.equal(right.parentNode, monitor);
  assert.deepEqual([left.percent, right.percent], [0.6, 0.4]);
  assert.deepEqual(Array.from(h.tree.computeSizes(monitor, [left, right])), [1200, 800]);
  assert.deepEqual(h.location(opened), [0, 0]);
  assert.deepEqual(h.errors, []);
});

test("reopening a local tab preserves destination and unrelated monitor split sizes", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const editor = h.add("editor");
  const terminal = h.add("terminal");
  const teams = h.add("teams", 1);
  const browser = h.add("browser", 1);
  const tabbed = { layout: "TABBED", children: [{ key: "teams" }, { key: "calendar" }] };
  h.controller.profile = {
    monitors: [
      ...h.saved("A", 0, "editor", "terminal").monitors,
      {
        id: "B",
        workspaces: [
          { index: 0, tree: { layout: "HSPLIT", children: [tabbed, { key: "browser" }] } },
        ],
      },
    ],
  };
  h.controller.profile.monitors[0].workspaces[0].tree.layout = "HSPLIT";
  h.controller.apply();
  const group = teams.parentNode;
  editor.percent = 0.7;
  terminal.percent = 0.3;
  group.percent = 0.65;
  browser.percent = 0.35;
  const opened = h.add("calendar", 1);
  h.controller.windowTracked(opened.nodeValue);
  // Window tracking resets the shares on the monitor where it opened.
  h.tree.resetSiblingPercent(group.parentNode);
  h.controller.restoreWindows();
  assert.equal(teams.parentNode, group);
  assert.equal(opened.parentNode, group);
  assert.equal(group.decoration.destroyed, undefined);
  assert.deepEqual([group.percent, browser.percent], [0.65, 0.35]);
  assert.deepEqual([editor.percent, terminal.percent], [0.7, 0.3]);
  assert.deepEqual(h.location(opened), [1, 0]);
  assert.deepEqual(h.errors, []);
});

test("monitor refresh preserves session sizing and newly saved files omit resize weights", () => {
  const h = harness();
  h.activate(["A"]);
  const one = h.add("one");
  const two = h.add("two");
  one.percent = 0.8;
  two.percent = 0.2;
  h.controller.rendered();
  h.controller.write();
  assert.equal(h.contents().includes('"percent"'), false);
  assert.deepEqual([one.percent, two.percent], [0.8, 0.2]);
  h.activate(["A"]);
  one.parentNode.rect = { x: 0, y: 0, width: 2000, height: 1000 };
  assert.deepEqual(Array.from(h.tree.computeSizes(one.parentNode, [one, two])), [1600, 400]);
});

test("new windows of an open app join its live slot without moving its siblings", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const browser = h.add("browser", 1);
  const editor = h.add("editor", 1);
  browser.percent = 0.6;
  editor.percent = 0.4;
  const monitor = browser.parentNode;
  const opened = h.add("browser", 1);
  h.controller.windowTracked(opened.nodeValue);
  h.controller.restoreWindows();
  const group = browser.parentNode;
  assert.equal(group.layout, "TABBED");
  assert.equal(group.parentNode, monitor);
  assert.equal(editor.parentNode, monitor);
  assert.deepEqual([group.percent, editor.percent], [0.6, 0.4]);
  assert.equal(opened.parentNode, group);
  assert.deepEqual(h.location(opened), [1, 0]);
  const another = h.add("browser", 1);
  h.controller.windowTracked(another.nodeValue);
  h.controller.restoreWindows();
  assert.equal(another.parentNode, group);
  assert.equal(group.childNodes.length, 3);
  assert.deepEqual(h.errors, []);
});

test("adding another window of the same app preserves resized columns on its monitor", () => {
  const h = harness();
  h.activate(["A"]);
  const browser = h.add("browser");
  const editor = h.add("editor");
  browser.percent = 0.6;
  editor.percent = 0.4;
  const monitor = browser.parentNode;
  const opened = h.add("browser");
  h.controller.windowTracked(opened.nodeValue);
  h.tree.resetSiblingPercent(monitor);
  h.controller.restoreWindows();
  assert.equal(opened.parentNode, browser.parentNode);
  assert.deepEqual([browser.parentNode.percent, editor.percent], [0.6, 0.4]);
  assert.deepEqual(h.errors, []);
});

test("reopening an empty nested group retains saved direction and sibling order", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const right = h.add("right", 1, 2);
  h.controller.profile = {
    monitors: [
      {
        id: "B",
        workspaces: [
          {
            index: 2,
            tree: {
              layout: "HSPLIT",
              children: [
                { layout: "VSPLIT", children: [{ key: "top" }, { key: "bottom" }] },
                { key: "right" },
              ],
            },
          },
        ],
      },
    ],
  };
  h.controller.apply();
  const opened = h.add("bottom", 1, 2);
  h.controller.windowTracked(opened.nodeValue);
  h.controller.restoreWindows();
  const group = opened.parentNode;
  assert.equal(group.layout, "VSPLIT");
  assert.deepEqual([...group.parentNode.childNodes], [group, right]);
  assert.deepEqual(h.location(opened), [1, 2]);
  const top = h.add("top", 1, 2);
  h.controller.windowTracked(top.nodeValue);
  h.controller.restoreWindows();
  assert.equal(top.parentNode, group);
  assert.deepEqual([...group.childNodes], [top, opened]);
  assert.deepEqual(h.errors, []);
});

test("apps reopening into a split collapsed for a small display stay in its tabs", () => {
  const h = harness();
  h.activate(["A"], 500);
  const one = h.add("one");
  const two = h.add("two");
  h.controller.profile = h.saved("A", 0, "one", "two", "three");
  h.controller.profile.monitors[0].workspaces[0].tree.layout = "HSPLIT";
  h.controller.apply();
  const group = one.parentNode;
  assert.equal(group.layout, "TABBED");
  const three = h.add("three");
  h.controller.windowTracked(three.nodeValue);
  h.controller.restoreWindows();
  assert.equal(three.parentNode, group);
  assert.equal(one.parentNode, group);
  assert.equal(two.parentNode, group);
  assert.deepEqual(h.errors, []);
});

test("regular Edge windows retain independent monitor and workspace slots", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const one = h.add("microsoft-edge", 0, 0);
  const two = h.add("microsoft-edge", 1, 1);
  h.wm.focusMetaWindow = two.nodeValue;
  h.controller.rendered();
  h.controller.apply();
  h.controller.rendered();
  const before = JSON.stringify(h.controller.profile);
  h.controller.apply();
  h.controller.rendered();
  assert.equal(JSON.stringify(h.controller.profile), before);
  assert.notEqual(one.parentNode, two.parentNode);
  assert.deepEqual(h.location(one), [0, 0]);
  assert.deepEqual(h.location(two), [1, 1]);
});

test("saved layouts reload across sessions including unopened apps", () => {
  const h = harness();
  h.activate(["A"]);
  h.controller.profile = h.saved("A", 2, "teams", "calendar");
  h.controller.rendered();
  h.controller.write();
  const restored = h.reload();
  assert.deepEqual(JSON.parse(JSON.stringify(restored.state)), JSON.parse(h.contents()));
});

test("Terminal and Files restore one shared split tab without a Terminal-only inner group", () => {
  const h = harness();
  h.activate(["left", "right"]);
  const edge = h.add("edge", 1, 1);
  const firefox = h.add("firefox", 1, 1);
  h.controller.profile = {
    monitors: [
      {
        id: "right",
        workspaces: [
          {
            index: 1,
            tree: {
              layout: "TABBED",
              children: [
                { key: "edge" },
                {
                  layout: "HSPLIT",
                  children: [
                    { layout: "TABBED", children: [{ key: "terminal" }] },
                    { key: "files" },
                  ],
                },
                { key: "firefox" },
              ],
            },
          },
        ],
      },
    ],
  };
  h.controller.apply();
  const terminal = h.add("terminal", 1, 1);
  h.controller.windowTracked(terminal.nodeValue);
  h.controller.restoreWindows();
  const files = h.add("files", 1, 1);
  h.controller.windowTracked(files.nodeValue);
  h.controller.restoreWindows();
  const split = terminal.parentNode;
  assert.equal(split.layout, "HSPLIT");
  assert.equal(files.parentNode, split);
  assert.deepEqual([...split.childNodes], [terminal, files]);
  assert.equal(split.parentNode, edge.parentNode);
  assert.equal(firefox.parentNode, edge.parentNode);
  assert.equal(edge.parentNode.layout, "TABBED");
  assert.deepEqual(h.location(terminal), [1, 1]);
  assert.deepEqual(h.location(files), [1, 1]);
  h.controller.rendered();
  h.controller.write();
  const state = h.reload().state;
  const check = (node, grouped = false) => {
    const group = ["TABBED", "STACKED"].includes(node.layout);
    assert.ok(!group || !grouped);
    for (const child of node.children || []) check(child, grouped || group);
  };
  for (const monitor of Object.values(state.monitors))
    for (const workspace of monitor.workspaces) check(workspace.tree);
});

test("additional same-app windows inside a split tab join its outer group", () => {
  const h = harness();
  h.activate(["A"]);
  const browser = h.add("browser");
  const terminal = h.add("terminal");
  h.controller.profile = {
    monitors: [
      {
        id: "A",
        workspaces: [
          {
            index: 0,
            tree: {
              layout: "TABBED",
              children: [{ layout: "HSPLIT", children: [{ key: "browser" }, { key: "terminal" }] }],
            },
          },
        ],
      },
    ],
  };
  h.controller.apply();
  const outer = browser.groupAncestor();
  const reopened = h.add("browser");
  h.controller.windowTracked(reopened.nodeValue);
  h.controller.restoreWindows();
  assert.equal(reopened.parentNode, outer);
  assert.equal(browser.groupAncestor(), outer);
  assert.equal(terminal.groupAncestor(), outer);
  assert.equal(outer.getNodeByLayout("TABBED").length, 1);
  h.controller.apply();
  assert.equal(h.tree.getNodeByLayout("TABBED").length, 1);
});

test("stale display callbacks cannot apply after another change or disable", () => {
  const h = harness();
  h.activate(["A"]);
  let activated = 0;
  h.controller.activate = () => activated++;
  h.controller.refreshMonitors();
  h.controller.monitorsChanged();
  h.calls[0]({
    call_finish() {
      throw new Error("stale");
    },
  });
  h.controller.refreshMonitors();
  h.controller.disable();
  h.calls[1]({
    call_finish() {
      throw new Error("disabled");
    },
  });
  assert.equal(activated, 0);
  assert.deepEqual(h.errors, []);
  assert.equal(h.timers.size, 0);
});

test("an active drag defers restoration and protects the last stable profile", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("teams");
  h.controller.rendered();
  const original = JSON.stringify(h.controller.state);
  h.wm.isDraggingWindow = true;
  h.controller.monitorsChanged();
  h.controller.activate([{ id: "B" }]);
  assert.equal(h.controller.key, '["A"]');
  h.controller.rendered();
  assert.equal(JSON.stringify(h.controller.state), original);
  assert.equal(h.controller.transitioning, true);
});

for (const [monitor, workspace] of [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 2],
])
  test(`new windows use only history at monitor ${monitor}, workspace ${workspace}`, () => {
    const h = harness();
    h.activate(["A", "B"]);
    const remoteMonitor = 1 - monitor;
    const remoteWorkspace = (workspace + 1) % 3;
    const remote = h.add("browser", remoteMonitor, remoteWorkspace);
    h.wm.focusMetaWindow = remote.nodeValue;
    h.controller.profile = h.saved(remoteMonitor ? "B" : "A", remoteWorkspace, "browser", "editor");
    const opened = h.add("browser", monitor, workspace);
    const originalParent = opened.parentNode;
    opened.nodeValue.change_workspace = () => assert.fail("new window changed workspace");
    opened.nodeValue.move_to_monitor = () => assert.fail("new window changed monitor");
    h.controller.windowTracked(opened.nodeValue);
    h.controller.restoreWindows();
    assert.equal(opened.parentNode, originalParent);
    assert.deepEqual(h.location(opened), [monitor, workspace]);
    assert.notEqual(opened.parentNode, remote.parentNode);
    h.controller.apply();
    assert.deepEqual(h.location(opened), [monitor, workspace]);
    assert.deepEqual(h.location(remote), [remoteMonitor, remoteWorkspace]);
    assert.deepEqual(h.errors, []);
  });

test("a peer on another workspace of the same monitor cannot capture a new window", () => {
  const h = harness();
  h.activate(["A"]);
  const remote = h.add("browser", 0, 2);
  h.controller.profile = h.saved("A", 2, "browser");
  const opened = h.add("browser", 0, 0);
  h.controller.windowTracked(opened.nodeValue);
  h.controller.restoreWindows();
  assert.notEqual(remote.parentNode, opened.parentNode);
  assert.deepEqual(h.location(opened), [0, 0]);
});

test("local history wins over the focused same-app window elsewhere", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const remote = h.add("browser", 0, 2);
  const editor = h.add("editor", 1, 1);
  h.controller.profile = h.saved("B", 1, "browser", "editor");
  h.controller.apply();
  h.wm.focusMetaWindow = remote.nodeValue;
  const opened = h.add("browser", 1, 1);
  h.controller.windowTracked(opened.nodeValue);
  h.controller.restoreWindows();
  assert.equal(opened.parentNode, editor.parentNode);
  assert.notEqual(opened.parentNode, remote.parentNode);
  assert.deepEqual(h.location(opened), [1, 1]);
});

test("saving and reloading retains the same app in every monitor and workspace", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const nodes = [];
  for (const monitor of [0, 1])
    for (const workspace of [0, 1, 2]) nodes.push(h.add("browser", monitor, workspace));
  h.wm.focusMetaWindow = nodes[0].nodeValue;
  h.controller.rendered();
  h.controller.write();
  const profile = h.reload().state;
  const keys = (node) => (node.key ? [node.key] : node.children.flatMap(keys));
  for (const monitor of Object.values(profile.monitors))
    for (const ws of monitor.workspaces) assert.deepEqual(Array.from(keys(ws.tree)), ["browser"]);
  h.controller.apply();
  for (let i = 0; i < nodes.length; i++)
    assert.deepEqual(h.location(nodes[i]), [Math.floor(i / 3), i % 3]);
});

test("initial restoration ignores history from a removed workspace", () => {
  const h = harness(2);
  h.activate(["A"]);
  const teams = h.add("teams", 0, 1);
  const editor = h.add("editor", 0, 1);
  h.controller.profile = h.saved("A", 7, "teams", "editor");
  h.controller.apply();
  assert.equal(teams.parentNode.nodeType, "MONITOR");
  assert.equal(editor.parentNode, teams.parentNode);
  assert.deepEqual(h.location(teams), [0, 1]);
});

test("adding and removing a third display retains survivor groups, actors and resize shares", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const edge = h.add("edge", 1);
  const firefox = h.add("firefox", 1);
  const editor = h.add("editor", 0);
  h.controller.profile = h.saved("B", 0, "edge", "firefox");
  h.controller.apply();
  const group = edge.parentNode;
  group.percent = 0.7;
  const parent = group.parentNode;
  h.controller.rendered();
  // Include an index reorder, as primary-monitor changes can renumber outputs.
  h.activate(["C", "B", "A"]);
  assert.equal(edge.parentNode, group);
  assert.equal(group.parentNode, parent);
  assert.equal(group.percent, 0.7);
  assert.deepEqual(h.location(editor), [2, 0]);
  h.activate(["A", "B"]);
  assert.equal(edge.parentNode, group);
  assert.equal(firefox.parentNode, group);
  assert.equal(group.parentNode, parent);
  assert.equal(group.percent, 0.7);
  assert.deepEqual(h.location(editor), [0, 0]);
});

test("undocking and docking use each display's own saved groups and workspaces", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const teams = h.add("teams", 1);
  const outlook = h.add("outlook", 1);
  const editor = h.add("editor", 0);
  h.controller.profile = {
    monitors: [
      ...h.saved("A", 0, "editor").monitors,
      ...h.saved("B", 0, "teams", "outlook").monitors,
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  h.controller.state.monitors.laptop = h.saved(
    "laptop",
    1,
    "teams",
    "outlook",
    "editor"
  ).monitors[0];
  h.activate(["laptop"]);
  assert.deepEqual(h.location(teams), [0, 1]);
  assert.deepEqual(h.location(editor), [0, 1]);
  assert.equal(teams.parentNode, outlook.parentNode);
  assert.equal(teams.parentNode, editor.parentNode);
  assert.equal(teams.parentNode.layout, "TABBED");
  h.activate(["B", "A"]);
  assert.deepEqual(h.location(teams), [0, 0]);
  assert.deepEqual(h.location(outlook), [0, 0]);
  assert.deepEqual(h.location(editor), [1, 0]);
  assert.equal(teams.parentNode, outlook.parentNode);
  assert.equal(teams.parentNode.layout, "TABBED");
});

test("displaced windows use saved slots without stealing same-app windows on surviving displays", () => {
  const h = harness();
  h.activate(["A", "B", "C"]);
  const local = h.add("browser", 1);
  const displaced = h.add("browser", 2);
  const mail = h.add("mail", 2);
  h.controller.profile = {
    monitors: [
      ...h.saved("A", 1, "browser", "mail").monitors,
      ...h.saved("B", 0, "browser").monitors,
      ...h.saved("C", 0, "browser", "mail").monitors,
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  const originalParent = local.parentNode;
  h.activate(["A", "B"]);
  assert.deepEqual(h.location(local), [1, 0]);
  assert.equal(local.parentNode, originalParent);
  assert.deepEqual(h.location(displaced), [1, 0]); // Existing matching group takes precedence.
  assert.deepEqual(h.location(mail), [0, 1]);
  assert.equal(displaced.parentNode, local.parentNode);
});

test("unmatched displaced windows balance by tiled count, then area, without persisting fallback slots", () => {
  const h = harness();
  h.activate(["A", "B", "C"]);
  h.add("editor", 0);
  const one = h.add("one", 2);
  const two = h.add("two", 2);
  h.controller.rendered();
  const original = JSON.stringify(h.controller.state.monitors.C);
  h.activate(["A", "B"]);
  assert.deepEqual(h.location(one), [1, 0]);
  assert.deepEqual(h.location(two), [0, 0]);
  assert.equal(JSON.stringify(h.controller.state.monitors.C), original);
  const keys = (tree) => (tree.key ? [tree.key] : tree.children.flatMap(keys));
  for (const id of ["A", "B"])
    for (const ws of h.controller.state.monitors[id].workspaces)
      assert.ok(!keys(ws.tree).some((key) => ["one", "two"].includes(key)));
  h.activate(["C", "A", "B"]);
  assert.deepEqual(h.location(one), [0, 0]);
  assert.deepEqual(h.location(two), [0, 0]);
  assert.equal(h.controller.temporaryWindows.size, 0);
});

test("per-monitor state reloads without saving monitor-set snapshots", () => {
  const h = harness();
  h.activate(["A", "B"]);
  h.add("browser", 1);
  h.controller.rendered();
  h.controller.write();
  const state = JSON.parse(h.contents());
  assert.equal(state.version, 3);
  assert.equal(state.configurations, undefined);
  assert.ok(state.monitors.B);
  assert.deepEqual(JSON.parse(JSON.stringify(h.reload().state)), state);
});

test("a deliberate tree move releases a fallback window from its original monitor", () => {
  const h = harness();
  h.activate(["A", "B", "C"]);
  h.add("editor", 0);
  const window = h.add("browser", 2);
  h.controller.rendered();
  h.activate(["A", "B"]);
  assert.deepEqual(h.location(window), [1, 0]);
  window.nodeValue.move_to_monitor(0);
  h.tree.findNode("mo0ws0").appendChild(window);
  h.controller.rendered();
  assert.equal(h.controller.fallbackHomes.has(window.nodeValue), false);
  h.activate(["A", "B", "C"]);
  assert.deepEqual(h.location(window), [0, 0]);
});

test("equal tiled counts send an unmatched displaced window to the larger monitor", () => {
  const h = harness();
  h.activate(["A", "B", "C"]);
  const node = h.add("unknown", 2);
  h.controller.rendered();
  h.controller.activate([
    { id: "A", index: 0, primary: true, x: 0, y: 0, width: 1000, height: 1200 },
    { id: "B", index: 1, x: 1000, y: 0, width: 2500, height: 1200 },
  ]);
  assert.deepEqual(h.location(node), [1, 0]);
});

function dockingTraceScenario(enabled = true) {
  const h = harness();
  h.context.production = !enabled;
  h.diagnostics.length = 0;
  h.activate(["private-display-A", "private-display-B"]);
  const teams = h.add("teams", 1, 0);
  const outlook = h.add("outlook", 1, 0);
  const terminal = h.add("terminal", 1, 0);
  const editor = h.add("editor", 0, 0);
  for (const node of [teams, outlook, terminal, editor])
    Object.defineProperty(node.nodeValue, "title", {
      get() {
        throw new Error("Diagnostics must not read window titles");
      },
    });
  h.controller.profile = {
    monitors: [
      ...h.saved("private-display-A", 0, "editor").monitors,
      {
        id: "private-display-B",
        workspaces: [
          {
            index: 1,
            tree: { layout: "HSPLIT", children: [{ key: "outlook" }, { key: "terminal" }] },
          },
          h.saved("private-display-B", 0, "outlook", "teams", "terminal").monitors[0].workspaces[0],
        ],
      },
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  h.controller.state.monitors.laptop = h.saved("laptop", 0, "teams", "editor").monitors[0];
  h.controller.monitorsChanged("test-disconnect");
  h.activate(["laptop"]);
  h.controller.monitorsChanged("test-reconnect");
  h.activate(["private-display-A", "private-display-B"]);
  h.controller.write();
  return {
    h,
    nodes: [teams, outlook, terminal, editor],
    events: h.diagnostics
      .filter((line) => line.startsWith("[dock-diag] "))
      .map((line) => JSON.parse(line.slice(12))),
  };
}

test("docking diagnostics retain the stable baseline and explain ambiguous workspace choices", () => {
  const { h, nodes, events } = dockingTraceScenario();
  const disconnect = events.find((event) => event.event === "monitors-changed");
  const original = disconnect.lastStable.windows.filter((window) =>
    ["teams", "outlook", "terminal"].includes(window.app)
  );
  assert.equal(original.length, 3);
  assert.ok(original.every((window) => window.tree.workspace === 0));
  assert.equal(new Set(original.map((window) => window.tree.path.at(-1).node)).size, 1);
  assert.ok(original.every((window) => window.tree.path.at(-1).layout === "TABBED"));
  const choice = events.findLast(
    (event) => event.event === "relocate-choice" && event.before.app === "outlook"
  );
  assert.deepEqual(choice.candidates.map((candidate) => candidate.workspace).sort(), [0, 1]);
  assert.equal(choice.reason, "latest-saved-slot");
  assert.deepEqual([choice.target.index, choice.target.workspace], h.location(nodes[1]));
  assert.ok(events.some((event) => event.event === "home-cleared"));
  assert.ok(events.some((event) => event.event === "apply-plan"));
  assert.ok(events.some((event) => event.event === "saved"));
  assert.ok(!JSON.stringify(events).includes("private-display"));
  assert.ok(
    events.every((event, index) => index === 0 || event.sequence > events[index - 1].sequence)
  );
});

test("docking tracing does not change restoration results or saved state", () => {
  const traced = dockingTraceScenario();
  const quiet = dockingTraceScenario(false);
  assert.deepEqual(traced.nodes.map(traced.h.location), quiet.nodes.map(quiet.h.location));
  assert.equal(traced.h.contents(), quiet.h.contents());
  assert.deepEqual(traced.h.errors, []);
  assert.deepEqual(quiet.h.errors, []);
  assert.equal(quiet.events.length, 0);
});

test("docking diagnostics are lazy when disabled and contain observation failures", () => {
  const h = harness();
  const diag = h.controller.diagnostics;
  h.diagnostics.length = 0;
  const fail = () => {
    throw new Error("unmanaged window");
  };
  assert.doesNotThrow(() => diag.trace("unmanaged", fail));
  assert.equal(h.diagnostics.length, 0);
  h.wm.ext.settings.get_boolean = () => false;
  let observed = false;
  diag.trace("disabled", () => {
    observed = true;
  });
  assert.equal(observed, false);
  h.wm.ext.settings.get_boolean = () => true;
  h.wm.ext.settings.get_uint = () => 4;
  diag.trace("below-debug", () => {
    observed = true;
  });
  assert.equal(observed, false);
  h.wm.ext.settings.get_uint = () => 5;
  diag.stable();
  diag.stable();
  assert.equal(h.diagnostics.length, 1);
});

test("native monitor events trace skipped transitions and the reason ownership is cleared", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const window = h.add("browser", 1);
  h.wm.layouts = h.controller;
  h.wm._validWindow = () => true;
  h.wm.isActiveWindowWorkspaceTiled = () => false;
  h.wm.floatingWindow = () => false;
  vm.runInContext(
    fs
      .readFileSync(path.join(__dirname, "../lib/extension/window.js"), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, ""),
    h.context
  );
  h.wm.updateMetaWorkspaceMonitor = vm.runInContext(
    "WindowManager.prototype.updateMetaWorkspaceMonitor",
    h.context
  );
  h.controller.fallbackHomes.set(window.nodeValue, "B");
  h.controller.fallbackLocations.set(window.nodeValue, { id: "B", workspace: 0 });
  window.nodeValue.move_to_monitor(0);
  h.controller.transitioning = true;
  h.wm.updateMetaWorkspaceMonitor("window-entered-monitor", 0, window.nodeValue);
  assert.equal(h.tree.findAncestorMonitor(window).nodeValue, "mo1ws0");
  assert.equal(h.controller.fallbackHomes.get(window.nodeValue), "B");
  h.controller.transitioning = false;
  h.wm.updateMetaWorkspaceMonitor("window-entered-monitor", 0, window.nodeValue);
  assert.equal(h.tree.findAncestorMonitor(window).nodeValue, "mo0ws0");
  assert.equal(h.controller.fallbackHomes.has(window.nodeValue), false);
  const events = h.diagnostics
    .filter((line) => line.startsWith("[dock-diag] "))
    .map((line) => JSON.parse(line.slice(12)));
  const skipped = events.find(
    (event) => event.event === "window-location-event" && event.transitioning
  );
  assert.equal(skipped.window.meta.monitorIndex, 0);
  assert.equal(skipped.window.tree.monitorIndex, 1);
  const cleared = events.find((event) => event.event === "ownership-cleared");
  assert.equal(cleared.reason, "window-entered-monitor");
  assert.ok(cleared.before.home);
  assert.ok(events.some((event) => event.event === "window-location-applied"));
});

function datedWorkspace(index, tree, timestamp) {
  const keys = (node) => (node.key ? [node.key] : node.children.flatMap(keys));
  return {
    index,
    tree,
    updatedAt: timestamp,
    placements: Object.fromEntries(keys(tree).map((key) => [key, timestamp])),
  };
}

test("docking chooses the latest group over older workspace entries for every member", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const teams = h.add("teams", 1, 0),
    outlook = h.add("outlook", 1, 0),
    terminal = h.add("terminal", 1, 0);
  h.controller.profile = {
    monitors: [
      {
        id: "B",
        workspaces: [
          datedWorkspace(
            1,
            { layout: "HSPLIT", children: [{ key: "outlook" }, { key: "terminal" }] },
            100
          ),
          datedWorkspace(
            0,
            {
              layout: "TABBED",
              children: [{ key: "teams" }, { key: "outlook" }, { key: "terminal" }],
            },
            200
          ),
        ],
      },
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  h.activate(["laptop"]);
  h.activate(["A", "B"]);
  for (const node of [teams, outlook, terminal]) assert.deepEqual(h.location(node), [1, 0]);
  assert.equal(teams.parentNode, outlook.parentNode);
  assert.equal(teams.parentNode, terminal.parentNode);
  assert.equal(teams.parentNode.layout, "TABBED");
});

test("displaced apps use their own timestamps rather than an unrelated workspace edit", () => {
  const h = harness();
  h.activate(["A", "B", "C"]);
  const browser = h.add("browser", 2);
  const a = datedWorkspace(
    0,
    { layout: "HSPLIT", children: [{ key: "browser" }, { key: "editor" }] },
    900
  );
  a.placements.browser = 100;
  h.controller.profile = {
    monitors: [
      { id: "A", workspaces: [a] },
      {
        id: "B",
        workspaces: [datedWorkspace(1, { layout: "HSPLIT", children: [{ key: "browser" }] }, 200)],
      },
    ],
  };
  for (const monitor of h.controller.profile.monitors)
    h.controller.state.monitors[monitor.id] = monitor;
  h.activate(["A", "B"]);
  assert.deepEqual(h.location(browser), [1, 1]);
});

test("a newer arrangement on another available display wins over the returning original display", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const browser = h.add("browser", 1);
  h.controller.profile = h.saved("B", 0, "browser");
  h.controller.apply();
  h.controller.rendered();
  h.activate(["laptop"]);
  h.controller.state.monitors.A = {
    id: "A",
    workspaces: [datedWorkspace(1, { layout: "HSPLIT", children: [{ key: "browser" }] }, 200000)],
  };
  h.activate(["A", "B"]);
  assert.deepEqual(h.location(browser), [0, 1]);
});

test("new apps restore only their local group despite newer history on other displays or workspaces", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const editor = h.add("editor", 1, 0);
  h.controller.profile = {
    monitors: [
      {
        id: "A",
        workspaces: [
          datedWorkspace(
            1,
            { layout: "TABBED", children: [{ key: "browser" }, { key: "remote" }] },
            900
          ),
        ],
      },
      {
        id: "B",
        workspaces: [
          datedWorkspace(
            0,
            { layout: "TABBED", children: [{ key: "editor" }, { key: "browser" }] },
            100
          ),
          datedWorkspace(2, { layout: "HSPLIT", children: [{ key: "browser" }] }, 800),
        ],
      },
    ],
  };
  h.controller.apply();
  h.controller.rendered();
  const browser = h.add("browser", 1, 0);
  h.controller.windowTracked(browser.nodeValue);
  h.controller.restoreWindows();
  assert.deepEqual(h.location(browser), [1, 0]);
  assert.equal(browser.parentNode, editor.parentNode);
  assert.equal(browser.parentNode.layout, "TABBED");
});

test("displaced apps ignore newer history on unavailable workspaces", () => {
  const h = harness(2);
  h.activate(["A", "B"]);
  const browser = h.add("browser", 1, 0);
  h.controller.state.monitors.A = {
    id: "A",
    workspaces: [
      datedWorkspace(7, { layout: "HSPLIT", children: [{ key: "browser" }] }, 900),
      datedWorkspace(0, { layout: "HSPLIT", children: [{ key: "browser" }] }, 100),
    ],
  };
  h.activate(["A"]);
  assert.deepEqual(h.location(browser), [0, 0]);
});

test("closing grouped apps preserves group history, timestamps and a full persistence round trip", () => {
  const h = harness();
  h.activate(["A"]);
  const terminal = h.add("terminal"),
    teams = h.add("teams"),
    outlook = h.add("outlook");
  h.controller.profile = h.saved("A", 0, "terminal", "teams", "outlook");
  h.controller.apply();
  h.controller.rendered();
  const before = JSON.parse(JSON.stringify(h.controller.profile.monitors[0].workspaces[0]));
  for (const node of [teams, outlook]) {
    h.controller.windowClosed(node.nodeValue);
    h.tree.removeNode(node);
    h.controller.rendered();
  }
  assert.equal(terminal.parentNode.layout, "HSPLIT");
  for (let i = 0; i < 3; i++) h.controller.rendered();
  const after = h.controller.profile.monitors[0].workspaces[0];
  assert.deepEqual(JSON.parse(JSON.stringify(after)), before);
  h.controller.write();
  const reloaded = h.reload();
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.state)), JSON.parse(h.contents()));
  h.controller.profile = { monitors: Object.values(reloaded.state.monitors) };
  const reopened = h.add("outlook");
  h.controller.windowTracked(reopened.nodeValue);
  h.controller.restoreWindows();
  assert.equal(reopened.parentNode, terminal.parentNode);
  assert.equal(reopened.parentNode.layout, "TABBED");
});

test("explicitly ungrouping a collapsed singleton replaces its saved group", () => {
  const h = harness();
  h.activate(["A"]);
  const terminal = h.add("terminal"),
    teams = h.add("teams");
  h.controller.profile = h.saved("A", 0, "terminal", "teams");
  h.controller.apply();
  h.controller.rendered();
  h.controller.windowClosed(teams.nodeValue);
  h.tree.removeNode(teams);
  h.controller.rendered();
  terminal.parentNode.layout = "HSPLIT";
  h.time(200000);
  h.controller.rendered();
  const saved = h.controller.profile.monitors[0].workspaces[0];
  const groups = (n) =>
    (n.layout === "TABBED" ? 1 : 0) + (n.children || []).reduce((sum, c) => sum + groups(c), 0);
  assert.equal(groups(saved.tree), 0);
  assert.equal(saved.placements.terminal, 200000);
  assert.equal(saved.placements.teams, 200000);
});

test("workspace renumbering retains only the latest snapshot when saved locations collide", () => {
  const h = harness();
  h.activate(["A"]);
  h.controller.profile = {
    monitors: [
      {
        id: "A",
        workspaces: [
          datedWorkspace(1, { layout: "TABBED", children: [{ key: "old" }] }, 100),
          datedWorkspace(2, { layout: "TABBED", children: [{ key: "new" }] }, 200),
        ],
      },
    ],
  };
  h.controller.state.monitors.A = h.controller.profile.monitors[0];
  h.workspaces.pop();
  h.controller.workspaceRemoved(1);
  const workspaces = h.controller.state.monitors.A.workspaces;
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0].index, 1);
  assert.deepEqual(Array.from(h.context.layoutKeys(workspaces[0].tree)), ["new"]);
  assert.deepEqual(workspaces[0].placements, { new: 200 });
});

for (const groupLayout of ["TABBED", "STACKED"])
  test(`closing every member of a nested ${groupLayout} group preserves it through reopening`, () => {
    const h = harness();
    h.activate(["A"]);
    const teams = h.add("teams"),
      outlook = h.add("outlook"),
      editor = h.add("editor");
    h.controller.profile = {
      monitors: [
        {
          id: "A",
          workspaces: [
            datedWorkspace(
              0,
              {
                layout: "HSPLIT",
                children: [
                  { layout: groupLayout, children: [{ key: "teams" }, { key: "outlook" }] },
                  { key: "editor" },
                ],
              },
              1000
            ),
          ],
        },
      ],
    };
    h.controller.apply();
    h.controller.rendered();
    const before = JSON.parse(JSON.stringify(h.controller.profile.monitors[0].workspaces[0]));
    const editorParent = editor.parentNode;
    for (const node of [teams, outlook]) {
      h.controller.windowClosed(node.nodeValue);
      h.tree.removeNode(node);
      h.controller.rendered();
    }
    h.time(200000);
    h.controller.rendered();
    assert.deepEqual(
      JSON.parse(JSON.stringify(h.controller.profile.monitors[0].workspaces[0])),
      before
    );
    assert.equal(editor.parentNode, editorParent);
    const first = h.add("outlook");
    h.controller.windowTracked(first.nodeValue);
    h.controller.restoreWindows();
    const second = h.add("teams");
    h.controller.windowTracked(second.nodeValue);
    h.controller.restoreWindows();
    assert.equal(first.parentNode, second.parentNode);
    assert.equal(first.parentNode.layout, groupLayout);
    assert.notEqual(editor.parentNode, first.parentNode);
  });

test("late launch placement reparents through the production monitor handler before joining the local group", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const editor = h.add("editor", 0);
  const teams = h.add("teams", 1);
  h.controller.profile = h.saved("B", 0, "teams", "outlook");
  h.controller.apply();
  const group = teams.parentNode;
  const outlook = h.add("outlook", 0);
  h.wm.layouts = h.controller;
  h.wm.launchPlacement = {
    waitingForIdentity: () => false,
    place(window) {
      window.move_to_monitor(1);
      return true;
    },
  };
  h.wm._validWindow = () => true;
  h.wm.isActiveWindowWorkspaceTiled = () => false;
  h.wm.floatingWindow = () => false;
  vm.runInContext(
    fs
      .readFileSync(path.join(__dirname, "../lib/extension/window.js"), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, ""),
    h.context
  );
  h.wm.updateMetaWorkspaceMonitor = vm.runInContext(
    "WindowManager.prototype.updateMetaWorkspaceMonitor",
    h.context
  );
  h.controller.windowTracked(outlook.nodeValue);
  h.controller.restoreWindows();
  assert.deepEqual(h.location(outlook), [1, 0]);
  assert.equal(outlook.parentNode, group);
  assert.equal(teams.parentNode, group);
  assert.equal(group.layout, "TABBED");
  assert.deepEqual(h.location(editor), [0, 0]);
  assert.deepEqual(h.errors, []);
});

for (const direction of ["HSPLIT", "VSPLIT"])
  for (const layout of ["TABBED", "STACKED"])
    for (const partial of [false, true])
      for (const first of ["edge", "teams", "outlook"])
        test(`${direction} ${layout} ${first}-first restoration partitions ${
          partial ? "partly pending" : "batched"
        } auto-splits`, () => {
          const h = harness();
          h.activate(["A", "B"]);
          const keys = ["edge", "firefox", "teams", "whatsapp", "outlook"];
          const expected = {
            layout: direction,
            children: [
              { layout, children: keys.slice(0, 2).map((key) => ({ key })) },
              { layout, children: keys.slice(2).map((key) => ({ key })) },
            ],
          };
          h.controller.profile = {
            monitors: [{ id: "B", workspaces: [{ index: 0, tree: expected }] }],
          };
          h.tree.findNode("mo1ws0").layout = direction;
          const nodes = [];
          const order = [first, ...keys.filter((key) => key !== first)];
          for (const key of order) {
            const previous = nodes.at(-1);
            if (previous)
              h.tree.split(previous, direction === "HSPLIT" ? "HORIZONTAL" : "VERTICAL");
            const node = h.add(key, 1);
            if (previous) h.tree.attachNode.appendChild(node);
            nodes.push(node);
            h.controller.windowTracked(node.nodeValue);
          }
          const byKey = new Map(nodes.map((node) => [node.nodeValue.get_wm_class(), node]));
          if (partial)
            for (const key of ["teams", "whatsapp"].filter((key) => key !== first))
              h.controller.pendingWindows.delete(byKey.get(key).nodeValue);
          h.controller.cancel("restoreSource");
          h.controller.restoreWindows();
          assert.deepEqual(h.errors, []);
          const browsers = byKey.get("edge").parentNode;
          const messages = byKey.get("teams").parentNode;
          assert.notEqual(browsers, messages);
          assert.equal(browsers.layout, layout);
          assert.equal(messages.layout, layout);
          assert.deepEqual(
            [...browsers.childNodes],
            keys.slice(0, 2).map((key) => byKey.get(key))
          );
          assert.deepEqual(
            [...messages.childNodes],
            keys.slice(2).map((key) => byKey.get(key))
          );
          assert.deepEqual([...h.tree.findNode("mo1ws0").childNodes], [browsers, messages]);
          h.controller.write();
          const saved = h.reload().state.monitors.B.workspaces.find((ws) => ws.index === 0).tree;
          assert.deepEqual(JSON.parse(JSON.stringify(saved)), expected);
        });

test("partitioning a mixed auto-split preserves foreign windows, unrelated groups, actors and shares", () => {
  const h = harness();
  h.activate(["A", "B"]);
  const editor = h.add("editor", 0);
  const terminal = h.add("terminal", 0);
  editor.percent = 0.7;
  terminal.percent = 0.3;
  const monitor = h.tree.findNode("mo1ws0");
  const unrelated = new h.context.Node("CON", new h.context.St.Bin());
  unrelated.settings = h.tree.settings;
  unrelated.layout = "TABBED";
  unrelated.percent = 0.35;
  monitor.appendChild(unrelated);
  const left = h.add("unrelated1", 1);
  const right = h.add("unrelated2", 1);
  unrelated.appendChild(left);
  unrelated.appendChild(right);
  const expected = {
    layout: "HSPLIT",
    children: [
      { layout: "TABBED", children: [{ key: "edge" }, { key: "firefox" }] },
      { layout: "TABBED", children: [{ key: "teams" }, { key: "outlook" }] },
      { layout: "TABBED", children: [{ key: "unrelated1" }, { key: "unrelated2" }] },
    ],
  };
  h.controller.profile = { monitors: [{ id: "B", workspaces: [{ index: 0, tree: expected }] }] };
  const nodes = [];
  for (const key of ["edge", "firefox", "utility1", "utility2", "teams", "outlook"]) {
    const previous = nodes.at(-1);
    if (previous) h.tree.split(previous, "HORIZONTAL");
    const node = h.add(key, 1);
    if (previous) h.tree.attachNode.appendChild(node);
    nodes.push(node);
    if (key !== "utility1" && key !== "utility2") h.controller.windowTracked(node.nodeValue);
  }
  const utilityParent = nodes[2].parentNode;
  h.controller.cancel("restoreSource");
  h.controller.restoreWindows();
  assert.deepEqual(h.errors, []);
  assert.equal(nodes[0].parentNode, nodes[1].parentNode);
  assert.equal(nodes[4].parentNode, nodes[5].parentNode);
  assert.notEqual(nodes[0].parentNode, nodes[4].parentNode);
  assert.equal(nodes[2].parentNode, utilityParent);
  assert.equal(utilityParent.actor.destroyed, undefined);
  assert.equal(nodes[2].groupAncestor(), null);
  assert.equal(nodes[3].groupAncestor(), null);
  assert.equal(left.parentNode, unrelated);
  assert.equal(right.parentNode, unrelated);
  assert.equal(unrelated.actor.destroyed, undefined);
  assert.equal(unrelated.decoration.destroyed, undefined);
  assert.equal(unrelated.percent, 0.35);
  assert.deepEqual([editor.percent, terminal.percent], [0.7, 0.3]);
  for (const node of nodes) assert.equal(node.tab.destroyed, undefined);
});

test("a floating window with a saved group key is not adopted during restoration", () => {
  const h = harness();
  h.activate(["A"]);
  const floating = h.add("firefox");
  floating.mode = "FLOAT";
  const original = floating.parentNode;
  h.controller.profile = h.saved("A", 0, "edge", "firefox");
  const edge = h.add("edge");
  h.controller.windowTracked(edge.nodeValue);
  h.controller.cancel("restoreSource");
  h.controller.restoreWindows();
  assert.deepEqual(h.errors, []);
  assert.equal(floating.parentNode, original);
  assert.notEqual(edge.parentNode, original);
  assert.equal(edge.parentNode.layout, "TABBED");
  assert.equal(floating.tab.destroyed, undefined);
});

test("layouts are saved in the background, and only when they changed", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("mail");
  const settle = () => {
    h.controller.rendered();
    const save = h.timers.get(h.controller.saveSource);
    h.timers.delete(h.controller.saveSource);
    save();
  };
  settle();
  const { writes } = h.disk;
  assert.ok(h.contents().includes("mail"));
  for (let i = 0; i < 5; i++) settle();
  h.controller.monitorsChanged();
  assert.equal(h.disk.writes, writes, "nothing changed, so nothing is written");
  assert.equal(h.disk.blocking, 0, "the desktop never waits for the disk");
});

test("disabling Forge saves a layout that has not reached the disk yet", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("mail");
  h.disk.slow = true;
  h.controller.rendered();
  h.controller.write();
  h.add("chat");
  h.controller.rendered();
  assert.equal(h.contents(), undefined);
  h.controller.disable();
  assert.deepEqual(Object.keys(h.reload().state.monitors.A.workspaces[0].placements).sort(), [
    "chat",
    "mail",
  ]);
  const last = h.contents();
  h.disk.finish();
  assert.equal(h.contents(), last, "the write that was under way does not replace it");
  assert.equal(h.disk.blocking, 1);
});

test("a layout that has not reached the disk yet is saved when the session ends", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("mail");
  h.controller.rendered();
  assert.ok(h.controller.saveSource, "the save waits for more changes");
  h.controller.saveNow();
  assert.ok(h.contents().includes("mail"));
  assert.equal(h.controller.saveSource, 0);
});

test("a file of saved layouts that is too large is not loaded", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("mail");
  h.controller.rendered();
  h.controller.saveNow();
  h.disk.size = 1024 ** 3;
  h.disk.loads = 0;
  assert.deepEqual(Object.keys(h.reload().state.monitors), []);
  assert.equal(h.disk.loads, 0);
  assert.equal(h.errors.length, 1);
});

test("disabling Forge with everything saved does not touch the disk", () => {
  const h = harness();
  h.activate(["A"]);
  h.add("mail");
  h.controller.rendered();
  h.controller.write();
  const { writes } = h.disk;
  h.controller.disable();
  assert.equal(h.disk.writes, writes);
  assert.equal(h.disk.blocking, 0);
});
