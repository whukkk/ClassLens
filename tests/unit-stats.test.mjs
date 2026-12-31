import assert from 'node:assert/strict';
import { calcQuartiles, calcStats, calcZScore, round1, toGradeLevel } from '../server/services/analyticsEngine.js';

// 1. Deterministic statistics
const stats = calcStats([60, 70, 80, 90, 100]);
assert.equal(stats.count, 5);
assert.equal(stats.avg, 80);
assert.equal(stats.median, 80);
assert.equal(stats.min, 60);
assert.equal(stats.max, 100);
assert.equal(stats.q1, 70);
assert.equal(stats.q3, 90);
assert.equal(stats.iqr, 20);

// 2. Empty array safety (must not return NaN)
const empty = calcStats([]);
assert.equal(empty.count, 0);
assert.equal(empty.avg, 0);

// 3. Quartiles & Z-score & Grade Level
const q = calcQuartiles([50, 60, 75, 88, 96]);
assert.equal(q.median, 75);
assert.equal(calcZScore(90, 80, 10), 1);
assert.equal(calcZScore(80, 80, 0), 0);
assert.equal(round1(82.46), 82.5);
assert.ok(toGradeLevel(90).startsWith('A'));
assert.ok(toGradeLevel(78).startsWith('B'));
assert.ok(toGradeLevel(62).startsWith('C'));
assert.ok(toGradeLevel(50).startsWith('D'));
assert.equal(toGradeLevel(null), '未参考');

console.log('[PASS] unit-stats.test.mjs: all deterministic statistics assertions passed.');
