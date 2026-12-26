"""Exercise actual GTK preferences with a private display and in-memory settings."""

import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(shutil.which("gjs") and shutil.which("gtk4-broadwayd"), "Native GTK test tools not installed")
class PreferencesTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="forge-preferences-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ("lib", "schemas", "config", "tests"):
            shutil.copytree(ROOT / name, self.root / name, ignore=shutil.ignore_patterns("*.py*", "*.compiled"))
        shutil.copy(ROOT / "stylesheet.css", self.root)
        # GNOME's gettext wrapper requires a registered extension. Replace
        # only translation lookup; the preferences and GTK code are unchanged.
        for source in (self.root / "lib/prefs").glob("*.js"):
            source.write_text(source.read_text().replace(
                'import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";',
                'const _ = (text) => text;',
            ))
        subprocess.run(["glib-compile-schemas", "--strict", str(self.root / "schemas")], check=True, timeout=30)
        runtime = self.root / "runtime"
        runtime.mkdir(mode=0o700)
        self.env = dict(os.environ, GSETTINGS_BACKEND="memory", GDK_BACKEND="broadway",
                        BROADWAY_DISPLAY=":0", XDG_RUNTIME_DIR=str(runtime),
                        XDG_CONFIG_HOME=str(self.root / "config-home"))
        server = subprocess.Popen(
            ["gtk4-broadwayd", f"--unixsocket={self.root / 'http.socket'}", ":0"],
            env=self.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        self.addCleanup(server.communicate, timeout=5)
        self.addCleanup(server.terminate)
        deadline = time.monotonic() + 5
        while not (runtime / "broadway1.socket").exists():
            if server.poll() is not None:
                self.fail(f"GTK display failed: {server.stdout.read()}")
            if time.monotonic() > deadline:
                self.fail("GTK display did not start")
            time.sleep(0.05)

    def run_script(self, name):
        result = subprocess.run(
            ["gjs", "-m", str(self.root / "tests" / name)],
            env=self.env, text=True, capture_output=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("JS ERROR", result.stderr)
        self.assertNotIn("markup", result.stderr)
        return result.stdout

    def test_shortcuts(self):
        self.assertIn("Native GTK/GSettings checks passed", self.run_script("shortcut-preferences.mjs"))

    def test_appearance_and_floating_windows(self):
        self.assertIn("Appearance and floating window checks passed", self.run_script("preferences.mjs"))


if __name__ == "__main__":
    unittest.main()
