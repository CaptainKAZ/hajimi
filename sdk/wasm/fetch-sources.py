# SPDX-License-Identifier: Apache-2.0
"""Populate a fresh test workspace from the pinned Mambo and Zephyr manifests."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
from west.manifest import Manifest, ImportFlag
from projects import projects

pins = json.loads((Path(__file__).resolve().parents[2] / 'upstream-pins.json').read_text())
def fetch(repo, revision, dest):
    if not re.fullmatch(r'[\w.-]+/[\w.-]+', repo) or not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise ValueError(f'Expected pinned GitHub source: {repo}@{revision}')
    print('Fetching', repo, revision, flush=True)
    dest.mkdir(parents=True)
    archive = dest.parent / (dest.name + '.tar.gz')
    subprocess.run(['curl', '-fsSL', '--retry', '4',
                    f'https://codeload.github.com/{repo}/tar.gz/{revision}', '-o', archive], check=True)
    subprocess.run(['tar', 'xzf', archive, '--strip-components=1', '-C', dest], check=True)

ws = Path('workspace')
fetch(pins['mambo']['repo'], pins['mambo']['commit'], ws / 'mambo')

def module(project):
    match = re.fullmatch(r'https://(?:www\.)?github\.com/([\w.-]+/[\w.-]+)', project.url)
    dest = ws / project.path
    if not match or dest.is_absolute() or '..' in dest.parts:
        raise ValueError(f'Unsupported West project: {project.name} {project.url} {project.path}')
    fetch(match[1].removesuffix('.git'), project.revision, dest)

manifest = Manifest.from_data((ws / 'mambo/west.yml').read_text(),
                              import_flags=ImportFlag.IGNORE)
zephyr = manifest.get_projects(['zephyr'])[0]
if zephyr.path != 'zephyr':
    raise ValueError('Expected Zephyr under workspace/zephyr')
module(zephyr)
with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(module, projects(ws)))
