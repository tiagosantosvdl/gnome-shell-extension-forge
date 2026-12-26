import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Meta from "gi://Meta";

import { readText, replaceText } from "../shared/file-writer.js";
import { Logger } from "../shared/logger.js";
import { WindowCornerEffect } from "./window-corner-effect.js";
import {
  normalizeRadius,
  gtkCornerCss,
  qtCornerCss,
  replaceCornerBlock,
  updateQtStylesheets,
  cornerGeometry,
  CSS_BEGIN,
} from "../shared/window-corners.js";

const EFFECT_NAME = "forge-window-corners";

/** The files other programs change too, by name. */
const TOOLKIT_FILES = {
  "gtk-3.0": "gtk.css",
  "gtk-4.0": "gtk.css",
  qt5ct: "qt5ct.conf",
  qt6ct: "qt6ct.conf",
};

// Updates of those files run one after another, also when Forge is disabled and enabled again: the
// cleanup of the first must not undo what the second writes.
let lastUpdate = Promise.resolve();
let updates = 0;

/** What a step of WindowCorners._themeSteps() asks for, while the desktop waits. */
function performNow({ read, write, remove, contents, etag }) {
  const file = Gio.File.new_for_path(read ?? write ?? remove);
  if (read) {
    try {
      const [, bytes, tag] = file.load_contents(null);
      return { contents: new TextDecoder().decode(bytes), etag: tag };
    } catch (error) {
      if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) return null;
      throw error;
    }
  }
  if (remove) return file.delete(null);
  if (GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700) !== 0) {
    throw new Error(`Cannot create ${file.get_parent().get_path()}`);
  }
  return file.replace_contents(contents, etag ?? null, false, Gio.FileCreateFlags.NONE, null);
}

/** The same in the background. */
function perform({ read, write, remove, contents, etag }) {
  const file = Gio.File.new_for_path(read ?? write ?? remove);
  return new Promise((resolve, reject) => {
    if (read) {
      readText(file, ({ text, etag: tag, error }) => {
        if (!error) resolve({ contents: text, etag: tag });
        else if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) resolve(null);
        else reject(error);
      });
    } else if (remove) {
      file.delete_async(GLib.PRIORITY_DEFAULT, null, (_, result) => {
        try {
          resolve(file.delete_finish(result));
        } catch (error) {
          reject(error);
        }
      });
    } else {
      // Never cancelled: GIO writes in place where the file is a link, so half a write would lose
      // the user's own settings.
      replaceText(file, contents, { etag }, (error) => (error ? reject(error) : resolve(true)));
    }
  });
}

export class WindowCorners {
  constructor(extension, configDir = GLib.get_user_config_dir()) {
    this.extension = extension;
    this.configDir = configDir;
    this.actors = new Map();
    this.signals = [];
    this.monitors = [];
    this.qtState = {};
    this.statePath = GLib.build_filenamev([configDir, "forge", "window-corners.json"]);
    this.qssPath = GLib.build_filenamev([configDir, "forge", "window-corners.qss"]);
  }

  enable() {
    this.active = true;
    this.refresh();
    this._connect(global.display, "window-created", (_display, window) => {
      this._track(window.get_compositor_private());
    });
    // Some clients do not have an actor when window-created is emitted.
    this._connect(global.window_manager, "map", (_wm, actor) => this._track(actor));
    for (const actor of global.get_window_actors()) this._track(actor);
    // After the first update, which can create a directory
    lastUpdate.then(() => {
      for (const toolkit of Object.keys(TOOLKIT_FILES)) this._watch(toolkit);
    });
  }

  /** Updates the toolkits' files again when another program changes them. */
  _watch(toolkit) {
    const directory = Gio.File.new_for_path(GLib.build_filenamev([this.configDir, toolkit]));
    const attributes = "standard::type";
    const flags = Gio.FileQueryInfoFlags.NONE;
    directory.query_info_async(attributes, flags, GLib.PRIORITY_DEFAULT, null, (_, result) => {
      try {
        directory.query_info_finish(result);
      } catch {
        return; // no such directory
      }
      if (!this.active) return;
      try {
        const monitor = directory.monitor_directory(Gio.FileMonitorFlags.NONE, null);
        monitor.connect("changed", (_monitor, file, other) => {
          const names = [file?.get_basename(), other?.get_basename()];
          if (names.includes(TOOLKIT_FILES[toolkit])) this._queueThemeUpdate();
        });
        this.monitors.push(monitor);
      } catch (error) {
        Logger.warn(`Unable to watch ${toolkit}: ${error.message}`);
      }
    });
  }

  _connect(object, signal, callback, list = this.signals) {
    list.push([object, object.connect(signal, callback)]);
  }

  refresh() {
    if (!this.active) return;
    this.radius = normalizeRadius(
      this.extension.theme.getCssProperty(".window-tiled-border", "border-radius").value
    );
    for (const actor of this.actors.keys()) this._update(actor);
    if (this.radius !== this.themeRadius) this._updateThemes();
  }

  _track(actor) {
    if (!actor || this.actors.has(actor)) return;
    const window = actor.meta_window;
    if (
      !window ||
      ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(
        window.get_window_type()
      )
    ) {
      return;
    }
    const entry = { window, signals: [], effect: null };
    this.actors.set(actor, entry);
    const update = () => this._update(actor);
    this._connect(actor, "destroy", () => this._untrack(actor, true), entry.signals);
    this._connect(actor, "notify::allocation", update, entry.signals);
    for (const signal of [
      "size-changed",
      "position-changed",
      "notify::fullscreen",
      "notify::maximized-horizontally",
      "notify::maximized-vertically",
    ]) {
      this._connect(window, signal, update, entry.signals);
    }
    update();
  }

  _update(actor) {
    const entry = this.actors.get(actor);
    if (!entry) return;
    try {
      const window = entry.window;
      const geometry = cornerGeometry(
        window.get_frame_rect(),
        window.get_buffer_rect(),
        actor.width,
        actor.height,
        this.radius
      );
      const maximized = window.is_maximized
        ? window.is_maximized()
        : window.get_maximized() === Meta.MaximizeFlags.BOTH;
      const rounded = this.radius > 0 && !window.is_fullscreen() && !maximized && geometry;
      if (!rounded) {
        entry.effect?.set_enabled(false);
        return;
      }
      if (!entry.effect) {
        entry.effect = new WindowCornerEffect();
        actor.add_effect_with_name(EFFECT_NAME, entry.effect);
      }
      entry.effect.update(this.radius);
      entry.effect.set_enabled(true);
      actor.queue_redraw();
    } catch (error) {
      Logger.warn(`Unable to round a window: ${error.message}`);
      // A failed update must not leave a mask using the old window geometry.
      entry.effect?.set_enabled(false);
    }
  }

  _untrack(actor, destroying = false) {
    const entry = this.actors.get(actor);
    if (!entry) return;
    this.actors.delete(actor);
    for (const [object, id] of entry.signals) {
      object.disconnect(id);
    }
    if (!destroying && entry.effect) actor.remove_effect(entry.effect);
  }

  _queueThemeUpdate() {
    if (!this.active || this.themeSource) return;
    this.themeSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
      this.themeSource = 0;
      this._updateThemes();
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Brings the toolkits' files up to date with the radius, or cleans them up, in the background. */
  _updateThemes(enabled = true) {
    if (enabled) {
      this.themeRadius = this.radius;
      if (this.updateWaiting) return;
      this.updateWaiting = true;
    }
    updates++;
    lastUpdate = lastUpdate
      .then(async () => {
        if (enabled) {
          this.updateWaiting = false;
          if (!this.active) return;
        }
        const steps = this._themeSteps(enabled);
        let step = steps.next();
        // (disable() cleans up once an update it interrupts has ended)
        while (!step.done && (!enabled || this.active)) {
          let result;
          let failure = null;
          try {
            result = await perform(step.value);
          } catch (error) {
            failure = error;
          }
          step = failure ? steps.throw(failure) : steps.next(result);
        }
      })
      .catch((error) => Logger.warn(`Unable to update the window corners: ${error.message}`))
      .finally(() => updates--);
    return lastUpdate;
  }

  /** The cleanup while the desktop waits, for when Forge stops: nothing may be left to finish it. */
  _cleanThemesNow() {
    const steps = this._themeSteps(false);
    let step = steps.next();
    while (!step.done) {
      let result;
      let failure = null;
      try {
        result = performNow(step.value);
      } catch (error) {
        failure = error;
      }
      step = failure ? steps.throw(failure) : steps.next(result);
    }
  }

  /**
   * The reads and writes that register Forge's corners with GTK and Qt, or with `enabled` false
   * take them out again. Each step is one for performNow() or perform(), which answer it.
   */
  *_themeSteps(enabled) {
    const write = function* (path, contents, current) {
      if (current?.contents !== contents) yield { write: path, contents, etag: current?.etag };
    };
    let failed = false;
    if (!this.stateRead) {
      this.stateRead = true;
      try {
        const saved = yield { read: this.statePath };
        if (saved) {
          const state = JSON.parse(saved.contents);
          if (!state || typeof state !== "object" || Array.isArray(state)) {
            throw new Error("Invalid window corner ownership state");
          }
          this.qtState = state;
          this.savedState = saved.contents;
        }
      } catch (error) {
        Logger.warn(`Unable to read the window corner state: ${error.message}`);
      }
    }
    // Journal ownership before changing the application configuration so
    // cleanup can still restore it after a Shell restart.
    const writeState = function* () {
      const contents = JSON.stringify(this.qtState);
      if (contents === this.savedState) return;
      yield { write: this.statePath, contents };
      this.savedState = contents;
    }.bind(this);

    for (const version of [3, 4]) {
      const path = GLib.build_filenamev([this.configDir, `gtk-${version}.0`, "gtk.css"]);
      try {
        const current = yield { read: path };
        if (!enabled && !current?.contents.includes(CSS_BEGIN)) continue;
        if (enabled && !current && !this.qtState.createdGtkFiles?.includes(path)) {
          this.qtState.createdGtkFiles ??= [];
          this.qtState.createdGtkFiles.push(path);
          yield* writeState();
        }
        const contents = replaceCornerBlock(
          current?.contents ?? "",
          enabled ? gtkCornerCss(this.radius, version) : null
        );
        if (!enabled && !contents && this.qtState.createdGtkFiles?.includes(path)) {
          yield { remove: path };
        } else yield* write(path, contents, current);
      } catch (error) {
        failed = true;
        Logger.warn(`Unable to update the GTK ${version} corners: ${error.message}`);
      }
    }

    if (enabled) {
      try {
        yield* write(this.qssPath, qtCornerCss(this.radius), yield { read: this.qssPath });
      } catch (error) {
        Logger.warn(`Unable to write the Qt corners: ${error.message}`);
        this.themeRadius = null;
        return;
      }
    }
    for (const toolkit of ["qt5ct", "qt6ct"]) {
      const path = GLib.build_filenamev([this.configDir, toolkit, TOOLKIT_FILES[toolkit]]);
      try {
        const current = yield { read: path };
        // Do not switch the user's Qt platform theme or create a replacement
        // configuration. Register the override with existing qt5ct/qt6ct setups.
        if (!current) continue;
        const result = updateQtStylesheets(
          current.contents,
          this.qssPath,
          enabled,
          this.qtState[toolkit]
        );
        if (enabled) {
          this.qtState[toolkit] = result.previous;
          yield* writeState();
        }
        yield* write(path, result.contents, current);
      } catch (error) {
        failed = true;
        Logger.warn(`Unable to update the ${toolkit} corners: ${error.message}`);
      }
    }
    // (refresh() tries again)
    if (enabled && failed) this.themeRadius = null;
    if (!enabled) {
      for (const path of failed ? [this.qssPath] : [this.qssPath, this.statePath]) {
        try {
          if (yield { read: path }) yield { remove: path };
        } catch (error) {
          Logger.warn(`Unable to remove ${path}: ${error.message}`);
        }
      }
    }
  }

  disable() {
    this.active = false;
    if (this.themeSource) GLib.Source.remove(this.themeSource);
    this.themeSource = 0;
    for (const monitor of this.monitors) monitor.cancel();
    this.monitors = [];
    for (const [object, id] of this.signals) object.disconnect(id);
    this.signals = [];
    for (const actor of this.actors.keys()) this._untrack(actor);
    // A write under way cannot be overtaken: clean up after it
    if (updates) this._updateThemes(false);
    else this._cleanThemesNow();
    this.extension = null;
  }
}
