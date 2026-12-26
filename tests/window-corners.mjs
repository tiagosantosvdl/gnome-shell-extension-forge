import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk?version=4.0";

import { WindowCorners } from "../lib/extension/window-corners.js";
import { gtkCornerCss } from "../lib/shared/window-corners.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const read = (path) => {
  try {
    return new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]);
  } catch (error) {
    if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) return null;
    throw error;
  }
};
const write = (path, contents) => {
  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
  GLib.file_set_contents(path, contents);
};
const remove = (path) => Gio.File.new_for_path(path).delete(null);
const isLink = (path) =>
  Gio.File.new_for_path(path).query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) ===
  Gio.FileType.SYMBOLIC_LINK;

const originalGtk = "/* User CSS */\nwindow { color: red; }";
const originalQt5 =
  '[Appearance]\nstyle=Adwaita\n[Interface]\nstylesheets="/theme/with,comma.qss"\n';
const originalQt6 = "[Appearance]\nstyle=Adwaita\n";

for (const version of [3, 4]) {
  const provider = new Gtk.CssProvider();
  provider.connect("parsing-error", (_provider, _section, error) => {
    throw new Error(`GTK ${version} override failed to parse: ${error.message}`);
  });
  const css = gtkCornerCss(14, version);
  provider.load_from_data(css, -1);
}

/** `clean` removes Forge's corners from the files: at once, or in the background. */
async function check(clean) {
  const directory = GLib.dir_make_tmp("forge-window-corners-XXXXXX");
  const gtk3 = `${directory}/gtk-3.0/gtk.css`;
  const gtk4 = `${directory}/gtk-4.0/gtk.css`;
  const qt5 = `${directory}/qt5ct/qt5ct.conf`;
  const qt6 = `${directory}/qt6ct/qt6ct.conf`;
  const linkedTheme = `${directory}/theme.css`;
  const create = (radius) => {
    const manager = new WindowCorners(null, directory);
    manager.radius = radius;
    manager.active = true;
    return manager;
  };
  write(linkedTheme, originalGtk);
  GLib.mkdir_with_parents(`${directory}/gtk-3.0`, 0o700);
  Gio.File.new_for_path(gtk3).make_symbolic_link(linkedTheme, null);
  write(gtk4, "");
  write(qt5, originalQt5);
  write(qt6, originalQt6);

  const manager = create(14);
  const done = manager._updateThemes();
  assert(read(gtk3) === originalGtk, "the desktop waited for the files");
  await done;
  assert(isLink(gtk3), "GTK user theme symlink not preserved");
  assert(read(gtk3).includes("border-radius: 14px"), "GTK radius not applied");
  assert(read(qt6).includes("[Interface]"), "Qt 6 list not registered");
  assert(read(qt5).includes("window-corners.qss"), "Qt 5 list not registered");
  assert(read(manager.qssPath).includes("border-radius: 0"), "Qt fullscreen base not square");

  // Exercise live user edits, and recovery from the on-disk journal, with real
  // Gio files rather than a mocked filesystem.
  write(qt5, read(qt5) + "wheel_scroll_lines=7\n");
  manager.radius = 8;
  await manager._updateThemes();
  assert(read(gtk3).includes("border-radius: 8px"), "GTK radius not updated");
  assert(!read(gtk3).includes("border-radius: 14px"), "The previous GTK radius stayed");
  const recovered = create(8);
  await clean(recovered);
  assert(isLink(gtk3), "GTK user theme symlink not preserved by the cleanup");
  assert(read(gtk3) === originalGtk, "GTK user CSS not restored");
  assert(read(gtk4) === "", "Existing empty GTK file not preserved");
  assert(read(qt5) === originalQt5 + "wheel_scroll_lines=7\n", "Qt user edit lost");
  assert(read(qt6) === originalQt6, "Qt 6 section not restored");
  assert(read(recovered.qssPath) === null, "Qt stylesheet not removed");
  assert(read(recovered.statePath) === null, "Ownership journal not removed");

  // An update that fails is tried again at the next occasion; one that waited until Forge was
  // disabled leaves the ownership journal for the cleanup.
  const failing = create(11);
  remove(gtk4);
  GLib.mkdir_with_parents(gtk4, 0o700);
  await failing._updateThemes();
  assert(failing.themeRadius === null, "An update that failed counts as done");
  assert(read(gtk3).includes("border-radius: 11px"), "One file that fails stopped the others");
  remove(gtk4);
  write(gtk4, "");
  await failing._updateThemes();
  assert(failing.themeRadius === 11, "An update that succeeded is not remembered");
  assert(read(gtk4).includes("border-radius: 11px"), "The next update did not write the file");
  const late = create(12);
  const update = late._updateThemes();
  late.active = false;
  await update;
  await clean(late);
  assert(read(gtk3) === originalGtk, "GTK user CSS not restored after an update that came late");
  assert(read(qt5) === originalQt5 + "wheel_scroll_lines=7\n", "Qt settings lost their journal");

  // Disabled while an update is under way, and enabled again before the cleanup has ended
  const interrupted = create(20);
  interrupted._updateThemes();
  await Promise.resolve();
  interrupted.active = false;
  interrupted._updateThemes(false);
  const again = create(5);
  await again._updateThemes();
  assert(read(gtk3).includes("border-radius: 5px"), "The cleanup undid the update after it");
  assert(read(qt5).includes("window-corners.qss"), "The cleanup undid the Qt update after it");
  assert(!read(gtk3).includes("border-radius: 20px"), "An interrupted update left its radius");
  await clean(again);
  assert(read(gtk3) === originalGtk, "GTK user CSS not restored after an interrupted update");
  assert(read(qt5) === originalQt5 + "wheel_scroll_lines=7\n", "Qt settings not restored");

  for (const path of [gtk3, gtk4, qt5, qt6, linkedTheme]) remove(path);

  // Files created by Forge are removed when no user CSS was added to them.
  const fresh = create(14);
  await fresh._updateThemes();
  assert(read(gtk4).includes("border-radius: 14px"), "GTK file not created");
  await clean(fresh);
  assert(read(gtk3) === null && read(gtk4) === null, "Created GTK files not removed");
  for (const name of ["gtk-3.0", "gtk-4.0", "qt5ct", "qt6ct", "forge"]) {
    remove(`${directory}/${name}`);
  }
  remove(directory);
}

const loop = new GLib.MainLoop(null, false);
let failure = null;
check((manager) => manager._cleanThemesNow())
  .then(() => check((manager) => manager._updateThemes(false)))
  .catch((error) => (failure = error))
  .finally(() => loop.quit());
loop.run();
if (failure) throw failure;
print("Native window corner configuration checks passed");
