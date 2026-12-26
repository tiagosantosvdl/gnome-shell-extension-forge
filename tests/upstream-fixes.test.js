const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("client resizes restore the emitting window's tile without changing focus", () => {
  for (const focusState of ["maximized", "untracked", "absent", "normal"]) {
    const h = harness();
    const monitor = h.monitor();
    const guest = h.window("VirtualBox");
    const other = h.window("other");
    monitor.appendChild(guest.node);
    monitor.appendChild(other.node);
    const tile = { x: 500, y: 0, width: 500, height: 500 };
    guest.node.renderRect = tile;
    Object.assign(guest.rect, { x: 600, y: 50, width: 300, height: 200 });
    other.meta.is_maximized = () => focusState === "maximized";
    h.focus(
      focusState === "absent"
        ? null
        : focusState === "untracked"
        ? h.window("untracked").meta
        : other.meta
    );
    const reasons = [];
    h.wm.renderTree = (reason) => {
      reasons.push(reason);
      h.tree.apply(h.tree);
    };
    h.wm.updateMetaPositionSize(guest.meta, "size-changed");
    assert.deepEqual(reasons, ["size-changed"], focusState);
    assert.ok(
      guest.calls.some(
        (call) => Array.isArray(call) && JSON.stringify(call) === '["resize",true,500,0,500,500]'
      ),
      focusState
    );
    assert.equal(guest.calls.includes("focus"), false);
  }
});

test("client geometry notifications preserve grabs and fullscreen/maximized windows", () => {
  const h = harness();
  const monitor = h.monitor();
  const guest = h.window("VirtualBox");
  const other = h.window("other");
  monitor.appendChild(guest.node);
  monitor.appendChild(other.node);
  h.focus(other.meta);
  let renders = 0;
  let resizes = 0;
  h.wm.renderTree = () => renders++;
  h.wm._handleResizing = (node) => {
    assert.equal(node, other.node);
    resizes++;
  };
  other.node.grabMode = vm.runInContext("GRAB_TYPES.RESIZING", h.context);
  h.wm.updateMetaPositionSize(guest.meta, "size-changed");
  assert.equal(resizes, 0);
  h.wm.updateMetaPositionSize(other.meta, "size-changed");
  assert.equal(resizes, 1);
  other.node.grabMode = null;
  guest.meta.is_fullscreen = () => true;
  h.wm.updateMetaPositionSize(guest.meta, "size-changed");
  guest.meta.is_fullscreen = () => false;
  guest.meta.is_maximized = () => true;
  h.wm.updateMetaPositionSize(guest.meta, "size-changed");
  assert.equal(renders, 0);
});

test("unknown grab modes do not suppress client tile restoration", () => {
  for (const focusedWindow of ["other", "guest"]) {
    const h = harness();
    const monitor = h.monitor();
    const guest = h.window("VirtualBox");
    const other = h.window("other");
    monitor.appendChild(guest.node);
    monitor.appendChild(other.node);
    const focused = focusedWindow === "guest" ? guest : other;
    focused.node.grabMode = vm.runInContext("GRAB_TYPES.UNKNOWN", h.context);
    h.focus(focused.meta);
    guest.node.renderRect = { x: 500, y: 0, width: 500, height: 500 };
    Object.assign(guest.rect, { x: 500, y: 0, width: 300, height: 200 });
    const reasons = [];
    h.wm.renderTree = (reason) => {
      reasons.push(reason);
      h.tree.apply(h.tree);
    };
    h.wm._handleMoving = h.wm._handleResizing = () => assert.fail("not a move/resize grab");
    h.wm.updateMetaPositionSize(guest.meta, "size-changed");
    assert.deepEqual(reasons, ["size-changed"], focusedWindow);
    assert.ok(
      guest.calls.some(
        (call) => Array.isArray(call) && JSON.stringify(call) === '["resize",true,500,0,500,500]'
      ),
      focusedWindow
    );
    assert.equal(guest.calls.includes("focus"), false);
  }
});

test("real move grabs still suppress unrelated client geometry notifications", () => {
  const h = harness();
  const monitor = h.monitor();
  const guest = h.window("VirtualBox");
  const other = h.window("other");
  monitor.appendChild(guest.node);
  monitor.appendChild(other.node);
  h.focus(other.meta);
  other.node.grabMode = vm.runInContext("GRAB_TYPES.MOVING", h.context);
  h.wm.renderTree = () => assert.fail("must preserve the move grab");
  let moves = 0;
  h.wm._handleMoving = (node) => {
    assert.equal(node, other.node);
    moves++;
  };
  h.wm.updateMetaPositionSize(guest.meta, "size-changed");
  assert.equal(moves, 0);
  h.wm.updateMetaPositionSize(other.meta, "position-changed");
  assert.equal(moves, 1);
});

// Actual extension classes, with desktop timing, files and actors controlled by each test.
// FORGE_SOURCE_ROOT allows the same regressions to be run against the pre-fix snapshot.
function harness() {
  class Actor {
    constructor(props = {}) {
      this.visible = true;
      Object.assign(this, props);
      if (props.style_class) this.styleClasses = new Set(props.style_class.split(" "));
      this.children = [];
    }
    get_name() {
      if (this.destroyed) throw Error("finalized actor");
      return "actor";
    }
    contains(child) {
      return this.children.includes(child);
    }
    get_parent() {
      return this.parent;
    }
    get_stage() {
      let top = this;
      while (top.parent) top = top.parent;
      return top.onStage ? top : null;
    }
    get_n_children() {
      return this.children.length;
    }
    get_children() {
      return [...this.children];
    }
    get_child_at_index(index) {
      return this.children[index];
    }
    add_child(child) {
      child.parent?.remove_child(child);
      this.children.push(child);
      child.parent = this;
    }
    remove_child(child) {
      this.children.splice(this.children.indexOf(child), 1);
      child.parent = null;
    }
    remove_all_children() {
      for (const child of [...this.children]) this.remove_child(child);
    }
    destroy_all_children() {
      for (const child of [...this.children]) child.destroy();
    }
    destroy() {
      this.destroyed = true;
      this.destroy_all_children();
      this.parent?.remove_child(this);
    }
    connect(name, fn) {
      (this.signals ??= []).push(name);
      this.onClick = fn;
      return 1;
    }
    hide() {
      this.visible = false;
    }
    show() {
      this.visible = true;
    }
    set_size(width, height) {
      this.width = width;
      this.height = height;
    }
    set_position(x, y) {
      this.x = x;
      this.y = y;
    }
    set_height(height) {
      this.height = height;
    }
    remove_all_transitions() {}
    get_text_direction() {
      return 1; // (Clutter.TextDirection.LTR)
    }
    // an icon and "…", up to the whole title
    get_preferred_width() {
      return [60, this.naturalWidth ?? 120];
    }
    allocate(box) {
      this.box = box;
    }
    add_style_class_name(name) {
      (this.styleClasses ??= new Set()).add(name);
    }
    remove_style_class_name(name) {
      this.styleClasses?.delete(name);
    }
    set_style_class_name(name) {
      this.styleClasses = new Set(name ? name.split(" ") : []);
    }
    has_style_class_name(name) {
      return !!this.styleClasses?.has(name);
    }
    set_style(style) {
      this.style = style;
    }
    set_clip(x, y, width, height) {
      this.clip = { x, y, width, height };
    }
    get_effect(name) {
      return this.effects?.get(name) ?? null;
    }
    add_effect_with_name(name, effect) {
      (this.effects ??= new Map()).set(name, effect);
    }
    remove_effect_by_name(name) {
      this.effects?.delete(name);
    }
    add_style_pseudo_class(name) {
      (this.pseudoClasses ??= new Set()).add(name);
    }
    queue_repaint() {
      this.repaints = (this.repaints ?? 0) + 1;
    }
    queue_relayout() {}
    // As the Shell theme, resources/tabs.css and the focus border styles resolve
    get_theme_node() {
      const tab = this.has_style_class_name("forge-tab");
      return {
        get_border_width: () => this.borderWidth ?? (tab ? 1 : 3),
        get_border_color: () =>
          tab
            ? { red: 0, green: 0, blue: 0, alpha: 64 }
            : { red: 237, green: 91, blue: 0, alpha: 255 },
        get_background_color: () =>
          this.pseudoClasses?.has("hover")
            ? { red: 81, green: 81, blue: 85, alpha: 255 }
            : { red: 72, green: 72, blue: 75, alpha: 255 },
        get_foreground_color: () => ({ red: 255, green: 255, blue: 255, alpha: 255 }),
        get_box_shadow: () =>
          this.has_style_class_name("forge-tab-selected")
            ? { inset: false, xoffset: 0, yoffset: 0, blur: this.shadowBlur ?? 7, spread: 0 }
            : null,
      };
    }
    // Clutter refuses (g_return_if_fail) a sibling that is not a child of this actor
    insert_child_below(child, above) {
      if (child.parent || (above && above.parent !== this)) return;
      this.add_child(child);
      this.children.splice(this.children.indexOf(child), 1);
      this.children.splice(above ? this.children.indexOf(above) : 0, 0, child);
    }
    insert_child_above(child, below) {
      if (child.parent || (below && below.parent !== this)) return;
      this.add_child(child);
      this.children.splice(this.children.indexOf(child), 1);
      this.children.splice(
        below ? this.children.indexOf(below) + 1 : this.children.length,
        0,
        child
      );
    }
    get_next_sibling() {
      const siblings = this.parent?.children ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get_previous_sibling() {
      const siblings = this.parent?.children ?? [];
      return siblings[siblings.indexOf(this) - 1] ?? null;
    }
    set_child_above_sibling(child, sibling) {
      if (child.parent !== this || (sibling && sibling.parent !== this)) return;
      this.restacks = (this.restacks ?? 0) + 1;
      this.children.splice(this.children.indexOf(child), 1);
      this.children.splice(
        sibling ? this.children.indexOf(sibling) + 1 : this.children.length,
        0,
        child
      );
    }
    set_child_below_sibling(child, sibling) {
      if (child.parent !== this || (sibling && sibling.parent !== this)) return;
      this.restacks = (this.restacks ?? 0) + 1;
      this.children.splice(this.children.indexOf(child), 1);
      this.children.splice(sibling ? this.children.indexOf(sibling) : 0, 0, child);
    }
  }
  const files = new Map();
  const directories = new Set(["/user/forge/config"]);
  const warnings = [];
  const errors = [];
  const copies = [];
  let closed = 0;
  const file = (name) => ({
    get_path: () => name,
    equal: (other) => name === other.get_path(),
    query_exists: () => files.has(name) || directories.has(name),
    make_directory_with_parents: () => {
      directories.add(name);
      return true;
    },
    get_parent: () => file(path.dirname(name)),
    load_contents: () => [true, new TextEncoder().encode(files.get(name))],
    create: () => {
      files.set(name, "");
      return {
        write_all: (data) => files.set(name, data),
        close: () => closed++,
      };
    },
    copy: (target, flags) => {
      copies.push([name, target.get_path(), flags]);
      files.set(target.get_path(), files.get(name));
      return true;
    },
    replace_contents: (data) => {
      files.set(name, data);
      return [true, "etag"];
    },
  });
  const timers = new Map();
  let next = 0;
  let now = 1000000;
  const booleans = new Map();
  const settings = {
    get_boolean: (name) =>
      booleans.get(name) ??
      ["tiling-mode-enabled", "showtab-decoration-enabled", "auto-exit-tabbed"].includes(name),
    get_uint: () => 0,
    get_string: () => "",
    set_uint() {},
  };
  let focus = null;
  const activeWorkspace = {
    index: () => 0,
    get_work_area_for_monitor: () => ({ x: 0, y: 0, width: 2000, height: 1000 }),
  };
  const workspaceManager = {
    get_active_workspace: () => activeWorkspace,
    get_active_workspace_index: () => 0,
  };
  const context = vm.createContext({
    TextDecoder,
    console: { warn: (value) => warnings.push(value) },
    GObject: { Object: class {}, registerClass() {} },
    Logger: {
      debug() {},
      trace() {},
      info() {},
      warn: (value) => warnings.push(value),
      // (an error in delayed work is logged and goes no further: here it fails the test, unless
      // the test expects it)
      error: (value) => {
        if (!errors.expected) throw new Error(value);
        errors.push(value);
      },
    },
    Gio: {
      File: { new_for_path: file },
      FileCreateFlags: { NONE: 0, REPLACE_DESTINATION: 1 },
      FileCopyFlags: { OVERWRITE: 1, TARGET_DEFAULT_PERMS: 2 },
    },
    GLib: {
      get_user_config_dir: () => "/user",
      build_filenamev: (parts) => parts.join("/"),
      get_monotonic_time: () => now,
      PRIORITY_DEFAULT: 0,
      SOURCE_REMOVE: false,
      SOURCE_CONTINUE: true,
      timeout_add: (_, delay, fn) => {
        const id = ++next;
        timers.set(id, fn);
        return id;
      },
      idle_add: (_, fn) => {
        const id = ++next;
        timers.set(id, fn);
        return id;
      },
      Source: { remove: (id) => timers.delete(id) },
    },
    St: {
      Bin: Actor,
      BoxLayout: Actor,
      Button: Actor,
      Icon: Actor,
      DrawingArea: Actor,
      Widget: Actor,
      Side: { TOP: 0, BOTTOM: 1 },
    },
    Shell: {
      WindowTracker: { get_default: () => ({ get_window_app: () => null }) },
      AppSystem: { get_default: () => ({ lookup_app: () => null }) },
    },
    Clutter: {
      // as it places a stack's rows: one under another
      BoxLayout: class {
        orientation = 0;
        spacing = 0;
        vfunc_allocate(container, box) {
          let y = box.y1;
          for (const child of container.get_children()) {
            if (!child.visible && child._forgeBarPart) continue;
            child.allocate({ x1: box.x1, x2: box.x2, y1: y, y2: y + child.height });
            y += child.height + this.spacing;
          }
        }
      },
      ActorBox: class {
        get_width() {
          return this.x2 - this.x1;
        }
        get_height() {
          return this.y2 - this.y1;
        }
      },
      EventType: { KEY_PRESS: 4 },
      KEY_Escape: 0xff1b,
      get_current_event: () => null,
      Orientation: { VERTICAL: 1, HORIZONTAL: 0 },
      TextDirection: { LTR: 1, RTL: 2 },
      DesaturateEffect: class {
        constructor(props) {
          Object.assign(this, props);
        }
      },
    },
    Meta: {
      MotionDirection: { LEFT: "LEFT", RIGHT: "RIGHT", UP: "UP", DOWN: "DOWN" },
      GrabOp: { WINDOW_BASE: 1 },
      MaximizeFlags: { BOTH: 3 },
    },
    Utils: {
      createEnum: (names) => Object.fromEntries(names.map((name) => [name, name])),
      dpi: () => 1,
      monitorIndex: (name) => Number(name.match(/^mo(\d+)/)[1]),
      orientationFromLayout: (layout) => (layout === "HSPLIT" ? "HORIZONTAL" : "VERTICAL"),
      directionFromGrab: (grab) => grab,
      orientationFromGrab: (grab) => (["LEFT", "RIGHT"].includes(grab) ? "HORIZONTAL" : "VERTICAL"),
      resolveDirection: (direction) => direction.toUpperCase(),
      positionFromDirection: (direction) =>
        ["RIGHT", "DOWN"].includes(direction) ? "AFTER" : "BEFORE",
      removeGapOnRect: (rect) => ({ ...rect }),
      rectContainsPoint: (rect, point) =>
        point[0] >= rect.x &&
        point[0] <= rect.x + rect.width &&
        point[1] >= rect.y &&
        point[1] <= rect.y + rect.height,
      grabMode: () => "RESIZING",
    },
    Window: {
      WINDOW_MODES: { TILE: "TILE", FLOAT: "FLOAT", GRAB_TILE: "GRAB_TILE", DEFAULT: "DEFAULT" },
    },
    imports: { byteArray: { toString: (bytes) => new TextDecoder().decode(bytes) } },
    global: {
      connect: () => 0,
      disconnect() {},
      get_window_actors: () => [],
      window_group: new Actor({ onStage: true }),
      workspace_manager: workspaceManager,
      display: {
        get_focus_window: () => focus,
        get_current_monitor: () => 0,
        get_current_time: () => 1,
        get_workspace_manager: () => workspaceManager,
        get_n_monitors: () => 1,
      },
    },
  });
  const root = process.env.FORGE_SOURCE_ROOT || path.join(__dirname, "..");
  function load(name, exports) {
    const sourcePath =
      name === "lib/css/index.js" ? path.join(__dirname, "..", name) : path.join(root, name);
    const source = fs
      .readFileSync(sourcePath, "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "")
      .replace(/^export /gm, "");
    // (a snapshot can lack a name)
    const named = exports
      .split(", ")
      .map((name) => `${name}: typeof ${name} === "undefined" ? undefined : ${name}`);
    vm.runInContext(`${source}\nObject.assign(globalThis, {${named}});`, context);
  }
  if (fs.existsSync(path.join(root, "lib/extension/mutter-safe.js")))
    load("lib/extension/mutter-safe.js", "isWindowAlive, safeRaise, safeFocus, safeActivate");
  if (fs.existsSync(path.join(root, "lib/extension/tab-metadata.js")))
    load("lib/extension/tab-metadata.js", "resolveWindowApp, TabMetadata");
  load("lib/css/index.js", "parse, stringify");
  load("lib/shared/settings.js", "ConfigManager");
  load("lib/shared/theme.js", "ThemeManagerBase");
  load("lib/shared/window-corners.js", "normalizeRadius");
  if (fs.existsSync(path.join(root, "lib/extension/tab-bar-layout.js")))
    load("lib/extension/tab-bar-layout.js", "TabBarLayout, tabWidths");
  if (fs.existsSync(path.join(root, "lib/extension/tab-shapes.js")))
    load(
      "lib/extension/tab-shapes.js",
      "tabScene, tabOverlap, tabRadius, readableText, rowOutline, selectedTabOutline"
    );
  if (fs.existsSync(path.join(root, "lib/extension/tab-bar.js")))
    load("lib/extension/tab-bar.js", "TabShapes, TabHighlight");
  if (fs.existsSync(path.join(root, "lib/extension/tab-pointer.js")))
    load("lib/extension/tab-pointer.js", "connectTabPointer");
  load("lib/extension/tree.js", "Node, Tree, Queue, LAYOUT_TYPES, NODE_TYPES");
  load("lib/extension/window.js", "WindowManager, tabPlace");
  const wm = Object.create(context.WindowManager.prototype);
  Object.assign(wm, {
    ext: { settings },
    windowProps: { overrides: [] },
    determineSplitLayout: () => "HSPLIT",
    bindWorkspaceSignals() {},
    calculateGaps: () => 0,
    floatingWindow: (node) => node.isFloat(),
    updateBorderLayout() {},
    updateDecorationLayout() {},
    queueEvent() {},
  });
  const tree = Object.assign(Object.create(context.Tree.prototype), {
    _type: "ROOT",
    _nodes: [],
    _data: new Actor(),
    _extWm: wm,
    settings,
    defaultStackHeight: 35,
  });
  wm._tree = tree;
  function group(layout = "HSPLIT", type = "CON", value = new Actor()) {
    const node = new context.Node(type, value);
    node.settings = settings;
    node.layout = layout;
    return node;
  }
  function window(title = "app", rect = { x: 0, y: 0, width: 500, height: 500 }) {
    let alive = true;
    const actor = new Actor();
    const calls = [];
    const meta = {
      title,
      minimized: false,
      get_title: () => title,
      get_wm_class: () => title,
      get_id: () => title,
      get_workspace: () => activeWorkspace,
      get_monitor: () => 0,
      located_on_workspace: (workspace) => workspace === activeWorkspace,
      showing_on_its_workspace: () => true,
      appears_focused: true,
      get_frame_rect: () => ({ ...rect }),
      get_compositor_private: () => (alive ? actor : null),
      get_min_size: () => [true, 100, 100],
      client_rect_to_frame_rect: (rect) => rect,
      set_unmaximize_flags() {},
      unmaximize() {},
      is_fullscreen: () => false,
      is_maximized: () => false,
      raise: () => calls.push("raise"),
      focus: () => calls.push("focus"),
      activate: () => calls.push("activate"),
      move_frame: (...args) => calls.push(["move", ...args]),
      move_resize_frame: (...args) => calls.push(["resize", ...args]),
    };
    const node = Object.assign(Object.create(context.Node.prototype), {
      _type: "WINDOW",
      _data: meta,
      _nodes: [],
      _actor: actor,
      tab: new Actor(),
      mode: "TILE",
      settings,
      percent: 0,
    });
    node._rect = { ...rect };
    return {
      node,
      meta,
      calls,
      rect,
      actor,
      die: () => {
        alive = false;
      },
    };
  }
  function monitor() {
    const node = group("HSPLIT", "MONITOR", "mo0ws0");
    node.actorBin = new Actor();
    tree.appendChild(node);
    return node;
  }
  const config = new context.ConfigManager({ dir: { get_path: () => "/extension" } });
  files.set("/extension/config/windows.json", '{"overrides":[]}');
  return {
    context,
    wm,
    tree,
    settings,
    booleans,
    group,
    window,
    monitor,
    focus: (meta) => (focus = meta),
    files,
    file,
    config,
    copies,
    warnings,
    errors,
    closed: () => closed,
    timers,
    tick: (ms) => {
      now += ms * 1000;
      for (const [id, fn] of [...timers]) {
        let again = false;
        try {
          again = fn();
        } catch (e) {
          // (as GJS does: it logs the error and removes the source)
          if (!errors.expected) throw e;
          errors.push(e.message);
        }
        if (!again) timers.delete(id);
      }
    },
  };
}

for (const layout of ["HSPLIT", "VSPLIT"])
  for (const sameParent of [true, false])
    for (const groupLayout of ["TABBED", "STACKED"])
      test(`center drop in ${layout} creates ${groupLayout} with only the hovered window (${
        sameParent ? "same container" : "another monitor"
      })`, () => {
        const h = harness();
        const monitor = h.monitor();
        const split = h.group(layout);
        split.rect = { x: 2000, y: 0, width: 2000, height: 1000 };
        monitor.appendChild(split);
        const windows = Array.from({ length: 5 }, (_, index) =>
          h.window(`window${index}`, {
            x: 2000 + (layout === "HSPLIT" ? index * 400 : 0),
            y: layout === "VSPLIT" ? index * 200 : 0,
            width: layout === "HSPLIT" ? 400 : 2000,
            height: layout === "VSPLIT" ? 200 : 1000,
          })
        );
        for (const window of windows) split.appendChild(window.node);
        const dragged = sameParent ? windows[0] : h.window("from other monitor");
        if (!sameParent) {
          const sourceMonitor = h.group("HSPLIT", "MONITOR", "mo1ws0");
          h.tree.appendChild(sourceMonitor);
          sourceMonitor.appendChild(dragged.node);
        }
        const hovered = windows[2];
        dragged.node.mode = "GRAB_TILE";
        dragged.node.previewHint = new h.context.St.Bin();
        h.wm.nodeWinAtPointer = hovered.node;
        h.wm.getPointer = () => [
          hovered.rect.x + hovered.rect.width / 2,
          hovered.rect.y + hovered.rect.height / 2,
        ];
        h.settings.get_string = () => groupLayout.toLowerCase();
        h.booleans.set("preview-hint-enabled", true);

        h.wm.moveWindowToPointer(dragged.node, true);
        const hint = dragged.node.previewHint;
        assert.deepEqual(
          { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
          hovered.rect
        );
        assert.equal(split.layout, layout);
        assert.equal(split.childNodes.length, 5);

        h.wm.moveWindowToPointer(dragged.node);
        const group = hovered.node.parentNode;
        assert.notEqual(group, split);
        assert.equal(group.layout, groupLayout);
        assert.equal(group.parentNode, split);
        assert.deepEqual([...group.childNodes], [hovered.node, dragged.node]);
        assert.equal(split.layout, layout);
        const expected = windows
          .filter((window) => !sameParent || window !== dragged)
          .map((window) => (window === hovered ? group : window.node));
        assert.deepEqual([...split.childNodes], expected);
      });

test("#541: containers accept a null rectangle until their first render", () => {
  const h = harness();
  const node = h.group();
  assert.doesNotThrow(() => {
    node.rect = null;
  });
  assert.equal(node.rect, null);
});

test("#516: detaching returns the node and clears its former parent", () => {
  const h = harness();
  const parent = h.group();
  const { node } = h.window();
  parent.appendChild(node);
  assert.equal(parent.removeChild(node), node);
  assert.equal(node.parentNode, null);
});

test("#572: removing a workspace renumbers its successors and their monitor IDs", () => {
  const h = harness();
  for (let index = 0; index < 3; index++) {
    const ws = h.group("HSPLIT", "WORKSPACE", `ws${index}`);
    ws.actorBin = new h.context.St.Bin();
    h.tree.appendChild(ws);
    ws.appendChild(h.group("HSPLIT", "MONITOR", `mo0ws${index}`));
  }
  const third = h.tree.findNode("ws2");
  h.tree.removeWorkspace(1);
  assert.equal(h.tree.findNode("ws1"), third);
  assert.equal(third.childNodes[0].nodeValue, "mo0ws1");
});

test("#557: moving a tabbed group preserves its decoration and living tabs", () => {
  const h = harness();
  const source = h.group();
  const target = h.group();
  const tabs = h.group("TABBED");
  const { node } = h.window();
  tabs.appendChild(node);
  tabs.decoration.add_child(node.tab);
  source.appendChild(tabs);
  target.appendChild(tabs);
  assert.ok(tabs.decoration);
  assert.equal(tabs.decoration.destroyed, undefined);
  assert.equal(node.tab.destroyed, undefined);
});

test("#557: deleting a group destroys its decoration while detaching surviving foreign tabs", () => {
  const h = harness();
  const monitor = h.monitor();
  const tabs = h.group("HSPLIT");
  monitor.appendChild(tabs);
  const own = h.window("own");
  tabs.appendChild(own.node);
  const foreign = h.window("foreign");
  monitor.appendChild(foreign.node);
  const ownTab = own.node.tab;
  tabs.decoration.add_child(ownTab);
  tabs.decoration.add_child(foreign.node.tab);
  h.tree.removeNode(own.node);
  assert.equal(ownTab.destroyed, true);
  assert.equal(tabs.decoration, null);
  assert.equal(foreign.node.tab.destroyed, undefined);
  assert.equal(foreign.node.tab.get_parent(), null);
});

test("#567: leaving tabbed and stacked modes restores the original split direction", () => {
  const h = harness();
  const node = h.group("VSPLIT");
  for (const layout of ["TABBED", "STACKED"]) {
    node.layout = layout;
    node.restoreSplitLayout("HSPLIT");
    assert.equal(node.layout, "VSPLIT");
  }
});

test("#527: split toggle exits a tabbed layout", () => {
  const h = harness();
  const parent = h.group("TABBED");
  const w = h.window();
  parent.appendChild(w.node);
  h.tree.appendChild(parent);
  h.focus(w.meta);
  h.wm.renderTree = () => {};
  h.wm.command({ name: "LayoutToggle" });
  assert.equal(parent.layout, "HSPLIT");
});

test("#536: a missing config file is created and closed when its directory already exists", () => {
  const h = harness();
  const file = h.config.windowConfigFile;
  assert.equal(file.get_path(), "/user/forge/config/windows.json");
  assert.equal(h.closed(), 1);
  assert.equal(h.files.get(file.get_path()), '{"overrides":[]}');
});

for (const text of ["", "broken", '{"overrides":null}'])
  test(`#579: invalid window configuration (${JSON.stringify(text)}) falls back safely`, () => {
    const h = harness();
    h.files.set("/user/forge/config/windows.json", text);
    assert.equal(h.config.windowProps.overrides.length, 0);
    if (text) assert.equal(h.files.get("/user/forge/config/windows.json.bak"), text);
  });

test("#584: an unreadable source never deletes the existing stylesheet", () => {
  const h = harness();
  h.context.Gio.IOErrorEnum = { PERMISSION_DENIED: 1 };
  h.context.Gio.FileQueryInfoFlags = { NONE: 0 };
  const theme = Object.create(h.context.ThemeManagerBase.prototype);
  const failure = Object.assign(new Error("Permission denied"), { matches: () => true });
  const source = {
    copy: () => {
      throw failure;
    },
    query_info: () => ({ get_attribute_boolean: () => false }),
  };
  let deleted = false;
  const target = {
    query_exists: () => true,
    query_info: () => ({ get_attribute_boolean: () => false }),
    delete: () => {
      deleted = true;
    },
  };
  assert.throws(() => theme._copyFile(source, target), /Permission denied/);
  assert.equal(deleted, false);
});

test("#583: CSS lookups tolerate comments and missing rules", () => {
  const h = harness();
  const theme = Object.create(h.context.ThemeManagerBase.prototype);
  theme.cssAst = h.context.parse("/* comment */ .other { color: red; }");
  assert.doesNotThrow(() => theme.getCssProperty(".tabbed", "color"));
  assert.equal(Object.keys(theme.getCssProperty(".tabbed", "color")).length, 0);
});

test("#583: incomplete stylesheets retain custom colours and gain defaults with a backup", () => {
  const h = harness();
  h.files.set("/extension/stylesheet.css", ".tabbed { color: blue; border-width: 3px; }");
  const original = "/* mine */ .tabbed { color: red; }";
  h.files.set("/user/forge/stylesheet/forge/stylesheet.css", original);
  const theme = Object.create(h.context.ThemeManagerBase.prototype);
  theme.configMgr = h.config;
  theme._importCss();
  assert.equal(theme.getCssProperty(".tabbed", "color").value, "red");
  assert.equal(theme.getCssProperty(".tabbed", "border-width").value, "3px");
  assert.equal(h.files.get("/user/forge/stylesheet/forge/stylesheet.css.bak"), original);
});

test("#584: stylesheet updates back up beside the source and use default permissions", () => {
  const h = harness();
  h.files.set("/extension/stylesheet.css", ".tabbed { color: blue; }");
  h.files.set("/user/forge/stylesheet/forge/stylesheet.css", ".tabbed { color: red; }");
  const theme = Object.create(h.context.ThemeManagerBase.prototype);
  theme.configMgr = h.config;
  theme.settings = h.settings;
  theme._needUpdate = () => true;
  assert.equal(theme.patchCss(), true);
  assert.equal(h.copies[0][1], "/user/forge/stylesheet/forge/stylesheet.css.bak");
  assert.ok(h.copies.every((copy) => copy[2] & h.context.Gio.FileCopyFlags.TARGET_DEFAULT_PERMS));
});

test("#573: two windows of the same app can each have their own float rule", () => {
  const h = harness();
  const saved = [];
  h.wm.windowProps = { overrides: [] };
  h.wm.ext.configMgr = { changeWindowProps: (change) => saved.push(change) };
  const first = h.window("edge-1");
  const second = h.window("edge-2");
  first.meta.get_wm_class = second.meta.get_wm_class = () => "microsoft-edge";
  h.wm.addFloatOverride(first.meta, true);
  h.wm.addFloatOverride(second.meta, true);
  assert.equal(h.wm.windowProps.overrides.length, 2);
  h.wm.removeFloatOverride(first.meta, true);
  assert.equal(h.wm.windowProps.overrides.length, 1);
  assert.equal(h.wm.windowProps.overrides[0].wmId, "edge-2");
  assert.equal(saved.length, 0, "a rule for one window is not saved");
});

test("#550: floating keyboard resize moves the requested top or bottom edge", () => {
  const h = harness();
  const w = h.window("float", { x: 0, y: 100, width: 500, height: 400 });
  w.node.mode = "FLOAT";
  h.tree.appendChild(w.node);
  h.focus(w.meta);
  const frames = [];
  h.wm.move = (_, rect) => frames.push(rect);
  h.wm.resize("UP", 20);
  h.wm.resize("DOWN", 20);
  assert.equal(frames[0].y, 80);
  assert.equal(frames[0].height, 420);
  assert.equal(frames[1].y, 100);
  assert.equal(frames[1].height, 420);
});

test("#550: keyboard resizing an empty workspace is harmless", () => {
  const h = harness();
  assert.doesNotThrow(() => h.wm.resize("UP", 20));
});

test("#551: frame movement sends one combined request", () => {
  const h = harness();
  const w = h.window();
  h.wm.move(w.meta, { ...w.rect, x: 100 });
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0][0], "resize");
});

test("#554: splits respect minimum sizes, normalize shares and conserve every pixel", () => {
  const h = harness();
  const monitor = h.monitor();
  monitor._rect = { width: 1000, height: 500 };
  const first = h.window("first");
  const second = h.window("second");
  first.node.percent = 0.1;
  second.node.percent = 0.3;
  first.meta.get_min_size = () => [true, 400, 100];
  monitor.appendChild(first.node);
  monitor.appendChild(second.node);
  const sizes = Array.from(h.tree.computeSizes(monitor, monitor.childNodes));
  assert.ok(sizes[0] >= 400);
  assert.equal(
    sizes.reduce((sum, size) => sum + size),
    1000
  );
  assert.equal(first.node.percent, 0.1);
});

test("#553: a resize stops when its neighbour reaches its minimum", () => {
  const h = harness();
  const first = h.window("first");
  const second = h.window("second");
  second.meta.get_min_size = () => [true, 300, 100];
  assert.deepEqual(
    Array.from(h.wm._resizePairSizes(first.node, 500, second.node, 500, 950, "HORIZONTAL")),
    [700, 300]
  );
});

test("#556: repeated keyboard resizing updates layout shares immediately without fake grabs", () => {
  const h = harness();
  const monitor = h.monitor();
  const first = h.window("first");
  const second = h.window("second");
  monitor.appendChild(first.node);
  monitor.appendChild(second.node);
  h.tree.processNode(monitor);
  h.focus(first.meta);
  for (let i = 0; i < 3; i++) h.wm.resize("RIGHT", 20);
  assert.equal(first.node.rect.width, 1060);
  assert.equal(second.node.rect.width, 940);
  assert.equal(h.wm.grabOp, undefined);
  assert.equal(h.wm._liveResizeSrcId, undefined);
  h.wm.resize("RIGHT", 2000);
  assert.equal(second.node.rect.width, 100);
});

test("#555: resizing an outer edge of a nested split leaves its inner sibling unchanged", () => {
  const h = harness();
  const monitor = h.monitor();
  const split = h.group("HSPLIT");
  const neighbour = h.window("neighbour");
  const first = h.window("first");
  const sibling = h.window("sibling");
  monitor.appendChild(neighbour.node);
  monitor.appendChild(split);
  split.appendChild(first.node);
  split.appendChild(sibling.node);
  h.tree.processNode(monitor);
  const previous = sibling.node.rect.width;
  h.focus(first.meta);
  h.wm.resize("LEFT", 20);
  assert.equal(first.node.rect.width, 520);
  assert.equal(sibling.node.rect.width, previous);
  assert.equal(neighbour.node.rect.width, 980);
});

test("#568/#553: stacked title lists contribute all header rows to minimum height", () => {
  const h = harness();
  const stack = h.group("STACKED");
  stack.appendChild(h.window("first").node);
  stack.appendChild(h.window("second").node);
  assert.equal(h.tree.minSizeOf(stack, "VERTICAL"), 170);
});

test("#562: any tab resizes the outer group's edge against its actual neighbour", () => {
  const h = harness();
  const monitor = h.monitor();
  const tabs = h.group("TABBED");
  const first = h.window("first");
  const last = h.window("last");
  const next = h.window("next");
  monitor.appendChild(tabs);
  tabs.appendChild(first.node);
  tabs.appendChild(last.node);
  monitor.appendChild(next.node);
  assert.deepEqual(Array.from(h.wm._resizePairFor(last.node, "RIGHT")), [tabs, next.node]);
});

test("#558: live resize requests affect only changed neighbours in the resized subtree", () => {
  const h = harness();
  const monitor = h.monitor();
  const group = h.group();
  monitor.appendChild(group);
  const drag = h.window("drag");
  const neighbour = h.window("neighbour");
  const other = h.window("other");
  group.appendChild(drag.node);
  group.appendChild(neighbour.node);
  monitor.appendChild(other.node);
  neighbour.node.renderRect = neighbour.rect;
  other.node.renderRect = other.rect;
  h.tree.processNode = () => {};
  h.wm._liveResizeNeighbors(drag.node, new Set([group]));
  h.wm._liveResizeNeighbors(drag.node, new Set([group]));
  assert.equal(neighbour.calls.length, 1);
  assert.equal(other.calls.length, 0);
});

test("#569: entering a group returns to its last-used live window", () => {
  const h = harness();
  const tabs = h.group("TABBED");
  const first = h.window("first");
  const last = h.window("last");
  tabs.appendChild(first.node);
  tabs.appendChild(last.node);
  tabs.lastTabFocus = last.meta;
  assert.equal(h.tree._entryWindow(tabs, false), last.node);
  last.meta.minimized = true;
  assert.equal(h.tree._entryWindow(tabs, false), first.node);
});

test("#571: a split inside tabs has its own clickable tab and raises its whole visible member", () => {
  const h = harness();
  const monitor = h.monitor();
  const tabs = h.group("TABBED");
  const split = h.group("HSPLIT");
  monitor.appendChild(tabs);
  tabs.appendChild(split);
  const first = h.window("first");
  const last = h.window("last");
  split.appendChild(first.node);
  split.appendChild(last.node);
  h.tree.cleanTree();
  assert.equal(tabs.layout, "TABBED");
  h.tree._updateConTab(split);
  assert.ok(split.tab);
  assert.match(split.tab.get_child_at_index(1).label, /\(\+1\)/);
  h.wm._raiseGroupMembers(first.node);
  assert.ok(last.calls.includes("raise"));
  assert.equal(first.calls.at(-1), "raise");
});

for (const [action, before, after] of [
  ["LayoutTabbedToggle", "STACKED", "TABBED"],
  ["LayoutStackedToggle", "TABBED", "STACKED"],
])
  test(`${action} inside a split member changes its existing outer group`, () => {
    const h = harness();
    const monitor = h.monitor(),
      outer = h.group(before),
      split = h.group("HSPLIT");
    monitor.appendChild(outer);
    outer.appendChild(split);
    const first = h.window("terminal"),
      last = h.window("files");
    split.appendChild(first.node);
    split.appendChild(last.node);
    h.booleans.set("tabbed-tiling-mode-enabled", true);
    h.booleans.set("stacked-tiling-mode-enabled", true);
    h.focus(first.meta);
    h.wm.renderTree = () => h.tree.normalizeGroups();
    h.wm._raiseGroupMembers = () => {};
    h.wm.command({ name: action });
    assert.equal(outer.layout, after);
    assert.equal(split.layout, "HSPLIT");
    assert.equal(first.node.parentNode, split);
    assert.equal(last.node.parentNode, split);
    assert.equal(
      h.tree.getNodeByLayout("TABBED").length + h.tree.getNodeByLayout("STACKED").length,
      1
    );
  });

test("nested groups are removed through splits without destroying window tabs or session sizes", () => {
  const h = harness();
  const monitor = h.monitor();
  const outer = h.group("TABBED");
  const split = h.group("HSPLIT");
  const inner = h.group("TABBED");
  const independent = h.group("STACKED");
  monitor.appendChild(outer);
  monitor.appendChild(independent);
  outer.percent = 0.65;
  independent.percent = 0.35;
  outer.appendChild(split);
  split.appendChild(inner);
  inner.percent = 0.6;
  const terminal = h.window("terminal"),
    files = h.window("files"),
    unrelated = h.window("unrelated");
  inner.appendChild(terminal.node);
  inner.decoration.add_child(terminal.node.tab);
  split.appendChild(files.node);
  files.node.percent = 0.4;
  independent.appendChild(unrelated.node);
  const bar = inner.decoration;
  const tab = terminal.node.tab;
  h.tree.attachNode = inner;
  h.tree.normalizeGroups();
  assert.deepEqual([...split.childNodes], [terminal.node, files.node]);
  assert.equal(split.parentNode, outer);
  assert.equal(outer.layout, "TABBED");
  assert.equal(independent.layout, "STACKED");
  assert.deepEqual(
    [outer.percent, independent.percent, terminal.node.percent, files.node.percent],
    [0.65, 0.35, 0.6, 0.4]
  );
  assert.equal(terminal.node.tab, tab);
  assert.equal(tab.destroyed, undefined);
  assert.equal(terminal.actor.destroyed, undefined);
  assert.equal(bar.destroyed, true);
  assert.equal(h.tree.attachNode, split);
  h.tree.normalizeGroups();
  assert.deepEqual([...split.childNodes], [terminal.node, files.node]);
});

for (const outerLayout of ["TABBED", "STACKED"])
  test(`center drop onto a split inside ${outerLayout} joins the outer group with a matching preview`, () => {
    const h = harness();
    const monitor = h.monitor();
    const outer = h.group(outerLayout),
      split = h.group("HSPLIT");
    monitor.appendChild(outer);
    outer.appendChild(split);
    outer.rect = { x: 0, y: 0, width: 1000, height: 500 };
    const hovered = h.window("terminal"),
      other = h.window("files"),
      dragged = h.window("dragged");
    split.appendChild(hovered.node);
    split.appendChild(other.node);
    monitor.appendChild(dragged.node);
    dragged.node.mode = "GRAB_TILE";
    dragged.node.previewHint = new h.context.St.Bin();
    h.wm.nodeWinAtPointer = hovered.node;
    h.wm.getPointer = () => [500, 250];
    h.settings.get_string = () => "tabbed";
    h.booleans.set("preview-hint-enabled", true);
    h.wm.moveWindowToPointer(dragged.node, true);
    const preview = dragged.node.previewHint;
    assert.deepEqual(
      { x: preview.x, y: preview.y, width: preview.width, height: preview.height },
      outer.rect
    );
    h.wm.moveWindowToPointer(dragged.node);
    assert.equal(dragged.node.parentNode, outer);
    assert.equal(hovered.node.parentNode, split);
    assert.equal(other.node.parentNode, split);
    assert.equal(
      outer.getNodeByLayout("TABBED").length + outer.getNodeByLayout("STACKED").length,
      1
    );
  });

test("splitting a tab member keeps its original node and can wrap a whole split subtree", () => {
  const h = harness();
  const monitor = h.monitor(),
    tabs = h.group("TABBED");
  monitor.appendChild(tabs);
  const first = h.window("terminal"),
    last = h.window("files");
  tabs.appendChild(first.node);
  tabs.appendChild(last.node);
  const originalTab = first.node.tab;
  h.tree.split(first.node, "HORIZONTAL", true);
  const split = first.node.parentNode;
  assert.equal(split.layout, "HSPLIT");
  assert.equal(split.parentNode, tabs);
  assert.equal(split.childNodes[0], first.node);
  assert.equal(first.node.tab, originalTab);
  h.tree.split(split, "VERTICAL", true);
  assert.equal(split.parentNode.layout, "VSPLIT");
  assert.equal(split.parentNode.parentNode, tabs);
  assert.equal(first.node.parentNode, split);
  assert.deepEqual([...h.tree.nodeWindows], [last.node, first.node]);
});

test("#570: a growing window waits for its shrinking neighbour to vacate the destination", () => {
  const h = harness();
  const monitor = h.monitor();
  const growing = h.window("growing", { x: 0, y: 0, width: 500, height: 500 });
  const shrinking = h.window("shrinking", { x: 500, y: 0, width: 500, height: 500 });
  monitor.appendChild(growing.node);
  monitor.appendChild(shrinking.node);
  h.wm._rememberRequest(growing.meta, growing.rect);
  h.wm._rememberRequest(shrinking.meta, shrinking.rect);
  h.wm.moveAll([
    [growing.meta, { x: 0, y: 0, width: 700, height: 500 }],
    [shrinking.meta, { x: 700, y: 0, width: 300, height: 500 }],
  ]);
  assert.equal(growing.calls.length, 0);
  assert.equal(shrinking.calls.length, 1);
  shrinking.rect.x = 700;
  shrinking.rect.width = 300;
  h.tick(16);
  assert.equal(growing.calls.length, 1);
  assert.equal(h.wm._queuedMoves.size, 0);
});

test("#570 integration: queued movement cannot retile windows after a drag begins", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window();
  monitor.appendChild(w.node);
  h.wm._queuedMoves = new Map([[w.meta, { rect: w.rect }]]);
  w.node.mode = "GRAB_TILE";
  h.wm._flushMoves();
  assert.equal(w.calls.length, 0);
  assert.equal(h.wm._queuedMoves.size, 0);
});

test("#520: unmanaged or finalized windows are not raised or focused", () => {
  const h = harness();
  const w = h.window();
  w.die();
  assert.equal(h.context.safeRaise(w.meta), false);
  assert.equal(h.context.safeFocus(w.meta, 1), false);
  const finalized = {
    get_compositor_private() {
      throw Error("finalized");
    },
  };
  assert.equal(h.context.isWindowAlive(finalized), false);
  assert.equal(w.calls.length, 0);
});

test("#575: a window from another workspace cannot leave a focus border on the current one", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window();
  monitor.appendChild(w.node);
  h.focus(w.meta);
  h.booleans.set("focus-border-toggle", true);
  w.actor.border = new h.context.St.Bin({ visible: false });
  w.meta.located_on_workspace = () => false;
  h.wm.calculateGaps = () => 8;
  h.wm.showWindowBorders();
  assert.equal(w.actor.border.visible, false);
});

test("focus and split borders follow the global tiling toggle", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window();
  monitor.appendChild(w.node);
  h.focus(w.meta);
  h.booleans.set("focus-border-toggle", true);
  h.booleans.set("split-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  w.actor.border = new h.context.St.Bin({ visible: false });
  h.wm.showWindowBorders();
  assert.equal(w.actor.border.visible, true);
  assert.equal(w.actor.splitBorder.visible, true);
  h.booleans.set("tiling-mode-enabled", false);
  h.wm.showWindowBorders();
  assert.equal(w.actor.border.visible, false);
  assert.equal(w.actor.splitBorder.visible, false);
  h.booleans.set("tiling-mode-enabled", true);
  h.wm.showWindowBorders();
  assert.equal(w.actor.border.visible, true);
  assert.equal(w.actor.splitBorder.visible, true);
  h.booleans.set("focus-border-toggle", false);
  h.wm.showWindowBorders();
  assert.equal(w.actor.border.visible, false);
  assert.equal(w.actor.splitBorder.visible, false);
});

test("#574: a single tile shows its split hint above the focus border", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window();
  monitor.appendChild(w.node);
  h.focus(w.meta);
  h.booleans.set("focus-border-toggle", true);
  h.booleans.set("split-border-toggle", true);
  w.actor.border = new h.context.St.Bin();
  h.context.global.window_group.add_child(w.actor);
  h.context.global.window_group.add_child(w.actor.border);
  h.wm.calculateGaps = () => 8;
  h.wm.showWindowBorders();
  assert.ok(w.actor.splitBorder);
  assert.equal(w.actor.splitBorder.visible, true);
  const order = h.context.global.window_group.children;
  assert.ok(order.indexOf(w.actor.splitBorder) > order.indexOf(w.actor.border));
});

// Binds the window manager's signals against stubs and returns the display's handlers by name
function bindDisplaySignals(h) {
  const handlers = new Map();
  const ignore = { connect: () => 1 };
  Object.assign(h.context.global.display, {
    connect: (name, fn) => {
      handlers.set(name, fn);
      return handlers.size;
    },
  });
  Object.assign(h.context.global.workspace_manager, { ...ignore, get_n_workspaces: () => 0 });
  h.context.global.window_manager = ignore;
  h.context.Main = { overview: ignore };
  h.settings.connect = (name, fn) => {
    if (name === "changed") h.settingsChanged = (key) => fn(h.settings, key);
    return 1;
  };
  h.wm._bindSignals();
  return handlers;
}

// What Mutter's sync_actor_stacking() does when the window actors are out of order: it lowers
// each window actor, topmost first, to the bottom of the window group
function mutterReorder(windowGroup, stack) {
  for (const actor of [...stack].reverse()) windowGroup.set_child_below_sibling(actor, null);
}

test("after Mutter restacks, the focus border sits directly above its window and below its popup", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window("parent");
  // another app's window below; the tile is alone on its monitor, so it has a split hint
  const other = h.window("other");
  monitor.appendChild(w.node);
  h.booleans.set("focus-border-toggle", true);
  h.booleans.set("split-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  const windowGroup = h.context.global.window_group;
  windowGroup.add_child(other.actor);
  windowGroup.add_child(w.actor);
  w.actor.border = new h.context.St.Bin();
  windowGroup.add_child(w.actor.border);
  h.wm._windowActors = new Set([w.actor, other.actor]);
  // the parent keeps Mutter's focus while its popup is open
  h.focus(w.meta);
  h.wm.showWindowBorders();
  const handlers = bindDisplaySignals(h);
  assert.equal(typeof handlers.get("restacked"), "function");
  // a popup (untracked by Forge) opens above its parent
  const popup = new h.context.St.Bin();
  windowGroup.add_child(popup);
  mutterReorder(windowGroup, [other.actor, w.actor, popup]);
  handlers.get("restacked")();
  const order = windowGroup.children;
  const at = (actor) => order.indexOf(actor);
  assert.equal(at(w.actor.border), at(w.actor) + 1);
  assert.equal(at(w.actor.splitBorder), at(w.actor.border) + 1);
  assert.ok(at(popup) > at(w.actor.splitBorder));
  assert.ok(at(other.actor) < at(w.actor));
});

test("after Mutter restacks, a tab bar sits directly above its group's shown window and below a popup", () => {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  const windowGroup = h.context.global.window_group;
  [second, first].forEach((w) => windowGroup.add_child(w.actor));
  h.tree.processNode(monitor);
  h.focus(first.meta);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  assert.equal(group.decoration.visible, true);
  const popup = new h.context.St.Bin();
  windowGroup.add_child(popup);
  mutterReorder(windowGroup, [second.actor, first.actor, popup]);
  const order = windowGroup.children;
  assert.ok(order.indexOf(group.decoration) > order.indexOf(popup));
  bindDisplaySignals(h).get("restacked")();
  assert.equal(order.indexOf(group.decoration), order.indexOf(first.actor) + 1);
  assert.ok(order.indexOf(popup) > order.indexOf(group.decoration));
});

test("a restack leaves borders and tab bars that are already in place untouched", () => {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  h.booleans.set("focus-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  const windowGroup = h.context.global.window_group;
  [second, first].forEach((w) => windowGroup.add_child(w.actor));
  first.actor.border = new h.context.St.Bin();
  windowGroup.add_child(first.actor.border);
  h.wm._windowActors = new Set([first.actor, second.actor]);
  h.tree.processNode(monitor);
  h.focus(first.meta);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  h.wm.showWindowBorders();
  const before = [...windowGroup.children];
  windowGroup.restacks = 0;
  h.wm.restackDecorations();
  assert.equal(windowGroup.restacks, 0);
  assert.deepEqual(windowGroup.children, before);
});

test("a window outside the window group during an effect does not detach its border", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window();
  monitor.appendChild(w.node);
  h.booleans.set("focus-border-toggle", true);
  h.booleans.set("split-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  const windowGroup = h.context.global.window_group;
  const effect = new h.context.St.Bin();
  windowGroup.add_child(effect);
  effect.add_child(w.actor);
  w.actor.border = new h.context.St.Bin();
  windowGroup.add_child(w.actor.border);
  h.wm._windowActors = new Set([w.actor]);
  h.focus(w.meta);
  h.wm.showWindowBorders();
  h.wm.restackDecorations();
  assert.equal(w.actor.border.get_parent(), windowGroup);
  assert.equal(w.actor.splitBorder.get_parent(), windowGroup);
  // back in the window group, the border returns to its place
  windowGroup.add_child(w.actor);
  h.wm.restackDecorations();
  const order = windowGroup.children;
  assert.equal(order.indexOf(w.actor.border), order.indexOf(w.actor) + 1);
  assert.equal(order.indexOf(w.actor.splitBorder), order.indexOf(w.actor.border) + 1);
});

test("focus borders are positioned before appearing and invalid frames hide them", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window("focused", { x: -1800, y: 80, width: 900, height: 700 });
  monitor.appendChild(w.node);
  h.focus(w.meta);
  h.booleans.set("focus-border-toggle", true);
  h.booleans.set("split-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  const border = new h.context.St.Bin({ visible: false });
  w.actor.border = border;
  const show = border.show.bind(border);
  border.show = () => {
    assert.deepEqual([border.x, border.y, border.width, border.height], [-1803, 77, 906, 706]);
    show();
  };
  h.wm.showWindowBorders();
  assert.equal(border.visible, true);
  assert.equal(w.actor.splitBorder.visible, true);
  for (const rect of [
    { x: 0, y: 0, width: 0, height: 0 },
    { x: 0, y: 0, width: -1, height: 700 },
    { x: 0, y: 0, width: 900, height: NaN },
    { x: Infinity, y: 0, width: 900, height: 700 },
    null,
  ]) {
    w.meta.get_frame_rect = () => rect;
    h.wm.showWindowBorders();
    assert.equal(border.visible, false);
    assert.equal(w.actor.splitBorder.visible, false);
  }
});

test("focus strokes meet rounded frames at custom widths and stay square in fullscreen", () => {
  const h = harness();
  const monitor = h.monitor();
  const w = h.window("rounded", { x: 100, y: 80, width: 900, height: 700 });
  monitor.appendChild(w.node);
  h.focus(w.meta);
  h.booleans.set("focus-border-toggle", true);
  h.wm.calculateGaps = () => 8;
  h.wm.ext.windowCorners = { radius: 8 };
  const border = new h.context.St.Bin({ borderWidth: 2 });
  w.actor.border = border;
  h.wm.showWindowBorders();
  assert.deepEqual([border.x, border.y, border.width, border.height], [98, 78, 904, 704]);
  assert.equal(border.style, "border-radius: 10px;");
  h.wm.ext.windowCorners.radius = 0;
  h.wm.showWindowBorders();
  assert.equal(border.style, "border-radius: 0px;");
  h.wm.ext.windowCorners.radius = 8;
  w.meta.is_fullscreen = () => true;
  h.wm.showWindowBorders();
  assert.equal(border.visible, false);
});

test("borders of closing actors are hidden even after their nodes leave the tree", () => {
  const h = harness();
  const actor = { border: new h.context.St.Bin(), splitBorder: new h.context.St.Bin() };
  actor.border.show();
  actor.splitBorder.show();
  h.wm._windowActors = new Set([actor]);
  h.wm.hideWindowBorders();
  assert.equal(actor.border.visible, false);
  assert.equal(actor.splitBorder.visible, false);
});

test("window border cleanup destroys overlays and clears actor references", () => {
  const h = harness();
  const border = new h.context.St.Bin();
  const splitBorder = new h.context.St.Bin();
  const actor = { border, splitBorder };
  for (const overlay of [border, splitBorder]) {
    h.context.global.window_group.add_child(overlay);
    overlay.show();
  }
  h.wm.destroyWindowBorders(actor);
  for (const overlay of [border, splitBorder]) {
    assert.equal(overlay.visible, false);
    assert.equal(overlay.destroyed, true);
    assert.equal(h.context.global.window_group.contains(overlay), false);
  }
  assert.equal(actor.border, undefined);
  assert.equal(actor.splitBorder, undefined);
  h.wm.destroyWindowBorders(actor);
});

test("#524: a workspace move updates tabbed focus when no grab is active", () => {
  const h = harness();
  const monitor = h.monitor();
  const other = h.group();
  const w = h.window();
  h.tree.appendChild(other);
  other.appendChild(w.node);
  h.wm._validWindow = () => true;
  h.wm.updateStackedFocus = () => {};
  h.wm.renderTree = () => {};
  let calls = 0;
  h.wm.updateTabbedFocus = () => calls++;
  h.wm.updateMetaWorkspaceMonitor("workspace-change", 0, w.meta);
  assert.equal(w.node.parentNode, monitor);
  assert.equal(calls, 1);
});

test("#582: disable disconnects settings and the actor of a window no longer listed", () => {
  const h = harness();
  const calls = [];
  h.context.global.workspace_manager.get_n_workspaces = () => 0;
  Object.defineProperty(h.wm, "windowsAllWorkspaces", { get: () => [] });
  const actor = new h.context.St.Bin();
  actor.actorSignals = [8];
  actor.disconnect = (id) => calls.push(id);
  h.wm._signalsBound = true;
  h.wm._settingsChangedId = 7;
  h.wm._settings = { disconnect: (id) => calls.push(id) };
  h.wm._windowActors = new Set([actor]);
  h.wm._removeSignals();
  assert.deepEqual(calls, [7, 8]);
  assert.equal(h.wm._windowActors.size, 0);
  assert.equal(h.wm._signalsBound, false);
});

test("a single-window tab group hides its bar and reclaims height with auto-exit disabled", () => {
  const h = harness();
  h.booleans.set("auto-exit-tabbed", false);
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  const render = () => {
    h.tree.processNode(monitor);
    h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  };
  render();
  assert.equal(group.decoration.visible, true);
  assert.equal(first.node.rect.y, group.rect.y + h.tree.defaultStackHeight);
  assert.equal(h.tree.minSizeOf(group, "VERTICAL"), 135);
  h.tree.removeNode(second.node);
  render();
  assert.equal(group.layout, "TABBED");
  assert.equal(group.decoration.visible, false);
  assert.equal(group.decoration.height, 0);
  assert.equal(first.node.rect.y, group.rect.y);
  assert.equal(first.node.rect.height, group.rect.height);
  assert.equal(h.tree.minSizeOf(group, "VERTICAL"), 100);
  group.appendChild(h.window("replacement").node);
  render();
  assert.equal(group.decoration.visible, true);
  assert.equal(first.node.rect.height, group.rect.height - h.tree.defaultStackHeight);
});

test("a tab bar stays directly above its group's shown window, above the desktop icons, when the desktop has focus", () => {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  const desktop = h.window("desktop");
  const windowGroup = h.context.global.window_group;
  // the desktop icons window lies below every other window
  [desktop, first, second].forEach((w) => windowGroup.add_child(w.actor));
  h.tree.processNode(monitor);
  h.focus(desktop.meta);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  const order = windowGroup.children;
  assert.equal(group.decoration.visible, true);
  assert.ok(order.indexOf(group.decoration) > order.indexOf(desktop.actor));
  assert.equal(order.indexOf(group.decoration), order.indexOf(first.actor) + 1);
});

test("a tab bar sits directly above the frontmost window of the tab it shows", () => {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  const split = h.group("HSPLIT");
  const a = h.window("a");
  const b = h.window("b");
  const other = h.window("other");
  monitor.appendChild(group);
  group.appendChild(split);
  split.appendChild(a.node);
  split.appendChild(b.node);
  group.appendChild(h.window("tab").node);
  monitor.appendChild(other.node);
  const windowGroup = h.context.global.window_group;
  [b, other, a].forEach((w) => windowGroup.add_child(w.actor));
  h.tree.processNode(monitor);
  // focus is outside the group, and a window of another group lies between the shown windows
  h.focus(other.meta);
  const order = windowGroup.children;
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  assert.equal(group.decoration.visible, true);
  assert.equal(order.indexOf(group.decoration), order.indexOf(a.actor) + 1);
  windowGroup.add_child(b.actor);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  assert.equal(order.indexOf(group.decoration), order.indexOf(b.actor) + 1);
});

// The focus border's width and the corner radius as the user's stylesheet sets them
function styled(h, { border = 2, radius = 12, focusBorders = true, gap = 3 } = {}) {
  h.wm.calculateGaps = () => gap;
  h.booleans.set("focus-border-toggle", focusBorders);
  h.wm.ext.theme = {
    getCssProperty: (selector, property) => ({
      value:
        property === "border-width"
          ? `${border}px`
          : property === "border-radius" && selector === ".window-tiled-border"
          ? `${radius}px`
          : undefined,
    }),
  };
}

// The tabs start and end twice the window radius in from the window's sides, the bar the outset
// beyond them: past the window's rounded corner, and room for the first and last tab's flare
for (const { border, radius, focusBorders, gap, outset, inset } of [
  { border: 2, radius: 12, focusBorders: true, gap: 3, outset: 2, inset: 26 },
  { border: 4, radius: 8, focusBorders: true, gap: 3, outset: 4, inset: 20 },
  { border: 2, radius: 12, focusBorders: false, gap: 3, outset: 0, inset: 24 },
  { border: 2, radius: 0, focusBorders: true, gap: 3, outset: 2, inset: 0 },
  // without gaps the focus border is drawn inside the frame
  { border: 2, radius: 12, focusBorders: true, gap: 0, outset: 0, inset: 24 },
])
  test(`tabs end where the window starts and stop before its corners (border ${border}, radius ${radius}, focus borders ${focusBorders}, gap ${gap})`, () => {
    const h = harness();
    styled(h, { border, radius, focusBorders, gap });
    const monitor = h.monitor();
    const group = h.group("TABBED");
    monitor.appendChild(group);
    const first = h.window("first");
    group.appendChild(first.node);
    group.appendChild(h.window("second").node);
    h.tree.processNode(monitor);
    const bar = group.decoration;
    assert.equal(bar.style, `spacing: 0px; padding: 0 ${inset}px;`);
    // the bar spans the focus border's outer edges and ends where the window starts
    const frame = first.node.renderRect;
    assert.equal(bar.x, frame.x - outset);
    assert.equal(bar.width, frame.width + outset * 2);
    assert.equal(bar.y + bar.height, frame.y);
    assert.equal(bar.height, 35);
    // nothing in it is drawn outside it: not on the window, the focus border or the gap above
    assert.deepEqual({ ...bar.clip }, { x: 0, y: 0, width: bar.width, height: bar.height });
    // the shapes are drawn in the bar's top `35 - outset` px, the border band below
    assert.equal(bar._forgeShapes.spec.outset, outset);
  });

test("with the window radius 12, a 2px focus border and gaps, neighbouring tabs overlap by 9px", () => {
  const h = harness();
  styled(h, { border: 2, radius: 12, gap: 3 });
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  group.appendChild(h.window("first").node);
  group.appendChild(h.window("second").node);
  h.tree.processNode(monitor);
  assert.equal(group.decoration.layout_manager.overlap, 9);
  assert.equal(group.decoration._forgeShapes.spec.radius, 12);
});

for (const [gap, outset] of [
  [3, 2],
  [0, 0],
  [16, 2],
])
  for (const rows of [2, 3])
    test(`stack rows are as far apart as windows, and the list as far from the focus border (window gap ${gap}, ${rows} rows)`, () => {
      const h = harness();
      styled(h, { gap });
      const monitor = h.monitor();
      const group = h.group("STACKED");
      monitor.appendChild(group);
      const windows = Array.from({ length: rows }, (_, i) => h.window(`w${i}`));
      windows.forEach((w) => group.appendChild(w.node));
      h.tree.processNode(monitor);
      assert.ok(h.tree.hasTitleList(group));
      windows.forEach((w) => assert.equal(w.node.tab.height, 35));
      assert.equal(group.decoration.style, `spacing: ${gap * 2}px; padding: 0 0px;`);
      const list = 35 * rows + gap * 2 * (rows - 1);
      assert.equal(group.decoration.height, list);
      // from the list's bottom to the focus border's outer edge, as far as two windows are apart
      const frame = windows[0].node.renderRect;
      const listBottom = group.decoration.y + list;
      assert.equal(frame.y - outset - listBottom, gap * 2);
      assert.equal(
        windows[0].node.rect.height,
        group.rect.y + group.rect.height - windows[0].node.rect.y
      );
      // the selected row's shadow stops at the focus border
      assert.equal(group.decoration.clip.y + group.decoration.clip.height, list + gap * 2);
      // and the group's minimum height counts the list and its clearance
      const content = h.tree.minSizeOf(windows[0].node, "VERTICAL");
      assert.equal(h.tree.minSizeOf(group, "VERTICAL"), content + list + gap * 2 + outset);
    });

test("at scale 2 the bar, its inset, the tabs' reach and the stack rows' inset keep their sizes", () => {
  const h = harness();
  h.context.Utils.dpi = () => 2;
  styled(h, { border: 2, radius: 12, gap: 3 });
  const monitor = h.monitor();
  const group = h.group("TABBED");
  const stack = h.group("STACKED");
  monitor.appendChild(group);
  monitor.appendChild(stack);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  const rows = ["a", "b"].map((name) => h.window(name));
  rows.forEach((w) => stack.appendChild(w.node));
  first.actor.border = new h.context.St.Bin();
  first.actor.border.visible = true;
  h.focus(first.meta);
  h.tree.processNode(monitor);
  // the 2px focus border stands 4 stage px out of the frame, and the bar spans it
  const bar = group.decoration;
  const frame = first.node.renderRect;
  assert.equal(bar.x, frame.x - 4);
  assert.equal(bar.width, frame.width + 8);
  assert.equal(bar.y + bar.height, frame.y);
  // styles are in CSS px, which St doubles: the tabs start twice the 12px radius in from the
  // window's side (2px further from the border's outer edge), and their contents end on that edge
  assert.match(bar.style, /padding: 0 26px;/);
  assert.equal(tabPadding(second.node.tab).bottom, 2);
  // the shapes are drawn in stage px
  const { spec } = bar._forgeShapes;
  assert.deepEqual(plain([spec.height, spec.outset, spec.radius, spec.step]), [70, 4, 24, 2]);
  const other = drawnTabs(group).tabs[1];
  assert.equal(other.bottom, 66);
  // the theme reports the selected row's 7px shadow as 14 stage px
  const selectedRow = rows.find((w) => w.node.tab.has_style_class_name("forge-tab-selected"));
  selectedRow.node.tab.shadowBlur = 14;
  h.tree.syncTabs(stack);
  const inset = (w) => Number(/margin-left: ([\d.]+)px/.exec(w.node.tab.style)[1]);
  for (const w of rows) assert.equal(inset(w), w === selectedRow ? 7 : 10);
});

test("a stack's rows are inset by the selected row's shadow, the others 3px more", () => {
  const h = harness();
  styled(h);
  const monitor = h.monitor();
  const group = h.group("STACKED");
  monitor.appendChild(group);
  const windows = ["a", "b", "c"].map((name) => h.window(name));
  windows.forEach((w) => group.appendChild(w.node));
  h.focus(windows[1].meta);
  h.tree.processNode(monitor);
  // the mock theme gives the selected row a 7px shadow, as resources/tabs.css does
  assert.equal(windows[1].node.tab.style, "margin-left: 7px; margin-right: 7px;");
  for (const w of [windows[0], windows[2]])
    assert.equal(w.node.tab.style, "margin-left: 10px; margin-right: 10px;");
  // no row is outlined, and none is a tab
  for (const w of windows) {
    assert.ok(w.node.tab.has_style_class_name("forge-stack-row"));
    assert.ok(!/border/.test(w.node.tab.style));
  }
});

test("a window's tab has no close button and a middle click closes nothing", () => {
  const h = harness();
  const w = h.window("app");
  const node = new h.context.Node("WINDOW", w.meta);
  const tab = node.tab;
  assert.ok(tab.has_style_class_name("button"));
  assert.ok(tab.has_style_class_name("forge-tab"));
  assert.equal(tab.get_n_children(), 2); // its icon and title
  for (const child of tab.get_children()) {
    assert.deepEqual(child.signals, ["clicked"]);
    child.onClick();
  }
  assert.deepEqual(
    w.calls.filter((call) => call === "activate"),
    ["activate", "activate"]
  );
  assert.equal(
    w.calls.some((call) => call === "delete"),
    false
  );
});

test("the selected tab follows the shown window with or without focus; the others are dimmed", () => {
  const h = harness();
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  const other = h.window("other");
  group.appendChild(first.node);
  group.appendChild(second.node);
  monitor.appendChild(other.node);
  const opacity = { value: 70 };
  h.settings.get_uint = (name) => (name === "tabs-inactive-opacity" ? opacity.value : 0);
  const selected = (w) => w.node.tab.has_style_class_name("forge-tab-selected");

  h.focus(second.meta);
  h.wm._rememberInGroups(second.node);
  h.tree.processNode(monitor);
  assert.ok(selected(second) && !selected(first));
  assert.equal(second.node.tab.opacity, 255);
  assert.equal(first.node.tab.opacity, Math.round(255 * 0.7));
  // the bar draws them as one translucent layer, at the same opacity
  assert.equal(group.decoration._forgeShapes.spec.inactiveAlpha, 0.7);

  // focus leaves the group: its last-used window stays selected
  h.focus(other.meta);
  h.wm.hideWindowBorders();
  assert.ok(selected(second) && !selected(first));

  // focus goes back to the other tab
  h.focus(first.meta);
  h.wm._rememberInGroups(first.node);
  h.wm.hideWindowBorders();
  assert.ok(selected(first) && !selected(second));
  assert.deepEqual(plain(group.decoration._forgeShapes.spec.tabs.map((tab) => tab.selected)), [
    true,
    false,
  ]);

  // the opacity follows its preference
  opacity.value = 40;
  h.wm._syncTabs();
  assert.equal(second.node.tab.opacity, Math.round(255 * 0.4));
});

test("the icons of the tabs that are not selected are grey", () => {
  const h = harness();
  const monitor = h.monitor();
  const group = h.group("TABBED");
  const split = h.group("HSPLIT");
  monitor.appendChild(group);
  group.appendChild(split);
  const a = h.window("a");
  split.appendChild(a.node);
  split.appendChild(h.window("b").node);
  const c = h.window("c");
  group.appendChild(c.node);
  h.focus(c.meta);
  h.tree.processNode(monitor);
  // the split's tab is a real tab, with its icon first
  const icon = split.tab.get_child_at_index(0);
  assert.ok(icon.get_effect("forge-grey-icon"));
  assert.equal(icon.get_effect("forge-grey-icon").factor, 1);
  h.focus(a.meta);
  h.tree.syncTabs(group);
  assert.equal(icon.get_effect("forge-grey-icon"), null);
});

/** A tab's padding as its inline style gives it, in CSS px. */
function tabPadding(tab) {
  const props = Object.fromEntries(
    (tab.style ?? "")
      .split(";")
      .map((declaration) => declaration.split(":").map((part) => part.trim()))
      .filter(([name]) => name)
  );
  const px = (value) => (value === undefined ? 0 : Number.parseFloat(value));
  return {
    top: px(props["padding-top"]),
    right: px(props["padding-right"]),
    bottom: px(props["padding-bottom"]),
    left: px(props["padding-left"]),
  };
}

/**
 * The tabs `group`'s bar draws, once its layout has placed them: 200px wide boxes, each 9px over
 * the one before (TabBarLayout does this in the extension).
 */
function drawnTabs(group) {
  const bar = group.decoration;
  const tabs = bar._forgeShapes.spec.tabs;
  bar.layout_manager.tabBases = new Map(
    tabs.map((tab, i) => [tab.actor, [26 + i * 191, 226 + i * 191]])
  );
  return plain(bar._forgeShapes.scene());
}

/** Values made in the harness's context, as plain values of this one (for deepEqual). */
const plain = (value) => JSON.parse(JSON.stringify(value));

const THEME_TAB = { red: 72, green: 72, blue: 75, alpha: 255 };
const THEME_HOVER = { red: 81, green: 81, blue: 85, alpha: 255 };
const THEME_TAB_BORDER = { red: 0, green: 0, blue: 0, alpha: 64 };
const FOCUS_BORDER = { red: 237, green: 91, blue: 0, alpha: 255 };

function focusedTabGroup({ wrap = true, borderShown = true, gap = 3 } = {}) {
  const h = harness();
  styled(h, { gap });
  h.booleans.set("tabs-wrap-focus-border", wrap);
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  const other = h.window("other");
  group.appendChild(first.node);
  group.appendChild(second.node);
  monitor.appendChild(other.node);
  first.actor.border = new h.context.St.Bin();
  first.actor.border.borderWidth = 2;
  first.actor.border.visible = borderShown;
  h.focus(first.meta);
  h.tree.processNode(monitor);
  return { h, monitor, group, first, second, other };
}

test("a tabbed group's bar draws its tabs; the tabs show only their icons and titles", () => {
  const { group, first, second } = focusedTabGroup();
  for (const w of [first, second])
    assert.ok(
      w.node.tab.style.startsWith(
        "background: none; background-gradient-direction: none; border-width: 0; box-shadow: none; margin: 0;"
      )
    );
  const shapes = group.decoration._forgeShapes;
  assert.ok(shapes.area.visible);
  assert.equal(shapes.spec.tabs.length, 2);
  assert.equal(shapes.spec.tabs[0].actor, first.node.tab);
  assert.equal(shapes.spec.tabs[1].actor, second.node.tab);
  assert.deepEqual(plain(shapes.spec.tabs.map((tab) => tab.selected)), [true, false]);
  // drawn below the tabs' icons and titles, and laid out across the whole bar
  const bar = group.decoration;
  const order = bar.get_children();
  assert.ok(order.indexOf(shapes.area) < order.indexOf(first.node.tab));
  assert.ok(order.indexOf(shapes.area) < order.indexOf(second.node.tab));
  assert.ok(shapes.area._forgeTabShapes);
  // the hidden widgets it reads the theme from come before it (see the theme change test)
  assert.ok(order.indexOf(shapes.probe) < order.indexOf(shapes.area));
  assert.ok(order.indexOf(shapes.hoverProbe) < order.indexOf(shapes.area));
});

test("a stack's rows are drawn by St, and its bar draws nothing", () => {
  const h = harness();
  styled(h);
  const monitor = h.monitor();
  const stack = h.group("STACKED");
  monitor.appendChild(stack);
  const rows = ["a", "b"].map((name) => h.window(name));
  rows.forEach((w) => stack.appendChild(w.node));
  h.focus(rows[0].meta);
  h.tree.processNode(monitor);
  assert.equal(stack.decoration._forgeShapes.spec, null);
  assert.equal(stack.decoration._forgeShapes.area.visible, false);
  assert.equal(stack.decoration.layout_manager.overlap, 0);
  for (const w of rows) assert.ok(!/background: none/.test(w.node.tab.style));
});

test("a focused tab takes its focus border's width and colour and reaches over it", () => {
  const { group } = focusedTabGroup();
  const [selected, other] = drawnTabs(group).tabs;
  // the stylesheet's border is 2px wide (styled()), and the border's colour is the mock theme's
  assert.deepEqual(
    [selected.top, selected.bottom, selected.borderWidth, selected.border],
    [0, 35, 2, FOCUS_BORDER]
  );
  // the other tabs start a pixel lower and end on the border's outer edge, 2px above the window,
  // with the theme's colours
  assert.deepEqual(
    [other.top, other.bottom, other.borderWidth, other.border, other.fill],
    [1, 33, 1, THEME_TAB_BORDER, THEME_TAB]
  );
});

test("no tab changes width or moves its contents when focus comes or goes", () => {
  const { h, group, first, second, other } = focusedTabGroup();
  const styles = () => [first, second].map((w) => w.node.tab.style);
  const before = styles();
  assert.equal(before[0], before[1]);
  // the contents start below the 2px outline, end on the border's outer edge, 2px above the
  // window, and are as far as the 9px overlap from both ends of their tab's box: the actor
  // starts 4px (half the overlap, rounded down) into it and ends 5px short of its end
  const padding = tabPadding(first.node.tab);
  assert.deepEqual([padding.top, padding.bottom], [2, 2]);
  assert.deepEqual([4 + padding.left, 5 + padding.right], [9, 9]);
  // focus leaves the group: no outline, the tabs reach the window, their contents stay put
  h.focus(other.meta);
  first.actor.border.visible = false;
  h.wm.hideWindowBorders();
  assert.equal(group.decoration._forgeShapes.spec.outline, null);
  assert.deepEqual(styles(), before);
  assert.equal(group.decoration.layout_manager.overlap, 9);
});

test("with focus, only the outlined tab is drawn over the focus border", () => {
  const { group } = focusedTabGroup();
  // the 2px border lies under the bar's bottom 2px: the other tab ends above it, and the bar
  // draws nothing outside itself
  const scene = drawnTabs(group);
  assert.equal(scene.anchor, 33);
  assert.deepEqual(
    scene.tabs.map((tab) => tab.bottom),
    [35, 33]
  );
  const bar = group.decoration;
  assert.deepEqual({ ...bar.clip }, { x: 0, y: 0, width: bar.width, height: bar.height });
});

test("without the preference a focused tab sits on its focus border", () => {
  const { group, first, second } = focusedTabGroup({ wrap: false });
  assert.equal(group.decoration._forgeShapes.spec.outline, null);
  const [selected, other] = drawnTabs(group).tabs;
  assert.deepEqual(
    [selected.top, selected.bottom, selected.borderWidth, selected.border],
    [0, 33, 1, THEME_TAB_BORDER]
  );
  assert.deepEqual([other.top, other.bottom], [1, 33]);
  // the contents stay where they are with the preference
  assert.deepEqual(tabPadding(first.node.tab), tabPadding(second.node.tab));
  assert.equal(tabPadding(first.node.tab).top, 2);
});

test("without gaps the focus border is inside the window, and the selected tab sits on the window", () => {
  const { group, first } = focusedTabGroup({ gap: 0 });
  assert.equal(group.decoration._forgeShapes.spec.outline, null);
  assert.deepEqual(
    drawnTabs(group).tabs.map((tab) => tab.bottom),
    [35, 35]
  );
  assert.equal(tabPadding(first.node.tab).bottom, 0);
});

test("without a focus border shown every tab reaches the window, leaving no empty strip", () => {
  const { group } = focusedTabGroup({ borderShown: false });
  assert.deepEqual(
    drawnTabs(group).tabs.map((tab) => tab.bottom),
    [35, 35]
  );
});

for (const [where, focusTo] of [
  ["the desktop icons window", (h) => h.window("desktop").meta],
  ["no window", () => null],
])
  test(`focus leaving a tabbed group for ${where} hides its focus border; its selected tab stays selected`, () => {
    const h = harness();
    styled(h);
    h.booleans.set("tabs-wrap-focus-border", true);
    const handlers = bindDisplaySignals(h);
    delete h.wm.updateBorderLayout; // the real one
    const workspace = h.group("HSPLIT", "WS", "ws0");
    h.tree.appendChild(workspace);
    const monitor = h.monitor();
    workspace.appendChild(monitor);
    const group = h.group("TABBED");
    monitor.appendChild(group);
    const first = h.window("first");
    const second = h.window("second");
    group.appendChild(first.node);
    group.appendChild(second.node);
    second.actor.border = new h.context.St.Bin();
    second.actor.border.borderWidth = 2;
    const selected = (w) => w.node.tab.has_style_class_name("forge-tab-selected");

    // the second tab gains focus, as its window's "focus" signal handles it
    h.focus(second.meta);
    h.wm._rememberInGroups(second.node);
    h.tree.processNode(monitor);
    h.wm.updateBorderLayout();
    assert.equal(second.actor.border.visible, true);
    assert.ok(group.decoration._forgeShapes.spec.outline);

    // focus goes to a window Forge does not track, or to none: no tracked window signals it
    second.meta.appears_focused = false;
    h.focus(focusTo(h));
    handlers.get("notify::focus-window")();
    assert.equal(second.actor.border.visible, false);
    assert.ok(selected(second) && !selected(first));
    const spec = group.decoration._forgeShapes.spec;
    assert.equal(spec.borderShown, false);
    assert.equal(spec.outline, null);
    assert.deepEqual(plain(spec.tabs.map((tab) => tab.selected)), [false, true]);
    // every tab reaches the window: none is left on a border that no longer shows
    assert.deepEqual(
      drawnTabs(group).tabs.map((tab) => tab.bottom),
      [35, 35]
    );
  });

test("a tab under the pointer takes the theme's hover colour", () => {
  const { group, second } = focusedTabGroup();
  second.node.tab.hover = true;
  assert.deepEqual(drawnTabs(group).tabs[1].fill, THEME_HOVER);
});

test("a selected tab holding a split is not outlined: the border surrounds only one of its windows", () => {
  const h = harness();
  styled(h);
  h.booleans.set("tabs-wrap-focus-border", true);
  h.booleans.set("tabs-title-bar-color", true);
  h.wm.titleColours = { watch() {}, colourFor: () => ({ red: 1, green: 2, blue: 3, alpha: 255 }) };
  const monitor = h.monitor();
  const group = h.group("TABBED");
  const split = h.group("HSPLIT");
  monitor.appendChild(group);
  group.appendChild(split);
  const a = h.window("a");
  split.appendChild(a.node);
  split.appendChild(h.window("b").node);
  group.appendChild(h.window("c").node);
  a.actor.border = new h.context.St.Bin();
  a.actor.border.visible = true;
  h.focus(a.meta);
  h.tree.processNode(monitor);
  assert.ok(split.tab.has_style_class_name("forge-tab-selected"));
  const { spec } = group.decoration._forgeShapes;
  assert.equal(spec.outline, null);
  // nor does it take a title bar colour: it shows two windows
  assert.equal(spec.selectedFill, null);
  assert.equal(drawnTabs(group).tabs[0].bottom, 33);
});

/** A tabbed group whose selected window's title bar colour is `colour` (null: not known yet). */
function titleColouredGroup(colour, enabled = true) {
  const watched = [];
  const h = harness();
  styled(h);
  h.booleans.set("tabs-title-bar-color", enabled);
  h.wm.titleColours = {
    watch: (window) => watched.push(window),
    colourFor: () => colour,
  };
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  h.focus(first.meta);
  h.tree.processNode(monitor);
  return { h, group, first, second, watched };
}

test("the selected tab takes its window's title bar colour; the others keep the theme's", () => {
  const colour = { red: 30, green: 30, blue: 30, alpha: 255 };
  const { group, first, watched } = titleColouredGroup(colour);
  assert.ok(watched.includes(first.meta));
  assert.equal(group.decoration._forgeShapes.spec.selectedFill, colour);
  const [selected, other] = drawnTabs(group).tabs;
  assert.deepEqual(selected.fill, colour);
  assert.deepEqual(other.fill, THEME_TAB);
  // the theme's white text reads on it
  assert.ok(!/color:/.test(first.node.tab.style.replace(/background-gradient-direction/, "")));
});

test("on a light title bar colour the selected tab's text turns dark", () => {
  const { first, second } = titleColouredGroup({ red: 240, green: 240, blue: 240, alpha: 255 });
  assert.match(first.node.tab.style, /color: rgba\(0, 0, 0, 1\);$/);
  assert.ok(!/ color:/.test(second.node.tab.style));
});

test("after a theme change the tabs take its colours, and the text on a title bar colour follows", () => {
  const { group, first } = titleColouredGroup({ red: 30, green: 30, blue: 30, alpha: 255 });
  assert.ok(!/ color:/.test(first.node.tab.style));
  // a light style: dark text, which does not read on the dark title bar colour
  const shapes = group.decoration._forgeShapes;
  const light = (widget) => {
    const node = Object.getPrototypeOf(widget).get_theme_node.call(widget);
    return () => ({
      ...node,
      get_foreground_color: () => ({ red: 34, green: 34, blue: 34, alpha: 255 }),
      get_background_color: () => ({ red: 228, green: 228, blue: 228, alpha: 255 }),
    });
  };
  // As St restyles the bar's children, in order: a hidden widget only drops its style, to be
  // read again when asked; the area, which shows, is restyled and told (style-changed)
  assert.ok(shapes.area.signals.includes("style-changed"));
  for (const child of group.decoration.get_children()) {
    if (child === shapes.probe || child === shapes.hoverProbe) child.get_theme_node = light(child);
    else if (child === shapes.area) child.onClick(); // (the harness keeps the last handler)
  }
  assert.match(first.node.tab.style, /color: rgba\(255, 255, 255, 1\);$/);
  assert.deepEqual(drawnTabs(group).tabs[1].fill, { red: 228, green: 228, blue: 228, alpha: 255 });
});

test("bringing all tabs up to date samples only the windows whose tabs show their colour, and tracks the tabs' windows", () => {
  for (const enabled of [true, false]) {
    const h = harness();
    styled(h);
    h.booleans.set("tabs-title-bar-color", enabled);
    const retained = [];
    h.wm.titleColours = {
      watch() {},
      colourFor: () => null,
      retain: (shown, members) => retained.push({ shown: [...shown], members: [...members] }),
    };
    const monitor = h.monitor();
    const tabbed = h.group("TABBED");
    const stack = h.group("STACKED");
    monitor.appendChild(tabbed);
    monitor.appendChild(stack);
    const [a, b, c, d, lone] = ["a", "b", "c", "d", "lone"].map((name) => h.window(name));
    tabbed.appendChild(a.node);
    tabbed.appendChild(b.node);
    stack.appendChild(c.node);
    stack.appendChild(d.node);
    monitor.appendChild(lone.node);
    h.focus(b.meta);
    h.wm._rememberInGroups(b.node);
    h.tree.processNode(monitor);
    h.tree.syncAllTabs();
    // the tabbed group's selected window; stack rows and windows outside groups show none
    assert.deepEqual(retained.at(-1).shown, enabled ? [b.meta] : []);
    // and every window of its tabs, followed for its focus state
    assert.deepEqual(retained.at(-1).members, enabled ? [a.meta, b.meta] : []);
  }
});

test("until a title bar colour is known, and without the preference, the tab keeps the theme's", () => {
  const unknown = titleColouredGroup(null);
  assert.equal(unknown.group.decoration._forgeShapes.spec.selectedFill, null);
  assert.deepEqual(drawnTabs(unknown.group).tabs[0].fill, THEME_TAB);
  const off = titleColouredGroup({ red: 240, green: 240, blue: 240, alpha: 255 }, false);
  assert.equal(off.group.decoration._forgeShapes.spec.selectedFill, null);
  assert.deepEqual(off.watched, []);
  assert.ok(!/ color:/.test(off.first.node.tab.style));
});

test("a stylesheet change lays the windows out again: tab bars follow the border width and radius", () => {
  const h = harness();
  bindDisplaySignals(h);
  const calls = [];
  let read = null;
  h.wm.theme = {
    readAhead: (done) => (read = done),
    reloadStylesheet: () => calls.push("reload"),
  };
  h.wm.renderTree = (from) => calls.push(`render ${from}`);
  h.wm.titleColours = { requestAll: () => calls.push("sample") };
  // the steps of a slider: one load, once it rests
  for (let step = 0; step < 5; step++) h.settingsChanged("css-updated");
  assert.deepEqual(calls, []);
  assert.equal(h.timers.size, 1);
  h.tick(100);
  assert.deepEqual(calls, [], "the desktop does not wait for a slow disk");
  read();
  assert.deepEqual(calls, ["reload", "render css-updated", "sample"]);
  assert.equal(h.timers.size, 0);
  h.settingsChanged("css-updated");
  h.tick(100);
  read();
  assert.equal(calls.length, 6);
  h.settingsChanged("css-updated");
  h.tick(100);
  h.wm.disabled = true;
  read();
  assert.equal(calls.length, 6, "nothing is loaded once Forge is disabled");
});

test("a border update brings the tabs up to date once, for the borders as they end up", () => {
  const { h, first } = focusedTabGroup();
  const styles = [];
  const setStyle = first.node.tab.set_style.bind(first.node.tab);
  first.node.tab.set_style = (style) => {
    styles.push(style);
    setStyle(style);
  };
  let syncs = 0;
  const syncAllTabs = h.tree.syncAllTabs.bind(h.tree);
  h.tree.syncAllTabs = () => {
    syncs++;
    syncAllTabs();
  };
  h.context.WindowManager.prototype.updateBorderLayout.call(h.wm);
  assert.equal(syncs, 1);
  // the outline is not taken off and put back on the way
  assert.deepEqual(styles, []);
});

test("a tab that moves from a stack to a tabbed group stops being a stack row", () => {
  const h = harness();
  const monitor = h.monitor();
  const stack = h.group("STACKED");
  const tabs = h.group("TABBED");
  monitor.appendChild(stack);
  monitor.appendChild(tabs);
  const moving = h.window("moving");
  stack.appendChild(moving.node);
  stack.appendChild(h.window("stays").node);
  tabs.appendChild(h.window("one").node);
  h.focus(moving.meta);
  h.tree.processNode(monitor);
  assert.ok(moving.node.tab.has_style_class_name("forge-stack-row"));
  tabs.appendChild(moving.node);
  h.tree.processNode(monitor);
  assert.ok(!moving.node.tab.has_style_class_name("forge-stack-row"));
  assert.ok(!/margin-left/.test(moving.node.tab.style));
  assert.ok(tabs.decoration._forgeShapes.area.visible);
});

test("after Mutter restacks, a tab bar sits directly above its focused window's border", () => {
  const { h, group, first, second } = focusedTabGroup();
  const windowGroup = h.context.global.window_group;
  [second, first].forEach((w) => windowGroup.add_child(w.actor));
  windowGroup.add_child(first.actor.border);
  h.wm._windowActors = new Set([first.actor, second.actor]);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  const popup = new h.context.St.Bin();
  windowGroup.add_child(popup);
  mutterReorder(windowGroup, [second.actor, first.actor, popup]);
  bindDisplaySignals(h).get("restacked")();
  const order = windowGroup.children;
  assert.equal(order.indexOf(first.actor.border), order.indexOf(first.actor) + 1);
  assert.equal(order.indexOf(group.decoration), order.indexOf(first.actor.border) + 1);
  assert.ok(order.indexOf(popup) > order.indexOf(group.decoration));
});

test("a tab holding a split with two windows keeps its bar and grouping", () => {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group("TABBED");
  const split = h.group("HSPLIT");
  monitor.appendChild(group);
  group.appendChild(split);
  split.appendChild(h.window("one").node);
  split.appendChild(h.window("two").node);
  group.resetLayoutSingleChild();
  h.tree.processNode(monitor);
  h.context.WindowManager.prototype.updateDecorationLayout.call(h.wm);
  assert.equal(group.layout, "TABBED");
  assert.equal(group.groupWindowCount(), 2);
  assert.equal(group.decoration.visible, true);
  assert.equal(split.rect.y, group.rect.y + h.tree.defaultStackHeight);
});

test("tab bars count minimized and dragged windows, excluding floated and dead windows", () => {
  const h = harness();
  const group = h.group("TABBED");
  const first = h.window("first");
  const second = h.window("second");
  group.appendChild(first.node);
  group.appendChild(second.node);
  second.meta.minimized = true;
  assert.equal(group.groupWindowCount(), 2);
  second.node.mode = "GRAB_TILE";
  assert.equal(group.groupWindowCount(), 2);
  second.node.mode = "FLOAT";
  assert.equal(group.groupWindowCount(), 1);
  second.node.mode = "TILE";
  second.die();
  second.actor.destroy();
  assert.equal(group.groupWindowCount(), 1);
});

for (const layout of ["TABBED", "STACKED"])
  for (const nested of [false, true])
    for (const edge of ["left", "right", "top", "bottom"])
      test(`${edge} drop ${
        nested ? "inside a split in" : "onto"
      } ${layout} splits beside the whole group`, () => {
        const h = harness();
        const monitor = h.monitor();
        const group = h.group(layout);
        group.rect = { x: 100, y: 100, width: 1000, height: 600 };
        group.percent = 0.65;
        monitor.appendChild(group);
        const unrelated = h.window("unrelated");
        unrelated.node.percent = 0.35;
        monitor.appendChild(unrelated.node);
        const hovered = h.window("hovered", {
          x: 100,
          y: 135,
          width: nested ? 500 : 1000,
          height: 565,
        });
        const other = h.window("other");
        const member = nested ? h.group("HSPLIT") : group;
        if (nested) group.appendChild(member);
        member.appendChild(hovered.node);
        member.appendChild(other.node);
        hovered.node.percent = 0.6;
        other.node.percent = 0.4;
        const dragged = h.window("dragged");
        monitor.appendChild(dragged.node);
        dragged.node.mode = "GRAB_TILE";
        dragged.node.previewHint = new h.context.St.Bin();
        h.wm.nodeWinAtPointer = hovered.node;
        const pointers = {
          left: [110, 400],
          right: [1090, 400],
          top: [600, 110],
          bottom: [600, 690],
        };
        h.wm.getPointer = () => pointers[edge];
        h.settings.get_string = () => "tabbed";
        h.booleans.set("preview-hint-enabled", true);
        const vertical = edge === "top" || edge === "bottom";
        const before = edge === "left" || edge === "top";
        const expected = {
          x: edge === "right" ? 600 : 100,
          y: edge === "bottom" ? 400 : 100,
          width: vertical ? 1000 : 500,
          height: vertical ? 300 : 600,
        };
        h.wm.moveWindowToPointer(dragged.node, true);
        const hint = dragged.node.previewHint;
        assert.deepEqual(
          { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
          expected
        );
        assert.equal(group.parentNode, monitor); // Preview must not mutate the tree.
        h.wm.moveWindowToPointer(dragged.node);
        const split = group.parentNode;
        assert.notEqual(split, monitor);
        assert.equal(split.layout, vertical ? "VSPLIT" : "HSPLIT");
        assert.equal(split.parentNode, monitor);
        assert.deepEqual(
          [...split.childNodes],
          before ? [dragged.node, group] : [group, dragged.node]
        );
        assert.equal(group.layout, layout);
        assert.equal(hovered.node.parentNode, member);
        assert.equal(other.node.parentNode, member);
        assert.deepEqual([hovered.node.percent, other.node.percent], [0.6, 0.4]);
        assert.deepEqual([split.percent, unrelated.node.percent], [0.65, 0.35]);
        assert.equal(group.decoration.destroyed, undefined);
      });

for (const layout of ["TABBED", "STACKED"])
  test(`cross-monitor drag keeps visible ${layout} targets when pointer and window monitors differ`, () => {
    const h = harness();
    const workspace = h.group("HSPLIT", "WORKSPACE", "ws0");
    h.tree.appendChild(workspace);
    const left = h.monitor(),
      right = h.monitor();
    left._data = "mo0ws0";
    right._data = "mo1ws0";
    workspace.appendChild(left);
    workspace.appendChild(right);
    const group = h.group(layout);
    right.appendChild(group);
    group.rect = { x: 2000, y: 0, width: 1000, height: 800 };
    const target = h.window("target", { x: 2000, y: 35, width: 1000, height: 765 });
    const hidden = h.window("hidden", { x: 2000, y: 35, width: 1000, height: 765 });
    group.appendChild(target.node);
    group.appendChild(hidden.node);
    const dragged = h.window("dragged");
    left.appendChild(dragged.node);
    dragged.node.mode = "GRAB_TILE";
    h.wm._grabNodeWindow = dragged.node;
    h.focus(dragged.meta);
    let pointer = [2500, 400];
    h.context.global.get_pointer = () => pointer;
    h.context.global.display.get_current_monitor = () => 1;
    h.context.global.display.sort_windows_by_stacking = (windows) => windows;
    h.wm.allowDragDropTile = () => true;
    h.settings.get_string = () => "tabbed";
    h.booleans.set("preview-hint-enabled", true);
    h.wm._handleMoving(dragged.node);
    assert.deepEqual([...h.wm.sortedWindows], [target.meta]);
    assert.equal(h.wm.nodeWinAtPointer, target.node);
    assert.equal(dragged.node.previewHint.visible, true);
    // Destination windows can change while a drag is already in progress.
    target.meta.minimized = true;
    h.wm.sortedWindows = [target.meta];
    h.wm._handleMoving(dragged.node);
    assert.deepEqual([...h.wm.sortedWindows], [hidden.meta]);
    assert.equal(h.wm.nodeWinAtPointer, hidden.node);
    // The group title bar is part of the drop target too.
    pointer = [2500, 10];
    h.wm._handleMoving(dragged.node);
    assert.equal(h.wm.nodeWinAtPointer, hidden.node);
    const hint = dragged.node.previewHint;
    assert.deepEqual(
      { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
      { x: 2000, y: 0, width: 1000, height: 400 }
    );
    hidden.meta.minimized = true;
    h.wm._handleMoving(dragged.node);
    assert.deepEqual([...h.wm.sortedWindows], []);
    assert.equal(hint.visible, false);
  });

const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"];

for (const layout of ["TABBED", "STACKED"])
  for (const member of [false, true])
    for (const corner of CORNERS)
      test(`a drop at the ${corner} corner of a ${layout} group${
        member ? ", by one of its own windows," : ""
      } goes beside it on the side the preview shows`, () => {
        const h = harness();
        const monitor = h.monitor();
        const group = h.group(layout);
        group.rect = { x: 100, y: 100, width: 1000, height: 600 };
        monitor.appendChild(group);
        const hovered = h.window("hovered", { x: 100, y: 135, width: 1000, height: 565 });
        const other = h.window("other", { x: 100, y: 135, width: 1000, height: 565 });
        const dragged = h.window("dragged");
        // pulled out of its own group by its title bar, or brought from elsewhere
        if (member) group.appendChild(dragged.node);
        group.appendChild(hovered.node);
        group.appendChild(other.node);
        if (!member) monitor.appendChild(dragged.node);
        dragged.node.mode = "GRAB_TILE";
        dragged.node.previewHint = new h.context.St.Bin();
        h.wm.nodeWinAtPointer = hovered.node;
        const [vertical, side] = corner.split("-");
        h.wm.getPointer = () => [side === "left" ? 110 : 1090, vertical === "top" ? 110 : 690];
        h.settings.get_string = () => "tabbed";
        h.booleans.set("preview-hint-enabled", true);
        // a corner counts as its left or right side
        h.wm.moveWindowToPointer(dragged.node, true);
        const hint = dragged.node.previewHint;
        assert.deepEqual(
          { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
          { x: side === "left" ? 100 : 600, y: 100, width: 500, height: 600 }
        );
        h.wm.moveWindowToPointer(dragged.node);
        const split = group.parentNode;
        assert.equal(split.layout, "HSPLIT");
        assert.equal(split.parentNode, monitor);
        assert.deepEqual(
          [...split.childNodes],
          side === "left" ? [dragged.node, group] : [group, dragged.node]
        );
        assert.deepEqual([...group.childNodes], [hovered.node, other.node]);
      });

for (const layout of ["HSPLIT", "VSPLIT"])
  for (const corner of CORNERS)
    test(`a drop at the ${corner} corner of a window in a ${layout} goes on the side the preview shows`, () => {
      const h = harness();
      const monitor = h.monitor();
      const split = h.group(layout);
      monitor.appendChild(split);
      const hovered = h.window("hovered", { x: 0, y: 0, width: 1000, height: 600 });
      const other = h.window("other", { x: 0, y: 600, width: 1000, height: 600 });
      const dragged = h.window("dragged");
      split.appendChild(hovered.node);
      split.appendChild(other.node);
      monitor.appendChild(dragged.node);
      dragged.node.mode = "GRAB_TILE";
      dragged.node.previewHint = new h.context.St.Bin();
      h.wm.nodeWinAtPointer = hovered.node;
      const [vertical, side] = corner.split("-");
      h.wm.getPointer = () => [side === "left" ? 10 : 990, vertical === "top" ? 10 : 590];
      h.settings.get_string = () => "tabbed";
      h.booleans.set("preview-hint-enabled", true);
      h.wm.moveWindowToPointer(dragged.node, true);
      const hint = dragged.node.previewHint;
      assert.deepEqual(
        { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
        { x: side === "left" ? 0 : 500, y: 0, width: 500, height: 600 }
      );
      h.wm.moveWindowToPointer(dragged.node);
      const pair = side === "left" ? [dragged.node, hovered.node] : [hovered.node, dragged.node];
      if (layout === "HSPLIT") {
        // beside it in the same split
        assert.deepEqual([...split.childNodes], [...pair, other.node]);
      } else {
        // across the split: the two get a split of their own, in its place
        const own = hovered.node.parentNode;
        assert.notEqual(own, split);
        assert.equal(own.layout, "HSPLIT");
        assert.deepEqual([...own.childNodes], pair);
        assert.deepEqual([...split.childNodes], [own, other.node]);
      }
    });

for (const corner of CORNERS)
  test(`a drop at the ${corner} corner across a monitor's split of two windows goes on the side the preview shows`, () => {
    const h = harness();
    // the monitor itself holds the two windows: it becomes the split across
    const monitor = h.monitor();
    monitor.layout = "VSPLIT";
    const hovered = h.window("hovered", { x: 0, y: 0, width: 1000, height: 600 });
    const other = h.window("other", { x: 0, y: 600, width: 1000, height: 600 });
    monitor.appendChild(hovered.node);
    monitor.appendChild(other.node);
    const source = h.monitor();
    source._data = "mo1ws0";
    const dragged = h.window("dragged");
    source.appendChild(dragged.node);
    dragged.node.mode = "GRAB_TILE";
    dragged.node.previewHint = new h.context.St.Bin();
    h.wm.nodeWinAtPointer = hovered.node;
    const [vertical, side] = corner.split("-");
    h.wm.getPointer = () => [side === "left" ? 10 : 990, vertical === "top" ? 10 : 590];
    h.settings.get_string = () => "tabbed";
    h.booleans.set("preview-hint-enabled", true);
    h.wm.moveWindowToPointer(dragged.node, true);
    const hint = dragged.node.previewHint;
    assert.deepEqual(
      { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
      { x: side === "left" ? 0 : 500, y: 0, width: 500, height: 600 }
    );
    h.wm.moveWindowToPointer(dragged.node);
    assert.equal(monitor.layout, "HSPLIT");
    assert.deepEqual(
      [...monitor.childNodes],
      side === "left"
        ? [dragged.node, hovered.node, other.node]
        : [hovered.node, other.node, dragged.node]
    );
  });

for (const edge of ["right", "bottom"])
  test(`a drop on the very ${edge} edge of a window goes beside it there`, () => {
    const h = harness();
    const monitor = h.monitor();
    const split = h.group("HSPLIT");
    monitor.appendChild(split);
    // (a size whose bands, worked out in pixels, ended short of its edge by a rounding error)
    const hovered = h.window("hovered", { x: 0, y: 0, width: 499, height: 499 });
    const other = h.window("other", { x: 499, y: 0, width: 499, height: 499 });
    const dragged = h.window("dragged");
    split.appendChild(hovered.node);
    split.appendChild(other.node);
    monitor.appendChild(dragged.node);
    dragged.node.mode = "GRAB_TILE";
    dragged.node.previewHint = new h.context.St.Bin();
    h.wm.nodeWinAtPointer = hovered.node;
    h.wm.getPointer = () => (edge === "right" ? [499, 249] : [249, 499]);
    h.settings.get_string = () => "tabbed";
    h.booleans.set("preview-hint-enabled", true);
    h.wm.moveWindowToPointer(dragged.node, true);
    const hint = dragged.node.previewHint;
    assert.equal(hint.visible, true);
    assert.deepEqual(
      { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
      edge === "right"
        ? { x: 249.5, y: 0, width: 249.5, height: 499 }
        : { x: 0, y: 249.5, width: 499, height: 249.5 }
    );
    h.wm.moveWindowToPointer(dragged.node);
    if (edge === "right") {
      assert.deepEqual([...split.childNodes], [hovered.node, dragged.node, other.node]);
    } else {
      const own = hovered.node.parentNode;
      assert.equal(own.layout, "VSPLIT");
      assert.deepEqual([...own.childNodes], [hovered.node, dragged.node]);
      assert.deepEqual([...split.childNodes], [own, other.node]);
    }
  });

test("a drop after a drop that made a new split does not make one again", () => {
  const h = harness();
  const monitor = h.monitor();
  const split = h.group("HSPLIT");
  monitor.appendChild(split);
  const hovered = h.window("hovered", { x: 0, y: 0, width: 1000, height: 600 });
  const other = h.window("other", { x: 1000, y: 0, width: 1000, height: 600 });
  const dragged = h.window("dragged");
  split.appendChild(hovered.node);
  split.appendChild(other.node);
  monitor.appendChild(dragged.node);
  dragged.node.mode = "GRAB_TILE";
  h.wm.nodeWinAtPointer = hovered.node;
  h.settings.get_string = () => "tabbed";
  // below the hovered window, across the split: the two get a split of their own
  h.wm.getPointer = () => [500, 590];
  h.wm.moveWindowToPointer(dragged.node);
  const own = hovered.node.parentNode;
  assert.equal(own.layout, "VSPLIT");
  // then beside the other window, along the split it is in, with no preview between
  dragged.node.mode = "GRAB_TILE";
  h.wm.nodeWinAtPointer = other.node;
  h.wm.getPointer = () => [1990, 300];
  h.wm.moveWindowToPointer(dragged.node);
  assert.deepEqual([...split.childNodes], [own, other.node, dragged.node]);
});

test("a drop after the pointer has left the target changes nothing", () => {
  const h = harness();
  const monitor = h.monitor();
  const split = h.group("HSPLIT");
  monitor.appendChild(split);
  const hovered = h.window("hovered", { x: 0, y: 0, width: 1000, height: 600 });
  const other = h.window("other", { x: 1000, y: 0, width: 1000, height: 600 });
  const dragged = h.window("dragged");
  split.appendChild(hovered.node);
  split.appendChild(other.node);
  monitor.appendChild(dragged.node);
  dragged.node.mode = "GRAB_TILE";
  dragged.node.previewHint = new h.context.St.Bin();
  h.wm.nodeWinAtPointer = hovered.node;
  h.settings.get_string = () => "tabbed";
  h.booleans.set("preview-hint-enabled", true);
  h.wm.getPointer = () => [500, 300];
  h.wm.moveWindowToPointer(dragged.node, true);
  const hint = dragged.node.previewHint;
  assert.equal(hint.visible, true);
  // the pointer moves on to beyond the target before the preview or the drop follows
  h.wm.getPointer = () => [1500, 300];
  h.wm.moveWindowToPointer(dragged.node, true);
  assert.equal(hint.visible, false);
  h.wm.moveWindowToPointer(dragged.node);
  assert.deepEqual([...split.childNodes], [hovered.node, other.node]);
  assert.equal(dragged.node.parentNode, monitor);
});

for (const layout of ["TABBED", "STACKED"])
  for (const edge of ["top", "bottom"])
    test(`${edge} drop preserves a legacy ${layout} monitor group inside a vertical split`, () => {
      const h = harness();
      const monitor = h.monitor();
      monitor.layout = layout;
      monitor.rect = { x: 0, y: 0, width: 1000, height: 800 };
      const first = h.window("first"),
        second = h.window("second"),
        dragged = h.window("dragged");
      monitor.appendChild(first.node);
      monitor.appendChild(second.node);
      const source = h.monitor();
      source._data = "mo1ws0";
      source.appendChild(dragged.node);
      dragged.node.mode = "GRAB_TILE";
      h.wm.nodeWinAtPointer = first.node;
      h.wm.getPointer = () => [500, edge === "top" ? 10 : 790];
      h.settings.get_string = () => "tabbed";
      h.wm.moveWindowToPointer(dragged.node);
      assert.equal(monitor.nodeType, "MONITOR");
      const group = first.node.parentNode;
      assert.equal(group.layout, layout);
      assert.deepEqual([...group.childNodes], [first.node, second.node]);
      const split = group.parentNode;
      assert.equal(split.layout, "VSPLIT");
      assert.equal(split.parentNode, monitor);
      assert.deepEqual(
        [...split.childNodes],
        edge === "top" ? [dragged.node, group] : [group, dragged.node]
      );
    });

for (const layout of ["TABBED", "STACKED"])
  test(`center drop joins ${layout} even when the ungrouped center action is swap`, () => {
    const h = harness();
    const monitor = h.monitor();
    const group = h.group(layout);
    group.rect = { x: 0, y: 0, width: 1000, height: 800 };
    monitor.appendChild(group);
    const target = h.window("target"),
      other = h.window("other"),
      dragged = h.window("dragged");
    group.appendChild(target.node);
    group.appendChild(other.node);
    monitor.appendChild(dragged.node);
    dragged.node.mode = "GRAB_TILE";
    dragged.node.previewHint = new h.context.St.Bin();
    h.wm.nodeWinAtPointer = target.node;
    h.wm.getPointer = () => [500, 400];
    h.settings.get_string = () => "swap";
    h.booleans.set("preview-hint-enabled", true);
    h.wm.moveWindowToPointer(dragged.node, true);
    const hint = dragged.node.previewHint;
    assert.deepEqual({ x: hint.x, y: hint.y, width: hint.width, height: hint.height }, group.rect);
    h.wm.moveWindowToPointer(dragged.node);
    assert.deepEqual([...group.childNodes], [target.node, other.node, dragged.node]);
    assert.equal(group.layout, layout);
  });

// Tab drags and window menus (lib/extension/tab-pointer.js): how the tree uses them
test("a window's tab moves its window and opens its menu; a split's tab opens a menu only", () => {
  const h = harness();
  const targets = new Map();
  h.context.connectTabPointer = (tab, target) => targets.set(tab, target);
  const w = h.window("app");
  const node = new h.context.Node("WINDOW", w.meta);
  const own = targets.get(node.tab);
  assert.equal(own.window(), w.meta);
  assert.equal(own.draggable, true);

  // a split among tabs stands for the window last used in it
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const split = h.group("HSPLIT");
  const [a, b] = ["a", "b"].map((name) => h.window(name));
  split.appendChild(a.node);
  split.appendChild(b.node);
  group.appendChild(split);
  group.appendChild(h.window("other").node);
  h.focus(b.meta);
  h.wm._rememberInGroups(b.node);
  h.tree.processNode(monitor);
  const splitTab = targets.get(split.tab);
  assert.ok(!splitTab.draggable);
  assert.equal(splitTab.window(), b.meta);
  h.wm._rememberInGroups(a.node);
  assert.equal(splitTab.window(), a.meta);
});

// Three tabs, `shown` the one shown (focused, then remembered), the windows stacked in `stacking`
// order (bottom to top), and the start of the drag of `dragged` as Mutter runs it: it raises the
// window, focuses it (Forge's focus handler remembers the focused window in its groups), then
// emits grab-op-begin
function groupDrag({ shown, dragged, stacking }) {
  const h = harness();
  h.context.Utils.grabMode = () => vm.runInContext("GRAB_TYPES.MOVING", h.context);
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const windows = ["first", "second", "third"].map((name) => h.window(name));
  windows.forEach((w) => group.appendChild(w.node));
  const outside = h.window("outside");
  monitor.appendChild(outside.node);
  let order = stacking.map((index) => windows[index].meta);
  h.context.global.display.sort_windows_by_stacking = (metas) =>
    order.filter((meta) => metas.includes(meta));
  h.focus(windows[shown].meta);
  h.wm._rememberInGroups(windows[shown].node);
  h.tree.processNode(monitor);
  layOutBar(h, group);
  group.decoration.show();
  const moving = windows[dragged];
  order = [...order.filter((meta) => meta !== moving.meta), moving.meta];
  h.focus(moving.meta);
  h.wm._rememberInGroups(moving.node);
  h.wm._handleGrabOpBegin(null, moving.meta, h.context.Meta.GrabOp.WINDOW_BASE);
  assert.equal(moving.node.mode, "GRAB_TILE");
  const selected = () => windows.map((w) => w.node.tab.has_style_class_name("forge-tab-selected"));
  return { h, group, windows, outside, moving, selected };
}

test("a tab dragged out from behind leaves its group showing what it showed", () => {
  const { h, group, windows, moving, selected } = groupDrag({
    shown: 2,
    dragged: 1,
    stacking: [0, 1, 2],
  });
  // the group's last used window stays selected, not its first
  assert.equal(group.lastTabFocus, windows[2].meta);
  // the next tab update while the window moves (each move updates the borders and tabs)
  h.tree.syncTabs(group);
  assert.deepEqual(selected(), [false, false, true]);
  // the dragged tab stays in the bar until the drop, drawn as one that is not selected
  assert.equal(moving.node.tab.get_parent(), group.decoration);
  assert.equal(moving.node.tab.opacity, Math.round(255 * 0.7));
  const drawn = group.decoration._forgeShapes.spec.tabs;
  assert.deepEqual(
    plain(drawn.map((tab) => [windows.findIndex((w) => w.node.tab === tab.actor), tab.selected])),
    [
      [0, false],
      [1, false],
      [2, true],
    ]
  );
});

test("a group whose shown window is dragged out selects the window under it", () => {
  // the third shown; under it the second, or the first
  for (const [stacking, under] of [
    [[0, 1, 2], 1],
    [[1, 0, 2], 0],
  ]) {
    const { h, group, windows, selected } = groupDrag({ shown: 2, dragged: 2, stacking });
    assert.equal(group.lastTabFocus, windows[under].meta);
    h.tree.syncTabs(group);
    assert.deepEqual(
      selected(),
      windows.map((_, index) => index === under)
    );
  }
});

test("a dragged tab keeps its place while the pointer is on it, else takes the nearest", () => {
  const h = harness();
  const place = h.context.tabPlace;
  // a narrow tab dragged among wide ones: where its tab would be at each place
  const places = [
    [0, 100],
    [150, 250],
    [300, 400],
  ];
  for (const [pointer, current, expected] of [
    [10, 0, 0],
    [100, 0, 0],
    [124, 0, 0],
    [126, 0, 1],
    [160, 1, 1],
    [140, 1, 1],
    [120, 1, 0],
    [-50, 2, 0],
    [900, 0, 2],
    // from elsewhere it has no place yet
    [10, -1, 0],
    [210, -1, 1],
  ])
    assert.equal(place(places, pointer, current), expected, `${pointer} at ${current}`);
});

/**
 * Lay out a group's bar as Clutter does before drawing it: its tabs through TabBarLayout, a stack's
 * rows one under another.
 */
function layOutBar(h, group) {
  const bar = group.decoration;
  const [spacing, padding] = /spacing: ([\d.]+)px; padding: 0 ([\d.]+)px/
    .exec(bar.style)
    .slice(1)
    .map(Number);
  const layout = bar.layout_manager;
  Object.assign(layout, { spacing, orientation: bar.vertical ? 1 : 0 });
  const box = new h.context.Clutter.ActorBox();
  Object.assign(box, { x1: padding, x2: bar.width - padding, y1: 0, y2: bar.height });
  layout.vfunc_allocate(bar, box);
}

/** The windows whose tabs `group`'s bar shows, in order: [title, start, end] along it, stage px. */
function shownTabs(h, group, windows) {
  layOutBar(h, group);
  const bar = group.decoration;
  const title = (tab) =>
    Object.keys(windows).find((name) => windows[name].node.tab === tab) ?? "split";
  return bar
    .get_children()
    .filter((child) => !child._forgeBarPart)
    .map((tab) => {
      if (group.isStacked()) return [title(tab), bar.y + tab.box.y1, bar.y + tab.box.y2];
      const [start, end] = bar.layout_manager.tabBases.get(tab);
      return [title(tab), bar.x + start, bar.x + end];
    });
}

/**
 * A tabbed or stacked group of a, b, c and d, whose titles differ in length, on one monitor, and on
 * another a group of x, y and z beside a window alone. `dragged` is being dragged by its tab or
 * title bar, with the drop preview on.
 */
function slotDrag({ layout = "TABBED", dragged = "a", rtl = false } = {}) {
  const h = harness();
  styled(h);
  const titles = { a: 120, b: 420, c: 90, d: 260, x: 200, y: 150, z: 310, alone: 180 };
  const windows = {};
  for (const [name, width] of Object.entries(titles)) {
    windows[name] = h.window(name);
    windows[name].node.tab.naturalWidth = width;
  }
  const monitor = h.monitor();
  const other = h.group("HSPLIT", "MONITOR", "mo1ws0");
  other.actorBin = new h.context.St.Bin();
  h.tree.appendChild(other);
  const group = h.group(layout);
  monitor.appendChild(group);
  for (const name of ["a", "b", "c", "d"]) group.appendChild(windows[name].node);
  const home = h.group("TABBED");
  other.appendChild(home);
  for (const name of ["x", "y", "z"]) home.appendChild(windows[name].node);
  other.appendChild(windows.alone.node);
  const moving = windows[dragged];
  h.focus(moving.meta);
  const render = () => {
    for (const node of [monitor, other]) h.tree.processNode(node);
    for (const node of [group, home]) {
      if (!node.decoration || !node.childNodes.length) continue;
      node.decoration.get_text_direction = () => (rtl ? 2 : 1); // (Clutter.TextDirection.RTL, LTR)
      node.decoration.show();
      layOutBar(h, node);
    }
  };
  render();
  moving.node.mode = "GRAB_TILE";
  moving.node.previewHint = new h.context.St.Bin();
  h.context.global.window_group.add_child(moving.node.previewHint);
  h.booleans.set("preview-hint-enabled", true);
  h.wm.renderTree = () => {};
  h.wm._grabNodeWindow = moving.node;
  h.wm.nodeWinAtPointer = windows[dragged === "b" ? "a" : "b"].node;
  const bar = group.decoration;
  const vertical = layout === "STACKED";
  // the pointer on the bar, `along` px from its start
  const point = (along) =>
    vertical ? [bar.x + bar.width / 2, bar.y + along] : [bar.x + along, bar.y + bar.height / 2];
  const move = (pointer) => {
    h.wm.getPointer = () => pointer;
    h.wm.moveWindowToPointer(moving.node, true);
  };
  const drop = () => {
    h.wm.moveWindowToPointer(moving.node);
    h.wm._grabCleanup(moving.node);
  };
  const order = (node = group) => plain(node.childNodes.map((c) => c.nodeValue.title ?? "split"));
  const tabs = (node = group) => shownTabs(h, node, windows);
  const length = vertical ? bar.height : bar.width;
  return {
    h,
    monitor,
    group,
    home,
    bar,
    windows,
    moving,
    point,
    move,
    drop,
    order,
    tabs,
    length,
    render,
  };
}

const frameOf = ({ x, y, width, height }) => ({ x, y, width, height });

for (const [layout, rtl] of [
  ["TABBED", false],
  ["TABBED", true],
  ["STACKED", false],
])
  for (const dragged of ["a", "c", "y", "alone"])
    test(`while ${dragged} is dragged over a bar (${layout}${
      rtl ? ", right to left" : ""
    }) it shows the tabs as the drop leaves them`, () => {
      const places = new Set();
      for (let step = 0; step <= 24; step++) {
        const drag = slotDrag({ layout, dragged, rtl });
        const { h, group, home, windows, moving, point, move, drop, order, tabs } = drag;
        const [before, beforeHome] = [order(), order(home)];
        const pointer = point((drag.length * step) / 24);
        move(pointer);
        // on a stack the list grows by a row for a window from elsewhere: down to the last
        if (step === 24) move([pointer[0], drag.bar.y + drag.bar.height]);
        const name = `step ${step}`;
        const shown = tabs();
        const shownHome = home.decoration.children.includes(windows.y.node.tab);
        // the tree, and with it every window, stays as it is until the drop
        assert.deepEqual(order(), before, name);
        assert.deepEqual(order(home), beforeHome, name);
        // the dragged window's tab is the selected one, with no other
        const selected = Object.keys(windows).filter((w) => {
          const { tab } = windows[w].node;
          return tab.get_parent() === drag.bar && tab.has_style_class_name("forge-tab-selected");
        });
        assert.deepEqual(selected, [dragged], name);
        // the highlight covers the window area and the dragged tab
        const hint = moving.node.previewHint;
        const highlight = h.wm._tabHighlight;
        assert.ok(hint.visible && highlight.area.visible, name);
        const covered = frameOf(hint);
        const outline = plain(highlight.outline);
        assert.deepEqual(frameOf(highlight.area), frameOf(drag.bar), name);

        drop();
        moving.node.mode = "TILE";
        h.focus(null);
        drag.render();
        assert.deepEqual(tabs(), shown, name);
        assert.deepEqual(
          shown.map(([title]) => title),
          order(),
          name
        );
        if (dragged === "y") assert.equal(shownHome, false, name);
        assert.deepEqual(covered, plain(frameOf(moving.node.renderRect)), name);
        const [, start, end] = tabs().find(([title]) => title === dragged);
        const { bar } = drag;
        assert.deepEqual(
          outline,
          plain(
            layout === "TABBED"
              ? h.context.selectedTabOutline({
                  x1: start - bar.x,
                  x2: end - bar.x,
                  height: 35,
                  outset: 2,
                  radius: 12,
                  border: 1,
                })
              : h.context.rowOutline({
                  x1: 7,
                  x2: bar.width - 7,
                  y1: start - bar.y,
                  y2: end - bar.y,
                  radius: 8,
                })
          ),
          name
        );
        assert.equal(group.previewedWindow, null, name);
        places.add(order().indexOf(dragged));
      }
      // every place was reached
      const count = ["a", "c"].includes(dragged) ? 4 : 5;
      assert.deepEqual(
        [...places].sort(),
        Array.from({ length: count }, (_, i) => i)
      );
    });

test("a tab dragged along its bar follows the pointer, and rests where it is", () => {
  for (const rtl of [false, true]) {
    const { bar, move, point, tabs } = slotDrag({ dragged: "c", rtl });
    const place = () => tabs().findIndex(([title]) => title === "c");
    move(point(rtl ? bar.width : 0));
    let last = place();
    assert.equal(last, 0);
    let changes = 0;
    for (let along = 0; along <= bar.width; along++) {
      const pointer = point(rtl ? bar.width - along : along);
      move(pointer);
      const at = place();
      assert.ok(at >= last, `${along}: never back`);
      if (at !== last) changes++;
      // a second event at the same place changes nothing
      const order = bar.get_children();
      move(pointer);
      assert.ok(
        bar.get_children().every((child, i) => child === order[i]),
        `${along}`
      );
      last = at;
    }
    assert.equal(last, 3);
    assert.equal(changes, 3);
  }
});

test("a tab let go where it was, or dragged a few pixels, stays where it is", () => {
  for (const layout of ["TABBED", "STACKED"]) {
    const { group, windows, moving, move, drop, order, tabs, h } = slotDrag({
      layout,
      dragged: "b",
    });
    windows.a.node.percent = 0.25;
    const before = tabs();
    const [, start, end] = before.find(([title]) => title === "b");
    const across = layout === "TABBED" ? group.decoration.y + 5 : group.decoration.x + 50;
    for (const along of [start + 1, (start + end) / 2, end - 1]) {
      move(layout === "TABBED" ? [along, across] : [across, along]);
      assert.deepEqual(tabs(), before, `${layout} ${along}`);
      // shown over its own place too: that is where the drop leaves it
      assert.ok(moving.node.previewHint.visible, `${layout} ${along}`);
      assert.ok(h.wm._tabHighlight.area.visible, `${layout} ${along}`);
    }
    drop();
    assert.deepEqual(order(), ["a", "b", "c", "d"], layout);
    assert.equal(windows.a.node.percent, 0.25, layout);
  }
});

test("the bars go back to what they were when the pointer leaves, or the drag ends without a drop", () => {
  const ends = {
    "the pointer goes down into the window": ({ group, move }) =>
      move([group.rect.x + group.rect.width / 2, group.rect.y + group.rect.height / 2]),
    "no window under the pointer": ({ h, moving }) => {
      h.wm.trackCurrentMonWs = () => {};
      h.wm.findNodeWindowAtPointer = () => null;
      h.wm._handleMoving(moving.node);
      assert.equal(moving.node.previewHint.visible, false);
    },
    "drops are not allowed any more": ({ h, moving, windows }) => {
      h.wm.trackCurrentMonWs = () => {};
      h.wm.findNodeWindowAtPointer = () => windows.b.node;
      h.wm.ext.keybindings = { allowDragDropTile: () => false };
      h.wm._handleMoving(moving.node);
      assert.equal(moving.node.previewHint.visible, false);
    },
    "the cancel command": ({ h, moving }) => {
      h.wm.command({ name: "CancelOperation" });
      assert.equal(moving.node.previewHint.visible, false);
    },
    Escape: ({ h, moving }) => {
      h.wm.ext.keybindings = { allowDragDropTile: () => true };
      h.context.Clutter.get_current_event = () => ({ type: () => 4, get_key_symbol: () => 0xff1b });
      h.wm._handleGrabOpEnd(null, moving.meta, h.context.Meta.GrabOp.WINDOW_BASE);
      assert.equal(moving.node.previewHint, null);
      assert.equal(moving.node.mode, "TILE");
    },
    "the dragged window is gone": ({ h }) => {
      h.wm._grabCleanup(null);
      assert.equal(h.wm._tabHighlight, null);
    },
  };
  for (const [name, end] of Object.entries(ends))
    for (const layout of ["TABBED", "STACKED"])
      for (const dragged of ["a", "y", "alone"]) {
        const drag = slotDrag({ layout, dragged });
        const { h, group, home, bar, move, point, order, tabs, moving } = drag;
        const what = `${name}, ${layout}, ${dragged}`;
        const before = [tabs(), tabs(home), order(), order(home), bar.height];
        move(point(drag.length * 0.6));
        assert.notDeepEqual(tabs(), before[0], what);
        const highlight = h.wm._tabHighlight;
        end(drag);
        assert.deepEqual([tabs(), tabs(home), order(), order(home), bar.height], before, what);
        assert.equal(highlight.area.visible && !highlight.area.destroyed, false, what);
        assert.equal(group.previewedWindow, null, what);
        assert.equal(moving.node.previewHint?.style ?? null, null, what);
        if (dragged === "alone") assert.equal(moving.node.tab.get_parent() ?? null, null, what);
      }
});

test("a window dragged from one group's bar to another's leaves the first as it was", () => {
  const { h, windows, group, home, point, move, drop, order, tabs, moving, length } = slotDrag({
    dragged: "y",
  });
  const before = [tabs(), tabs(home)];
  move(point(length / 2));
  assert.equal(tabs(home).length, 2);
  // back over its own bar
  h.wm.nodeWinAtPointer = windows.x.node;
  const [, start, end] = before[1].find(([title]) => title === "z");
  move([(start + end) / 2, home.decoration.y + 5]);
  assert.deepEqual(tabs(), before[0]);
  assert.deepEqual(
    tabs(home).map(([title]) => title),
    ["x", "z", "y"]
  );
  drop();
  assert.deepEqual(order(home), ["x", "z", "y"]);
  assert.deepEqual(order(), ["a", "b", "c", "d"]);
  assert.equal(moving.node.parentNode === home, true);
  assert.equal(group.childNodes.length, 4);
});

test("the highlight has the colour the user's stylesheet gives a drop on the group", () => {
  const { h, moving, move, point, length, tabs } = slotDrag();
  const hint = moving.node.previewHint;
  hint.get_theme_node = () => ({
    get_background_color: () => ({ red: 17, green: 199, blue: 224, alpha: 77 }),
  });
  move(point(length / 2));
  assert.ok(hint.has_style_class_name("window-tilepreview-tabbed"));
  assert.deepEqual(plain(h.wm._tabHighlight.colour), { red: 17, green: 199, blue: 224, alpha: 77 });
  // the two parts meet: no edge between them, the window's corners
  assert.equal(hint.style, "border-width: 0; border-radius: 12px;");
  // drawn once for a place, not for every move of the pointer
  const repaints = h.wm._tabHighlight.area.repaints;
  move(point(length / 2 + 2));
  assert.equal(h.wm._tabHighlight.area.repaints, repaints);
  // a preview with no colour (transparent) covers no tab, rather than with black
  hint.get_theme_node = () => ({
    get_background_color: () => ({ red: 0, green: 0, blue: 0, alpha: 0 }),
  });
  move(point(length / 2));
  assert.equal(h.wm._tabHighlight.area.visible, false);
  const stacked = slotDrag({ layout: "STACKED" });
  stacked.move(stacked.point(stacked.length / 2));
  assert.ok(stacked.moving.node.previewHint.has_style_class_name("window-tilepreview-stacked"));
  assert.equal(tabs().length, 4);
});

test("with the drop preview off nothing shows, and the drop goes to the same place", () => {
  for (const dragged of ["a", "y", "alone"]) {
    const on = slotDrag({ dragged });
    on.move(on.point(on.length * 0.7));
    on.drop();
    const off = slotDrag({ dragged });
    off.h.booleans.set("preview-hint-enabled", false);
    const before = [off.tabs(), off.tabs(off.home)];
    let changes = 0;
    for (const name of ["add_child", "insert_child_at_index", "remove_child"]) {
      const change = off.bar[name];
      off.bar[name] = function (...args) {
        changes++;
        return change.apply(this, args);
      };
    }
    off.move(off.point(off.length * 0.7));
    assert.equal(changes, 0, "no motion of the pointer rebuilds the bar");
    assert.deepEqual([off.tabs(), off.tabs(off.home)], before, dragged);
    assert.equal(off.moving.node.previewHint.visible, false, dragged);
    assert.ok(!off.h.wm._tabHighlight, dragged);
    off.drop();
    assert.deepEqual(off.order(), on.order(), dragged);
    assert.notDeepEqual(off.order(), ["a", "b", "c", "d"], dragged);
  }
});

test("a window let go on another group's bar joins it there; below the bar it goes above the group", () => {
  // it comes from a split: the windows there share its space anew, and so do the group's
  {
    const { monitor, windows, move, point, length, drop, order, group } = slotDrag({
      dragged: "alone",
    });
    windows.a.node.percent = 0.25;
    move(point(length / 2));
    drop();
    assert.equal(order().length, 5);
    assert.equal(windows.a.node.percent, 0);
    assert.deepEqual([...monitor.childNodes].length, 1);
    assert.equal(monitor.childNodes[0] === group, true);
  }

  // past the last tab: after its window, so that a member without a tab (minimized) keeps its place
  {
    const { windows, move, point, length, drop, order } = slotDrag({ dragged: "alone" });
    windows.d.meta.minimized = true;
    move(point(length - 1));
    drop();
    assert.deepEqual(order(), ["a", "b", "c", "alone", "d"]);
  }

  // the strip between the group's top edge and its bar is the bar's
  {
    const { group, bar, move, point, tabs } = slotDrag({ dragged: "alone" });
    assert.ok(bar.y > group.rect.y);
    move([point(5)[0], group.rect.y]);
    assert.equal(tabs()[0][0], "alone");
  }

  // just below the bar, in the group's top band, it goes above the group
  {
    const { group, bar, move, drop, windows, moving } = slotDrag({ dragged: "alone" });
    move([bar.x + bar.width / 2, bar.y + bar.height + 2]);
    assert.ok(moving.node.previewHint.has_style_class_name("window-tilepreview-tiled"));
    drop();
    const siblings = group.parentNode.childNodes;
    assert.equal(siblings[0] === windows.alone.node && siblings[1] === group, true);
  }

  // a hidden bar takes no part
  {
    const { h, group, bar, move, point, windows } = slotDrag({ dragged: "alone" });
    const pointer = point(bar.width / 2);
    bar.hide();
    move(pointer);
    h.wm.moveWindowToPointer(windows.alone.node);
    assert.equal(group.parentNode.childNodes[0] === windows.alone.node, true);
  }
});

test("a window of a split among tabs, let go on the group's bar, becomes a tab there", () => {
  const build = (others) => {
    const h = harness();
    styled(h);
    const monitor = h.monitor();
    const group = h.group("TABBED");
    monitor.appendChild(group);
    const split = h.group("HSPLIT");
    const windows = Object.fromEntries(["x", "y", "b", "c"].map((name) => [name, h.window(name)]));
    if (others) split.appendChild(windows.x.node);
    split.appendChild(windows.y.node);
    group.appendChild(split);
    group.appendChild(windows.b.node);
    group.appendChild(windows.c.node);
    h.focus(windows.y.meta);
    h.tree.processNode(monitor);
    split.tab.naturalWidth = 200;
    layOutBar(h, group);
    const bar = group.decoration;
    bar.show();
    windows.y.node.mode = "GRAB_TILE";
    windows.y.node.previewHint = new h.context.St.Bin();
    h.booleans.set("preview-hint-enabled", true);
    h.wm.nodeWinAtPointer = windows.b.node;
    const move = (along) => {
      h.wm.getPointer = () => [bar.x + along, bar.y + 5];
      h.wm.moveWindowToPointer(windows.y.node, true);
    };
    const titles = () => shownTabs(h, group, windows).map(([title]) => title);
    return { h, group, split, windows, bar, move, titles };
  };
  {
    const { h, group, split, windows, bar, move, titles } = build(true);
    assert.deepEqual(titles(), ["split", "b", "c"]);
    move(bar.width - 30);
    assert.deepEqual(titles(), ["split", "b", "c", "y"]);
    h.wm.moveWindowToPointer(windows.y.node);
    const members = [split, windows.b.node, windows.c.node, windows.y.node];
    assert.ok(members.every((node, i) => group.childNodes[i] === node));
    assert.ok(split.childNodes.length === 1 && split.childNodes[0] === windows.x.node);
  }
  // a split that shows only the dragged window: that window's own tab in its place
  {
    const { h, group, split, windows, bar, move, titles } = build(false);
    move(30);
    assert.deepEqual(titles(), ["y", "b", "c"]);
    h.wm.moveWindowToPointer(windows.y.node);
    assert.ok(group.childNodes[0] === split && group.childNodes.length === 3);
    assert.ok(split.childNodes[0] === windows.y.node);
    move(bar.width - 30);
    assert.deepEqual(titles(), ["b", "c", "y"]);
    // the pointer leaves: the split's tab is back
    h.wm._hideSlot();
    assert.deepEqual(titles(), ["split", "b", "c"]);
    move(bar.width - 30);
    h.wm.moveWindowToPointer(windows.y.node);
    assert.ok(group.childNodes[group.childNodes.length - 1] === windows.y.node);
    assert.equal(split.childNodes.length, 0);
  }
});

test("a window let go in the middle of its own group keeps its place; from elsewhere, the end", () => {
  const middle = ({ rect }) => [rect.x + rect.width / 2, rect.y + rect.height / 2];
  const own = slotDrag();
  own.move(middle(own.group));
  own.drop();
  assert.deepEqual(own.order(), ["a", "b", "c", "d"]);
  const other = slotDrag({ dragged: "alone" });
  other.move(middle(other.group));
  other.drop();
  assert.deepEqual(other.order(), ["a", "b", "c", "d", "alone"]);
});

test("the bar a window is dragged onto shows above it until the pointer leaves it or the drag ends", () => {
  const { h, bar, windows, moving, move, point, length } = slotDrag({ dragged: "alone" });
  const windowGroup = h.context.global.window_group;
  // the window actors as Mutter stacks them, the group's bar above its shown window, the dragged
  // window raised
  for (const name of ["a", "b", "c", "d", "alone"]) windowGroup.add_child(windows[name].actor);
  windowGroup.set_child_above_sibling(bar, windows.a.actor);
  windowGroup.set_child_above_sibling(moving.node.previewHint, null);
  const above = () => bar.get_previous_sibling();
  h.focus(windows.a.meta);
  h.wm._rememberInGroups(windows.a.node);
  move(point(length / 2));
  assert.equal(above() === moving.actor, true);
  // the highlights are above the bar
  const children = windowGroup.get_children();
  assert.ok(children.indexOf(h.wm._tabHighlight.area) > children.indexOf(bar));
  assert.ok(children.indexOf(moving.node.previewHint) > children.indexOf(bar));
  // what restacks the bars meanwhile keeps it there
  h.wm.restackDecorations();
  assert.equal(above() === moving.actor, true);

  // off the bar: it goes back above the window its group shows
  move([bar.x + bar.width / 2, bar.y + bar.height + 2]);
  assert.equal(above() === windows.a.actor, true);
  h.wm.restackDecorations();
  assert.equal(above() === windows.a.actor, true);

  // the drag ends, also when the dragged window is gone
  for (const gone of [true, false]) {
    move(point(length / 2));
    assert.equal(above() === moving.actor, true, `gone: ${gone}`);
    h.wm._grabCleanup(gone ? null : moving.node);
    assert.equal(above() === windows.a.actor, true, `gone: ${gone}`);
    h.wm.nodeWinAtPointer = windows.a.node;
  }
});

test("a window of the group closing during the preview takes its tab with it", () => {
  const { h, group, windows, move, point, length, tabs, drop, order } = slotDrag();
  move(point(length * 0.6));
  h.tree.removeNode(windows.c.node);
  h.wm._syncTabs();
  assert.deepEqual(h.warnings, []);
  assert.ok(!tabs().some(([title]) => title === "c"));
  move(point(length - 1));
  assert.deepEqual(
    tabs().map(([title]) => title),
    ["b", "d", "a"]
  );
  drop();
  assert.deepEqual(order(), ["b", "d", "a"]);
  assert.equal(group.previewedWindow, null);
});

test("a tab dragged from behind and let go on its bar becomes the group's selected tab", () => {
  // with focus, or with focus taken meanwhile (a modal dialog, an X11 window that declined it)
  for (const focused of [true, false]) {
    const { h, group, windows, outside, moving, selected } = groupDrag({
      shown: 2,
      dragged: 1,
      stacking: [0, 1, 2],
    });
    const bar = group.decoration;
    h.wm.getPointer = () => [bar.x + bar.width / 2, bar.y + bar.height / 2];
    h.wm.nodeWinAtPointer = windows[2].node;
    h.wm.ext.keybindings = { allowDragDropTile: () => true };
    h.wm.renderTree = () => {};
    if (!focused) h.focus(outside.meta);
    h.wm._handleGrabOpEnd(null, moving.meta, h.context.Meta.GrabOp.WINDOW_BASE);
    assert.equal(moving.node.mode, "TILE");
    assert.ok(windows.every((w, i) => group.childNodes[i] === w.node));
    // it is raised in its group (updateTabbedFocus()), and selected with or without focus
    assert.ok(moving.calls.includes("raise"), `focused: ${focused}`);
    h.tree.syncTabs(group);
    assert.deepEqual(selected(), [false, true, false], `focused: ${focused}`);
    h.focus(outside.meta);
    h.tree.syncTabs(group);
    assert.deepEqual(selected(), [false, true, false], `focused: ${focused}`);
  }
});

test("a split among tabs that a window is dragged out of shows the window under it on its tab", () => {
  const h = harness();
  h.context.Utils.grabMode = () => vm.runInContext("GRAB_TYPES.MOVING", h.context);
  const monitor = h.monitor();
  const group = h.group("TABBED");
  monitor.appendChild(group);
  const split = h.group("HSPLIT");
  const [a, b, c] = ["a", "b", "c"].map((name) => h.window(name));
  [a, b, c].forEach((w) => split.appendChild(w.node));
  group.appendChild(split);
  const other = h.window("other");
  group.appendChild(other.node);
  // the split shown, c last used and on top; b under it
  let order = [other.meta, a.meta, b.meta, c.meta];
  h.context.global.display.sort_windows_by_stacking = (metas) =>
    order.filter((meta) => metas.includes(meta));
  h.focus(c.meta);
  h.wm._rememberInGroups(c.node);
  h.tree.processNode(monitor);
  // c dragged out by its title bar, as Mutter starts it
  h.wm._handleGrabOpBegin(null, c.meta, h.context.Meta.GrabOp.WINDOW_BASE);
  assert.equal(c.node.mode, "GRAB_TILE");
  // the split's tab shows b, not its first window; the group keeps the split selected
  assert.equal(h.tree.memberWindow(split), b.node);
  assert.equal(h.tree.shownMember(group, h.tree.findNode(c.meta)), split);
});

// Errors in delayed work: GJS removes the source of a callback that throws, so work whose id stays
// set would never run again

test("a queued event that fails does not stop the events after it, now or later", () => {
  const h = harness();
  h.errors.expected = true;
  delete h.wm.queueEvent;
  h.wm.eventQueue = new h.context.Queue();
  const ran = [];
  const queue = (name, fails) =>
    h.wm.queueEvent({
      name,
      callback: () => {
        if (fails) throw new Error(`${name} failed`);
        ran.push(name);
      },
    });
  queue("first", true);
  queue("second");
  for (let i = 0; i < 3; i++) h.tick(220);
  assert.deepEqual(ran, ["second"]);
  assert.equal(h.errors.length, 1);
  queue("alone", true);
  h.tick(220);
  queue("later");
  h.tick(220);
  assert.deepEqual(ran, ["second", "later"]);
  assert.equal(h.timers.size, 0);
});

for (const failing of ["laying out", "showing the bars"])
  test(`an error while ${failing} does not stop the renders after it`, () => {
    const h = harness();
    h.errors.expected = true;
    h.monitor();
    let fails = true;
    let renders = 0;
    const fail = () => {
      if (fails) throw new Error("render failed");
    };
    h.tree.render = () => {
      if (failing === "laying out") fail();
      renders++;
    };
    h.wm.updateDecorationLayout = () => {
      if (failing === "showing the bars") fail();
    };
    h.wm.renderTree("first");
    h.tick(1);
    assert.equal(h.errors.length, 1);
    fails = false;
    renders = 0;
    h.wm.renderTree("second");
    h.tick(1);
    assert.equal(renders, 1);
  });

test("a forced render that fails leaves rendering frozen, as it was", () => {
  const h = harness();
  h.errors.expected = true;
  h.monitor();
  h.tree.render = () => {
    throw new Error("render failed");
  };
  h.wm.freezeRender();
  h.wm.renderTree("forced", true);
  h.tick(1);
  assert.equal(h.wm._freezeRender, true);
});

test("windows are still moved after an error while they waited for each other", () => {
  const h = harness();
  h.errors.expected = true;
  const monitor = h.monitor();
  const growing = h.window("growing", { x: 0, y: 0, width: 500, height: 500 });
  const shrinking = h.window("shrinking", { x: 500, y: 0, width: 500, height: 500 });
  monitor.appendChild(growing.node);
  monitor.appendChild(shrinking.node);
  h.wm._rememberRequest(growing.meta, growing.rect);
  h.wm._rememberRequest(shrinking.meta, shrinking.rect);
  const places = [
    [growing.meta, { x: 0, y: 0, width: 700, height: 500 }],
    [shrinking.meta, { x: 700, y: 0, width: 300, height: 500 }],
  ];
  h.wm.moveAll(places);
  const { get_workspace } = growing.meta;
  growing.meta.get_workspace = () => {
    throw new Error("gone");
  };
  h.tick(16);
  assert.equal(h.errors.length, 1);
  growing.meta.get_workspace = get_workspace;
  assert.equal(growing.calls.length, 0);
  // the next render asks for the places again, and the wait goes on as before
  h.wm.moveAll(places);
  shrinking.rect.x = 700;
  shrinking.rect.width = 300;
  h.tick(16);
  assert.equal(growing.calls.length, 1);
  assert.equal(h.timers.size, 0);
});

/** A window manager whose tree has a workspace, as Tree's constructor makes it. */
function withWorkspaces(h, count = 1) {
  const { global } = h.context;
  const manager = global.workspace_manager;
  const workspaces = Array.from({ length: count }, (_, index) =>
    index === 0 ? manager.get_active_workspace() : { index: () => index }
  );
  manager.get_n_workspaces = () => count;
  manager.get_workspace_by_index = (index) => workspaces[index];
  h.context.Utils._disableDecorations = () => {};
  h.tree._initWorkspaces();
  return workspaces;
}

test("reloading works again after a reload that failed", () => {
  const h = harness();
  h.errors.expected = true;
  withWorkspaces(h);
  let fails = true;
  let tracked = 0;
  h.wm.trackCurrentWindows = () => {
    if (fails) throw new Error("reload failed");
    tracked++;
  };
  h.wm.renderTree = () => {};
  h.wm.reloadTree("first");
  h.tick(1);
  assert.equal(h.errors.length, 1);
  fails = false;
  h.wm.reloadTree("second");
  h.tick(1);
  assert.equal(tracked, 1);
  assert.equal(h.tree.childNodes.length, 1);
});

test("a reload asked for during a drag waits until the drag has ended", () => {
  const h = harness();
  withWorkspaces(h);
  const dragged = h.window("dragged");
  h.tree.childNodes[0].childNodes[0].appendChild(dragged.node);
  dragged.node.mode = "GRAB_TILE";
  h.wm._grabNodeWindow = dragged.node;
  h.wm.freezeRender();
  const done = [];
  h.wm.trackCurrentWindows = () => done.push("track");
  h.wm.renderTree = () => done.push("render");
  h.wm.reloadTree("a window on a new monitor");
  h.tick(1);
  assert.deepEqual(done, []);
  assert.equal(dragged.node.mode, "GRAB_TILE", "the pointer still has the window");
  assert.equal(h.wm._freezeRender, true, "nothing lays it out meanwhile");
  assert.equal(h.tree.findNode(dragged.meta), dragged.node);
  h.wm._grabCleanup(dragged.node);
  assert.deepEqual(done, [], "the drop comes first");
  h.tick(1);
  assert.deepEqual(done, ["track", "render"]);
  h.wm._grabCleanup(null);
  h.tick(1);
  assert.equal(done.length, 2, "once");
});

test("a window dropped on another trades places with it, and both are tiled again", () => {
  const h = harness();
  const monitor = h.monitor();
  const dragged = h.window("dragged", { x: 0, y: 0, width: 1000, height: 1000 });
  const target = h.window("target", { x: 1000, y: 0, width: 1000, height: 1000 });
  monitor.appendChild(dragged.node);
  monitor.appendChild(target.node);
  h.context.global.get_current_time = () => 1;
  h.settings.get_string = () => "swap";
  dragged.node.mode = "GRAB_TILE";
  dragged.node.previewHint = new h.context.St.Bin();
  h.wm._grabNodeWindow = dragged.node;
  h.wm.nodeWinAtPointer = target.node;
  h.wm.getPointer = () => [1500, 500];
  h.wm.moveWindowToPointer(dragged.node);
  h.wm._grabCleanup(dragged.node);
  assert.deepEqual(names(monitor.childNodes), ["target", "dragged"]);
  assert.equal(dragged.node.mode, "TILE");
  assert.equal(target.node.mode, "TILE");
  assert.equal(h.wm.isDraggingWindow, false);
});

/** The titles of the windows of `nodes`. */
function names(nodes) {
  return [...nodes].map((node) => node.nodeValue.title);
}

test("every window added to a workspace in the same moment goes where it belongs", () => {
  const h = harness();
  delete h.wm.bindWorkspaceSignals;
  const handlers = new Map();
  const workspace = { connect: (name, fn) => handlers.set(name, fn).size };
  h.wm.bindWorkspaceSignals(workspace);
  const placed = [];
  h.wm.updateMetaWorkspaceMonitor = (_from, monitor, metaWindow) =>
    placed.push([metaWindow.title, monitor]);
  const [a, b, closed] = ["a", "b", "closed"].map((name) => h.window(name));
  b.meta.get_monitor = () => 1;
  for (const w of [a, b, closed]) handlers.get("window-added")(workspace, w.meta);
  closed.die();
  h.tick(200);
  assert.deepEqual(placed, [
    ["a", 0],
    ["b", 1],
  ]);
  handlers.get("window-added")(workspace, a.meta);
  h.tick(200);
  assert.deepEqual(placed[2], ["a", 0]);
  assert.equal(placed.length, 3);
});

/** A tabbed group of two windows beside a third window, on the active workspace. */
function groupBesideWindow(layout = "TABBED") {
  const h = harness();
  const workspace = h.group("HSPLIT", "WS", "ws0");
  h.tree.appendChild(workspace);
  const monitor = h.monitor();
  workspace.appendChild(monitor);
  const group = h.group(layout);
  monitor.appendChild(group);
  const members = ["one", "two"].map((name) => h.window(name));
  members.forEach((w) => group.appendChild(w.node));
  const beside = h.window("beside");
  monitor.appendChild(beside.node);
  const { window_group } = h.context.global;
  [...members, beside].forEach((w) => window_group.add_child(w.actor));
  window_group.add_child(group.decoration);
  delete h.wm.updateDecorationLayout;
  h.tree.processNode(monitor);
  return { h, monitor, group, members, beside };
}

for (const state of ["is_maximized", "is_fullscreen"])
  test(`a minimized window that ${state.replace(
    "_",
    " "
  )} does not hide the tabs of the others`, () => {
    const { h, group, beside } = groupBesideWindow();
    beside.meta[state] = () => true;
    h.wm.updateDecorationLayout();
    assert.equal(group.decoration.visible, false);
    beside.meta.minimized = true;
    beside.meta.showing_on_its_workspace = () => false;
    h.wm.updateDecorationLayout();
    assert.equal(group.decoration.visible, true);
  });

for (const layout of ["TABBED", "STACKED"])
  test(`a render and bringing the bars up to date leave a shown ${layout} group's bar and tabs in place`, () => {
    const { h, monitor, group, members } = groupBesideWindow(layout);
    h.wm.updateDecorationLayout();
    const bar = group.decoration;
    assert.equal(bar.visible, true);
    const changes = [];
    const note = (object, method) => {
      const original = object[method];
      object[method] = function (...args) {
        changes.push(method);
        return original.apply(this, args);
      };
    };
    // Clutter ends a tab's hover and a click on it when it, or its bar, stops being mapped
    for (const method of ["hide", "show", "remove_child", "set_child_above_sibling"])
      note(bar, method);
    members.forEach((w) => ["hide", "destroy"].forEach((method) => note(w.node.tab, method)));
    note(bar._forgeShapes.area, "queue_repaint");
    for (let i = 0; i < 3; i++) {
      h.tree.processNode(monitor);
      h.wm.updateDecorationLayout();
    }
    assert.deepEqual(
      changes.filter((change) => change !== "show"),
      []
    );
    assert.equal(bar.visible, true);
  });

test("tabs follow their windows' order, and only the bar of the group that ends loses them", () => {
  const { h, monitor, group, members } = groupBesideWindow();
  const bar = group.decoration;
  const shown = () => bar.get_children().filter((child) => !child._forgeBarPart);
  const tabs = members.map((w) => w.node.tab);
  assert.ok(shown().length === 2 && shown()[0] === tabs[0] && shown()[1] === tabs[1]);
  group.insertBefore(members[1].node, members[0].node);
  h.tree.processNode(monitor);
  assert.ok(shown().length === 2 && shown()[0] === tabs[1] && shown()[1] === tabs[0]);
  members[0].meta.minimized = true;
  h.tree.processNode(monitor);
  assert.ok(shown().length === 1 && shown()[0] === tabs[1]);
});

// Windows that appear

function maximizable(w) {
  w.unmaximized = 0;
  w.meta.unmaximize = () => w.unmaximized++;
  w.meta.get_window_type = () => 0;
  w.meta.get_transient_for = () => null;
  w.meta.allows_resize = () => true;
  w.meta.is_above = () => false;
  w.meta.make_above = w.meta.unmake_above = () => {};
  return w;
}

test("windows that appear together: the tiled ones stop being maximized, and one render lays them out", () => {
  const h = harness();
  h.context.Meta.WindowType = { NORMAL: 0, DIALOG: 3, MODAL_DIALOG: 4 };
  delete h.wm.queueEvent;
  h.wm.eventQueue = new h.context.Queue();
  h.wm.windowProps = { overrides: [{ wmClass: "floating", mode: "float" }] };
  const reasons = [];
  h.wm.renderTree = (reason) => reasons.push(reason);
  const [one, two, floating, closed] = ["one", "two", "floating", "closed"].map((name) =>
    maximizable(h.window(name))
  );
  for (const w of [one, two, floating, closed]) h.wm._queueCreatedWindow(w.meta);
  closed.die();
  for (let i = 0; i < 5; i++) h.tick(200);
  assert.deepEqual(
    [one, two, floating, closed].map((w) => w.unmaximized),
    [1, 1, 0, 0]
  );
  assert.deepEqual(reasons, ["window-create"]);
  // the next one is handled as well
  const next = maximizable(h.window("next"));
  h.wm._queueCreatedWindow(next.meta);
  h.tick(200);
  assert.equal(next.unmaximized, 1);
  assert.equal(reasons.length, 2);
});

test("a dialog that is closing is not tiled when it has lost its parent window", () => {
  const h = harness();
  h.context.Meta.WindowType = { NORMAL: 0, DIALOG: 3, MODAL_DIALOG: 4 };
  h.wm.windowProps = { overrides: [] };
  const monitor = h.monitor();
  const dialog = maximizable(h.window("dialog"));
  dialog.meta.get_transient_for = () => ({});
  monitor.appendChild(dialog.node);
  h.wm.processFloats();
  assert.equal(dialog.node.mode, "FLOAT");
  dialog.meta.get_transient_for = () => null;
  dialog.die();
  h.wm.processFloats();
  assert.equal(dialog.node.mode, "FLOAT");
});

test("resizing with the pointer follows the window being resized, whatever has focus", () => {
  const h = harness();
  const monitor = h.monitor();
  monitor._rect = { x: 0, y: 0, width: 1000, height: 500 };
  const left = h.window("left", { x: 0, y: 0, width: 500, height: 500 });
  const right = h.window("right", { x: 500, y: 0, width: 500, height: 500 });
  const other = h.window("other", { x: 0, y: 0, width: 40, height: 40 });
  monitor.appendChild(left.node);
  monitor.appendChild(right.node);
  for (const w of [left, right]) w.node.initRect = { ...w.rect };
  h.context.Utils.decomposeGrabOp = (op) => [op];
  h.wm.grabOp = left.node.initGrabOp = "RIGHT";
  h.focus(other.meta);
  left.rect.width = 600;
  h.wm._handleResizing(left.node);
  assert.equal(left.node.percent, 0.6);
  assert.equal(right.node.percent, 0.4);
});

test("a window already in its place is not asked to go there; one on its way or maximized is", () => {
  const cases = {
    "in its place": [() => {}, 0],
    "asked to go elsewhere": [
      (w, h) => h.wm._rememberRequest(w.meta, { ...w.rect, x: 700 }), //
      1,
    ],
    "maximized across": [(w) => (w.meta.maximized_horizontally = true), 1],
    "maximized down": [(w) => (w.meta.maximized_vertically = true), 1],
    fullscreen: [(w) => (w.meta.is_fullscreen = () => true), 1],
    "one pixel off": [(w) => (w.rect.x += 1), 1],
  };
  for (const [name, [arrange, requests]] of Object.entries(cases)) {
    const h = harness();
    const w = h.window();
    const place = { ...w.rect };
    arrange(w, h);
    h.wm.move(w.meta, place);
    assert.equal(w.calls.length, requests, name);
    // where it is going, for the windows that wait for it (moveAll())
    assert.deepEqual(
      plain(h.wm._targetRect(w.meta)),
      plain(requests ? h.wm._targetRect(w.meta) : place)
    );
  }
});

// Forge's own actors go with the workspaces they were made for

test("removing a workspace destroys the actors Forge made for it, and no others", () => {
  const h = harness();
  withWorkspaces(h, 2);
  const actorsOf = (workspace) => [workspace, ...workspace.childNodes].map((node) => node.actorBin);
  const [kept, removed] = h.tree.childNodes.map(actorsOf);
  assert.equal(removed.length, 2);
  h.tree.removeWorkspace(1);
  assert.ok(removed.every((actor) => actor.destroyed && !actor.get_parent()));
  assert.ok(kept.every((actor) => !actor.destroyed && actor.get_parent()));
});

test("reloading destroys every actor of the old tree and leaves other extensions' alone", () => {
  const h = harness();
  withWorkspaces(h, 2);
  const { window_group } = h.context.global;
  const foreign = new h.context.St.Bin();
  window_group.add_child(foreign);
  const group = h.group("TABBED");
  h.tree.childNodes[0].childNodes[0].appendChild(group);
  const member = h.window("member");
  group.appendChild(member.node);
  const bar = group.decoration;
  window_group.add_child(bar);
  const old = window_group.get_children().filter((actor) => actor !== foreign);
  const count = window_group.get_n_children();
  h.wm.trackCurrentWindows = () => {};
  h.wm.renderTree = () => {};
  h.wm.reloadTree("test");
  h.tick(1);
  assert.ok(old.every((actor) => actor.destroyed));
  assert.equal(member.node.tab?.destroyed ?? true, true);
  assert.ok(!foreign.destroyed && foreign.get_parent() === window_group);
  assert.equal(h.tree.childNodes.length, 2);
  assert.equal(window_group.get_n_children(), count - 1); // (all but the bar are made again)
});

test("disabling Forge in the middle of a drag leaves nothing of it on the screen", () => {
  const h = harness();
  withWorkspaces(h);
  h.wm._removeSignals = () => {};
  const { window_group } = h.context.global;
  window_group.add_child(h.tree.actor);
  const w = h.window("dragged");
  h.tree.childNodes[0].childNodes[0].appendChild(w.node);
  const hint = new h.context.St.Bin();
  window_group.add_child(hint);
  w.node.previewHint = hint;
  w.node.mode = "GRAB_TILE";
  h.wm._grabNodeWindow = w.node;
  let tiledFirst = null;
  h.wm.layouts = { disable: () => (tiledFirst = w.node.mode === "TILE") };
  h.wm._reloadAfterGrab = "a reload that waited for the drag";
  h.wm.disable();
  assert.equal(tiledFirst, true); // the layout is saved with the window in its place
  assert.equal(window_group.get_n_children(), 0);
  assert.equal(h.timers.size, 0);
});

test("a window floated with Super+C stays floating when Forge is disabled and enabled", () => {
  const h = harness();
  const mail = { wmClass: "mail", mode: "float" };
  const one = (wmId) => ({ wmClass: "editor", wmId, mode: "float" });
  const forge = h.wm.ext;
  let flushed = 0;
  const start = () => {
    forge.configMgr = {
      windowProps: { overrides: [mail] },
      flushWindowProps: () => flushed++,
    };
    return new h.context.WindowManager(forge);
  };
  class Part {
    disable() {}
    empty() {}
    actor = { destroy() {} };
  }
  for (const name of ["Layouts", "LaunchPlacement", "InitialPlacement", "TitleColours"])
    h.context[name] = Part;
  h.context.Part = Part;
  vm.runInContext("Tree = Part; TabMetadata = Part;", h.context);
  const stop = (wm) => wm.disable();
  const first = start();
  assert.deepEqual(plain(first.windowProps.overrides), [mail]);
  first.windowProps = { overrides: [mail, one("open"), one("closed")] };
  stop(first);
  assert.equal(flushed, 1);

  h.context.global.get_window_actors = () => [
    { meta_window: h.window("other").meta },
    { meta_window: h.window("open").meta },
    { meta_window: null },
  ];
  const second = start();
  assert.deepEqual(plain(second.windowProps.overrides), [mail, one("open")]);
  // the preferences change the rules in the file
  const chat = { wmClass: "chat", mode: "float" };
  second.renderTree = () => {};
  second._windowRulesChanged({ overrides: [chat] });
  assert.deepEqual(plain(second.windowProps.overrides), [chat, one("open")]);
  stop(second);
  assert.deepEqual(plain(start().windowProps.overrides), [mail, one("open")], "each time");
});

test("what waits to be saved is saved when the session ends, without disabling Forge", () => {
  const h = harness();
  const handlers = new Map();
  h.context.global.connect = (signal, handler) => {
    handlers.set(signal, handler);
    return 77;
  };
  const disconnected = [];
  h.context.global.disconnect = (id) => disconnected.push(id);
  bindDisplaySignals(h);
  for (const name of ["display", "window_manager", "workspace_manager"])
    h.context.global[name].disconnect = () => {};
  const saved = [];
  h.wm.layouts = { saveNow: () => saved.push("layouts") };
  h.wm.ext.configMgr = { flushWindowProps: () => saved.push("rules") };
  handlers.get("shutdown")();
  assert.deepEqual(saved, ["layouts", "rules"]);
  h.wm._settings = { disconnect() {} };
  h.context.global.workspace_manager.get_n_workspaces = () => 0;
  Object.defineProperty(h.wm, "windowsAllWorkspaces", { get: () => [] });
  h.wm._removeSignals();
  assert.ok(disconnected.includes(77));
});

test("the shortcut for the preferences shows the window that is open, else opens one", () => {
  const h = harness();
  const shown = [];
  let opened = 0;
  h.context.Main = { activateWindow: (window) => shown.push(window.get_title()) };
  h.wm.ext.metadata = { name: "Forge" };
  h.wm.ext.openPreferences = () => opened++;
  const preferences = (title) => {
    const w = h.window(title);
    w.meta.get_wm_class = () => "org.gnome.Shell.Extensions";
    return w.meta;
  };
  const open = (...windows) => {
    Object.defineProperty(h.wm, "windowsAllWorkspaces", { value: windows, configurable: true });
    h.wm.command({ name: "PrefsOpen" });
  };
  open(h.window("Forge").meta, preferences("Caffeine"));
  assert.equal(opened, 1);
  assert.deepEqual(shown, []);
  open(h.window("Forge").meta, preferences("Forge"));
  assert.equal(opened, 1);
  assert.deepEqual(shown, ["Forge"]);
});

test("the shortcuts for a window do nothing while a window Forge does not manage has focus", () => {
  for (const name of ["FloatToggle", "FloatNonPersistentToggle", "Move", "CancelOperation"]) {
    const h = harness();
    h.monitor();
    h.focus(h.window("unmanaged").meta);
    h.wm.renderTree = () => assert.fail("nothing to lay out");
    h.wm.command({ name, direction: "Left", mode: "float" });
    assert.equal(h.timers.size, 0, name);
  }
});

test("focus on hover follows the pointer to windows that show, and leaves the focused one alone", () => {
  const h = harness();
  const { global } = h.context;
  h.context.Main = { overview: { visible: false } };
  global.get_current_time = () => 1;
  global.get_pointer = () => [100, 100];
  h.wm.shouldFocusOnHover = true;
  const focused = [];
  h.context.safeFocus = (window) => focused.push(window.title);
  h.context.safeRaise = () => {};
  const [below, above] = ["below", "above"].map((name) => h.window(name));
  global.get_window_actors = () =>
    [below, above].map((w) => Object.assign(w.actor, { meta_window: w.meta }));
  h.focus(below.meta);
  assert.equal(h.wm._focusWindowUnderPointer(), true);
  assert.deepEqual(focused, ["above"]);
  h.focus(above.meta);
  h.wm._focusWindowUnderPointer();
  assert.deepEqual(focused, ["above"]);
  // a minimized window, or one of another workspace, still has its actor
  for (const hide of [
    { showing_on_its_workspace: () => false, located_on_workspace: () => true },
    { showing_on_its_workspace: () => true, located_on_workspace: () => false },
  ]) {
    Object.assign(above.meta, hide);
    focused.length = 0;
    h.focus(null);
    h.wm._focusWindowUnderPointer();
    assert.deepEqual(focused, ["below"]);
  }
});
