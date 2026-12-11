'use strict';
// Deliberately break isolated copies of compiled modules. Never patch a working tree or a reference implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'hsnips-controls-'));
const layout = 'alignmentProperties';
const cases = [
  ['skip trailing comments', 'latexAlignment', 'commentStart >= 0 && !mathEnd && line.trim()', 'false', layout, /seed=0x3915cf/],
  ['do not map carets', 'latexAlignment', 'result += edit.text.length - (edit.end - edit.start)', 'result += 0', layout, /seed=0x3915cf/],
  ['use empty rows as indentation', 'latexAlignment', 'contentRows.length ? contentRows : dataRows', 'dataRows', layout, /empty first cell/],
  ['rescan unrelated prefix', 'latexAlignment', 'const local = offset >', 'const local = false && offset >', 'liveColumns', /reparsed \d+ code units/],
  ['ignore slash parity', 'latexContext', 'return slashCount % 2 == 1', 'return false', layout, /seed=0x3915cf|findLatexCommentStart/],
  ['ignore separator deletion', 'latexColumns', 'removalRow?.columns ??', 'undefined ??', 'columnRemovalScheduling.cjs', /deletion intent|remove|column/i],
  ['pair with oldest equal name', 'environmentConvert', 'stack.map((token) => token.name).lastIndexOf(name)', 'stack.map((token) => token.name).indexOf(name)', 'environmentNameSync', /environmentNameSync/],
  ['reverse snippet priority', 'completion', 'for (const snippet of snippets)', 'for (const snippet of snippets.slice().reverse())', 'completionPerformance', /completionPerformance/],
  ['lose non-Error reason', 'hsnippetInstance', 'e.message : String(e)', 'e.message : "unknown"', 'snippetPerformance', /null|interpolationChecks/],
  ['ignore save acknowledgement ID', 'snippetManager', 'if (message.requestId !== pendingState?.requestId) return;', 'if (false) return;', 'snippetManager', /snippetManager/],
  ['do not time out at 15 seconds', 'fontMetrics', 'timeout: 15000', 'timeout: 30000', 'fontScheduling', /timeout|waiter|15000/i],
  ['accept duplicate release headings', 'release-notes.cjs', 'matches.length !== 1', 'matches.length === 0', 'releaseNotes.cjs', /Missing expected exception/],
];
function run(suite) {
  const args = suite === layout ? ['-e', `require('./tmp/test-out/test/${layout}').testAlignmentProperties(); console.log('passed')`] :
    [suite.endsWith('.cjs') ? `test/${suite}` : `tmp/test-out/test/${suite}.js`];
  const proc = spawnSync(process.execPath, args, { cwd: temp, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, HSNIPS_TEST_MANAGER_JS: '', NODE_PATH: path.join(root, 'node_modules') } });
  if (proc.error) throw proc.error;
  return { status: proc.status, log: proc.stdout + proc.stderr };
}
try {
  for (const name of ['tmp/test-out', 'package.json', 'CHANGELOG.md', 'test/columnRemovalScheduling.cjs', 'test/releaseNotes.cjs', 'scripts/release-notes.cjs']) {
    const destination = path.join(temp, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(path.join(root, name), destination, { recursive: true });
  }
  for (const suite of new Set(cases.map(c => c[4]))) {
    const clean = run(suite);
    assert.ok(clean.status === 0 && /passed/i.test(clean.log), `unmodified ${suite} did not finish: ${clean.log}`);
  }
  for (const [name, file, before, after, suite, diagnostic] of cases) {
    const target = path.join(temp, file.endsWith('.cjs') ? `scripts/${file}` : `tmp/test-out/src/${file}.js`);
    const original = fs.readFileSync(target, 'utf8');
    assert.equal(original.split(before).length, 2, `rebuild or update the mutation anchor: ${name}`);
    try {
      fs.writeFileSync(target, original.replace(before, () => after));
      const changed = run(suite);
      assert.ok(changed.status === 1 && /AssertionError/.test(changed.log) && diagnostic.test(changed.log),
        `control not rejected by the intended suite: ${name} (exit ${changed.status})\n${changed.log}`);
      console.log(`REJECTED: ${name} (${suite})`);
    } finally { fs.writeFileSync(target, original); }
  }
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
