import test from 'node:test';
import assert from 'node:assert/strict';
import { liveShift } from './schedule';

// Khujand is UTC+5: 16:30 local = 11:30 UTC
const utc = (iso: string) => new Date(iso);

test('liveShift: running and next shifts in Khujand time, regardless of the visitor time zone', () => {
  // Monday 2026-12-14
  assert.deepEqual(liveShift(utc('2026-12-14T11:30:00Z')), { index: 0, state: 'now' }); // 16:30
  assert.deepEqual(liveShift(utc('2026-12-14T12:30:00Z')), { index: 1, state: 'now' }); // 17:30 boundary
  assert.deepEqual(liveShift(utc('2026-12-14T15:59:00Z')), { index: 2, state: 'now' }); // 20:59
  assert.deepEqual(liveShift(utc('2026-12-14T05:00:00Z')), { index: 0, state: 'next' }); // 10:00
  assert.equal(liveShift(utc('2026-12-14T16:00:00Z')), null); // 21:00, done for today
  assert.equal(liveShift(utc('2026-12-15T11:30:00Z')), null); // Tuesday
  // Friday 21:30 UTC = Saturday 02:30 in Khujand -> no shift
  assert.equal(liveShift(utc('2026-12-18T21:30:00Z')), null);
});
