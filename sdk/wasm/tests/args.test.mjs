// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { splitArgs, splitCommands } from '../runtime/args.js';

const [report, next] = splitCommands(
  '/usr/bin/llvm-readelf -e a.elf > a.stat && next',
);
assert.equal(report.report, 'a.stat');
assert.equal(report.length, 3);
assert.deepEqual(next, ['next']);
assert.throws(() => splitCommands('llvm-readelf -e a.elf > ../out'));
assert.throws(() => splitCommands('llvm-readelf -e a.elf >> a.stat'));

assert.deepEqual(splitArgs('clang -isystem "include" -I"two words" ""'), [
  'clang',
  '-isystem',
  'include',
  '-Itwo words',
  '',
]);
assert.deepEqual(splitCommands('one "a && b" && two a\\ b && :'), [
  ['one', 'a && b'],
  ['two', 'a b'],
  [':'],
]);
for (const cmd of [
  'one && two',
  'one; two',
  'one | two',
  'one >file',
  'one "$(two)"',
  'one "oops',
  'one &&',
  '&& two',
]) {
  assert.throws(() => splitArgs(cmd), Error, cmd);
}
