// Runs the window rules of lib/shared/settings.js against real files. Started by
// file_writer_test.py, with XDG_CONFIG_HOME in a temporary directory.
import GLib from "gi://GLib";

import { Logger } from "../lib/shared/logger.js";
import { ConfigManager } from "../lib/shared/settings.js";

function equal(actual, expected, message) {
  const [a, b] = [actual, expected].map((value) => JSON.stringify(value));
  if (a !== b) throw new Error(`${message}: ${a} instead of ${b}`);
}
/** Waits until `get()` gives `expected`: how long the disk takes says nothing about Forge. */
function eventually(get, expected, message) {
  const end = GLib.get_monotonic_time() + 10e6;
  while (JSON.stringify(get()) !== JSON.stringify(expected) && GLib.get_monotonic_time() < end)
    settle(10);
  equal(get(), expected, message);
}
function settle(milliseconds = 150) {
  let waiting = true;
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => (waiting = false));
  while (waiting) GLib.MainContext.default().iteration(true);
}

const messages = [];
Logger.warn = Logger.error = (text) => messages.push(text);

const root = GLib.get_user_config_dir();
const extension = `${root}/extension`;
const path = `${root}/forge/config/windows.json`;
const read = (from = path) => new TextDecoder().decode(GLib.file_get_contents(from)[1]);
const rules = () => JSON.parse(read()).overrides;
/** Saves rules as another program would. */
const write = (overrides) => {
  GLib.usleep(20000); // files saved within one tick of the system's clock have the same etag
  GLib.file_set_contents(path, JSON.stringify({ overrides }));
};
const float = (wmClass, rest = {}) => ({ wmClass, ...rest, mode: "float" });
GLib.mkdir_with_parents(`${extension}/config`, 0o700);
GLib.file_set_contents(
  `${extension}/config/windows.json`,
  JSON.stringify({ overrides: [float("default")] })
);

const create = () => new ConfigManager({ dir: { get_path: () => extension } });
const config = create();
const received = [];
config.onWindowProps = ({ overrides }) => received.push(overrides);

equal(config.windowProps.overrides, [float("default")], "the first start uses the default rules");
equal(rules(), [float("default")], "and saves them for the user to edit");

// Rules of windows that closed long ago, and ones Forge cannot use
const slips = [null, 5, { wmClass: "no-mode" }, { wmClass: 7, mode: "float" }];
write([float("old", { wmId: 12 }), ...slips, float("mail", { wmTitle: null }), float("chat")]);
equal(
  create().windowProps.overrides,
  [float("mail", { wmTitle: null }), float("chat")],
  "only rules that can be used are"
);

config.changeWindowProps((list) => [...list, float("one")]);
config.changeWindowProps((list) => [...list, float("two")]);
equal(rules().length, 7, "the desktop does not wait for the file");
const both = [float("mail", { wmTitle: null }), float("chat"), float("one"), float("two")];
eventually(rules, [...both, ...slips], "changes made right after each other are both saved");
eventually(() => received.at(-1), both, "and reported");

// Another program (an editor, the preferences) changes the file after Forge has read it, and before
// it writes: in the background, and when Forge stops
for (const flush of [false, true]) {
  write([float("chat")]);
  let turn = 0;
  config.changeWindowProps((list) => {
    if (turn < 3) write([float("chat"), float(`hand-${++turn}`)]);
    return [...list, float("forge")];
  });
  if (flush) config.flushWindowProps();
  const expected = [float("chat"), float("hand-3"), float("forge")];
  eventually(rules, expected, `both changes are saved (${flush ? "at once" : "later"})`);
  eventually(() => received.at(-1), expected, "and reported");
}

// The preferences close, or Forge stops, while a change waits or is being written
for (let i = 0; i < 12; i++) {
  write([float("chat"), ...slips]);
  config.changeWindowProps((list) =>
    list.some((rule) => rule.wmClass === "closing") ? list : [...list, float("closing")]
  );
  for (let turn = 0; turn < i; turn++) GLib.MainContext.default().iteration(false);
  config.flushWindowProps();
  const expected = [float("chat"), float("closing"), ...slips];
  equal(rules(), expected, `the change is saved at once (${i})`);
  settle(60);
  equal(rules(), expected, `no earlier write ends after that (${i})`);
  equal(received.at(-1), expected.slice(0, 2), `nor are older rules reported (${i})`);
}
// (as when Forge is disabled: nothing is told of the new rules)
const { onWindowProps } = config;
config.onWindowProps = null;
write([float("chat")]);
config.changeWindowProps((list) => [...list, float("last")]);
config.flushWindowProps();
equal(rules(), [float("chat"), float("last")], "the change is saved also when nobody listens");
settle();
config.onWindowProps = onWindowProps;
const saved = GLib.file_get_contents(path)[1];
config.flushWindowProps();
equal(GLib.file_get_contents(path)[1], saved, "with nothing waiting the file stays as it is");
GLib.unlink(path);
config.changeWindowProps((list) => [...list, float("closing")]);
config.flushWindowProps();
equal(rules(), [float("default"), float("closing")], "a file that was deleted is made again");
settle();

write([float("chat")]);
const before = GLib.file_get_contents(path)[1];
config.changeWindowProps((list) => list);
settle();
equal(GLib.file_get_contents(path)[1], before, "without a change the file stays as it is");

received.length = 0;
write([float("edited")]);
config.loadWindowProps();
eventually(() => received, [[float("edited")]], "the rules are read again");

const text = '{ "overrides": [ { "wmClass": "chat", } ] }';
GLib.file_set_contents(path, text);
config.changeWindowProps((list) => [...list, float("three")]);
eventually(
  () => (read() === text ? [] : rules()),
  [float("default"), float("three")],
  "a file that is not valid is started again"
);
equal(read(`${path}.bak`), text, "and kept beside it");

GLib.unlink(path);
config.changeWindowProps((list) => [...list, float("four")]);
const exists = () => GLib.file_test(path, GLib.FileTest.EXISTS);
eventually(
  () => (exists() ? rules() : []),
  [float("default"), float("four")],
  "a file that was deleted is made again"
);
settle();
equal(messages.length, 1, `one message, about the file that was not valid: ${messages}`);

// file_writer_test.py limits the size of a file, as a full disk would. The change that does not fit
// is asked for together with another one, and fits the second time.
write([float("chat")]);
let long = "x".repeat(1024 * 1024);
config.changeWindowProps((list) => {
  const change = [...list, float(`five${long}`)];
  long = "";
  return change;
});
config.changeWindowProps((list) => [...list, float("six")]);
eventually(() => messages.length, 2, "rules that could not be saved are reported");
const all = [float("chat"), float("five"), float("six")];
eventually(rules, all, "and saved at the next request");

print("Window rule checks passed");
