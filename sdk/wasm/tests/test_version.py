# SPDX-License-Identifier: Apache-2.0
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import check_inputs
import version


class VersionTest(unittest.TestCase):
    def test_release_and_ci(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sdk = root / "sdk/wasm"
            shutil.copytree(version.sdk, sdk, ignore=shutil.ignore_patterns("node_modules", "__pycache__"))
            for name in ("configs/tracing.conf", "packages/core/src/wasi-llvm-app.ts",
                         "packages/core/src/types.ts", "LICENSE", "upstream-pins.json"):
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(version.repo / name, root / name)
            with patch.object(version, "repo", root), patch.object(version, "sdk", sdk), \
                    patch.object(check_inputs, "repo", root):
                self.exercise(root)

    def exercise(self, root):
        def git(*args):
            return subprocess.check_output(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                                            "-c", "commit.gpgsign=false", *args], cwd=root).decode().strip()

        def commit():
            git("add", ".")
            git("commit", "-qm", "fixture")
            return git("rev-parse", "HEAD")

        git("init", "-q")
        base = commit()
        initial = version.version()
        lock = root / "upstream-pins.json"
        pins = json.loads(lock.read_bytes())
        pins["plotter"]["commit"] = "other"
        lock.write_text(json.dumps(pins))
        commit()
        self.assertEqual(initial, version.version())
        for event in ("push", "pull_request"):
            self.assertFalse(check_inputs.needs_build(event, base))
        self.assertTrue(check_inputs.needs_build("schedule", base))
        self.assertTrue(check_inputs.needs_build("workflow_dispatch", base))
        pins["mambo"]["commit"] = "new"
        lock.write_text(json.dumps(pins))
        previous = commit()
        self.assertNotEqual(initial, version.version())
        self.assertTrue(check_inputs.needs_build("push", base))
        updated = version.version()
        (root / "sdk/wasm/tools.sh").write_text("# updated")
        commit()
        self.assertNotEqual(updated, version.version())
        self.assertTrue(check_inputs.needs_build("pull_request", previous))


if __name__ == "__main__":
    unittest.main()
