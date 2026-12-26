// Gnome imports
import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { Logger } from "./logger.js";

/**
 * GNOME Shell draws the desktop on the thread that runs Forge, so nothing here waits for the disk,
 * which can be slow, busy or on the network (only FileWriter.flush() does, when Forge or its
 * preferences stop).
 */

/**
 * Creates `directory` and the parents it lacks, then calls `done` with the error, or null.
 *
 * @param {Gio.File} directory
 * @param {function(Error|null): void} done
 */
function makeDirectory(directory, done) {
  const create = (retry) =>
    directory.make_directory_async(GLib.PRIORITY_DEFAULT, null, (_, result) => {
      try {
        directory.make_directory_finish(result);
      } catch (error) {
        const parent = directory.get_parent();
        if (retry && parent && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
          makeDirectory(parent, (parentError) => (parentError ? done(parentError) : create(false)));
          return;
        }
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
          done(error);
          return;
        }
      }
      done(null);
    });
  create(true);
}

/**
 * Reads `file` and calls `done` with { text, etag, error }.
 *
 * @param {Gio.File} file
 * @param {function({text?: string, etag?: string, error: Error|null}): void} done
 */
export function readText(file, done) {
  file.load_contents_async(null, (_, result) => {
    let contents;
    try {
      const [, bytes, etag] = file.load_contents_finish(result);
      contents = { text: new TextDecoder().decode(bytes), etag, error: null };
    } catch (error) {
      contents = { error };
    }
    done(contents);
  });
}

/**
 * Replaces the contents of `file` with `text`, creating its directory if needed, then calls `done`
 * with the error, or null.
 *
 * GIO writes to a temporary file, which closing the stream puts in the file's place. A write that
 * failed or was cancelled is closed with a cancelled `cancellable`: that drops the temporary file.
 * (Gio.File.replace_contents_async() puts it in place even then, cut short or empty, and so does a
 * stream that is never closed, as after a cancelled replace_async(): so that one is not cancelled.)
 *
 * @param {Gio.File} file
 * @param {string} text
 * @param {object} options
 * @param {string|null} options.etag write only if the file still has this one (WRONG_ETAG if not)
 * @param {boolean} options.backup keep the previous contents in a file ending in "~"
 * @param {number} options.flags Gio.FileCreateFlags
 * @param {Gio.Cancellable} options.cancellable
 * @param {function(Error|null): void} done
 */
export function replaceText(
  file,
  text,
  {
    etag = null,
    backup = false,
    flags = Gio.FileCreateFlags.NONE,
    cancellable = new Gio.Cancellable(),
  },
  done
) {
  const priority = GLib.PRIORITY_DEFAULT;

  const close = (stream, failure) => {
    if (failure) cancellable.cancel();
    stream.close_async(priority, cancellable, (_, result) => {
      try {
        stream.close_finish(result);
      } catch (error) {
        failure ??= error;
      }
      done(failure);
    });
  };

  const send = (stream, bytes) =>
    stream.write_bytes_async(bytes, priority, cancellable, (_, result) => {
      let written;
      try {
        written = stream.write_bytes_finish(result);
      } catch (error) {
        close(stream, error);
        return;
      }
      const left = bytes.get_size() - written;
      if (left > 0) send(stream, GLib.Bytes.new_from_bytes(bytes, written, left));
      else close(stream, null);
    });

  const open = (createDirectory) =>
    file.replace_async(etag, backup, flags, priority, null, (_, result) => {
      let stream;
      try {
        stream = file.replace_finish(result);
      } catch (error) {
        if (
          createDirectory &&
          !cancellable.is_cancelled() &&
          error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)
        )
          makeDirectory(file.get_parent(), (failure) => (failure ? done(failure) : open(false)));
        else done(error);
        return;
      }
      // (once cancelled this fails at once, and the temporary file is dropped)
      const bytes = new GLib.Bytes(new TextEncoder().encode(text));
      if (bytes.get_size() > 0) send(stream, bytes);
      else close(stream, null); // GIO never answers a write of nothing
    });

  open(true);
}

/**
 * Keeps one file up to date. One write runs at a time and only the latest text waits behind it;
 * text the file already holds is not written again.
 */
export class FileWriter {
  #file;
  #name;
  #backup;
  #flags;
  #onSaved;
  /** What the file holds as far as is known, or null. */
  #saved = null;
  /** The write under way: { text, cancellable }. */
  #writing = null;
  /** The text to write after that, or null. */
  #next = null;
  /** The latest text asked for, or null. */
  #wanted = null;

  /**
   * @param {Gio.File} file
   * @param {object} options as for replaceText(), and:
   * @param {string} options.name what the file holds, for the journal
   * @param {function(): void} options.onSaved called each time the file holds the latest text
   */
  constructor(
    file,
    { name, backup = false, flags = Gio.FileCreateFlags.NONE, onSaved = undefined }
  ) {
    this.#file = file;
    this.#name = name;
    this.#backup = backup;
    this.#flags = flags;
    this.#onSaved = onSaved;
  }

  /** Tells the writer what the file holds, when the caller has read it. */
  loaded(text) {
    this.#saved = text;
  }

  /** Brings the file to `text`. */
  write(text) {
    this.#wanted = text;
    if (this.#writing) this.#next = text === this.#writing.text ? null : text;
    else if (text !== this.#saved) this.#start(text);
  }

  /**
   * Writes what has not reached the disk yet, also after a write that failed, before this returns.
   * It waits for the disk: only for when nothing is left to finish a write in the background, as
   * after Forge is disabled, the session ends or the preferences close.
   *
   * @returns {boolean} whether it wrote the file; onSaved is not called
   */
  flush() {
    const text = this.#wanted;
    const saved = !this.#writing && text === this.#saved;
    this.#next = null;
    this.#writing?.cancellable.cancel();
    this.#writing = null;
    if (text === null || saved) return false;
    try {
      GLib.mkdir_with_parents(this.#file.get_parent().get_path(), 0o755);
      this.#file.replace_contents(text, null, this.#backup, this.#flags, null);
      this.#saved = text;
      return true;
    } catch (error) {
      this.#failed(error);
      return false;
    }
  }

  #start(text) {
    const write = { text, cancellable: new Gio.Cancellable() };
    this.#writing = write;
    const options = {
      backup: this.#backup,
      flags: this.#flags,
      cancellable: write.cancellable,
    };
    replaceText(this.#file, text, options, (error) => {
      if (this.#writing !== write) return; // flush() took over
      this.#writing = null;
      if (error) this.#failed(error);
      else this.#saved = text;
      const next = this.#next;
      this.#next = null;
      if (next !== null) this.write(next);
      if (!error && !this.#writing) this.#onSaved?.();
    });
  }

  /** The next write must not be skipped: what the file holds now is unknown. */
  #failed(error) {
    this.#saved = null;
    Logger.error(`Unable to save ${this.#name}: ${error.message}`);
  }
}
