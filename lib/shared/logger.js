/*
 * This file is part of the Forge extension for GNOME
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

import { production } from "./settings.js";

/** How long an error or warning that repeats with the same text stays silent, in milliseconds. */
const REPEAT_INTERVAL = 60000;

/** How many different errors and warnings are remembered for that. */
const REPEAT_ENTRIES = 100;

/**
 * Errors and warnings always reach the journal. The other levels are for debug builds only
 * (`production` in settings.js) and follow the logging settings there.
 */
export class Logger {
  static #settings;
  static #reported = new Map();

  static LOG_LEVELS = {
    OFF: 0,
    FATAL: 1,
    ERROR: 2,
    WARN: 3,
    INFO: 4,
    DEBUG: 5,
    TRACE: 6,
    ALL: 7,
  };

  static init(settings) {
    this.#settings = settings;
  }

  static get #level() {
    if (production || !this.#settings?.get_boolean?.("logging-enabled"))
      return Logger.LOG_LEVELS.OFF;
    return this.#settings.get_uint?.("log-level") ?? Logger.LOG_LEVELS.OFF;
  }

  /**
   * Whether to write `text` now: the same text at most once per REPEAT_INTERVAL, so an error that
   * comes back with every render cannot fill the journal.
   */
  static #isDue(text) {
    const now = Date.now();
    const last = this.#reported.get(text);
    // (a clock that was set back must not keep a message silent)
    if (last !== undefined && now >= last && now - last < REPEAT_INTERVAL) return false;
    this.#reported.delete(text); // the Map keeps the order of insertion: the oldest goes first
    this.#reported.set(text, now);
    if (this.#reported.size > REPEAT_ENTRIES)
      this.#reported.delete(this.#reported.keys().next().value);
    return true;
  }

  static fatal(...args) {
    const text = args.join(" ");
    if (this.#isDue(text)) console.error(`[Forge] [FATAL] ${text}`);
  }

  static error(...args) {
    const text = args.join(" ");
    if (this.#isDue(text)) console.error(`[Forge] [ERROR] ${text}`);
  }

  static warn(...args) {
    const text = args.join(" ");
    if (this.#isDue(text)) console.warn(`[Forge] [WARN] ${text}`);
  }

  static info(...args) {
    if (this.#level > Logger.LOG_LEVELS.WARN) console.log(`[Forge] [INFO]`, ...args);
  }

  static debug(...args) {
    if (this.#level > Logger.LOG_LEVELS.INFO) console.log(`[Forge] [DEBUG]`, ...args);
  }

  static trace(...args) {
    if (this.#level > Logger.LOG_LEVELS.DEBUG) console.log(`[Forge] [TRACE]`, ...args);
  }

  static log(...args) {
    if (this.#level > Logger.LOG_LEVELS.OFF) console.log(`[Forge] [LOG]`, ...args);
  }
}
