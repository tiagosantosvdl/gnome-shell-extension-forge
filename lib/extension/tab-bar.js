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

// Gnome imports
import St from "gi://St";

// Shared state
import { Logger } from "../shared/logger.js";

// App imports
import { drawOutline, drawTabShapes, tabScene } from "./tab-shapes.js";

/** A colour as a plain object (St hands out Cogl or Clutter colours). */
function plainColour(color) {
  return color
    ? { red: color.red, green: color.green, blue: color.blue, alpha: color.alpha }
    : { red: 0, green: 0, blue: 0, alpha: 0 };
}

const sameColour = (a, b) =>
  a === b ||
  (!!a && !!b && ["red", "green", "blue", "alpha"].every((channel) => a[channel] === b[channel]));

/** Whether two specs of TabShapes.update() draw the same. */
function sameSpec(a, b) {
  if (!a || !b) return a === b;
  return (
    a.tabs.length === b.tabs.length &&
    a.tabs.every(
      (tab, i) => tab.actor === b.tabs[i].actor && tab.selected === b.tabs[i].selected
    ) &&
    ["height", "outset", "borderShown", "radius", "step", "inactiveAlpha"].every(
      (key) => a[key] === b[key]
    ) &&
    a.outline?.width === b.outline?.width &&
    sameColour(a.outline?.color, b.outline?.color) &&
    sameColour(a.selectedFill, b.selectedFill)
  );
}

/**
 * What draws the tabs of a tab bar (`bar`, laid out by TabBarLayout): a drawing area across the
 * whole bar, below the tabs' icons and titles, and two hidden widgets styled as a tab is (the
 * Shell theme's "button" and resources/tabs.css), one hovered, from which it takes the theme's
 * colours. The tabs themselves draw no background or border (Tree.syncTabs). A stack's rows are
 * drawn by St, and the area is hidden for them.
 *
 * The hidden widgets come first among the bar's children: after a theme change St restyles the
 * children in order and only drops the style of hidden ones, so they must have dropped theirs
 * before the area is told and reads them again.
 */
export class TabShapes {
  constructor(bar) {
    this.bar = bar;
    this.spec = null;
    // what to bring up to date when the theme's colours change (the text on a title bar colour)
    this.onRestyle = null;
    this.probe = new St.Widget({ style_class: "button forge-tab", visible: false });
    this.hoverProbe = new St.Widget({ style_class: "button forge-tab", visible: false });
    this.hoverProbe.add_style_pseudo_class("hover");
    this.area = new St.DrawingArea({
      style_class: "forge-tab-shapes",
      reactive: false,
      visible: false,
    });
    this.area._forgeTabShapes = true;
    for (const part of [this.probe, this.hoverProbe, this.area]) {
      part._forgeBarPart = true;
      bar.add_child(part);
    }
    this.area.connect("repaint", (area) => this._repaint(area));
    // After a theme or stylesheet change the colours are read again. The hidden probes are never
    // told (St only drops their style, and restyles them when asked), but the area is, while it
    // shows and else once it shows again (st_widget_map).
    this._colours = null;
    this.area.connect("style-changed", () => {
      this._colours = null;
      this.repaint();
      try {
        this.onRestyle?.();
      } catch (e) {
        Logger.warn(`Unable to update the tabs: ${e.message}`);
      }
    });
  }

  /**
   * Draw the tabs as `spec` says ({ tabs: [{ actor, selected }], height, outset, borderShown,
   * outline, radius, step, inactiveAlpha, selectedFill }), or nothing with null.
   */
  update(spec) {
    const colours = this.colours();
    const same =
      sameSpec(this.spec, spec) && (!spec || (colours && colours === this._shownColours));
    this.spec = spec;
    this._shownColours = colours;
    if (same) return; // (every move of a window brings the tabs up to date)
    this.area.visible = !!spec;
    this.repaint();
  }

  repaint() {
    this.area.queue_repaint?.();
  }

  /** Destroy what draws the tabs (a bar being emptied keeps its tabs for their windows). */
  destroy() {
    this.spec = null;
    for (const part of [this.area, this.probe, this.hoverProbe]) part.destroy();
  }

  /** The theme's colours of a tab, from the probes: fill, hover fill, border and text. */
  themeColours() {
    // (St cannot style a widget off the stage, and warns)
    if (!this.probe.get_stage?.()) return null;
    const node = this.probe.get_theme_node();
    const hover = this.hoverProbe.get_theme_node();
    return {
      fill: plainColour(node.get_background_color()),
      hoverFill: plainColour(hover.get_background_color()),
      border: plainColour(node.get_border_color(St.Side.TOP)),
      borderWidth: node.get_border_width(St.Side.TOP),
      foreground: plainColour(node.get_foreground_color()),
    };
  }

  /** The theme's colours of a tab, read once after each restyle. */
  colours() {
    return (this._colours ??= this.themeColours());
  }

  /** The scene to draw, once the layout has placed every tab in the spec. */
  scene() {
    const spec = this.spec;
    if (!spec) return null;
    // (a tab destroyed since the last update: Tree.syncTabs follows)
    if (spec.tabs.some((tab) => tab.actor._forgeDestroyed)) return null;
    const bases = spec.tabs.map((tab) => this.bar.layout_manager?.tabBases?.get(tab.actor));
    if (bases.some((base) => !base)) return null;
    const colours = this.colours();
    if (!colours) return null;
    return tabScene({
      bases,
      selected: spec.tabs.findIndex((tab) => tab.selected),
      hovered: spec.tabs.map((tab) => !!tab.actor.hover),
      height: spec.height,
      outset: spec.outset,
      borderShown: spec.borderShown,
      outline: spec.outline,
      radius: spec.radius,
      step: spec.step,
      fill: colours.fill,
      hoverFill: colours.hoverFill,
      border: colours.border,
      borderWidth: colours.borderWidth,
      selectedFill: spec.selectedFill,
      inactiveAlpha: spec.inactiveAlpha,
    });
  }

  _repaint(area) {
    const cr = area.get_context();
    try {
      drawTabShapes(cr, this.scene() ?? { tabs: [] });
    } catch (e) {
      Logger.warn(`Unable to draw the tabs: ${e.message}`);
    } finally {
      cr.$dispose();
    }
  }
}

/**
 * The highlight over the tab (or stack row) of a window being dragged, where a drop would put it:
 * a drawing area over the group's bar, in `parent`, the size of the bar.
 */
export class TabHighlight {
  constructor(parent) {
    this.area = new St.DrawingArea({ style_class: "forge-tab-highlight", reactive: false });
    this.area.connect("repaint", (area) => {
      const cr = area.get_context();
      try {
        drawOutline(cr, this.outline, this.colour);
      } finally {
        cr.$dispose();
      }
    });
    parent.add_child(this.area);
  }

  /** Fill `outline` (lib/extension/tab-shapes.js, relative to `bar`) with `colour`. */
  show(bar, outline, colour) {
    this.area.set_position(bar.x, bar.y);
    this.area.set_size(bar.width, bar.height);
    this.area.show();
    const drawn = JSON.stringify([outline, colour]);
    if (drawn === this._drawn) return;
    this._drawn = drawn;
    this.outline = outline;
    this.colour = colour;
    this.area.queue_repaint();
  }

  hide() {
    this.area.hide();
  }

  destroy() {
    this.area.destroy();
  }
}
