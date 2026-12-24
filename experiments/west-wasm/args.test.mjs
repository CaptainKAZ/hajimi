// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { splitArgs, splitCommands } from './args.js';

assert.deepEqual(splitArgs('clang -isystem "include" -I"two words" ""'), [
  'clang', '-isystem', 'include', '-Itwo words', '',
]);
assert.deepEqual(splitCommands('one "a && b" && two a\\ b && :'), [
  ['one', 'a && b'], ['two', 'a b'], [':'],
]);
for (const cmd of ['one && two', 'one; two', 'one | two', 'one >file',
  'one "$(two)"', 'one "oops', 'one &&', '&& two']) {
  assert.throws(() => splitArgs(cmd), Error, cmd);
}
