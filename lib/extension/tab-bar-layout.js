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
import GObject from "gi://GObject";

/** No tab is wider than this many times another. */
export const TAB_WIDTH_RATIO = 1.5;

/**
 * The widths of tabs side by side in `available` px, from their smallest and natural widths
 * (`[{ min, nat }]`): first as a Clutter box layout shares the space (every tab grows from its
 * smallest width towards its natural one, those closest to it first, and what is left is shared
 * equally), then, if one tab would be more than `ratio` times another, the wide tabs narrow and
 * the narrow ones widen until it is exactly `ratio`. The widths are whole pixels and fill
 * `available`; a tab with a longer title is never narrower. If even the smallest widths do not fit,
 * the tabs share the space equally.
 */
export function tabWidths(sizes, available, ratio = TAB_WIDTH_RATIO) {
  const count = sizes.length;
  if (count === 0) return [];
  available = Math.max(0, Math.floor(available));
  const mins = sizes.map((size) => Math.max(0, size.min));
  const total = mins.reduce((sum, min) => sum + min, 0);
  if (total >= available)
    return wholePixels(
      sizes.map(() => available / count),
      available
    );

  // As Clutter's box layout: towards the natural widths, the smallest shortfall first
  const widths = [...mins];
  let extra = available - total;
  const gap = (i) => Math.max(0, sizes[i].nat - mins[i]);
  const order = sizes.map((_, i) => i).sort((a, b) => gap(a) - gap(b));
  order.forEach((i, done) => {
    const give = Math.min(gap(i), extra / (count - done));
    widths[i] += give;
    extra -= give;
  });
  for (let i = 0; i < count; i++) widths[i] += extra / count;

  // At most `ratio` between any two: clamp them all into [low, ratio * low], with the `low` at
  // which they still fill the space (the clamped total only grows with `low`)
  const narrowest = Math.min(...widths);
  const widest = Math.max(...widths);
  if (widest <= narrowest * ratio) return wholePixels(widths, available);
  const clamped = (low) => widths.map((w) => Math.min(Math.max(w, low), low * ratio));
  const sum = (values) => values.reduce((a, b) => a + b, 0);
  let lo = narrowest;
  let hi = widest / ratio;
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (sum(clamped(mid)) < available) lo = mid;
    else hi = mid;
  }
  return wholePixels(clamped((lo + hi) / 2), available);
}

/**
 * Whole pixels adding up to `available`: each width rounded down, and the pixels left over to the
 * widths that lost the most (the wider of two that lost as much), so that their order holds.
 */
function wholePixels(widths, available) {
  const result = widths.map((w) => Math.floor(w));
  let left = available - result.reduce((a, b) => a + b, 0);
  const order = widths
    .map((w, i) => i)
    .sort((a, b) => widths[b] - result[b] - (widths[a] - result[a]) || widths[b] - widths[a]);
  for (const i of order) {
    if (left <= 0) break;
    result[i]++;
    left--;
  }
  return result;
}

/**
 * The boxes of tabs `widths` wide from `x`, each overlapping the one before by `overlap`:
 * [x1, x2] in whole pixels, where the sides of each tab meet its box (lib/extension/tab-shapes.js).
 */
export function tabBases(widths, x, overlap) {
  const bases = [];
  let start = Math.round(x);
  for (const width of widths) {
    bases.push([start, start + width]);
    start += width - overlap;
  }
  return bases;
}

/**
 * Where each tab's actor goes, and so takes clicks: the bar split in the middle of each overlap.
 * Every actor sits at the same place in its box, the first and last too, so that every tab's
 * contents do.
 */
export function tabActorBoxes(bases, overlap) {
  const half = Math.floor(overlap / 2);
  return bases.map(([x1, x2]) => [x1 + half, x2 - overlap + half]);
}

/** Whether two maps of tab boxes place the same tabs at the same places. */
function sameBases(a, b) {
  if (!a || a.size !== b.size) return false;
  for (const [actor, [x1, x2]] of b) {
    const old = a.get(actor);
    if (!old || old[0] !== x1 || old[1] !== x2) return false;
  }
  return true;
}

/**
 * The layout of a group's title bar: a box layout whose tabs (horizontal) are sized by
 * tabWidths(), so that their widths follow their titles within TAB_WIDTH_RATIO, and overlap by
 * `overlap` px. The actor that draws their shapes (`_forgeTabShapes`) spans the whole bar, its
 * padding included; `tabBases` holds where each tab's shape meets its box, and places() tells
 * where another order of tabs would put one. A stack's rows (vertical) keep the box layout's own
 * allocation.
 */
export class TabBarLayout extends Clutter.BoxLayout {
  static {
    GObject.registerClass(this);
  }

  /** A tab's smallest and natural widths: its actor is narrower than its box by the overlap. */
  _tabSize(tab, height) {
    const overlap = this._tabOverlap();
    const [min, nat] = tab.get_preferred_width(height);
    return { min: min + overlap, nat: nat + overlap };
  }

  _tabOverlap() {
    return Math.max(0, Math.round(this.overlap ?? 0));
  }

  /** The boxes of tabs of these `sizes` between `x1` and `x2`, in order, from the left. */
  _tabStarts(sizes, x1, x2) {
    const gaps = sizes.length - 1;
    const overlap = this._tabOverlap();
    const widths = tabWidths(sizes, x2 - x1 - this.spacing * gaps + overlap * gaps);
    return tabBases(widths, x1, overlap - this.spacing);
  }

  /**
   * The box ([x1, x2], as in `tabBases`) `tab` would get at each place among the tabs `others`:
   * before the first, before the second, and so on, and after the last. Null while the bar has
   * not been laid out.
   */
  places(container, others, tab) {
    if (!this._space) return null;
    const { x1, x2, height } = this._space;
    const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
    const sizes = others.map((other) => this._tabSize(other, height));
    const own = this._tabSize(tab, height);
    return Array.from({ length: others.length + 1 }, (_, i) => {
      const order = [...sizes.slice(0, i), own, ...sizes.slice(i)];
      const [start, end] = this._tabStarts(order, x1, x2)[i];
      return rtl ? [x1 + x2 - end, x1 + x2 - start] : [start, end];
    });
  }

  vfunc_allocate(container, box) {
    if (this.orientation !== Clutter.Orientation.HORIZONTAL) {
      super.vfunc_allocate(container, box);
      return;
    }
    this._space = { x1: box.x1, x2: box.x2, height: box.get_height() };
    const visible = container.get_children().filter((child) => child.visible);
    const shapes = visible.filter((child) => child._forgeTabShapes);
    const children = visible.filter((child) => !child._forgeTabShapes);
    const bases = new Map();
    if (children.length > 0) {
      const height = box.get_height();
      const sizes = children.map((child) => this._tabSize(child, height));
      const starts = this._tabStarts(sizes, box.x1, box.x2);
      const step = this._tabOverlap() - this.spacing;
      const actors = step > 0 ? tabActorBoxes(starts, step) : starts;
      const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
      const mirror = ([x1, x2]) => (rtl ? [box.x1 + box.x2 - x2, box.x1 + box.x2 - x1] : [x1, x2]);
      children.forEach((child, i) => {
        const [x1, x2] = mirror(actors[i]);
        const childBox = new Clutter.ActorBox();
        childBox.x1 = x1;
        childBox.x2 = x2;
        childBox.y1 = box.y1;
        childBox.y2 = box.y2;
        child.allocate(childBox);
        bases.set(child, mirror(starts[i]));
      });
    }
    // The boxes first: St redraws a drawing area as soon as it is allocated a new size or asked
    // to (st_drawing_area_allocate, st_drawing_area_queue_repaint)
    const moved = !sameBases(this.tabBases, bases);
    this.tabBases = bases;
    if (shapes.length > 0) {
      const full = container.get_allocation_box?.();
      const whole = new Clutter.ActorBox();
      whole.x1 = 0;
      whole.y1 = 0;
      whole.x2 = full ? full.get_width() : box.x2 + box.x1;
      whole.y2 = full ? full.get_height() : box.y2;
      shapes.forEach((child) => child.allocate(whole));
    }
    if (moved) shapes.forEach((child) => child.queue_repaint?.());
  }
}
