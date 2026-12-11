const assert = require('assert');
const { createSession, Selection, settle } = require('../tmp/test-out/test/alignmentSelection');

async function flush(s) {
  for (const timer of s.timers.filter(t => t.live)) await timer.fire();
  assert.ok(!s.timers.some(t => t.live), 'the formatter must not schedule another pass for its own writes');
}

async function check(initial, actions, enter = false) {
  const s = createSession(initial, [new Selection(0)]);
  for (const action of actions) {
    if (action === 'flush') { await flush(s); continue; }
    await s.userChanges(action(s.document.getText()).map(c => ({
      start: c.rangeOffset, end: c.rangeOffset + c.rangeLength, text: c.text,
    })));
  }
  if (enter) await s.command('hsnips.smartEnter');
  await settle();
  await flush(s);
  assert.strictEqual(s.removalCount, 0, 'resolved deletion intent must be released');
  return s.document.getText();
}

async function columnIntentTraces() {
  const kinds = ['remove', 'occupied', 'retype', 'literal'];
  for (const a of kinds) for (const b of kinds) for (const order of ['AB', 'BA']) for (const split of [false, true]) {
    const kindsById = { A: a, B: b };
    const table = id => ['\\begin{tabular}{@{}lc@{}}', `  ${id} \\text{x&y} & \\\\`,
      `  ${id}peer & ${kindsById[id] === 'occupied' ? 'keep ' : ''}\\\\`, '\\end{tabular}'].join('\n');
    const s = createSession(table('A') + '\n' + table('B'), [new Selection(0)]);
    const pending = new Set(), narrow = new Set();
    const replay = `${order}, A=${a}, B=${b}, flushBetween=${split}`;
    async function checkpoint() {
      await flush(s);
      for (const id of pending) if (kindsById[id] === 'remove') narrow.add(id);
      pending.clear();
      const headers = s.document.getText().split('\n').filter(line => line.startsWith('\\begin'));
      assert.deepStrictEqual(headers, ['A', 'B'].map(id => `\\begin{tabular}{@{}${narrow.has(id) ? 'l' : 'lc'}@{}}`), replay);
      assert.strictEqual(s.removalCount, 0, replay + ': consumed');
    }
    for (const id of order) {
      const kind = kindsById[id], text = s.document.getText(), row = text.indexOf(id + ' \\text');
      assert.ok(row >= 0, replay);
      const literal = text.indexOf('{x&y}', row) + 2;
      const separator = text.lastIndexOf('&', text.indexOf('\n', row));
      assert.ok(literal > row && separator > literal, replay);
      const at = kind === 'literal' ? literal : separator;
      await s.user(at, at + 1, kind === 'retype' ? ' & ' : '');
      if (kind === 'remove' || kind === 'occupied') pending.add(id);
      assert.strictEqual(s.removalCount, pending.size, replay + ': only structural deletions grant intent');
      if (id === order[0]) {
        await s.user(0, 0, '% relocated\n');
        if (split) await checkpoint();
      }
    }
    await checkpoint();
    for (const id of order) {
      const kind = kindsById[id], lines = s.document.getText().split('\n');
      const peer = lines.find(line => line.includes(id + 'peer'));
      assert.ok(peer.includes('&') === !narrow.has(id), replay + ': peer width');
      assert.ok(peer.includes('keep') === (kind === 'occupied'), replay + ': peer content');
      assert.ok(lines.some(line => line.includes(`${id} \\text{${kind === 'literal' ? 'xy' : 'x&y'}}`)), replay);
    }
  }
}
void (async () => {
  const initial = '\\begin{tabular}{ll}\n  a &\n\\end{tabular}';
  const remove = text => [{ rangeOffset: text.indexOf('&'), rangeLength: 1, text: '' }];
  const type = text => [{ rangeOffset: text.indexOf('a ') + 1, rangeLength: 0, text: 'x' }];
  for (const enter of [false, true]) {
    const result = await check(initial, [remove, type], enter);
    assert.ok(result.startsWith('\\begin{tabular}{l}'), 'deletion intent survives typing and Enter before debounce');
    assert.ok(!result.includes('&'));
  }
  const other = initial + '\n\\begin{tabular}{lllll}\n  b\n\\end{tabular}';
  const result = await check(other, [remove,
    text => [{ rangeOffset: text.lastIndexOf('\n  b') + 4, rangeLength: 0, text: 'x' }]]);
  assert.ok(result.startsWith('\\begin{tabular}{l}'));
  assert.ok(result.includes('\\begin{tabular}{lllll}'), 'an unrelated new table retains its template');
  const moved = await check(initial, [remove,
    () => [{ rangeOffset: 0, rangeLength: 0, text: '% prefix\n' }], type]);
  assert.ok(moved.includes('\\begin{tabular}{l}'), 'pending environment anchors follow preceding edits');
  const incomplete = await check(initial, [remove,
    text => [{ rangeOffset: text.indexOf('a ') + 1, rangeLength: 0, text: '\\text{' }], 'flush',
    text => [{ rangeOffset: text.indexOf('\\text{') + 6, rangeLength: 0, text: 'x}' }]]);
  assert.ok(incomplete.startsWith('\\begin{tabular}{l}'), 'incomplete syntax cannot discard deletion intent');
  const peer = '\\begin{tabular}{ll}\n  a & \\\\\n  b &\n\\end{tabular}';
  const shrunk = await check(peer, [text => [{ rangeOffset: text.lastIndexOf('&'), rangeLength: 1, text: '' }]]);
  assert.ok(shrunk.startsWith('\\begin{tabular}{l}'));
  const twoRows = '\\begin{tabular}{ll}\n  a & \\\\\n  b & \\\\\n\\end{tabular}';
  const changedRow = await check(twoRows, [remove, text => [{ rangeOffset: text.indexOf('b &'), rangeLength: 1, text: 'bb' }]]);
  assert.ok(!changedRow.includes('&'), 'typing on a different row cannot reverse the pending column removal');
  const matrix = label => `\\begin{matrix}\n  ${label}&b \\\\\n  longer&c \\\\\n\\end{matrix}`;
  const untouched = matrix('untouched');
  const burst = await check([matrix('p'), matrix('q'), untouched].join('\n'), [
    text => [{ rangeOffset: text.indexOf('p&') + 1, rangeLength: 0, text: 'x' }],
    text => [{ rangeOffset: text.indexOf('q&') + 1, rangeLength: 0, text: 'y' }],
    () => [{ rangeOffset: 0, rangeLength: 0, text: '% moved both tables\n' }],
  ]);
  assert.ok(burst.includes('px     & b') && burst.includes('qy     & b'), 'both edited environments survive a later edit outside them');
  assert.ok(burst.endsWith(untouched), 'unmodified environments keep their original spacing');
  const uneven = '\\begin{tabular}{lcr}\n  a & b & \\\\\n  c & d \\\\\n\\end{tabular}';
  const replaced = await check(uneven, [text => [{ rangeOffset: text.lastIndexOf('&'), rangeLength: 1, text: ' & ' }]]);
  assert.ok(replaced.startsWith('\\begin{tabular}{lcr}'), 'replacing rather than deleting a separator cannot shrink peers');
  const removedRow = await check(uneven, [text => [{ rangeOffset: text.indexOf('  a'), rangeLength: text.split('\n')[1].length + 1, text: '' }]]);
  assert.ok(removedRow.startsWith('\\begin{tabular}{lcr}'), 'removing a whole row does not request a narrower declaration');
  for (const body of ['a \\&', 'a \\text{x&}', 'a % &']) {
    const preserved = await check('\\begin{tabular}{ll}\n  ' + body + '\n\\end{tabular}', [remove]);
    assert.ok(preserved.startsWith('\\begin{tabular}{ll}'), 'non-separator ampersands cannot authorize template shrinking');
  }
  await columnIntentTraces();
  console.log('Column deletion scheduling: debounce, immediate Enter, scope, anchors and false triggers passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
