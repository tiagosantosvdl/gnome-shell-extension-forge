const assert = require("./assert.js");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function makeManager({
  enabled = true,
  supported = true,
  accentFile = "accent",
  tabsFile = "tabs",
} = {}) {
  const calls = [];
  const theme = {
    load_stylesheet: (file) => calls.push(["load", file]),
    unload_stylesheet: (file) => calls.push(["unload", file]),
  };
  class ThemeManagerBase {
    constructor(extension) {
      this.configMgr = extension.configMgr;
    }
    _importCss() {
      calls.push(["import"]);
    }
  }
  const prototype = supported ? { get_accent_color() {} } : {};
  const context = vm.createContext({
    GObject: { registerClass() {} },
    St: {
      ThemeContext: Object.assign(function () {}, {
        prototype,
        get_for_stage: () => ({ get_theme: () => theme }),
      }),
    },
    ThemeManagerBase,
    Logger: { error: (message) => calls.push(["error", message]) },
    production: true,
    global: { stage: {} },
  });
  const source = fs
    .readFileSync(path.join(__dirname, "..", "lib/extension/extension-theme-manager.js"), "utf8")
    .replace(/^import[\s\S]*?;\n/gm, "")
    .replace(/^export /gm, "");
  vm.runInContext(`${source}\nglobalThis.ExtensionThemeManager = ExtensionThemeManager;`, context);
  const extension = {
    metadata: { uuid: "forge" },
    settings: { get_boolean: (name) => name === "tabs-use-system-accent" && enabled },
    configMgr: {
      defaultStylesheetFile: "default",
      stylesheetFile: "user",
      accentStylesheetFile: accentFile,
      tabsStylesheetFile: tabsFile,
    },
    windowCorners: { refresh() {} },
    extWm: { updateBorderLayout() {} },
  };
  return { manager: new context.ExtensionThemeManager(extension), calls, extension, theme };
}

test("the tabs and accent stylesheets load once the user's stylesheet is loaded", () => {
  const { manager, calls } = makeManager();
  manager.reloadStylesheet();
  const loads = calls.filter(([kind]) => kind === "load").map(([, file]) => file);
  assert.deepEqual(loads, ["user", "tabs", "accent"]);
});

test("a reload unloads the tabs stylesheet before loading it again", () => {
  const { manager, calls } = makeManager();
  manager.reloadStylesheet();
  calls.length = 0;
  manager.reloadStylesheet();
  const unload = calls.findIndex(([kind, file]) => kind === "unload" && file === "tabs");
  const load = calls.findIndex(([kind, file]) => kind === "load" && file === "tabs");
  assert.ok(unload >= 0 && unload < load);
});

test("a reload unloads the accent stylesheet before loading again", () => {
  const { manager, calls } = makeManager();
  manager.reloadStylesheet();
  calls.length = 0;
  manager.reloadStylesheet();
  const unloadAccent = calls.findIndex(([kind, file]) => kind === "unload" && file === "accent");
  const loadAccent = calls.findIndex(([kind, file]) => kind === "load" && file === "accent");
  assert.ok(unloadAccent >= 0 && unloadAccent < loadAccent);
});

test("turning the preference off keeps the stored colours", () => {
  const { manager, calls, extension } = makeManager();
  manager.reloadStylesheet();
  extension.settings.get_boolean = () => false;
  calls.length = 0;
  manager.reloadStylesheet();
  assert.deepEqual(
    calls.filter(([kind]) => kind === "load").map(([, file]) => file),
    ["user", "tabs"]
  );
});

test("a Shell without the accent colour keeps the stored colours", () => {
  const { manager, calls } = makeManager({ supported: false });
  manager.reloadStylesheet();
  assert.deepEqual(
    calls.filter(([kind]) => kind === "load").map(([, file]) => file),
    ["user", "tabs"]
  );
});

test("a failing accent stylesheet does not stop the reload", () => {
  const { manager, calls } = makeManager();
  const load = manager.configMgr;
  Object.defineProperty(load, "accentStylesheetFile", {
    get() {
      throw new Error("unreadable");
    },
  });
  manager.reloadStylesheet();
  assert.ok(calls.some(([kind]) => kind === "error"));
  assert.ok(calls.some(([kind]) => kind === "import"));
});

test("disabling unloads the tabs and accent stylesheets", () => {
  const { manager, calls } = makeManager();
  manager.reloadStylesheet();
  calls.length = 0;
  manager.disable();
  assert.deepEqual(calls, [
    ["unload", "tabs"],
    ["unload", "accent"],
  ]);
  manager.disable();
  assert.equal(calls.length, 2);
});

test("a failing tabs stylesheet does not stop the accent stylesheet or the reload", () => {
  const { manager, calls } = makeManager();
  Object.defineProperty(manager.configMgr, "tabsStylesheetFile", {
    get() {
      throw new Error("unreadable");
    },
  });
  manager.reloadStylesheet();
  assert.ok(calls.some(([kind]) => kind === "error"));
  assert.ok(calls.some(([kind, file]) => kind === "load" && file === "accent"));
  assert.ok(calls.some(([kind]) => kind === "import"));
});

test("tabs keep their shape when the user's stylesheet cannot be loaded", () => {
  const { manager, calls, theme } = makeManager();
  theme.load_stylesheet = (file) => {
    calls.push(["load", file]);
    if (file === "user") throw new Error("broken stylesheet");
  };
  manager.reloadStylesheet();
  assert.ok(calls.some(([kind]) => kind === "error"));
  assert.ok(calls.some(([kind, file]) => kind === "load" && file === "tabs"));
});

test("the accent stylesheet colours only the tabbed focus border; tabs take the theme's colours", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "resources/accent.css"), "utf8");
  assert.match(css, /StWidget\.window-tabbed-border\s*{[^}]*border-color: -st-accent-color/);
  assert.doesNotMatch(css, /tab-active|forge-tab/);
  const tabs = fs.readFileSync(path.join(__dirname, "..", "resources/tabs.css"), "utf8");
  assert.doesNotMatch(tabs, /(^|[^-])(background-)?color\s*:/m);
});
