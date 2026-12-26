"""Runs the Node tests (tests/*.test.js), each suite in one process with limits.

They load the extension's sources with GNOME Shell faked. One suite:
python3 -m unittest discover -s tests -p js_test.py -k layouts
"""
from pathlib import Path
import os
import resource
import signal
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
TIMEOUT_SECONDS = 120
# Node's own heap limit does not cover all of its memory.
MEMORY_BYTES = 1024 ** 3
# What a failure shows of the suite's output, its end
OUTPUT_LINES = 200


def limit_memory():
    resource.setrlimit(resource.RLIMIT_DATA, (MEMORY_BYTES, MEMORY_BYTES))


def run_suite(path):
    """(whether it passed, its output)"""
    # (run directly: node --test leaves out what a failed assertion says)
    process = subprocess.Popen(
        ["node", "--test-reporter=spec", str(path)],
        cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace", start_new_session=True, preexec_fn=limit_memory,
    )
    try:
        output, _ = process.communicate(timeout=TIMEOUT_SECONDS)
    finally:
        # its own process group, so that nothing it started goes on after a timeout
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
    return process.returncode == 0, output


class NodeTests(unittest.TestCase):
    pass


def suite_test(path):
    def test(self):
        passed, output = run_suite(path)
        self.assertTrue(passed, "\n" + "\n".join(output.splitlines()[-OUTPUT_LINES:]))
    return test


SUITES = sorted(ROOT.glob("tests/*.test.js"))
assert SUITES, "no Node test suites found"
for suite in SUITES:
    name = suite.name.removesuffix(".test.js").replace("-", "_")
    setattr(NodeTests, f"test_{name}", suite_test(suite))


if __name__ == "__main__":
    unittest.main()
