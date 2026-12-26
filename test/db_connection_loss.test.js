import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { pool } from '../src/db.js';

test('a perda de conexão com o banco não derruba o processo', (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const error = Object.assign(new Error('terminating connection'), { code: '57P01' });
  const client = new EventEmitter();
  pool.emit('connect', client);
  assert.doesNotThrow(() => client.emit('error', error));
  assert.doesNotThrow(() => pool.emit('error', error, client));
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /57P01/);
});
