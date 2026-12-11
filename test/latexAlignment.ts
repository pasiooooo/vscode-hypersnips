import * as assert from 'assert';
import { getAlignmentEdits, getAutoAlignmentEdits, mapAlignmentOffset } from '../src/latexAlignment';
import { LatexDocumentState } from '../src/latexDocumentState';
import { applyTextEditsToString } from '../src/latexEdit';
import { ALIGNMENT_SEPARATOR_ENVIRONMENTS, LatexContextOptions } from '../src/latexContext';

function format(text: string, options: LatexContextOptions = {}, tabSize = 4) {
  let offset = text.indexOf('\n') + 1;
  let result = applyTextEditsToString(text, getAlignmentEdits(text, offset, options, tabSize));
  assert.deepStrictEqual(getAlignmentEdits(result, offset, options, tabSize), [], 'formatting is stable');
  assert.strictEqual(result.replace(/[ \t]/g, ''), text.replace(/[ \t]/g, ''), 'only whitespace changes');
  return result;
}

function testMagnitudeTable() {
  const source = String.raw`\begin{table}
  \centering
  \caption{震级标度}
  \label{tab:seismic_magnitudes}
  \begin{tabular}{ccc}
    \toprule
    震级标度 & 符号 & 公式 \\
    \midrule
    标量地震矩 & \(M_{\mathrm{0}}\) & \(M_{\mathrm{0}} = \mu A \bar{D}\) \\
    矩震级 & \(M_{\mathrm{w}}\) & \(M_{\mathrm{w}} = \frac{2}{3} \log_{10} M_{\mathrm{0}} - 6.07\) \\
    近震震级（里氏震级） & \(M_{\mathrm{L}}\) & \(M_{\mathrm{L}} = \log_{10} A - \log_{10} A_{\mathrm{0}}(\Delta)\) \\
    面波震级（传统） & \(M_{\mathrm{s}}\) & \(M_{\mathrm{s}} = \log_{10}\left(\frac{A}{T}\right) + 1.66\log_{10}\Delta + 3.3\) \\
    宽频带面波震级 & \(M_{\mathrm{S7}}\) & \(M_{\mathrm{S7}} = \log_{10}\left(\frac{V}{2\pi}\right)_{\max} + \sigma(\Delta)\) \\
    短周期体波震级 & \(m_{\mathrm{b}}\) & \(m_{\mathrm{b}} = \log_{10}\left(\frac{A}{T}\right) + Q(\Delta, h)\) \\
    长周期体波震级 & \(m_{\mathrm{B}}\) & \(m_{\mathrm{B}} = \log_{10}\left(\frac{V}{2\pi}\right)_{\max} + Q_{\mathrm{B}}(\Delta, h)\) \\
    持续时间震级 & \(M_{\mathrm{D}}\) & \(M_{\mathrm{D}} = c_{\mathrm{0}} + c_{\mathrm{1}}\log_{10}\tau + c_{\mathrm{2}}\Delta\) \\
    \bottomrule
  \end{tabular}
\end{table}`;
  const cells = (line: string) => line.split('&').map(cell => cell.replace(/\\\\$/, '').trim());
  const rows = (text: string) => text.split('\n').filter(line => line.includes('&'));
  const original = rows(source).map(cells);
  for (const snapshot of [undefined, new LatexDocumentState(source)]) {
    const edits = getAutoAlignmentEdits(source, source.indexOf('6.07'), {}, 4, new Map(), snapshot);
    const formatted = applyTextEditsToString(source, edits);
    const data = rows(formatted);
    assert.deepStrictEqual(data.map(cells), original, 'preserve every character inside the seismic formulas');
    // All non-ASCII characters in this fixture are two-column CJK characters or full-width punctuation.
    const stops = (line: string) => [...line.replace(/[^\x00-\x7f]/g, 'xx').matchAll(/&|\\\\/g)].map(match => match.index);
    const header = stops(data[0]);
    assert.equal(header.length, 3);
    for (const row of data.slice(1)) assert.deepStrictEqual(stops(row), header, 'both separators and the row ending must align');
    assert.deepStrictEqual(getAutoAlignmentEdits(formatted, formatted.indexOf('6.07')), [], 'a second pass is a no-op');
  }
}

export function testLatexAlignment() {
  testMagnitudeTable();
  const multiline = '\\begin{tabular}{@{}lll@{}}\n  A & B & C \\\\\n  \\[\n    \\frac{1}{2}\n  \\]\n  &\n  second\n  & third \\\\\n\\end{tabular}';
  assert.strictEqual(format(multiline), multiline, 'multiline cells keep their formula layout and do not widen the header');
  assert.ok(format('\\begin{tabular}{ll}\n  A & \\[x&y\\] \\\\\n  BBB & z \\\\\n\\end{tabular}').includes('\\[x&y\\]'), 'display-math separators are cell content');
  const emptyFirstCell = '\\begin{tabular}{@{}ll@{}}\n  \\toprule\n  key & value \\\\\n  \\midrule\n  \t    &       \\\\\n  \\bottomrule\n\\end{tabular}';
  assert.strictEqual(format(emptyFirstCell), '\\begin{tabular}{@{}ll@{}}\n  \\toprule\n  key & value \\\\\n  \\midrule\n      &       \\\\\n  \\bottomrule\n\\end{tabular}', 'empty first-cell padding must not widen other rows');
  const extraIndent = '\\begin{matrix}\n  key & value \\\\\n  \t  x & y \\\\\n\\end{matrix}';
  assert.strictEqual(format(extraIndent), '\\begin{matrix}\n  key & value \\\\\n  x   & y     \\\\\n\\end{matrix}', 'first-cell text uses the common row indentation');
  const ruleComment = '\\begin{tabular}{ll}\n\\toprule % rule\n  key & value \\\\\n  \t x & y \\\\\n\\end{tabular}';
  assert.ok(format(ruleComment).includes('\n  key & value '), 'a rule comment must not define data-row indentation');

  let table = String.raw`\begin{tabular}{llll}
      示例机构甲 & 测试人员甲 & 示例城 & DEMO           \\
      Demo Lab             & Sample Person & Demo City     &      \\
\end{tabular}`;
  assert.strictEqual(format(table), String.raw`\begin{tabular}{llll}
      示例机构甲 & 测试人员甲    & 示例城    & DEMO \\
      Demo Lab   & Sample Person & Demo City &      \\
\end{tabular}`);

  assert.strictEqual(format(String.raw`\begin{align}
  a+b &= c-d \\ %first
  longer + beta &= gamma - delta \\[2pt]    % second & ignored + =
\end{align}`), String.raw`\begin{align}
  a+b           & = c-d           \\      %first
  longer + beta & = gamma - delta \\[2pt] % second & ignored + =
\end{align}`);

  let comments = String.raw`\begin{tabular}{ll}
  A-B & 10\% \\%no added space inside comment
  Longer & 20\% \\     % second
  % standalone comment stays put
\end{tabular}`;
  let formattedComments = String.raw`\begin{tabular}{ll}
  A-B    & 10\% \\ %no added space inside comment
  Longer & 20\% \\ % second
  % standalone comment stays put
\end{tabular}`;
  assert.strictEqual(format(comments), formattedComments);
  assert.strictEqual(applyTextEditsToString(comments,
    getAlignmentEdits(comments, comments.indexOf('second') + 3)), formattedComments);

  const mixed = [String.raw`\begin{matrix}`, '  a&`x%y` \\\\%first  & =',
    '  longer&v <!-- %hidden --> \\\\*[2pt]    %second   note', '  c&`40%` \\\\',
    '    % standalone   &', String.raw`\end{matrix}`].join('\n');
  for (const eol of ['\n', '\r\n']) {
    const source = mixed.replace(/\n/g, eol);
    const result = format(source);
    const [, first, second, third, standalone] = result.split(eol);
    assert.strictEqual(first.indexOf('%first'), second.indexOf('%second'));
    assert.ok(first.includes('`x%y`') && first.endsWith('%first  & ='));
    assert.ok(second.includes('<!-- %hidden -->') && second.endsWith('\\\\*[2pt] %second   note'));
    assert.ok(third.includes('`40%`'));
    assert.strictEqual(standalone, '    % standalone   &');
    const edits = getAutoAlignmentEdits(source, source.indexOf('%second'), {}, 4, new Map(), new LatexDocumentState(source));
    assert.strictEqual(applyTextEditsToString(source, edits), result, 'snapshot and full parse agree on real comments');
  }

  let tableMath = String.raw`\begin{tabular}{ll}
  A-B & $a+b$ \\
  Longer & $longer-c$ \\
\end{tabular}`;
  assert.strictEqual(format(tableMath), String.raw`\begin{tabular}{ll}
  A-B    & $a+b$      \\
  Longer & $longer-c$ \\
\end{tabular}`);

  for (const [name, args] of [['tabular', '{ll}'], ['tabular*', '{8cm}{ll}'], ['tabularx', '{8cm}{lX}'],
    ['longtable', '{ll}'], ['array', '{ll}']]) {
    const formula = name === 'array' ? 'x  =a+b-c' : String.raw`\(x  =a+b-c\)`;
    const source = `\\begin{${name}}${args}\n  X&${formula} \\\\*[2pt]  % keep\n  longer&z \\\\%end\n\\end{${name}}`;
    const formatted = format(source);
    assert.ok(formatted.includes(formula), `${name}: keep intentional spacing as well as compact operators`);
    assert.ok(formatted.includes('\\\\*[2pt] % keep') && formatted.includes('\\\\       %end'), `${name}: align notes after intact row endings`);
  }

  const interval = String.raw`\(x\in[0,1) + \text{A\&B}\)`;
  const intervalTable = format(`\\begin{tabular}{ll}\n  X&${interval} \\\\\n  longer&y \\\\\n\\end{tabular}`);
  assert.ok(intervalTable.includes('  X      & ' + interval), 'math brackets and literal ampersands cannot hide real column stops');

  const innerAligned = String.raw`\begin{aligned}
  p&q=r+s \\
  longer&t   =u-v \\
\end{aligned}`;
  const nestedTable = `\\begin{tabular}{l}\n${innerAligned}\n\\end{tabular}`;
  const innerOffset = nestedTable.indexOf('q=r');
  const formattedInner = applyTextEditsToString(nestedTable, getAutoAlignmentEdits(nestedTable, innerOffset));
  assert.ok(formattedInner.includes('  p      & q=r+s') && formattedInner.includes('  longer & t   =u-v'),
    'an inner math environment in a table aligns its own separators but not its operators');

  let protectedContent = String.raw`\begin{align}
  \text{a+b & c = d} &= x^{-1} \\ % leave & + = alone
  z &= -1 \\
\end{align}`;
  let protectedResult = format(protectedContent);
  assert.ok(protectedResult.includes(String.raw`\text{a+b & c = d}`));
  assert.ok(protectedResult.includes(String.raw`x^{-1}`));
  assert.ok(protectedResult.includes('% leave & + = alone'));
  assert.ok(protectedResult.includes('= -1'));

  let optionalArguments = String.raw`\begin{align}
  a&=\sqrt[n+1]{b} \\[1+2pt] %comment
  long&=x \\*[3pt]
\end{align}`;
  let optionalResult = format(optionalArguments);
  assert.ok(optionalResult.includes(String.raw`\sqrt[n+1]{b}`));
  assert.ok(optionalResult.includes(String.raw`\\[1+2pt]`));
  assert.ok(optionalResult.includes(String.raw`\\*[3pt]`));

  let verb = String.raw`\begin{align}
  \verb|a&b=1%raw| \\
  a&b \\
  longer&c \\
\end{align}`;
  assert.ok(format(verb).includes(String.raw`  \verb|a&b=1%raw| \\`));
  let wideSpace = '\\begin{matrix}\n  a\u3000&b \\\\\n  long&c \\\\\n\\end{matrix}';
  assert.ok(format(wideSpace).includes('a\u3000'));

  const noStops = String.raw`\begin{align}
  a+b=1    \% literal percent, no alignment points
\end{align}`;
  assert.strictEqual(format(noStops), noStops);
  const unfinished = String.raw`\begin{align}
  longer&y-z \\  % leave & = and - alone
  x&    % unfinished cell
\end{align}`;
  assert.strictEqual(format(unfinished), String.raw`\begin{align}
  longer & y-z \\ % leave & = and - alone
  x      &        % unfinished cell
\end{align}`);

  const uneven = String.raw`\begin{align}
  a-b&x+y=3&z \\%one
  long  + 1&long-name=id \\*[2pt]    %two
\end{align}`;
  const expanded = applyTextEditsToString(uneven, getAutoAlignmentEdits(uneven, uneven.indexOf('long-name')));
  const fields = expanded.split('\n').slice(1, -1).map(line =>
    line.slice(0, line.indexOf('\\\\')).split('&').map(value => value.trim()));
  assert.deepStrictEqual(fields, [['a-b', 'x+y=3', 'z'], ['long  + 1', 'long-name=id', '']]);
  assert.ok(expanded.includes('\\\\       %one') && expanded.includes('\\\\*[2pt] %two'));
  assert.deepStrictEqual(getAutoAlignmentEdits(expanded, expanded.indexOf('long-name')), []);

  for (let environment of [...ALIGNMENT_SEPARATOR_ENVIRONMENTS, 'custom']) {
    let source = `\\begin{${environment}}\n  a&b \\\\\n  longer&c \\\\\n\\end{${environment}}`;
    let expected = `\\begin{${environment}}\n  a      & b \\\\\n  longer & c \\\\\n\\end{${environment}}`;
    assert.strictEqual(format(source, { extraAlignmentEnvironments: ['custom'] }), expected, environment);
  }

  let nested = String.raw`\begin{align}
  a&=1 \\
  \begin{matrix}
    a&b \\
    longer&c \\
  \end{matrix} \\
  long&=2 \\
\end{align}`;
  let nestedResult = format(nested);
  assert.ok(nestedResult.includes('    a&b'));
  assert.ok(nestedResult.includes('  a    & =1'));
  let inner = applyTextEditsToString(nested, getAlignmentEdits(nested, nested.indexOf('a&b')));
  assert.ok(inner.includes('    a      & b'));
  assert.ok(inner.includes('  a&=1'));

  for (let source of [
    'plain a&b\nlonger&c',
    String.raw`\begin{equation}
a&b \\
longer&c \\
\end{equation}`,
    '```latex\n' + table + '\n```',
    '\\begin{verbatim}\n' + table + '\n\\end{verbatim}',
  ]) {
    assert.deepStrictEqual(getAlignmentEdits(source, source.indexOf('&')), []);
  }
  let crlf = table.replace(/\n/g, '\r\n');
  assert.strictEqual(format(crlf), format(table).replace(/\n/g, '\r\n'));
  let tabs = '\\begin{matrix}\n\ta&b \\\\\n\tlong&c \\\\\n\\end{matrix}';
  assert.strictEqual(format(tabs, {}, 8), '\\begin{matrix}\n\ta    & b \\\\\n\tlong & c \\\\\n\\end{matrix}');

  let cursorSource = '\\begin{matrix}\n  a&b \\\\\n  long&c \\\\\n\\end{matrix}';
  let cursorEdits = getAlignmentEdits(cursorSource, cursorSource.indexOf('a&'));
  let cursorResult = applyTextEditsToString(cursorSource, cursorEdits);
  let afterA = mapAlignmentOffset(cursorSource.indexOf('a&') + 1, cursorEdits);
  assert.strictEqual(cursorResult[afterA - 1], 'a');
  let afterC = mapAlignmentOffset(cursorSource.indexOf('&c') + 2, cursorEdits);
  assert.strictEqual(cursorResult[afterC - 1], 'c');
  assert.strictEqual(mapAlignmentOffset(5, [{ start: 3, end: 8, text: ' ' }]), 4);
  assert.strictEqual(mapAlignmentOffset(8, [{ start: 3, end: 8, text: ' ' }]), 4);
}
