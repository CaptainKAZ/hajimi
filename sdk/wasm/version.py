# SPDX-License-Identifier: Apache-2.0
"""Derive the release tag from SDK inputs, independently of IDE releases."""
import hashlib
from pathlib import Path

sdk = Path(__file__).resolve().parent
repo = sdk.parents[1]
inputs = [repo / "configs/tracing.conf", repo / "upstream-pins.json", repo / "packages/core/src/wasi-llvm-app.ts",
          repo / "LICENSE", repo / "packages/core/src/types.ts"]
for folder in (sdk, sdk / "runtime", sdk / "patches"):
    inputs.extend(p for p in folder.iterdir()
                  if p.suffix in {".py", ".sh", ".js", ".json", ".cc", ".inc"} and p.is_file())
digest = hashlib.sha256()
for path in sorted(inputs):
    digest.update(path.relative_to(repo).as_posix().encode() + b"\0")
    digest.update(hashlib.sha256(path.read_bytes()).digest())
print("hajimi-wasm-sdk-" + digest.hexdigest()[:20])
