const assert = require('assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const { getReleaseNotes } = require('../scripts/release-notes.cjs');

const expected = [
  '## [1.2.3] - 2026-10-25', '', '### Changed', '',
  '- Preserve **Markdown** and `code`.', '  - Preserve nested details.', '',
  '### Fixed', '', '- Keep the selected version only.',
].join('\n') + '\n';
const changelog = [
  '# Changelog', '', '## [Unreleased]', '', '- Future changes.', '',
  '## [1.2.30] - 2026-10-25', '', '- A different version.', '',
  expected, '## [1.2.2] - 2026-10-20', '', '- Older changes.',
].join('\n');

for (const input of [changelog, changelog.replace(/\n/g, '\r\n')]) {
  assert.equal(getReleaseNotes(input, '1.2.3', 'v1.2.3'), expected);
}
assert.equal(getReleaseNotes(expected, '1.2.3', 'v1.2.3'), expected);
assert.equal(getReleaseNotes(expected + '\n## Maintenance\n\n- Other information.', '1.2.3', 'v1.2.3'), expected);
assert.throws(() => getReleaseNotes(changelog, '1.2.3', 'v1.2.4'), /tag.*package/i);
assert.throws(() => getReleaseNotes(changelog, '1.2.4', 'v1.2.4'), /exactly one/i);
assert.throws(() => getReleaseNotes(changelog + '\n' + expected, '1.2.3', 'v1.2.3'), /exactly one/i);
assert.throws(() => getReleaseNotes('## [1.2.3]\n\n- Undated.', '1.2.3', 'v1.2.3'), /date/i);
assert.throws(() => getReleaseNotes('## [1.2.3] - 2026-10-25\n\n### Changed\n', '1.2.3', 'v1.2.3'), /entry/i);
assert.throws(() => getReleaseNotes('## [1.2.3] - 2026-10-25\n\n## [Unreleased]\n\n- Future.', '1.2.3', 'v1.2.3'), /entry/i);

// Build the expected section before placing it in a changelog; no heading search in the oracle.
for (const patch of [1, 3, 12]) {
  const v = `2.1.${patch}`;
  const heading = `## [${v}] - 2026-10-25`;
  const body = ['### Changed', '', `* Ship **${v}**.  `, '  - Nested `detail`.', '', '### Fixed', '', '- Done.'];
  const chosen = [heading, '', ...body];
  const siblings = [`## [${v}0] - 2026-10-20`, `## [${v}-rc.1] - 2026-10-18`, '## Maintenance'];
  for (let at = 0; at <= siblings.length; at++) {
    for (const eol of ['LF', 'CRLF', 'alternating']) {
      const make = (...targets) => {
        const sections = siblings.map(h => [h, '', '- Other section.']);
        sections.splice(at, 0, ...targets);
        const lines = sections.flatMap(s => [...s, '']);
        return lines.map((s, i) => s + (eol === 'CRLF' || (eol === 'alternating' && i % 2) ? '\r\n' : '\n')).join('');
      };
      const id = `version=${v} position=${at} EOL=${eol}`;
      assert.equal(getReleaseNotes(make(chosen), v, 'v' + v), chosen.join('\n') + '\n', id);
      assert.throws(() => getReleaseNotes(make(), v, 'v' + v), /exactly one/i, id);
      assert.throws(() => getReleaseNotes(make(chosen, chosen), v, 'v' + v), /exactly one/i, id);
      assert.throws(() => getReleaseNotes(make([`## [${v}]`, ...body]), v, 'v' + v), /date/i, id);
      assert.throws(() => getReleaseNotes(make([`## [${v}] - 2026/10/25`, ...body]), v, 'v' + v), /date/i, id);
      assert.throws(() => getReleaseNotes(make([heading, '', '### Changed']), v, 'v' + v), /entry/i, id);
      assert.throws(() => getReleaseNotes(make(chosen), v, 'v' + v + '0'), /tag.*package/i, id);
    }
  }
}

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const repositoryNotes = getReleaseNotes(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version, 'v' + version);
assert.ok(repositoryNotes.startsWith('## [' + version + '] - '));
assert.ok(!repositoryNotes.includes('## [Unreleased]'));
console.log('Release notes: exact version, Markdown, CRLF, invalid sections and repository changelog passed.');
