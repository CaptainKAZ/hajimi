# SPDX-License-Identifier: Apache-2.0
"""Derive the release tag from SDK inputs, independently of IDE releases."""
import hashlib
import json
from pathlib import Path

sdk = Path(__file__).resolve().parent
repo = sdk.parents[1]

def source_pin(data):
    mambo = json.loads(data)["mambo"]
    return json.dumps([mambo["repo"], mambo["commit"]], separators=(",", ":")).encode()


def version():
    inputs = [repo / "configs/tracing.conf", repo / "packages/core/src/wasi-llvm-app.ts",
              repo / "LICENSE", repo / "packages/core/src/types.ts"]
    for folder in (sdk, sdk / "runtime", sdk / "patches"):
        inputs.extend(p for p in folder.iterdir()
                      if p.suffix in {".py", ".sh", ".js", ".json", ".cc", ".inc"} and p.is_file())
    digest = hashlib.sha256()
    for path in sorted(inputs):
        digest.update(path.relative_to(repo).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    digest.update(source_pin((repo / "upstream-pins.json").read_bytes()))
    return "hajimi-wasm-sdk-" + digest.hexdigest()[:20]


if __name__ == "__main__":
    print(version())
