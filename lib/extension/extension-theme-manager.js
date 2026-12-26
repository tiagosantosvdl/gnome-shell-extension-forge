import Gio from "gi://Gio";
import GObject from "gi://GObject";

import St from "gi://St";

import { ThemeManagerBase } from "../shared/theme.js";
import { readText } from "../shared/file-writer.js";
import { Logger } from "../shared/logger.js";
import { production } from "../shared/settings.js";

export class ExtensionThemeManager extends ThemeManagerBase {
  static {
    GObject.registerClass(this);
  }

  /**
   * @param {import("../../extension.js").default} extension
   */
  constructor(extension) {
    super(extension);
    this.metadata = extension.metadata;
    this.extension = extension;
  }

  /**
   * Reads the user's stylesheet in the background, then calls `done`: reloadStylesheet() finds it in
   * the system's memory after that, where a slow disk would hold up the desktop.
   */
  readAhead(done) {
    readText(Gio.File.new_for_path(this.configMgr.stylesheetPath), () => done());
  }

  /**
   * Loads the user's stylesheet and Forge's own into the Shell theme. St reads them while the desktop
   * waits: only for when Forge starts, and when the user changed the stylesheet, after readAhead().
   *
   * @param {boolean} importCss read the values Forge uses from the user's stylesheet again
   */
  reloadStylesheet(importCss = true) {
    const uuid = this.metadata.uuid;
    const stylesheetFile = this.configMgr.stylesheetFile;
    const defaultStylesheetFile = this.configMgr.defaultStylesheetFile;
    let theme = St.ThemeContext.get_for_stage(global.stage).get_theme();

    try {
      theme.unload_stylesheet(defaultStylesheetFile);
      theme.unload_stylesheet(stylesheetFile);
      this._unloadTabs(theme);
      this._unloadAccent(theme);
      if (production) {
        theme.load_stylesheet(stylesheetFile);
        this.stylesheet = stylesheetFile;
      } else {
        theme.load_stylesheet(defaultStylesheetFile);
        this.stylesheet = defaultStylesheetFile;
      }
    } catch (e) {
      Logger.error(`${uuid} - ${e}`);
      this._loadTabs(theme); // the tabs keep their shape without the user's stylesheet
      return;
    }
    this._loadTabs(theme);
    this._loadAccent(theme);
    if (importCss) this._importCss();
    this.extension.windowCorners?.refresh();
    this.extension.extWm?.updateBorderLayout();
  }

  /**
   * Load the stylesheet that shapes tabs and stack rows after the user's. Its rules use classes
   * of their own, so the user's stylesheet cannot override them by accident; the Shell theme
   * colours the tabs through its "button" class.
   */
  _loadTabs(theme) {
    try {
      const file = this.configMgr.tabsStylesheetFile;
      if (!file) return;
      theme.load_stylesheet(file);
      this._tabsFile = file;
    } catch (e) {
      Logger.error(`${this.metadata.uuid} - ${e}`);
    }
  }

  _unloadTabs(theme = St.ThemeContext.get_for_stage(global.stage).get_theme()) {
    if (!this._tabsFile) return;
    theme.unload_stylesheet(this._tabsFile);
    this._tabsFile = null;
  }

  /**
   * Load the accent stylesheet after the user's. Its StWidget type selectors outrank the user's
   * class selectors, as St lets the stylesheet loaded first win between equal ones. It needs the
   * accent colour of GNOME Shell 47 and later; older versions keep the stored colours.
   */
  _loadAccent(theme) {
    if (!this.extension.settings?.get_boolean("tabs-use-system-accent")) return;
    if (typeof St.ThemeContext.prototype.get_accent_color !== "function") return;
    try {
      const file = this.configMgr.accentStylesheetFile;
      if (!file) return;
      theme.load_stylesheet(file);
      this._accentFile = file;
    } catch (e) {
      Logger.error(`${this.metadata.uuid} - ${e}`);
    }
  }

  _unloadAccent(theme = St.ThemeContext.get_for_stage(global.stage).get_theme()) {
    if (!this._accentFile) return;
    theme.unload_stylesheet(this._accentFile);
    this._accentFile = null;
  }

  disable() {
    for (const unload of [() => this._unloadTabs(), () => this._unloadAccent()]) {
      try {
        unload();
      } catch (e) {
        Logger.error(`${this.metadata.uuid} - ${e}`);
      }
    }
  }
}
