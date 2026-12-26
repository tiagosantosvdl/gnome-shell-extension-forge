"""Write real files in a temporary directory with the writer the Shell process uses."""

import os
from pathlib import Path
import resource
import shutil
import signal
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


def limit_file_size():
    """Writes past 64 KiB fail, instead of ending the process."""
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
    resource.setrlimit(resource.RLIMIT_FSIZE, (65536, 65536))


@unittest.skipUnless(shutil.which("gjs"), "gjs not installed")
class FileWriterTest(unittest.TestCase):
    def test_real_files(self):
        result = subprocess.run(
            ["gjs", "-m", str(ROOT / "tests/file-writer.mjs")],
            text=True, capture_output=True, timeout=30,
            restore_signals=False, preexec_fn=limit_file_size,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("JS ERROR", result.stderr)
        self.assertIn("File writer checks passed", result.stdout)

    def test_window_rules(self):
        with tempfile.TemporaryDirectory(prefix="forge-window-rules-") as config:
            result = subprocess.run(
                ["gjs", "-m", str(ROOT / "tests/window-rules.mjs")],
                env=dict(os.environ, XDG_CONFIG_HOME=config),
                text=True, capture_output=True, timeout=30,
                restore_signals=False, preexec_fn=limit_file_size,
            )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("JS ERROR", result.stderr)
        self.assertIn("Window rule checks passed", result.stdout)


if __name__ == "__main__":
    unittest.main()
