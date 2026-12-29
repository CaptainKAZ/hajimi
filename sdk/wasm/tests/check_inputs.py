# SPDX-License-Identifier: Apache-2.0
"""Skip SDK jobs when only unrelated fields of the shared lock changed."""
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from version import repo, source_pin


def needs_build(event, base):
    if event not in ("pull_request", "push") or not base or not base.strip("0"):
        return True
    paths = ["sdk/wasm", "configs/tracing.conf", ".github/workflows/hajimi-wasm-sdk.yml",
             "packages/core/src/wasi-llvm-app.ts", "packages/core/src/types.ts", "LICENSE"]
    if event == "pull_request":
        paths.extend(["packages/vscode-ext/src/board-sdk-worker.ts",
                      "packages/vscode-ext/src/default-core-adapter.ts",
                      "packages/vscode-ext/src/west-terminal.ts", "scripts/build_gh_pages.mjs"])
    try:
        # HEAD is the synthetic merge commit on pull requests.
        if subprocess.check_output(["git", "diff", "--name-only", base, "HEAD", "--", *paths], cwd=repo):
            return True
        previous = subprocess.check_output(["git", "show", base + ":upstream-pins.json"], cwd=repo)
        return source_pin(previous) != source_pin((repo / "upstream-pins.json").read_bytes())
    except (subprocess.CalledProcessError, ValueError, KeyError):
        return True


if __name__ == "__main__":
    build = needs_build(os.environ["GITHUB_EVENT_NAME"], os.environ.get("BASE"))
    print("build=" + str(build).lower())
