# SPDX-License-Identifier: Apache-2.0
"""Exercise West import filtering without a checkout or network."""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from projects import projects


class WestSelection(unittest.TestCase):
    def test_upstream_controls_modules(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "mambo").mkdir()
            (root / "zephyr").mkdir()
            remote = "https://github.com/zephyrproject-rtos/"
            entries = [{"name": name, "url": remote + name, "revision": "a" * 40,
                        "path": path} for name, path in [
                            ("future", "modules/vendor/future"),
                            ("boot", "bootloader/demo"),
                            ("picolibc", "modules/lib/picolibc")]]
            (root / "zephyr/west.yml").write_text(json.dumps({"manifest": {"projects": entries}}))

            def select(names):
                zephyr = {"name": "zephyr", "url": remote + "zephyr",
                          "import": {"name-allowlist": names}}
                (root / "mambo/west.yml").write_text(json.dumps({"manifest": {"projects": [zephyr]}}))
                return {p.path for p in projects(root)}

            libc = "modules/lib/picolibc"
            self.assertEqual(select(["boot"]), {"bootloader/demo", libc})
            self.assertEqual(select(["future", "picolibc"]), {"modules/vendor/future", libc})


if __name__ == "__main__":
    unittest.main()
