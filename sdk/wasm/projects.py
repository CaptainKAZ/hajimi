# SPDX-License-Identifier: Apache-2.0
"""Resolve Mambo's West imports against pinned source archives, without Git."""
from pathlib import Path
from tempfile import TemporaryDirectory
from west.manifest import Manifest, ImportFlag


def projects(workspace):
    workspace = Path(workspace).absolute()

    def read_import(project, name):
        if project.name != 'zephyr' or name != 'west.yml':
            raise ValueError(f'Unsupported nested West import: {project.name}/{name}')
        return (workspace / 'zephyr' / name).read_text()

    # West needs a workspace for self.import and group filters. Do not change
    # the developer's west config when repacking an existing checkout.
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / '.west').mkdir()
        (root / '.west/config').write_text('[manifest]\npath = mambo\n')
        for name in ('mambo', 'zephyr'):
            (root / name).symlink_to(workspace / name, target_is_directory=True)
        manifest = Manifest.from_topdir(root, importer=read_import,
                                       import_flags=ImportFlag.FORCE_PROJECTS)
        selected = {p.name: p for p in manifest.projects[1:]
                    if p.name != 'zephyr' and manifest.is_active(p)}

    # The browser Clang toolchain builds libc instead of using the SDK sysroot.
    if 'picolibc' not in selected:
        upstream = Manifest.from_data((workspace / 'zephyr/west.yml').read_text(),
                                      import_flags=ImportFlag.IGNORE)
        selected['picolibc'] = upstream.get_projects(['picolibc'])[0]
    return list(selected.values())
