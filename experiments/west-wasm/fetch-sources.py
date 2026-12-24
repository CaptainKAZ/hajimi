# SPDX-License-Identifier: Apache-2.0
"""Populate a fresh test workspace from the pinned Mambo and Zephyr manifests."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import yaml

pins = json.loads((Path(__file__).resolve().parents[2] / 'upstream-pins.json').read_text())
def fetch(repo, revision, dest):
    assert re.fullmatch(r'[\w.-]+/[\w.-]+', repo) and re.fullmatch(r'[a-f0-9]{40}', revision)
    print('Fetching', repo, revision, flush=True)
    dest.mkdir(parents=True)
    archive = dest.parent / (dest.name + '.tar.gz')
    subprocess.run(['curl', '-fsSL', '--retry', '4',
                    f'https://codeload.github.com/{repo}/tar.gz/{revision}', '-o', archive], check=True)
    subprocess.run(['tar', 'xzf', archive, '--strip-components=1', '-C', dest], check=True)

ws = Path('workspace')
fetch(pins['mambo']['repo'], pins['mambo']['commit'], ws / 'mambo')
manifest = yaml.safe_load((ws / 'mambo/west.yml').read_text())['manifest']
zephyr = next(p for p in manifest['projects'] if p['name'] == 'zephyr')
fetch('zephyrproject-rtos/zephyr', zephyr['revision'], ws / 'zephyr')
projects = yaml.safe_load((ws / 'zephyr/west.yml').read_text())['manifest']['projects']
paths = ('hal/cmsis', 'hal/cmsis_6', 'lib/cmsis-dsp', 'hal/st',
         'hal/stm32', 'debug/segger', 'lib/picolibc')
def module(path):
    project = next(p for p in projects if p.get('path') == 'modules/' + path)
    repo = project.get('repo-path', project['name'])
    fetch('zephyrproject-rtos/' + repo, project['revision'], ws / 'modules' / path)
with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(module, paths))
