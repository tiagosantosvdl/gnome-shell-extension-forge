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
import Clutter from "gi://Clutter";
import Graphene from "gi://Graphene";
import Meta from "gi://Meta";
import Mtk from "gi://Mtk";
import St from "gi://St";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

// App imports
import { isWindowAlive, safeActivate, safeRaise } from "./mutter-safe.js";

/**
 * What a tab or stack row does with the pointer besides the click that selects it (its icon's and
 * title's St.Buttons), as a window's title bar does:
 *
 * - Dragged with the primary button past the desktop's drag threshold, it moves its window, with
 *   Forge's drop preview and drop (`draggable` only: a split's tab stands for several windows,
 *   and Mutter moves one). The move starts as GNOME Shell's top bar starts one (panel.js):
 *   Meta.Window.begin_grab_op() with the event's sprite and time and the press point, the
 *   signature of GNOME 49 on; before it, tabs are not dragged. No click follows a drag.
 * - A secondary press focuses the window and opens the Shell's window menu at the pointer:
 *   ShellWM's show-window-menu signal, which Mutter emits for a title bar, so the Shell's menu and
 *   what other extensions add to it show. It opens on the press, as Mutter's does.
 *
 * Neither happens while a Shell modal (the overview, a dialog) holds the pointer. The tab sees the
 * events first (captured-event), before its buttons' click gestures; stopping one ends those.
 *
 * @param {St.Widget} tab the tab or stack row
 * @param {object} target
 * @param {() => Meta.Window|null} target.window the window the tab stands for
 * @param {boolean} [target.draggable] whether a drag moves that window
 */
export function connectTabPointer(tab, target) {
  // where the primary button went down on the tab, while a drag can still start from there
  let press = null;
  tab.connect("captured-event", (_tab, event) => {
    switch (event.type()) {
      case Clutter.EventType.BUTTON_PRESS:
        press = null;
        if (Main.modalCount > 0) return Clutter.EVENT_PROPAGATE;
        if (event.get_button() === Clutter.BUTTON_SECONDARY)
          return showWindowMenu(target.window(), event)
            ? Clutter.EVENT_STOP
            : Clutter.EVENT_PROPAGATE;
        if (event.get_button() === Clutter.BUTTON_PRIMARY && target.draggable && canMove())
          press = event.get_coords();
        return Clutter.EVENT_PROPAGATE;
      case Clutter.EventType.MOTION: {
        if (!press) return Clutter.EVENT_PROPAGATE;
        // (its release went elsewhere, or a modal came)
        if (!(event.get_state() & Clutter.ModifierType.BUTTON1_MASK) || Main.modalCount > 0) {
          press = null;
          return Clutter.EVENT_PROPAGATE;
        }
        const [x, y] = event.get_coords();
        const threshold = St.Settings.get().drag_threshold;
        if (Math.abs(x - press[0]) <= threshold && Math.abs(y - press[1]) <= threshold)
          return Clutter.EVENT_PROPAGATE;
        const from = press;
        press = null;
        // Once begun, Mutter holds the pointer until the button is let go. A move that could not
        // begin (another one is under way) still ends the click: the pointer was dragged.
        moveWindow(target, event, from);
        return Clutter.EVENT_STOP;
      }
      case Clutter.EventType.BUTTON_RELEASE:
        press = null;
        return Clutter.EVENT_PROPAGATE;
      default:
        // (crossing between the icon and the title, scrolling, touch)
        return Clutter.EVENT_PROPAGATE;
    }
  });
  tab.connect("destroy", () => (press = null));
}

/** The backend that gives an event's sprite, as begin_grab_op() takes it (GNOME 49 on), or null. */
function spriteBackend() {
  try {
    const backend = global.stage.get_context().get_backend();
    return typeof backend?.get_sprite === "function" ? backend : null;
  } catch (e) {
    return null;
  }
}

function canMove() {
  return spriteBackend() !== null;
}

/** Move `target`'s window from `[x, y]`, where the button went down; whether the move began. */
function moveWindow(target, event, [x, y]) {
  const window = target.window();
  const backend = spriteBackend();
  if (!isWindowAlive(window) || !backend) return false;
  const sprite = backend.get_sprite(global.stage, event);
  if (!sprite) return false;
  const point = new Graphene.Point({ x, y });
  const began = window.begin_grab_op(Meta.GrabOp.MOVING, sprite, event.get_time(), point) === true;
  // Mutter raises it only with raise-on-click (the default); else it would move hidden behind
  // the window its group shows
  if (began) safeRaise(window);
  return began;
}

/** Focus `window` and open its window menu where `event` happened; whether it did. */
function showWindowMenu(window, event) {
  if (!isWindowAlive(window)) return false;
  const [x, y] = event.get_coords();
  safeActivate(window, event.get_time());
  const rect = new Mtk.Rectangle({ x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 });
  global.window_manager.emit("show-window-menu", window, Meta.WindowMenuType.WM, rect);
  return true;
}
