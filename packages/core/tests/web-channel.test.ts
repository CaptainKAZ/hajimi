// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { prepareChannel } from '../../../scripts/prepare_web_channel.mjs';

for (const channel of ['alpha', 'beta', 'production']) {
  test('Pages channel isolation and source pinning: ' + channel, t => {
    const root = mkdtempSync(join(tmpdir(), 'mambo-channel-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const commit = 'a'.repeat(40);
    const read = (path: string) => readFileSync(join(root, path), 'utf8');
    const write = (path: string, content: string | Buffer) => writeFileSync(join(root, path), content);
    const ext = 'extensions/hajimi-vscode/dist/web/extension.js';
    mkdirSync(join(root, 'assets'));
    mkdirSync(join(root, 'extensions/hajimi-vscode/dist/web'), { recursive: true });
    write('assets-manifest.json', JSON.stringify({ commit }));
    write('assets/workspace-seed.json.gz', gzipSync(JSON.stringify({ commit })));
    write('manifest.webmanifest', '{}');
    write('sw-offline.js', 'hajimi-ide-offline- const url = new URL(req.url);');
    write('hajimi-hw-bridge.js', 'hajimi-hw-bridge hajimi-ide-offline-');
    write('webmcp-host-shim.js', 'hajimi-mcp');
    write('index.html', "HAJIMI Web IDE</head> scheme: 'hajimi-fs', path: '/mambo'");
    write(ext, 'hajimi-fs-v4 hajimi-assets-v1 hajimi-assets-cache-v1 hajimi-zephyr-tree-v1 hajimi-ide-object-cache hajimi-hw-bridge hajimi-mcp');
    assert.throws(() => prepareChannel(root, channel, 'b'.repeat(40)));
    assert.throws(() => prepareChannel(root, 'unknown', commit));
    prepareChannel(root, channel, commit);
    assert.deepEqual(JSON.parse(read('channel.json')), { channel, commit });
    if (channel === 'production') {
      assert.match(read(ext), /hajimi-fs-v4/);
      assert.ok(read('sw-offline.js').includes('preview/'));
    } else {
      assert.ok(read('index.html').includes(channel.toUpperCase()));
      assert.match(read(ext), /hajimi-preview-fs-v4/);
      assert.match(read('hajimi-hw-bridge.js'), /hajimi-preview-hw-bridge/);
      assert.match(read('webmcp-host-shim.js'), /hajimi-preview-mcp/);
      assert.match(read('sw-offline.js'), /hajimi-preview-ide-offline-/);
    }
    mkdirSync(join(root, 'preview'));
    assert.throws(() => prepareChannel(root, channel, commit));
  });
}
