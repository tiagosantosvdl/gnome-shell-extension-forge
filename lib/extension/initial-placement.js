import GLib from "gi://GLib";
import Meta from "gi://Meta";
import { windowIdentity } from "../shared/layout-state.js";
import { Logger } from "../shared/logger.js";

const MAX_WAIT_MS = 1000;

// New tiles enter the tree only once their destination can be resolved. Keep
// their actor transparent until Mutter applies the requested frame; existing
// windows remain visible and usable while a late client identifies itself.
export class InitialPlacement {
  constructor(wm) {
    this.wm = wm;
    this.windows = new Map();
    this.source = 0;
  }

  tiled(window) {
    // Forge temporarily treats missing class/title metadata as floating. It is
    // precisely those new windows that need a bounded identity wait here.
    const identified = window.get_wm_class() && window.get_title();
    return (
      this.wm.ext.settings.get_boolean("tiling-mode-enabled") &&
      this.wm.isActiveWindowWorkspaceTiled(window) &&
      window.allows_resize() &&
      (!identified || !this.wm.isFloatingExempt(window))
    );
  }

  windowCreated(window) {
    if (this.windows.has(window)) return true;
    if (
      window.get_window_type() !== Meta.WindowType.NORMAL ||
      window.get_transient_for() ||
      !this.tiled(window)
    )
      return false;
    const state = {
      focusWindow: this.wm.focusMetaWindow,
      started: GLib.get_monotonic_time(),
      tracked: false,
      restore: true,
    };
    this.windows.set(window, state);
    state.unmanaged = window.connect("unmanaged", () => this.finish(window));
    this.watchActor(window, window.get_compositor_private());
    this.prepare(window, state);
    if (this.windows.size && !this.source) {
      this.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
        for (const [window, state] of this.windows) this.prepare(window, state);
        if (this.windows.size) return GLib.SOURCE_CONTINUE;
        this.source = 0;
        return GLib.SOURCE_REMOVE;
      });
    }
    return true;
  }

  waiting(window) {
    const state = this.windows.get(window);
    return !!state && !state.tracked;
  }

  hidden(window) {
    const state = this.windows.get(window);
    return !!state && !state.revealed;
  }

  watchActor(window, actor) {
    const state = this.windows.get(window);
    if (!state || state.actor || state.revealed || !actor) return;
    state.actor = actor;
    state.opacity = actor.opacity || 255;
    state.opacitySignal = actor.connect("notify::opacity", () => {
      // Shell's map animation can otherwise make the provisional frame visible.
      if (actor.opacity !== 0) actor.opacity = 0;
    });
    state.destroySignal = actor.connect("destroy", () => this.finish(window));
    actor.opacity = 0;
  }

  prepare(window, state) {
    try {
      const actor = window.get_compositor_private();
      this.watchActor(window, actor);
      const expired = GLib.get_monotonic_time() - state.started >= MAX_WAIT_MS * 1000;
      if (
        !state.tracked &&
        (!actor ||
          this.wm.layouts?.transitioning ||
          this.wm.layouts?.restoring ||
          !this.wm.layouts?.profile ||
          this.wm.isDraggingWindow)
      ) {
        // Do not mutate a live drag or a display restoration. A long operation
        // may delay tiling, but must never keep the application invisible.
        if (expired || !this.tiled(window)) this.reveal(state);
        return;
      }
      if (!this.tiled(window) || expired) {
        if (!state.tracked) {
          state.restore = false;
          this.wm.trackWindow(global.display, window, state);
        }
        this.finish(window);
        return;
      }
      if (!state.tracked) {
        if (
          !state.actor ||
          !windowIdentity(window) ||
          !window.get_wm_class() ||
          !window.get_title() ||
          this.wm.launchPlacement?.waitingForIdentity(window)
        )
          return;
        state.tracked = !!this.wm.trackWindow(global.display, window, state);
      }
      // Wayland clients acknowledge the configure asynchronously. Do not show
      // the old-size buffer just because the final layout has been calculated.
      const target = window.forgePendingFrame;
      const frame = window.get_frame_rect();
      if (
        state.tracked &&
        target &&
        !this.wm._queuedMoves?.has(window) &&
        ["x", "y", "width", "height"].every((key) => Math.abs(frame[key] - target[key]) <= 1)
      )
        this.finish(window);
    } catch (error) {
      Logger.error(`Unable to prepare initial window placement: ${error.message}`);
      try {
        if (!state.tracked)
          this.wm.trackWindow(global.display, window, { ...state, restore: false });
      } catch (_) {
        // Releasing the actor remains mandatory if fallback tracking also fails.
      } finally {
        this.finish(window);
      }
    }
  }

  reveal(state) {
    if (state.revealed) return;
    state.revealed = true;
    if (state.actor) {
      state.actor.disconnect(state.opacitySignal);
      state.actor.disconnect(state.destroySignal);
      state.actor.opacity = state.opacity;
    }
    this.wm.updateBorderLayout?.();
  }

  finish(window) {
    const state = this.windows.get(window);
    if (!state) return;
    this.windows.delete(window);
    try {
      if (state.unmanaged) window.disconnect(state.unmanaged);
      this.reveal(state);
    } catch (_) {
      // An actor may already have been disposed when unmanaged/destroy fires.
    }
  }

  disable() {
    if (this.source) GLib.Source.remove(this.source);
    this.source = 0;
    for (const window of this.windows.keys()) this.finish(window);
  }
}
