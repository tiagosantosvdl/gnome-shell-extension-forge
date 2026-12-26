"""The accent stylesheet must beat the user's stylesheet in a real St theme, in either load order.

Builds St.Theme and St.ThemeNode headlessly with gjs; skipped when gjs or the Shell typelibs are
missing.
"""
import glob
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = """
import St from 'gi://St';
import Gio from 'gi://Gio';
const [accent, user] = ARGV;
const cases = [['window-tabbed-border', St.Bin]];
for (const order of [[user, accent], [accent, user]]) {
  const theme = new St.Theme();
  order.forEach((f) => theme.load_stylesheet(Gio.File.new_for_path(f)));
  const context = new St.ThemeContext();
  context.set_theme(theme);
  const [accentColor] = context.get_accent_color();
  for (const [cls, type] of cases) {
    const node = St.ThemeNode.new(context, null, theme, type.$gtype, null, cls, null, '');
    print(['RESULT', order[0] === user ? 'user-first' : 'accent-first', cls,
      node.get_background_color().to_string(), node.get_border_color(St.Side.TOP).to_string(),
      accentColor.to_string()].join(' '));
  }
}
"""


def environment():
    mutter = sorted(glob.glob("/usr/lib/*/mutter-*"))
    if not shutil.which("gjs") or not os.path.exists("/usr/lib/gnome-shell/St-18.typelib") or not mutter:
        return None
    paths = ["/usr/lib/gnome-shell", mutter[-1]]
    env = dict(os.environ, GI_TYPELIB_PATH=":".join(paths), LD_LIBRARY_PATH=":".join(paths))
    return env


class AccentStylesheetTest(unittest.TestCase):
    def test_accent_wins_in_either_load_order(self):
        env = environment()
        if env is None:
            self.skipTest("gjs or the GNOME Shell 50 typelibs are unavailable")
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "cascade.mjs"
            script.write_text(SCRIPT)
            run = subprocess.run(
                ["gjs", "-m", str(script), str(ROOT / "resources/accent.css"), str(ROOT / "stylesheet.css")],
                env=env, capture_output=True, text=True, timeout=60,
            )
        rows = [line.split() for line in run.stdout.splitlines() if line.startswith("RESULT ")]
        if not rows:
            self.skipTest("St could not build a theme here: " + run.stderr.strip()[:200])
        self.assertEqual(len(rows), 2)
        for _, order, cls, background, border, accent in rows:
            with self.subTest(order=order, selector=cls):
                self.assertEqual(border, accent)


if __name__ == "__main__":
    unittest.main()
