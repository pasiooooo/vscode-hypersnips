import { strict as assert } from 'assert';
import { getAutoAlignmentEdits as plan, mapAlignmentOffset } from '../src/latexAlignment';
import { ALIGNMENT_SEPARATOR_ENVIRONMENTS, findLatexCommentStart, sanitizeLatexForParsing } from '../src/latexContext';
import { LatexDocumentState } from '../src/latexDocumentState';
import { applyTextEditsToString as apply, getSmartTabPlan } from '../src/latexEdit';

const seed = 0x3915cf;
const options = { extraAlignmentEnvironments: ['audit-custom'] };
const environments = [...ALIGNMENT_SEPARATOR_ENVIRONMENTS, ...options.extraAlignmentEnvironments];
const choices = [String.raw`x\%y`, String.raw`\text{f(x) & label}`, String.raw`\(r=a - b+c\)`,
  'pre-test id=42', 'x^{2}+b', String.raw`p\&q`, 'z  =  q', String.raw`\sqrt[3]{x}`, 'a,b'];

function args(name: string, columns: number) {
  const spec = `{${'l'.repeat(columns)}}`;
  if (name === 'tabular*' || name === 'tabularx') return '{8cm}' + spec;
  if (['tabular', 'array', 'longtable'].includes(name)) return spec;
  if (/align(?:ed)?at/.test(name)) return `{${Math.ceil(columns / 2)}}`;
  return name.endsWith('matrix*') ? '[r]' : '';
}

export function testAlignmentProperties() {
  let random = seed;
  const pick = (n: number) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return Math.floor(random / 2 ** 32 * n);
  };
  for (let sample = 0; sample < environments.length * 8; sample++) {
    const name = environments[sample % environments.length];
    const label = `seed=0x${seed.toString(16)} sample=${sample} env=${name}`;
    const eol = pick(2) ? '\n' : '\r\n';
    const cols = 2 + pick(3), rows = 2 + pick(3), indent = ' '.repeat(pick(4));
    const records = Array.from({ length: rows }, (_, r) => ({
      values: Array.from({ length: cols }, (_, c) => `r${r}c${c}:` + choices[pick(choices.length)]),
      suffix: ['', '*', '[2pt]', '*[2pt]'][pick(4)], note: `% row ${r}  & a=b-c`,
    }));
    // The expected layout uses the known field boundaries, never the production scanner.
    const widths = Array.from({ length: cols }, (_, c) => Math.max(...records.map(row => row.values[c].length)));
    const tail = Math.max(...records.map(row => row.suffix.length));
    const gap = () => pick(7) === 0 ? '\t' : ' '.repeat(pick(5));
    const original = records.map(({ values, suffix, note }) => indent + values.map((v, c) =>
      v + (c + 1 === cols ? '' : gap() + '&' + gap())).join('') + gap() + '\\\\' + suffix + gap() + note);
    const expected = records.map(({ values, suffix, note }) => indent +
      values.map((v, c) => v.padEnd(widths[c])).join(' & ') + ' \\\\' + suffix.padEnd(tail) + ' ' + note);
    const wrap = (lines: string[]) => [`\\begin{${name}}${args(name, cols)}`, ...lines, `\\end{${name}}`].join(eol);
    const text = wrap(original), at = text.indexOf('r0c0:') + 3;
    const edits = plan(text, at, options, 4, new Map(), new LatexDocumentState(text, 1, options));
    edits.forEach(({ start, end, text: replacement }, i) => {
      assert.ok(Number.isInteger(start) && Number.isInteger(end) && start >= (i ? edits[i - 1].end : 0) &&
        start <= end && end <= text.length, label);
      assert.match(text.slice(start, end), /^[ \t]*$/, label);
      assert.match(replacement, /^[ \t]*$/, label);
    });
    const result = apply(text, edits);
    assert.equal(result, wrap(expected), label);
    assert.deepEqual(plan(result, result.indexOf('r0c0:') + 3, options), [], label);
    for (const { values, note } of records) for (const token of [...values, note]) {
      assert.equal(mapAlignmentOffset(text.indexOf(token) + 2, edits), result.indexOf(token) + 2, label);
    }
  }
  for (let n = 0; n <= 128; n++) for (const eol of ['\n', '\r\n']) {
    const prefix = 'value' + '\\'.repeat(n), line = prefix + '%x  y';
    assert.equal(findLatexCommentStart(line), n % 2 ? -1 : prefix.length);
    assert.equal(sanitizeLatexForParsing(line + eol + 'next'), (n % 2 ? line : prefix + '     ') + eol + 'next');
  }
  for (const cell of ['[0,1)', '(0,1]', String.raw`\sqrt[n+1]{x}`, String.raw`\unknown[a&b]{x}`]) {
    for (const eol of ['\n', '\r\n']) {
      const header = '\\begin{matrix}' + eol;
      const text = header + cell + '&a \\\\[2pt]' + eol + 'x&b \\\\' + eol + '\\end{matrix}';
      const expected = text.replace(cell + '&a', cell + ' & a').replace('x&b', 'x'.padEnd(cell.length) + ' & b');
      assert.equal(apply(text, plan(text, header.length)), expected, `${cell}: align real stops, never optional arguments`);
      const tab = getSmartTabPlan(text, header.length)!;
      assert.equal(apply(text, tab.edits).slice(tab.cursorOffset, tab.cursorOffset + 1), 'a', `${cell}: first real Tab stop`);
    }
  }
  for (const eol of ['\n', '\r\n']) for (const args of ['{x}', '{x{y}}', '[first]{x}']) {
    for (const gap of [eol, ' % intervening note' + eol]) {
      const cell = '\\cellopt' + args;
      const text = ['\\begin{tabular}{ll}', cell + gap + '[p\\\\q & r] & y\\\\', '\\end{tabular}'].join(eol);
      const caret = text.indexOf(' y') + 2;
      assert.deepEqual(plan(text, caret), [], 'multiline command option must not receive column edits');
      const tab = getSmartTabPlan(text, text.indexOf(cell))!;
      assert.equal(tab.cursorOffset, caret - 1, 'Tab must skip the row token and ampersand inside the option');
      const plain = ['\\begin{tabular}{ll}', '[0,1)&a \\\\', 'x&b \\\\', '\\end{tabular}'].join(eol);
      assert.equal(apply(plain, plan(plain, plain.indexOf('&'))).split(eol)[2], 'x     & b \\\\');
    }
  }
  for (const eol of ['\n', '\r\n']) for (let n = 1; n <= 12; n++) for (const indent of ['', '  ', '\t']) {
    const key = 'x'.repeat(n), value = 'v'.repeat(n + 1);
    const header = '\\begin{matrix}' + eol, end = eol + '\\end{matrix}';
    const text = header + indent + key + '&' + value + ' \\\\' + eol + (n % 2 ? '\t  '.repeat(n) : '') + '& \\\\' + end;
    const expected = header + indent + key + ' & ' + value + ' \\\\' + eol + indent + ' '.repeat(n + 1) + '&' +
      ' '.repeat(value.length + 2) + '\\\\' + end;
    assert.equal(apply(text, plan(text, header.length + indent.length)), expected, `empty first cell n=${n}, indent=${JSON.stringify(indent)}`);
    const at = text.indexOf(eol, header.length) + eol.length;
    assert.equal(mapAlignmentOffset(at, plan(text, at)), expected.indexOf(eol, header.length) + eol.length);
  }
  // Bind the SMT model's monotonicity and bounds to the actual mapping, including touching edits.
  for (let n = 0; n <= 6; n++) for (let s = 0; s <= n; s++) for (let e = s; e <= n; e++) {
    for (let t = e; t <= n; t++) for (let u = t; u <= n; u++) for (let k = 0; k < 4; k++) for (let j = 0; j < 4; j++) {
      const edits = [{ start: s, end: e, text: 'x'.repeat(k) }, { start: t, end: u, text: 'y'.repeat(j) }];
      const last = n - (e - s) - (u - t) + k + j;
      let previous = 0;
      for (let x = 0; x <= n; x++) {
        const at = mapAlignmentOffset(x, edits);
        assert.ok(previous <= at && at <= last);
        previous = at;
      }
    }
  }
  assert.deepEqual([0, 1].map(x => mapAlignmentOffset(x, [{ start: 0, end: 2, text: '' }])), [0, 0]);
}
