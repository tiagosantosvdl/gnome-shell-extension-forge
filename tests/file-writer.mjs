// Runs lib/shared/file-writer.js against real files. Started by tests/file_writer_test.py.
import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { FileWriter } from "../lib/shared/file-writer.js";
import { Logger } from "../lib/shared/logger.js";

function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: ${actual} instead of ${expected}`);
}

const root = GLib.dir_make_tmp("forge-file-writer-XXXXXX");
const read = (path) => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);
const names = (path) => {
  const found = [];
  const directory = GLib.Dir.open(path, 0);
  for (let name = directory.read_name(); name; name = directory.read_name()) found.push(name);
  directory.close();
  return found.sort().join(" ");
};
const removeDirectory = () => {
  for (const name of names(directory).split(" ").filter(Boolean))
    GLib.unlink(`${directory}/${name}`);
  GLib.rmdir(directory);
};
const context = GLib.MainContext.default();
const holds = (text) => exists(path) && read(path) === text;
/** Waits until `done()`: how long the disk takes says nothing about Forge. */
const until = (done, message) => {
  const end = GLib.get_monotonic_time() + 10e6;
  while (!done() && GLib.get_monotonic_time() < end) settle(10);
  if (!done()) throw new Error(message);
};
const settle = (milliseconds) => {
  let waiting = true;
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => (waiting = false));
  while (waiting) context.iteration(true);
};

const errors = [];
Logger.error = (text) => errors.push(text);

const directory = `${root}/state/forge`;
const path = `${directory}/layouts.json`;
const create = () =>
  new FileWriter(Gio.File.new_for_path(path), {
    name: "layouts",
    backup: true,
    flags: Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
  });

const writer = create();
writer.write("first");
equal(exists(path), false, "write() returned before the file was written");
until(() => holds("first"), "a write creates the directories the file needs");
const mode = Gio.File.new_for_path(path)
  .query_info("unix::mode", Gio.FileQueryInfoFlags.NONE, null)
  .get_attribute_uint32("unix::mode");
equal(mode & 0o777, 0o600, "only the user can read the file");

for (const text of ["second", "third", "fourth", "é ünïcode ✓"]) writer.write(text);
until(() => holds("é ünïcode ✓"), "the latest of several texts stays");
equal(names(directory), "layouts.json layouts.json~", "the previous contents are kept");
equal(read(`${path}~`), "second", "texts that were already replaced are not written");

writer.write("");
until(() => holds(""), "a file can become empty");
writer.write("é ünïcode ✓");
until(() => holds("é ünïcode ✓"), "and be filled again");
settle(50);

GLib.file_set_contents(path, "changed by hand");
writer.write("é ünïcode ✓");
settle(100);
equal(read(path), "changed by hand", "text the file held already is not written again");

for (const count of [1, 2, 5, 20]) {
  for (let i = 0; i <= count; i++) writer.write(`round ${count}, text ${i}`);
  if (count > 2) settle(1);
  writer.flush();
  equal(read(path), `round ${count}, text ${count}`, "flush() writes the text still waiting");
  settle(100);
  equal(read(path), `round ${count}, text ${count}`, "no earlier write ends after flush()");
  equal(names(directory), "layouts.json layouts.json~", "no temporary file is left");
}

removeDirectory();
writer.write("after the directory was removed");
until(() => holds("after the directory was removed"), "the directory comes back");

removeDirectory();
const removed = create();
removed.write("last");
removed.flush();
equal(read(path), "last", "flush() creates the directory too");
settle(100); // the write it replaced drops its temporary file
equal(errors.length, 0, `no errors: ${errors[0]}`);

removeDirectory();
GLib.file_set_contents(directory, "a file where the directory should be");
const blocked = create();
blocked.write("one");
until(() => errors.length > 0, "a write that fails is reported");
GLib.unlink(directory);
blocked.flush();
equal(read(path), "one", "text that could not be saved is written when Forge stops");
GLib.file_set_contents(path, "changed by hand");
equal(blocked.flush(), false, "what is saved is not written again");
equal(read(path), "changed by hand", "and what another program wrote stays");
blocked.write("two");
equal(blocked.flush(), true, "flush() tells whether it wrote");
blocked.write("one");
until(() => holds("one"), "writing goes on after it");

// file_writer_test.py limits the size of a file, as a full disk would
const long = "x".repeat(1024 * 1024);
blocked.write(long);
until(() => errors.length > 1, "a write that is cut short is reported");
equal(read(path), "one", "and leaves the file as it was");
equal(names(directory), "layouts.json layouts.json~", "and leaves no temporary file");

removeDirectory();
GLib.rmdir(`${root}/state`);
GLib.rmdir(root);
print("File writer checks passed");
