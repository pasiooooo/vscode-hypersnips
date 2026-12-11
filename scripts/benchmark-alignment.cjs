'use strict';
// Run after tsc -p tsconfig.test.json. An optional second build checks every edit, outside the timer.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const [build = 'tmp/test-out/src', label = 'all', compareBuild] = process.argv.slice(2);
function load(directory) {
  const source = name => require(path.resolve(directory, name));
  return { State: source('latexDocumentState').LatexDocumentState, format: source('latexAlignment').getAutoAlignmentEdits };
}
const current = load(build);
const reference = compareBuild && load(compareBuild);
const hash = value => createHash('sha256').update(value).digest('hex');
const options = {}, widths = new Map();
function table(rows, cols, short, gap = 0) {
  const lines = Array.from({ length: rows }, (_, r) => {
    const cells = Array.from({ length: cols - Number(short && r === rows - 1) }, (_, c) =>
      !r && c === 1 && gap ? 'x' + ' '.repeat(gap) + '+y' : `v${r}_${c}`);
    return '  ' + cells.join('&') + ' \\\\' + (r % 3 ? '' : '*[2pt]') + '  % note: a=b-c';
  });
  return `\\begin{tabular}{${'l'.repeat(cols)}}\n${lines.join('\n')}\n\\end{tabular}`;
}
const para = 'Example: $x = y+z$ before the table; ordinary text.\n';
const prefix = para.repeat(Math.ceil(1024 * 1024 / para.length));
const workloads = [
  ['short-8x3', table(8, 3, false), 64, '8e4d156455cb936b'],
  ['wide-100x128', table(100, 128, false), 24, 'c1321e1ed724b6f9'],
  ['1MiB-prefix-even-8x3', prefix + table(8, 3, false), 24, '5d1e62f08aae934c'],
  ['1MiB-prefix-fill-8x3', prefix + table(8, 3, true), 24, '8508e898bf398e2d'],
  ['long-cell-padding-4096', table(8, 3, false, 4096), 24, 'd4b2f31ec26a35eb'],
];
assert.ok(label === 'all' || workloads.some(([name]) => name === label), `Unknown workload: ${label}`);
const metrics = [];
for (const [name, text, samples, expectedHash] of workloads) {
  if (label !== 'all' && label !== name) continue;
  const offset = text.indexOf('v0_0') + 3;
  const base = new current.State(text, 1, options);
  const other = reference && new reference.State(text, 1, options);
  const formatTimes = [], totalTimes = [], hashes = [];
  for (let i = -10; i < samples; i++) {
    const delta = { rangeOffset: offset, rangeLength: 0, text: String.fromCharCode(65 + Math.abs(i) % 26) };
    const t0 = performance.now();
    const state = base.update([delta], 2);
    const t1 = performance.now();
    const edits = current.format(state.text, offset + 1, options, 4, widths, state);
    const t2 = performance.now();
    assert.ok(edits.length, `unexpected no-op: ${name}`);
    if (reference) {
      const otherState = other.update([delta], 2);
      assert.deepEqual(edits, reference.format(otherState.text, offset + 1, options, 4, widths, otherState), `${name} sample ${i}`);
    }
    if (i >= 0) {
      formatTimes.push(t2 - t1);
      totalTimes.push(t2 - t0);
      hashes.push(hash(JSON.stringify(edits)));
    }
  }
  const editsHash = hash(hashes.join('')).slice(0, 16);
  assert.equal(editsHash, expectedHash, name);
  const quantile = (values, p) => +values.sort((a, b) => a - b)[Math.ceil(samples * p) - 1].toFixed(4);
  metrics.push({ name, samples, p50: quantile(formatTimes, .5), p95: quantile(formatTimes, .95),
    updateAndFormatP95: quantile(totalTimes, .95), editsHash });
}
console.log(JSON.stringify({ node: process.version, units: 'ms', warmups: 10, comparison: Boolean(reference), metrics }, null, 2));
if (process.env.HSNIPS_FILL_P95_MS !== undefined) {
  const budget = Number(process.env.HSNIPS_FILL_P95_MS);
  const primary = metrics.find(row => row.name === '1MiB-prefix-fill-8x3');
  assert.ok(!reference && primary && Number.isFinite(budget) && budget > 0, 'budget requires an uninstrumented primary run');
  assert.ok(primary.p95 <= budget, `fill P95 ${primary.p95} ms exceeds ${budget} ms`);
}
