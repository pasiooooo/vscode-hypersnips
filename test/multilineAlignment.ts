import * as assert from 'assert';
import { getAlignmentEdits, getAutoAlignmentEdits } from '../src/latexAlignment';
import { applyTextEditsToString } from '../src/latexEdit';

for (const cell of [
  '\\(\n    \\frac{a+b}{c}\n  \\)',
  '\\[\n    \\begin{aligned}\n      x &= y \\\\\n      z &= w\n    \\end{aligned}\n  \\]',
  '\\multicolumn{2}{c}{\n  Example\n}',
  '\\begin{verbatim}\n  a & b\n\\end{verbatim}',
]) for (const eol of ['\n', '\r\n']) {
  const extra = cell.startsWith('\\multicolumn');
  const text = ('\\begin{tabular}{' + (extra ? 'lll' : 'll') + '}\n  A & B' + (extra ? ' & C' : '') + ' \\\\\n  ' + cell + ' & C \\\\\n\\end{tabular}').replace(/\n/g, eol);
  const offset = text.indexOf('\n') + 1;
  assert.deepStrictEqual(getAlignmentEdits(text, offset), [], 'multiline cell formatting stays reverted');
  assert.strictEqual(applyTextEditsToString(text, getAutoAlignmentEdits(text, offset)), text, 'keep handwritten multiline indentation');
}
for (const literal of ['\\lstinline|a  &  b|', '\\lstinline[language=TeX]|a  \\\\  b|',
  '\\mintinline{tex}|a  &  b|', '\\Verb[showspaces=true]|a  \\\\  b|']) {
  for (const gap of [' ', '\n  ']) {
    const text = '\\begin{tabular}{ll}\n  A & B \\\\\n  ' + literal + gap + '& C \\\\\n\\end{tabular}';
    const offset = text.indexOf('\n') + 1;
    assert.deepStrictEqual(getAlignmentEdits(text, offset), [], 'opaque inline code remains untouched');
    assert.deepStrictEqual(getAutoAlignmentEdits(text, offset), [], 'literal delimiters cannot create table columns');
  }
}
// The generator owns the interior bytes. Formatting may fill the outer row, not rewrite its formula or literal.
for (const eol of ['\n', '\r\n']) for (let width = 2; width <= 5; width++) for (let depth = 1; depth <= 3; depth++) {
  const wrap = (rows: string[]) => [`\\begin{tabular}{${'l'.repeat(width)}}`, ...rows, '\\end{tabular}'].join(eol);
  const header = Array.from({ length: width }, (_, i) => `H${i}`).join(' & ') + ' \\\\';
  const formula = ['  \\[', ...Array.from({ length: depth }, (_, i) => ' '.repeat(2 + i) + 'a  +  b = c'), '  \\]'].join(eol);
  const text = wrap([header, formula + ' & tail \\\\']);
  const edits = getAutoAlignmentEdits(text, text.indexOf('H0'));
  const expectedTail = formula + ' & tail' + ' &'.repeat(width - 2) + ' \\\\';
  assert.strictEqual(applyTextEditsToString(text, edits), wrap([header, expectedTail]));
  for (const command of ['\\verb', '\\Verb', '\\lstinline', '\\mintinline{tex}']) for (const delimiter of ['|', '!']) {
    const literal = command + delimiter + ('a  & \\\\  + - ').repeat(depth) + delimiter;
    const row = '  ' + literal + ' & tail \\\\';
    const source = wrap([header, row]);
    const result = applyTextEditsToString(source, getAutoAlignmentEdits(source, source.indexOf('H0')));
    assert.ok(result.includes(row), 'opaque row must not be rewritten: ' + literal);
    assert.ok(result.startsWith(`\\begin{tabular}{${'l'.repeat(width)}}`), 'literal tokens cannot expand the declaration');
  }
}
console.log('Multiline rollback: handwritten layout, CRLF and inline literal protection passed');
