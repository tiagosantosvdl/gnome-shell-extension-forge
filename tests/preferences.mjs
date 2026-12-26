// Run through preferences_test.py in an isolated GTK display, memory settings and configuration.
import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk?version=4.0";

import { AppearancePage } from "../lib/prefs/appearance.js";
import { FloatingPage } from "../lib/prefs/floating.js";

function equal(actual, expected, message) {
  const [a, b] = [actual, expected].map((value) => JSON.stringify(value));
  if (a !== b) throw new Error(`${message}: ${a} instead of ${b}`);
}
function settle(milliseconds = 150) {
  let waiting = true;
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => (waiting = false));
  while (waiting) GLib.MainContext.default().iteration(true);
}
function* widgets(root) {
  yield root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    yield* widgets(child);
}
const rows = (page) => [...widgets(page)].filter((widget) => widget instanceof Adw.ActionRow);
const row = (page, title) => rows(page).find((widget) => widget.title === title);
const button = (widget, icon) =>
  [...widgets(widget)].find((child) => child instanceof Gtk.Button && child.icon_name === icon);

Adw.init();
const root = Gio.File.new_for_uri(import.meta.url)
  .get_parent()
  .get_parent()
  .get_path();
const source = Gio.SettingsSchemaSource.new_from_directory(
  `${root}/schemas`,
  Gio.SettingsSchemaSource.get_default(),
  false
);
const settings = new Gio.Settings({
  settings_schema: source.lookup("org.gnome.shell.extensions.forge", false),
});
const dir = { get_path: () => root };
const config = `${GLib.get_user_config_dir()}/forge`;
const read = (path) => new TextDecoder().decode(GLib.file_get_contents(path)[1]);

// Appearance
const rounded = [
  "tiled-border",
  "split-border",
  "stacked-border",
  "tabbed-border",
  "floated-border",
  "tilepreview-tiled",
  "tilepreview-stacked",
  "tilepreview-swap",
  "tilepreview-tabbed",
];
const radii = () => {
  const css = read(`${config}/stylesheet/forge/stylesheet.css`);
  const found = rounded.map(
    (name) => css.match(new RegExp(`\\.window-${name}[^{]*{[^}]*border-radius: ([^;]+);`))[1]
  );
  return [...new Set(found)];
};
let updates = 0;
settings.connect("changed::css-updated", () => updates++);
const setRadius = (page, value) => {
  row(page, "Border radius").activatable_widget.value = value;
  settle();
};

let page = new AppearancePage({ settings, dir });
setRadius(page, 0);
equal(radii(), ["0px"], "every radius follows the preference");
equal(updates, 1, "one change of the radius loads the stylesheet once");
page = new AppearancePage({ settings, dir });
equal(row(page, "Border radius").activatable_widget.value, 0, "a radius of 0 is shown");
setRadius(page, 9);
equal(radii(), ["9px"], "a radius of 0 can be changed again");
updates = 0;
for (let value = 10; value <= 20; value++)
  row(page, "Border radius").activatable_widget.value = value;
settle();
equal(radii(), ["20px"], "the last of several quick changes stays");
equal(updates, 1, "quick changes load the stylesheet once, when the last is saved");
button(row(page, "Border radius"), "edit-undo-symbolic").emit("clicked");
settle();
equal(radii(), ["14px"], "the radius can be reset");
equal(row(page, "Border radius").activatable_widget.value, 14, "and shows it");
updates = 0;
row(page, "Border radius").activatable_widget.value = 6;
page.saveNow();
equal(radii(), ["6px"], "closing the window saves the last change at once");
equal(updates, 1, "and has Forge load it");
settle();
page.saveNow();
equal([radii(), updates], [["6px"], 1], "once");

// Floating windows
const rules = `${config}/config/windows.json`;
const broken = { wmClass: 7, mode: "float" };
GLib.mkdir_with_parents(`${config}/config`, 0o700);
GLib.file_set_contents(
  rules,
  JSON.stringify({
    overrides: [
      { wmClass: "editor", mode: "float" },
      { wmClass: "editor", wmTitle: "<b>Find</b> & replace", mode: "float" },
      broken,
      null,
      { wmClass: "editor", wmTitle: "Settings", mode: "float" },
      { wmClass: "a<b", mode: "float" },
      { wmClass: "mail", mode: "tile" },
    ],
  })
);
const saved = () => JSON.parse(read(rules)).overrides;
const listed = (floating) => rows(floating).map((widget) => [widget.title, widget.subtitle]);
let triggers = 0;
settings.connect("changed::window-overrides-reload-trigger", () => {
  triggers++;
  saved(); // complete when Forge is told to read it
});

const floating = new FloatingPage({ settings, dir });
equal(
  listed(floating),
  [
    ["editor", "editor"],
    ["<b>Find</b> & replace", "editor"],
    ["Settings", "editor"],
    ["a<b", "a<b"],
  ],
  "each rule has its row"
);
const labels = [...widgets(floating)].filter((widget) => widget instanceof Gtk.Label);
equal(
  labels.some((label) => label.get_text() === "<b>Find</b> & replace"),
  true,
  "a window title is shown as it is"
);
button(rows(floating)[1], "edit-delete-symbolic").emit("clicked");
settle();
equal(listed(floating).length, 3, "the row is gone");
equal(
  saved(),
  [
    { wmClass: "editor", mode: "float" },
    { wmClass: "editor", wmTitle: "Settings", mode: "float" },
    { wmClass: "a<b", mode: "float" },
    { wmClass: "mail", mode: "tile" },
    broken,
    null,
  ],
  "only the removed rule is gone"
);
button(rows(floating)[0], "edit-delete-symbolic").emit("clicked");
button(rows(floating)[0], "edit-delete-symbolic").emit("clicked");
settle();
equal(
  saved().filter((rule) => rule?.wmClass === "editor"),
  [],
  "rules removed right after each other are both gone"
);
equal(triggers >= 2, true, "Forge is told of each change, also within the same second");
triggers = 0;
button(rows(floating)[0], "edit-delete-symbolic").emit("clicked");
floating.saveNow();
equal(
  saved().some((rule) => rule?.wmClass === "a<b"),
  false,
  "closing the window saves the last change at once"
);
equal(triggers, 1, "and has Forge read it");
settle();
button(floating, "edit-undo-symbolic").emit("clicked");
settle();
const defaults = JSON.parse(read(`${root}/config/windows.json`)).overrides;
equal(saved().slice(0, defaults.length), defaults, "the default rules come back");
equal(listed(floating).length, defaults.length, "and are listed");

print("Appearance and floating window checks passed");
