import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newer } from '../src/main/updates.ts';

test('release versions compare numerically', () => {
  assert.equal(newer('v0.2.0', '0.1.0'), true);
  assert.equal(newer('v0.10.0', '0.9.3'), true);
  assert.equal(newer('v1.0.0', '0.99.99'), true);
  assert.equal(newer('v0.1.0', '0.1.0'), false);
  assert.equal(newer('v0.1.0', '0.2.0'), false);
  assert.equal(newer('0.1.1', 'v0.1.0'), true);
});
