/*
 * This file is part of the Forge Window Manager extension for Gnome 3
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// Upstream fixes adapted for this fork; credits identify the PR submitters.
// Wasdalt: #536.
// mattchristenson: #579.
// PR links: https://github.com/forge-ext/forge/pull/<number>

// Gnome imports
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import GObject from "gi://GObject";

import { readText, replaceText } from "./file-writer.js";
import { Logger } from "./logger.js";

// Dev or Prod mode, see Makefile:debug
export const production = true;

/** How often a change of the window rules is tried again when the file changes meanwhile. */
const CHANGE_ATTEMPTS = 5;
const RULES_FLAGS = Gio.FileCreateFlags.REPLACE_DESTINATION;

/** Whether a write failed because the file changed since it was read. */
const isWrongEtag = (error) => !!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG);

/**
 * Whether `rule`, from the user's windows.json, is one Forge can use. One made for a single window
 * is not: the window it was made for is gone, and another may have its number since. (Forge
 * before 35 saved those.)
 */
function isWindowRule(rule) {
  return (
    !!rule &&
    typeof rule.wmClass === "string" &&
    typeof rule.mode === "string" &&
    (typeof rule.wmTitle === "string" || !rule.wmTitle) &&
    !rule.wmId
  );
}

/** The contents of windows.json. Throws an error when it holds no list of rules. */
function parseWindowProps(text) {
  const props = JSON.parse(text);
  if (!Array.isArray(props?.overrides)) throw new Error("no overrides list");
  return props;
}

export class ConfigManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  #confDir = GLib.get_user_config_dir();

  /** Changes of the window rules that are not in the file yet, in order. */
  #changes = [];
  #syncing = false;
  /** Ends the write under way, or null. */
  #writing = null;
  /** How often flushWindowProps() took over from what runs in the background. */
  #flushes = 0;
  #syncAgain = false;

  /**
   * Called with the window rules, { overrides }, each time loadWindowProps() or
   * changeWindowProps() has brought them up to date with the file.
   */
  onWindowProps = null;

  constructor({ dir }) {
    super();
    this.extensionPath = dir.get_path();
  }

  get confDir() {
    return `${this.#confDir}/forge`;
  }

  get defaultStylesheetFile() {
    const defaultStylesheet = GLib.build_filenamev([this.extensionPath, `stylesheet.css`]);

    Logger.trace(`default-stylesheet: ${defaultStylesheet}`);

    const defaultStylesheetFile = Gio.File.new_for_path(defaultStylesheet);
    if (defaultStylesheetFile.query_exists(null)) {
      return defaultStylesheetFile;
    }
    return null;
  }

  /** Stylesheet that shapes tabs and stack rows (the Shell theme colours them). */
  get tabsStylesheetFile() {
    const file = Gio.File.new_for_path(
      GLib.build_filenamev([this.extensionPath, "resources", "tabs.css"])
    );
    return file.query_exists(null) ? file : null;
  }

  /** Stylesheet that colours the tabbed focus border with the desktop accent colour (GNOME 47+). */
  get accentStylesheetFile() {
    const file = Gio.File.new_for_path(
      GLib.build_filenamev([this.extensionPath, "resources", "accent.css"])
    );
    return file.query_exists(null) ? file : null;
  }

  get stylesheetPath() {
    return GLib.build_filenamev([this.confDir, "stylesheet", "forge", "stylesheet.css"]);
  }

  get stylesheetFile() {
    const profileSettingPath = `${this.confDir}/stylesheet/forge`;
    const settingFile = "stylesheet.css";
    const defaultSettingFile = this.defaultStylesheetFile;
    return this.loadFile(profileSettingPath, settingFile, defaultSettingFile);
  }

  get defaultWindowConfigPath() {
    return GLib.build_filenamev([this.extensionPath, "config", "windows.json"]);
  }

  get defaultWindowConfigFile() {
    const file = Gio.File.new_for_path(this.defaultWindowConfigPath);
    return file.query_exists(null) ? file : null;
  }

  loadDefaultWindowConfigContents() {
    const defaultSettingFile = this.defaultWindowConfigFile;
    if (defaultSettingFile) {
      const contents = this.loadFileContents(defaultSettingFile);
      if (contents) {
        return JSON.parse(contents);
      }
    }
    return null;
  }

  get windowConfigPath() {
    return GLib.build_filenamev([this.confDir, "config", "windows.json"]);
  }

  get windowConfigFile() {
    const profileSettingPath = `${this.confDir}/config`;
    const settingFile = "windows.json";
    const defaultSettingFile = this.defaultWindowConfigFile;
    return this.loadFile(profileSettingPath, settingFile, defaultSettingFile);
  }

  loadFile(path, file, defaultFile) {
    const customSetting = GLib.build_filenamev([path, file]);
    Logger.trace(`custom-setting-file: ${customSetting}`);

    const customSettingFile = Gio.File.new_for_path(customSetting);
    if (customSettingFile.query_exists(null)) {
      return customSettingFile;
    } else {
      // Wasdalt, upstream PR #536: create a missing file even in an existing directory.
      // https://github.com/forge-ext/forge/pull/536
      try {
        const profileCustomSettingDir = Gio.File.new_for_path(path);
        if (!profileCustomSettingDir.query_exists(null)) {
          profileCustomSettingDir.make_directory_with_parents(null);
        }
        const createdStream = customSettingFile.create(Gio.FileCreateFlags.NONE, null);
        try {
          const defaultContents = this.loadFileContents(defaultFile);
          if (defaultContents) createdStream.write_all(defaultContents, null);
        } finally {
          createdStream.close(null);
        }
        return customSettingFile;
      } catch (error) {
        Logger.error(`Unable to create ${customSetting}: ${error.message}`);
      }
    }

    return null;
  }

  loadFileContents(configFile) {
    const [success, contents] = configFile.load_contents(null);
    return success ? new TextDecoder().decode(contents) : null;
  }

  /**
   * The window rules, { overrides }. Waits for the disk: only for when Forge or its preferences
   * start.
   */
  get windowProps() {
    const windowConfigFile = this.windowConfigFile ?? this.defaultWindowConfigFile;
    if (!windowConfigFile) return { overrides: [] };

    let text;
    let props;
    try {
      text = this.loadFileContents(windowConfigFile);
      props = parseWindowProps(text);
    } catch (e) {
      // An empty or broken file mustn't stop Forge from starting (#415): use the default
      // rules. Forge rewrites the file on the next change of the rules, so keep a copy of it
      // first.
      let backup = "";
      if (text?.trim()) {
        try {
          const backupFile = Gio.File.new_for_path(`${windowConfigFile.get_path()}.bak`);
          windowConfigFile.copy(backupFile, Gio.FileCopyFlags.OVERWRITE, null, null);
          backup = `; it was copied to ${backupFile.get_path()}`;
        } catch (copyError) {
          backup = `; it couldn't be copied (${copyError.message})`;
        }
      }
      this.#warnAboutRules(windowConfigFile, e, backup);
      props = this.loadDefaultWindowConfigContents() ?? { overrides: [] };
    }
    return { overrides: props.overrides.filter(isWindowRule) };
  }

  /** Reads the window rules again, in the background: see onWindowProps. */
  loadWindowProps() {
    this.#syncWindowProps();
  }

  /**
   * Changes the window rules in the file, in the background: see onWindowProps.
   *
   * @param {function(object[]): object[]} change takes the rules and returns the new ones; can be
   * called more than once, as the file may have changed since it was read
   */
  changeWindowProps(change) {
    this.#changes.push(change);
    this.#syncWindowProps();
  }

  /** One at a time, so that no change is made to rules read before an earlier one was saved. */
  async #syncWindowProps() {
    if (this.#syncing) {
      this.#syncAgain = true;
      return;
    }
    this.#syncing = true;
    do {
      this.#syncAgain = false;
      try {
        await this.#syncWindowPropsOnce();
      } catch (e) {
        // The changes stay in #changes: they are saved with the next one
        Logger.error(`Unable to update the window rules: ${e.message}`);
      }
    } while (this.#syncAgain);
    this.#syncing = false;
  }

  async #syncWindowPropsOnce() {
    const file = Gio.File.new_for_path(this.windowConfigPath);
    const flushes = this.#flushes;
    const read = (from) => new Promise((resolve) => readText(from, resolve));
    const write = (to, text, options) =>
      new Promise((resolve) => replaceText(to, text, options, resolve));

    for (let attempt = 1; ; attempt++) {
      const { text, etag, error } = await read(file);
      if (error && !error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) throw error;
      let props = null;
      if (!error) {
        try {
          props = parseWindowProps(text);
        } catch (e) {
          let backup = "";
          if (text.trim()) {
            const path = `${file.get_path()}.bak`;
            const failure = await write(Gio.File.new_for_path(path), text, {});
            backup = failure
              ? `; it couldn't be copied (${failure.message})`
              : `; it was copied to ${path}`;
          }
          this.#warnAboutRules(file, e, backup);
        }
      }
      if (!props) {
        const defaults = await read(Gio.File.new_for_path(this.defaultWindowConfigPath));
        props = defaults.error ? { overrides: [] } : parseWindowProps(defaults.text);
      }

      if (flushes !== this.#flushes) return;
      const changes = [...this.#changes];
      const { changed, text: newText } = this.#withChanges(props, changes);
      if (newText !== null) {
        const cancellable = (this.#writing = new Gio.Cancellable());
        const failure = await write(file, newText, {
          etag: etag ?? null,
          flags: RULES_FLAGS,
          cancellable,
        });
        if (flushes !== this.#flushes) return;
        this.#writing = null;
        if (failure) {
          if (attempt < CHANGE_ATTEMPTS && isWrongEtag(failure)) continue;
          throw failure;
        }
      }
      this.#changes.splice(0, changes.length);
      // (with the changes made meanwhile, which the next turn saves)
      const overrides = this.#changes.reduce((list, change) => change(list), changed);
      this.onWindowProps?.({ overrides });
      return;
    }
  }

  /** The rules of `props` after `changes`, and the new text of the file, or null without a change. */
  #withChanges(props, changes) {
    const rules = props.overrides.filter(isWindowRule);
    const changed = changes.reduce((list, change) => change(list), rules);
    if (changed === rules) return { changed, text: null };
    // What Forge cannot use stays in the file: it can be a slip in a rule the user wrote
    const unused = props.overrides.filter((rule) => !isWindowRule(rule) && !rule?.wmId);
    const text = JSON.stringify({ ...props, overrides: [...changed, ...unused] }, null, 4);
    return { changed, text };
  }

  /**
   * Saves what changeWindowProps() has not saved yet before this returns: for when the preferences
   * close, after which nothing is left to finish it. Waits for the disk.
   */
  flushWindowProps() {
    const changes = this.#changes.splice(0);
    if (changes.length === 0) return;
    this.#flushes++;
    this.#writing?.cancel();
    this.#writing = null;
    try {
      const overrides = this.#saveNow(changes);
      this.onWindowProps?.({ overrides });
    } catch (e) {
      Logger.error(`Unable to update the window rules: ${e.message}`);
    }
  }

  /** Makes `changes` to the file before this returns, and returns the new rules. */
  #saveNow(changes) {
    const file = Gio.File.new_for_path(this.windowConfigPath);
    for (let attempt = 1; ; attempt++) {
      let props;
      let etag = null;
      if (file.query_exists(null)) {
        const [, bytes, readEtag] = file.load_contents(null);
        props = parseWindowProps(new TextDecoder().decode(bytes));
        etag = readEtag;
      } else {
        props = this.loadDefaultWindowConfigContents() ?? { overrides: [] };
        GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755);
      }
      const { changed, text } = this.#withChanges(props, changes);
      try {
        if (text !== null) file.replace_contents(text, etag, false, RULES_FLAGS, null);
        return changed;
      } catch (e) {
        if (attempt === CHANGE_ATTEMPTS || !isWrongEtag(e)) throw e;
      }
    }
  }

  #warnAboutRules(file, error, backup) {
    Logger.warn(
      `${file.get_path()} is not valid (${error.message}); using the default window rules${backup}`
    );
  }
}
