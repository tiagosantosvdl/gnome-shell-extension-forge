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
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Mtk from "gi://Mtk";
import Shell from "gi://Shell";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

// App imports
import { isWindowAlive } from "./mutter-safe.js";

/*
 * The colour of a window's title bar, for its selected tab (tabs-title-bar-color). No protocol
 * tells it, so it is read from the screen: a few pixels along the window's top edge, which most
 * apps keep plain (header bars, browsers' tab strips, editors' title bars). Many apps change it
 * with focus, so each window keeps one colour with focus and one without; a focus change shows
 * the colour already known for the new state at once.
 *
 * After a change of its look (focus, title, desktop style) a window shows its old look until its
 * app has drawn a frame, and its first frames can still show it. The windows of every tab are
 * followed for their focus changes and their next frame, without being sampled, so that a window
 * whose tab becomes selected is sampled only from a frame drawn since. The selected window is
 * then sampled after the frames it draws, at most every SAMPLE_INTERVAL, for up to FOLLOW_TIME
 * (a frame drawn before then is still sampled): a sample on the colour known for its state ends
 * it at once; a different colour replaces a known one only once a sample taken from SETTLE_TIME
 * on agrees with the one before, and its frames are then sampled at most every SETTLE_TIME, in
 * case the app takes in the change late. A window that draws nothing keeps the colour known, or
 * is sampled after REDRAW_WAIT when none is. Apps also recolour when the desktop switches between
 * light and dark, or changes its theme: then every colour is sampled again.
 */

/** How many points are sampled across the top edge; more than half must agree. */
export const SAMPLE_COUNT = 5;
/** From a frame to its sample, so that frames that come together are sampled once (ms). */
export const SAMPLE_DELAY = 16;
/** The shortest time between the starts of two samples of one window (ms). */
export const SAMPLE_INTERVAL = 50;
/** How long to wait for a window to draw after a change before sampling it anyway (ms). */
export const REDRAW_WAIT = 300;
/** How long after a change the frames a window draws are sampled (ms). */
export const FOLLOW_TIME = 1000;
/**
 * From when after a change a colour other than the one known for the window's state can replace
 * it (ms): before, frames drawn before the app took in the change can still come. Also the
 * shortest time between two samples once it has.
 */
export const SETTLE_TIME = 200;
/**
 * How often a title that keeps changing starts sampling again (ms). Terminals and web pages can
 * change theirs many times a second.
 */
export const TITLE_INTERVAL = 1000;
/** When to sample again after a window could not be (hidden, covered, under Shell UI) (ms). */
export const RETRY_DELAY = 50;
/** How far two samples may differ and still agree, per 8-bit channel. */
export const TOLERANCE = 8;

/**
 * The points to sample, [x, y] in stage pixels: `count` across the top of `frame`, `inset` px
 * down, clear of rounded corners of `radius`. None if the window is too narrow.
 */
export function samplePoints(frame, { radius = 0, inset = 1, count = SAMPLE_COUNT } = {}) {
  const margin = Math.max(radius, 8) + 8;
  const left = frame.x + margin;
  const right = frame.x + frame.width - margin;
  if (right <= left || count < 1) return [];
  const y = Math.round(frame.y + inset);
  if (count === 1) return [[Math.round((left + right) / 2), y]];
  return Array.from({ length: count }, (_, i) => [
    Math.round(left + ((right - left) * i) / (count - 1)),
    y,
  ]);
}

const nearColour = (a, b, tolerance) =>
  Math.abs(a.red - b.red) <= tolerance &&
  Math.abs(a.green - b.green) <= tolerance &&
  Math.abs(a.blue - b.blue) <= tolerance;

/**
 * The colour that more than half of `count` samples share (each within `tolerance` of the
 * first), as their average; null if none does. Missing samples count against it.
 */
export function agreedColour(samples, count = samples.length, tolerance = TOLERANCE) {
  const valid = samples.filter((sample) => sample && Number.isFinite(sample.red));
  let best = [];
  for (const sample of valid) {
    const group = valid.filter((other) => nearColour(sample, other, tolerance));
    if (group.length > best.length) best = group;
  }
  if (best.length * 2 <= count) return null;
  const mean = (channel) =>
    Math.round(best.reduce((sum, sample) => sum + sample[channel], 0) / best.length);
  return { red: mean("red"), green: mean("green"), blue: mean("blue"), alpha: 255 };
}

const sameColour = (a, b) =>
  !!a && !!b && a.red === b.red && a.green === b.green && a.blue === b.blue;

/**
 * Whether a screen shows the stage pixel at (x, y), whole numbers: the test the Shell makes before
 * it reads pixels (clutter_stage_get_capture_final_size(), in do_grab_screenshot()). Reading a
 * pixel no screen shows crashes GNOME Shell 50: shell_screenshot_pick_color() reports success
 * after its read failed, and shell_screenshot_pick_color_finish() then reads the image it never
 * made. False when it cannot be told.
 */
export function onStageView(x, y, stage = global.stage) {
  try {
    const rect = new Mtk.Rectangle({ x, y, width: 1, height: 1 });
    const [ok, width, height, scale] = stage.get_capture_final_size(rect);
    return ok === true && width >= 1 && height >= 1 && scale > 0;
  } catch (e) {
    return false;
  }
}

/**
 * The colour of one pixel of the stage, or null. None is read where no screen shows it
 * (onStageView()); pick_color() reads before it returns, in the same turn as that test.
 */
export function pickColour(x, y) {
  x = Math.round(x);
  y = Math.round(y);
  if (!onStageView(x, y)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const screenshot = new Shell.Screenshot();
      screenshot.pick_color(x, y, (source, result) => {
        try {
          const out = source.pick_color_finish(result);
          // (a colour, or [ok, colour], depending on how the binding returns it)
          const values = Array.isArray(out) ? out : [out];
          const color = values.find((value) => value && typeof value === "object");
          resolve(
            color
              ? { red: color.red, green: color.green, blue: color.blue, alpha: color.alpha }
              : null
          );
        } catch (e) {
          resolve(null);
        }
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function disconnectAll(signals) {
  for (const [object, id] of signals.splice(0)) {
    try {
      object.disconnect(id);
    } catch (_) {} // a closing window can already have been finalized
  }
}

/** The desktop settings whose changes make apps recolour their title bars. */
const APP_STYLE_KEYS = ["color-scheme", "gtk-theme"];

/** A sample not taken: the window cannot be sampled now. */
const REFUSED = Object.freeze({ refused: true });

/** Whether two colours agree, within TOLERANCE; never when either is missing. */
const near = (a, b) => !!a && !!b && nearColour(a, b, TOLERANCE);

/** Whether two samples' results agree: near colours, or no colour agreed in either. */
const sameResult = (a, b) => (a === null && b === null) || near(a, b);

/**
 * The title bar colours of the windows Forge asks about: watch() the windows whose tabs show
 * their colour, and retain() also the windows of the other tabs, to follow their focus changes.
 * `onChange(window)` runs when the colour to show for one changes. `wm` gives the sampling
 * geometry (titleSampleGeometry()). `onView(x, y)` tells whether a screen shows a point.
 */
export class TitleColours {
  constructor(
    wm,
    {
      onChange = () => {},
      pick = pickColour,
      onView = onStageView,
      main = Main,
      interfaceSettings = null,
    } = {}
  ) {
    this.wm = wm;
    this.onChange = onChange;
    this.pick = pick;
    this.onView = onView;
    this.main = main;
    this.interfaceSettings = interfaceSettings;
    this.windows = new Map();
    this.enabled = false;
    this.settingsSignals = [];
  }

  enable() {
    if (this.enabled) return;
    this.enabled = true;
    this.interfaceSettings ??= new Gio.Settings({ schema_id: "org.gnome.desktop.interface" });
    for (const key of APP_STYLE_KEYS)
      this.settingsSignals.push([
        this.interfaceSettings,
        this.interfaceSettings.connect(`changed::${key}`, () => this.appStyleChanged()),
      ]);
  }

  disable() {
    this.enabled = false;
    disconnectAll(this.settingsSignals);
    for (const window of [...this.windows.keys()]) this.unwatch(window);
  }

  /**
   * The desktop's style changed, and apps recolour: every colour known is out of date. It stays
   * shown until a new sample replaces it, taken once each window has redrawn, or once it shows
   * again (watch()).
   */
  appStyleChanged() {
    for (const [window, record] of this.windows) {
      record.stale = new Set(["focused", "unfocused"]);
      if (record.followed) this.request(window);
      else if (record.tracked) this._lookChanged(window, record);
    }
  }

  /**
   * The colour to show for `window`'s tab: the one sampled in its current focus state, else
   * the other one (until it has redrawn and been sampled), else null (the theme's).
   */
  colourFor(window) {
    const record = this.enabled ? this.windows.get(window) : null;
    if (!record) return null;
    const [own, other] = window.appears_focused
      ? [record.focused, record.unfocused]
      : [record.unfocused, record.focused];
    return own ?? other ?? null;
  }

  /**
   * Follow `window`, which has a tab, for its focus changes and its next frame, without sampling
   * it: once its tab is selected, it is sampled only from a frame drawn in its current state.
   */
  track(window) {
    if (!this.enabled || !window || !isWindowAlive(window)) return null;
    let record = this.windows.get(window);
    if (!record) {
      record = {
        focused: null,
        unfocused: null,
        stale: new Set(), // states whose colour is out of date (the desktop's style changed)
        guessed: new Set(), // states whose colour comes from a frame drawn before a change
        none: new Set(), // states in which no colour was agreed since the last change
        tracked: false,
        followed: false,
        trackSignals: [],
        followSignals: [],
        // whether what the window shows was drawn after the last change of its look (taken to
        // be so for a window not followed until now)
        drawn: true,
        frameSignal: null,
        timers: new Set(),
        titleTimer: 0, // runs for TITLE_INTERVAL from a change of the title
        titleAgain: false, // it changed again meanwhile
        generation: 0,
        burst: null,
        lastSample: -Infinity, // when the last sample started (ms)
      };
      this.windows.set(window, record);
    }
    if (!record.tracked) {
      record.tracked = true;
      record.trackSignals.push(
        [
          window,
          window.connect("notify::appears-focused", () => this._focusChanged(window, record)),
        ],
        [window, window.connect("unmanaged", () => this.unwatch(window))]
      );
    }
    return record;
  }

  /**
   * Follow and sample `window`, whose tab shows its colour: sample it now if it was not sampled
   * while its tab showed (its colour may have changed meanwhile), or if its colour in its current
   * state is not known or out of date, unless none could be agreed since its last change.
   */
  watch(window) {
    const record = this.track(window);
    if (!record) return;
    if (!record.followed) {
      this._follow(window, record);
      this.request(window, false);
      return;
    }
    const state = window.appears_focused ? "focused" : "unfocused";
    const unknown = !record[state] || record.stale.has(state);
    if (unknown && !record.none.has(state) && !record.burst) this.request(window, false);
  }

  _follow(window, record) {
    record.followed = true;
    record.followSignals.push([
      window,
      window.connect("notify::title", () => this._titleChanged(window, record)),
    ]);
    const actor = window.get_compositor_private?.();
    if (actor)
      record.followSignals.push([
        actor,
        actor.connect("first-frame", () => this.request(window, false)),
      ]);
  }

  /**
   * `window` has a new title, and with it maybe another look: sample it at once, and for the
   * changes that follow within TITLE_INTERVAL once more at its end.
   */
  _titleChanged(window, record) {
    if (record.titleTimer) {
      record.titleAgain = true;
      return;
    }
    record.titleAgain = false;
    record.titleTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TITLE_INTERVAL, () => {
      record.titleTimer = 0;
      if (record.titleAgain) this._titleChanged(window, record);
      return GLib.SOURCE_REMOVE;
    });
    this.request(window);
  }

  /** Disconnect what _follow() connected. */
  _unfollow(record) {
    if (record.titleTimer) GLib.Source.remove(record.titleTimer);
    record.titleTimer = 0;
    disconnectAll(record.followSignals);
    record.followed = false;
  }

  _focusChanged(window, record) {
    this._lookChanged(window, record);
    if (!record.followed) return;
    this.onChange(window); // the colour known for the new state, at once
    this.request(window);
  }

  /** `window`'s look changes: what it shows is old until it draws a frame. */
  _lookChanged(window, record) {
    record.drawn = false;
    record.none.clear();
    this._listen(window, record);
  }

  /** Stop sampling `window`, whose tab no longer shows its colour; it stays tracked. */
  release(window) {
    const record = this.windows.get(window);
    if (!record?.followed) return;
    this._cancel(record);
    this._unfollow(record);
    this._listen(window, record);
  }

  /**
   * Stop following `window`, which has no tab any more, but keep its colours: shown at once if
   * its tab comes back and is selected, until it has been sampled again.
   */
  untrack(window) {
    const record = this.windows.get(window);
    if (!record?.tracked) return;
    this.release(window);
    disconnectAll(record.trackSignals);
    record.tracked = false;
    record.drawn = true; // (unknown from now on)
    this._listen(window, record);
  }

  /**
   * Sample only `followed` (a Set: the windows whose tabs show their colour, watch()); track
   * the windows of the other tabs in `tracked` (track()); let go of the others, keeping their
   * colours, and forget the windows gone.
   */
  retain(followed, tracked = new Set()) {
    for (const window of [...this.windows.keys()]) {
      if (!isWindowAlive(window)) this.unwatch(window);
      else if (followed.has(window)) continue;
      else if (tracked.has(window)) this.release(window);
      else this.untrack(window);
    }
    for (const window of tracked) if (!followed.has(window)) this.track(window);
  }

  unwatch(window) {
    const record = this.windows.get(window);
    if (!record) return;
    this._cancel(record);
    this._unfollow(record);
    disconnectAll(record.trackSignals);
    if (record.frameSignal) disconnectAll([record.frameSignal]);
    record.frameSignal = null;
    this.windows.delete(window);
  }

  /** Sample again everything followed, after a change of Forge's stylesheet. */
  requestAll() {
    for (const window of this.windows.keys()) this.request(window, false);
  }

  /**
   * Sample `window` after the frames it draws from now on, for up to FOLLOW_TIME (see the top of
   * this file). With `redraw` its look is changing, and what it shows is old until it draws;
   * otherwise it is sampled soon if what it shows was drawn since its last change.
   */
  request(window, redraw = true) {
    const record = this.windows.get(window);
    if (!this.enabled || !record?.followed) return;
    this._cancel(record);
    if (redraw) {
      record.drawn = false;
      record.none.clear();
    }
    const state = window.appears_focused ? "focused" : "unfocused";
    const trusted = !record.stale.has(state) && !record.guessed.has(state);
    const burst = {
      generation: record.generation,
      state,
      known: trusted ? record[state] : null, // the colour known for its state until now
      pending: false, // a sample is due
      running: false, // a sample is being taken
      again: false, // a frame came while it was: sample that one too
      settled: false, // SETTLE_TIME has passed
      candidate: false, // the last sample gave another colour than the known one, not kept yet
      last: undefined, // the last sample's colour (null: none agreed)
      // a colour was kept from SETTLE_TIME on: frames are sampled at most every SETTLE_TIME, or,
      // with no colour known before, not until FOLLOW_TIME...
      quiet: false,
      dirty: false, // ...when it is sampled once more if it has drawn meanwhile
      ending: false, // FOLLOW_TIME has passed: the sample due or under way is the last one
      timer: 0, // the timer of the sample due
    };
    record.burst = burst;
    this._listen(window, record);
    this._after(record, SETTLE_TIME, () => {
      burst.settled = true;
      // a colour that differed from the known one, with no frame since: sample it again
      if (burst.candidate && !burst.pending && !burst.running)
        this._schedule(window, record, this._delay(record, 0));
    });
    this._after(record, FOLLOW_TIME, () => this._followed(window, record));
    if (record.drawn) {
      this._schedule(window, record, this._delay(record, SAMPLE_DELAY));
    } else if (!burst.known) {
      this._after(record, REDRAW_WAIT, () => {
        // nothing drawn, and no colour known: what it shows is taken for its look meanwhile
        if (!record.drawn && !burst.pending && !burst.running) this._schedule(window, record, 0);
      });
    }
  }

  /** Listen to `window`'s frames while it has not drawn since a change, or is being sampled. */
  _listen(window, record) {
    const wanted = record.tracked && (!record.drawn || !!record.burst);
    if (wanted && !record.frameSignal) {
      const actor = window.get_compositor_private?.();
      if (actor)
        record.frameSignal = [actor, actor.connect("damaged", () => this._frame(window, record))];
    } else if (!wanted && record.frameSignal) {
      disconnectAll([record.frameSignal]);
      record.frameSignal = null;
    }
  }

  /** `window` drew a frame. */
  _frame(window, record) {
    const first = !record.drawn;
    record.drawn = true;
    const burst = record.burst;
    if (burst?.ending) {
      // drawn after FOLLOW_TIME: only its first frame since the change, while the last sample
      // is being taken (one is due or under way), gets one more
      if (first && burst.running) burst.again = true;
    } else if (burst) {
      if (burst.running) burst.again = true;
      // (a sample due reads this frame too)
      else if (!burst.pending) this._sampleFrame(window, record, burst);
    } else if (first && record.followed) {
      // its first frame since a change came after sampling had ended: an app slow to redraw
      this.request(window, false);
      return;
    }
    this._listen(window, record);
  }

  /**
   * At FOLLOW_TIME: a frame drawn before it and not sampled yet is sampled now (the sample due is
   * taken at once, the one under way finished), then sampling stops.
   */
  _followed(window, record) {
    const burst = record.burst;
    if (!burst) return;
    burst.ending = true;
    if (burst.pending) {
      this._unschedule(record, burst);
      this._schedule(window, record, this._delay(record, 0));
    } else if (burst.quiet && burst.dirty) {
      this._schedule(window, record, this._delay(record, 0));
    } else if (!burst.running) {
      this._endBurst(window, record);
    }
  }

  /**
   * How long to wait, at least `delay`, so that samples start `interval` apart (ms): at least
   * SAMPLE_INTERVAL, SETTLE_TIME once quiet.
   */
  _delay(record, delay, interval = SAMPLE_INTERVAL) {
    const now = GLib.get_monotonic_time() / 1000;
    return Math.max(delay, Math.ceil(record.lastSample + interval - now));
  }

  /** Sample a new frame of `window`, or, quiet with no colour known before, mark it for later. */
  _sampleFrame(window, record, burst) {
    if (burst.quiet && !burst.known) burst.dirty = true;
    else {
      const interval = burst.quiet ? SETTLE_TIME : SAMPLE_INTERVAL;
      this._schedule(window, record, this._delay(record, SAMPLE_DELAY, interval));
    }
  }

  /**
   * Sample `window` after `delay`, reading every frame drawn until then; then go on as its frames
   * and the samples say.
   */
  _schedule(window, record, delay) {
    const burst = record.burst;
    burst.pending = true;
    burst.again = false;
    burst.timer = this._after(record, delay, async () => {
      burst.pending = false;
      burst.timer = 0;
      burst.running = true;
      record.lastSample = GLib.get_monotonic_time() / 1000;
      const result = await this._sample(window, record, burst);
      burst.running = false;
      if (record.burst !== burst) return; // ended, or a newer request
      this._sampled(window, record, burst, result);
    });
  }

  /** What to keep of a sample, and what comes next. */
  _sampled(window, record, burst, result) {
    if (result.refused) {
      if (burst.ending) this._endBurst(window, record);
      else if (burst.again) this._sampleFrame(window, record, burst);
      else this._schedule(window, record, RETRY_DELAY);
      return;
    }
    const { colour, drawn } = result;
    const agreed = burst.last !== undefined && sameResult(burst.last, colour);
    burst.last = colour;
    const known = burst.known;
    burst.candidate = false;
    burst.quiet = false;
    if (!colour) {
      record.none.add(burst.state);
    } else if (!drawn) {
      // drawn before the change: its look until it draws, while no colour is known
      if (!known) this._store(window, record, burst.state, colour, true);
    } else if (!known || near(colour, known) || (agreed && burst.settled)) {
      this._store(window, record, burst.state, colour, false);
    } else {
      // another colour than the known one: maybe a frame drawn before the app took in the
      // change; kept once confirmed from SETTLE_TIME on
      burst.candidate = true;
    }
    if (drawn && (near(colour, known) || (agreed && !colour && !known))) {
      // the colour known, or none to be found (a frame that came meanwhile is taken to agree)
      this._endBurst(window, record);
    } else if (burst.ending) {
      // the last sample, unless a frame came while it was taken (see _frame())
      if (burst.again) this._sampleFrame(window, record, burst);
      else this._endBurst(window, record);
    } else if (burst.candidate && burst.settled) {
      // (confirmed or not by the next sample, whether a frame comes or not)
      this._schedule(window, record, this._delay(record, 0));
    } else {
      // a new colour, or none found, from SETTLE_TIME on: its frames sampled less often
      if (drawn && !burst.candidate && agreed && burst.settled) {
        burst.quiet = true;
        burst.dirty = false;
      }
      // (else a candidate is sampled again at SETTLE_TIME, a window that has not drawn at its
      // first frame)
      if (burst.again) this._sampleFrame(window, record, burst);
    }
  }

  _store(window, record, state, colour, guessed) {
    record.stale.delete(state);
    record.none.delete(state);
    if (guessed) record.guessed.add(state);
    else record.guessed.delete(state);
    if (sameColour(colour, record[state])) return;
    record[state] = colour;
    this.onChange(window);
  }

  _after(record, delay, callback) {
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
      record.timers.delete(id);
      callback();
      return GLib.SOURCE_REMOVE;
    });
    record.timers.add(id);
    return id;
  }

  /** Drop the sample due. */
  _unschedule(record, burst) {
    if (burst.timer && record.timers.delete(burst.timer)) GLib.Source.remove(burst.timer);
    burst.timer = 0;
    burst.pending = false;
  }

  _clearTimers(record) {
    for (const id of record.timers) GLib.Source.remove(id);
    record.timers.clear();
  }

  /** Stop sampling `window`'s frames (a sample under way is dropped). */
  _endBurst(window, record) {
    record.burst = null;
    this._clearTimers(record);
    this._listen(window, record);
  }

  /** Stop sampling, and drop a sample under way. */
  _cancel(record) {
    record.generation++;
    record.burst = null;
    this._clearTimers(record);
  }

  /** Whether `window` shows on screen as itself now: not dimmed, hidden, or under Shell UI. */
  canSample(window) {
    if (!this.enabled || !isWindowAlive(window) || window.minimized) return false;
    const main = this.main;
    if (main?.overview?.visible || main?.sessionMode?.isLocked || (main?.modalCount ?? 0) > 0)
      return false;
    const workspace = global.workspace_manager.get_active_workspace();
    if (window.located_on_workspace && !window.located_on_workspace(workspace)) return false;
    const actor = window.get_compositor_private?.();
    if (!actor || !actor.visible || actor.mapped === false) return false;
    // the Shell dims a window while an attached modal dialog shows (windowManager.js)
    if (actor.get_effect?.("gnome-shell-window-dimmer")?.enabled) return false;
    // drawn whole where its frame is: not while it opens or closes, nor while Forge keeps it
    // transparent until it is in place (InitialPlacement)
    if ((actor.get_paint_opacity?.() ?? 255) < 255) return false;
    const buffer = window.get_buffer_rect?.();
    const position = actor.get_transformed_position?.();
    const size = actor.get_transformed_size?.();
    const off = (a, b) => Math.abs(a - b) > 1;
    if (buffer && position && (off(position[0], buffer.x) || off(position[1], buffer.y)))
      return false;
    if (buffer && size && (off(size[0], buffer.width) || off(size[1], buffer.height))) return false;
    return true;
  }

  /** Whether another window lies over `point` above `window`. */
  covered(window, [x, y]) {
    const actors = global.get_window_actors();
    const index = actors.indexOf(window.get_compositor_private());
    if (index < 0) return true;
    return actors.slice(index + 1).some((actor) => {
      const other = actor.get_meta_window?.() ?? actor.meta_window;
      if (!actor.visible || !other || other.minimized) return false;
      const rect = other.get_frame_rect();
      return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
    });
  }

  /**
   * Sample `window` once, for `burst`: REFUSED if it cannot be now, else { colour (null: none
   * agreed), drawn: whether it had drawn since its last change }.
   */
  async _sample(window, record, burst) {
    try {
      return await this._takeSample(window, record, burst);
    } catch (e) {
      // (a window going away while its pixels are read; tried again like a hidden window)
      return REFUSED;
    }
  }

  async _takeSample(window, record, burst) {
    if (!this.canSample(window)) return REFUSED;
    const focused = () => (window.appears_focused ? "focused" : "unfocused");
    if (focused() !== burst.state) return REFUSED;
    const drawn = record.drawn;
    const { radius = 0, inset = 1 } = this.wm.titleSampleGeometry?.(window) ?? {};
    const points = samplePoints(window.get_frame_rect(), { radius, inset });
    // a point no screen shows (a window partly off the screen) is not read, like a covered one
    const clear = points.filter((point) => this.onView(...point) && !this.covered(window, point));
    if (clear.length * 2 <= points.length) return REFUSED;
    const samples = [];
    for (const [x, y] of clear) {
      // the screens can change while a pixel is read: then tried again, like a hidden window
      if (!this.onView(x, y)) return REFUSED;
      samples.push(await this.pick(x, y));
    }
    // nothing may have changed while the pixels were read
    if (record.generation !== burst.generation || this.windows.get(window) !== record)
      return REFUSED;
    if (!this.canSample(window) || focused() !== burst.state) return REFUSED;
    // without agreement (content at the top, something over it) the known colour stays
    return { colour: agreedColour(samples, points.length), drawn };
  }
}
