// Gtk imports
import GObject from "gi://GObject";

// Gnome imports
import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";

// Extension imports
import { PreferencesPage, RemoveItemRow, ResetButton } from "./widgets.js";
import { ConfigManager } from "../shared/settings.js";

export class FloatingPage extends PreferencesPage {
  static {
    GObject.registerClass(this);
  }

  constructor({ settings, dir }) {
    super({ title: _("Windows"), icon_name: "window-symbolic" });

    this.settings = settings;
    this.configMgr = new ConfigManager({ dir });
    this.configMgr.onWindowProps = () => this.onSaved();

    let overrides = this.configMgr.windowProps.overrides;
    this.rows = this.loadItemsFromConfig(overrides);

    this.floatingWindowGroup = this.add_group({
      title: _("Floating Windows"),
      description: _("Windows that will not be tiled"),
      header_suffix: new ResetButton({ onReset: () => this.onResetHandler() }),
      children: this.rows,
    });
  }

  loadItemsFromConfig(overrides) {
    return overrides
      .filter((override) => override.mode === "float")
      .map(
        (override) =>
          new RemoveItemRow({
            title: override.wmTitle || override.wmClass,
            subtitle: override.wmClass,
            onRemove: (row) => this.onRemoveHandler(override, row),
          })
      );
  }

  onRemoveHandler(removed, row) {
    this.floatingWindowGroup.remove(row);
    this.rows = this.rows.filter((other) => other !== row);
    this.configMgr.changeWindowProps((overrides) => {
      const index = overrides.findIndex((override) =>
        ["wmClass", "wmTitle", "mode"].every((name) => override[name] === removed[name])
      );
      return index < 0 ? overrides : overrides.filter((_override, i) => i !== index);
    });
  }

  saveNow() {
    this.configMgr.flushWindowProps();
  }

  /** The rules are saved: tell the main extension to read them. */
  onSaved() {
    const trigger = "window-overrides-reload-trigger";
    // Only a value that changes is noticed (it wraps before the largest one the setting holds)
    this.settings.set_uint(trigger, (this.settings.get_uint(trigger) + 1) % 0xffffffff);
  }

  onResetHandler() {
    const original = this.configMgr.loadDefaultWindowConfigContents()?.overrides ?? [];
    this.configMgr.changeWindowProps(() => original);

    for (const child of this.rows) {
      this.floatingWindowGroup.remove(child);
    }

    this.rows = this.loadItemsFromConfig(original);
    for (const item of this.rows) {
      this.floatingWindowGroup.add(item);
    }
  }
}
