import * as assert from 'assert';
import { applyTextEditsToString, getSmartTabPlan } from '../src/latexEdit';
import { LatexDocumentState } from '../src/latexDocumentState';
import { createSession, Selection, settle } from './alignmentSelection';

const cases = [
  ['al|pha & beta & gamma \\\\', 'alpha & |beta & gamma \\\\'],
  ['a| &&c', 'a & |&c'],
  ['a & |& c', 'a & & |c'],
  ['a| &\tb', 'a & |b'],
  ['a|\\&b & c', 'a\\&b & |c'],
  ['a| {b&c} & d', 'a {b&c} & |d'],
  ['a| \\[x&y\\] & z', 'a \\[x&y\\] & |z'],
  ['a| $x&y$ & z', 'a $x&y$ & |z'],
  ['a {\n x| & y} & z', 'a {\n x & y} & |z'],
  ['a|\n  & b \\\\', 'a\n  & |b \\\\'],
  ['a|\n  &\n  b \\\\', 'a\n  & |\n  b \\\\'],
  ['a| \\verb!b&c! & d', 'a \\verb!b&c! & |d'],
  ['a| \\begin{matrix}b&c\\end{matrix} & d', 'a \\begin{matrix}b&c\\end{matrix} & |d'],
  ['a| \\\\', 'a & |\\\\'],
  ['a \\\\|', 'a & |\\\\'],
  ['a| \\\\*[2pt] % keep', 'a & |\\\\*[2pt] % keep'],
  ['a \\\\[2pt]| % keep', 'a & |\\\\[2pt] % keep'],
  ['a| \\tabularnewline', 'a & |\\tabularnewline'],
  ['a \\tabularnewline|', 'a & |\\tabularnewline'],
  ['a & b| % & keep', 'a & b & |% & keep'],
  ['a \\\\ b| & c', 'a \\\\ b & |c'],
  ['a| \\\\\nb & c \\\\', 'a & |\\\\\nb & c \\\\'],
  ['a|b', 'a & |b'],
  ['  |', '   & |'],
  ['A & |\\Verb{x{y{z}&q}r} & s \\\\', 'A & \\Verb{x{y{z}&q}r} & |s \\\\'],
  ['A & \\Verb{x{y{z}&q}r} |& s \\\\', 'A & \\Verb{x{y{z}&q}r} & |s \\\\'],
  ['A & |\\verb{x{ & s \\\\', 'A & \\verb{x{ & |s \\\\'],
];
const literals = [
  '\\lstinline!x&y!', '\\lstinline*[language=TeX]!x&y!', '\\lstinline!x&y\\\\z!',
  '\\mintinline{tex}!x&y!', '\\mintinline[breaklines]{tex}{x&y}',
  '\\mintinline{tex}{x&y{nested}}', '\\Verb!x&y!', '\\Verb[showspaces=true]!x&y!',
];
for (const literal of literals) {
  cases.push([`A & |${literal} \\\\`, `A & & |${literal} \\\\`]);
  cases.push([`A & |${literal} & z \\\\`, `A & ${literal} & |z \\\\`]);
  cases.push([`A & ${literal} |& z \\\\`, `A & ${literal} & |z \\\\`]);
}
for (const [body, expected] of cases) {
  for (const eol of ['\n', '\r\n']) {
    const marked = ('\\begin{tabular}{lll}\n' + body + '\n\\end{tabular}').replace(/\n/g, eol);
    const offset = marked.indexOf('|'), text = marked.replace('|', '');
    const plan = getSmartTabPlan(text, offset);
    assert.ok(plan, body);
    assert.deepStrictEqual(getSmartTabPlan(text, offset, {}, new LatexDocumentState(text)), plan);
    const result = applyTextEditsToString(text, plan!.edits);
    const withCaret = result.slice(0, plan!.cursorOffset) + '|' + result.slice(plan!.cursorOffset);
    assert.strictEqual(withCaret, ('\\begin{tabular}{lll}\n' + expected + '\n\\end{tabular}').replace(/\n/g, eol), body);
  }
}
for (const source of [
  'plain| & text',
  '\\begin{matrix}\na % | & comment\n\\end{matrix}',
  '\\begin{matrix}\n\\text{a| & b}\n\\end{matrix}',
  '\\begin{tabular}{ll}\n\\[\n  \\frac{1}{2}|\n\\] & x \\\\\n\\end{tabular}',
  '\\begin{tabular}{ll}\n$x|$ & y \\\\\n\\end{tabular}',
  '\\begin{tabular}{ll}\n\\begin{equation}x|\\end{equation} & y \\\\\n\\end{tabular}',
  '\\begin{matrix}\n\\verb!a|&b!\n\\end{matrix}',
  '```latex\n\\begin{matrix}\na| & b\n\\end{matrix}\n```',
  '\\begin{verbatim}\n\\begin{matrix}\na| & b\n\\end{matrix}\n\\end{verbatim}',
  ...literals.map(literal => `\\begin{tabular}{lll}\nA & ${literal.replace('x&y', 'x|&y')} & z \\\\\n\\end{tabular}`),
  '\\begin{tabular}{lll}\nA & |\\lstinline!x&y & z \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & |\\lstinline[language=TeX!x&y! & z \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & |\\mintinline{tex!x&y! & z \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & |\\lstinline[escapeinside={a}{b}]!x&y! & z \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & |\\mintinline[escapeinside={a}{b}]{tex}!x&y! & z \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & \\Verb{x{y{z}|&q}r} & s \\\\\n\\end{tabular}',
  '\\begin{tabular}{lll}\nA & |\\Verb{x{y{z}&q}r & s \\\\\n\\end{tabular}',
]) {
  for (const eol of ['\n', '\r\n']) {
    const marked = source.replace(/\n/g, eol), text = marked.replace('|', ''), offset = marked.indexOf('|');
    for (const snapshot of [undefined, new LatexDocumentState(text)]) {
      assert.strictEqual(getSmartTabPlan(text, offset, {}, snapshot), undefined, marked);
    }
  }
}
console.log('Smart Tab navigation, row endings, protected separators and caret plans passed');

type Binding = { key: string; mac?: string; win?: string; linux?: string; command: string; when?: string };
const manifest = require('../../../package.json').contributes;
const bindings: Binding[] = manifest.keybindings;

function keyEligibility() {
  const matrix = '\\begin{matrix}\n  x| & y\n\\end{matrix}';
  const contexts = [
    ['latex', matrix, true, true], ['tex', matrix.replace(/matrix/g, 'gather'), false, true],
    ['markdown', '```latex\n' + matrix + '\n```', false, false], ['plaintext', matrix, false, false],
    ['latex', matrix.replace('x|', '% x|'), false, false],
  ] as const;
  for (const [language, marked, tab, enter] of contexts) {
    const s = createSession(marked.replace('|', ''), [new Selection(marked.indexOf('|'))], { language });
    for (let mask = 0; mask < 64; mask++) {
      const [focus, readonly, suggest, inline, snippet, prev] = Array.from({ length: 6 }, (_, n) => !!(mask & (1 << n)));
      const flags: Record<string, boolean> = { ...s.contexts, editorTextFocus: focus, editorReadonly: readonly,
        suggestWidgetVisible: suggest, inlineSuggestionVisible: inline, inSnippetMode: snippet, hasPrevTabstop: prev };
      const accepts = (when: string | undefined) => !when || when.split(/\s*&&\s*/).every(term => {
        const key = term.replace(/^!/, '');
        assert.ok(key in flags, `unsupported fixture key in when-clause: ${term}`);
        return flags[key] !== term.startsWith('!');
      });
      for (const [key, expected] of [
        ['tab', focus && !readonly && !suggest && !inline && tab ? 'hsnips.smartTab' : ''],
        ['enter', focus && !readonly && !suggest && enter ? 'hsnips.smartEnter' : ''],
        ['shift+tab', focus && snippet && prev ? 'hsnips.prevPlaceholder' : ''], ['backspace', ''], ['delete', ''],
      ]) {
        for (const platform of ['mac', 'win', 'linux'] as const) {
          const actual = bindings.filter(b => (b[platform] ?? b.key) === key && accepts(b.when)).map(b => b.command);
          assert.deepStrictEqual(actual, expected ? [expected] : [], `${language}/${marked}/${mask}/${platform}/${key}`);
          if (expected) assert.ok(s.commands.has(expected), `unregistered binding ${expected}`);
        }
      }
    }
    for (const id of ['hsnips.pairedDelete', 'deleteLeft', 'deleteRight']) {
      assert.ok(!s.commands.has(id) && !manifest.commands.some((c: { command: string }) => c.command === id), id);
    }
  }
}

async function nativeDeletionTraces() {
  for (const [open, close] of [['\\boxed{', '}'], ['$', '$'], ['\\(', '\\)'], ['\\begin{tabular}{cc}', '\\end{tabular}']]) {
    for (const atOpen of [false, true]) {
      const token = atOpen ? open : close, prefix = atOpen ? '' : open + 'x', suffix = atOpen ? 'x' + close : '';
      for (const left of [false, true]) for (const kind of ['caret', 'forward', 'reversed']) {
        const replay = `${open}/delete${left ? 'Left' : 'Right'}/${atOpen ? 'open' : 'close'}/${kind}`;
        const a = prefix.length, b = a + token.length;
        const selection = kind === 'caret' ? new Selection(left ? b : a) :
          kind === 'forward' ? new Selection(a, b) : new Selection(b, a);
        const s = createSession(prefix + token + suffix, [selection]);
        const start = selection.start - Number(left && selection.isEmpty), end = selection.end + Number(!left && selection.isEmpty);
        await s.user(start, end, ''); // the native key has already applied the deletion
        for (const timer of s.timers.filter(t => t.live)) await timer.fire();
        const remainder = kind !== 'caret' ? '' : left ? token.slice(0, -1) : token.slice(1);
        assert.strictEqual(s.document.getText(), prefix + remainder + suffix, replay);
        assert.strictEqual(s.writes.length, 0, replay);
        assert.deepStrictEqual(s.calls, [], replay);
      }
    }
  }
}

function markedRows(rows: string[], eol: string) {
  let text = '\\begin{matrix}' + eol;
  const selections: Selection[] = [];
  for (const row of rows) {
    let anchor: number | undefined, active: number | undefined;
    for (const ch of row) {
      if (ch === '^') anchor = text.length;
      else if (ch === '|') active = text.length;
      else text += ch;
    }
    assert.notStrictEqual(active, undefined);
    selections.push(new Selection(anchor ?? active!, active!));
    text += eol;
  }
  return { text: text + '\\end{matrix}', selections };
}

async function multiCaretTab() {
  // Each row describes intent and the resulting cell, not a planner's edit offsets.
  const rows = [
    ['a| & beta \\\\', 'a & |beta \\\\'], ['b|&gamma \\\\', 'b& |gamma \\\\'],
    ['c \\\\*[2pt]| % keep', 'c & |\\\\*[2pt] % keep'], ['p|remove^q \\\\', 'p & |q \\\\'],
    ['p^remove|q \\\\', 'p & |q \\\\'], ['\\text{x|} & beta \\\\', undefined],
  ] as const;
  for (const first of rows) for (const second of rows) for (const reverse of [false, true]) {
    const eol = reverse ? '\r\n' : '\n';
    const before = markedRows([first[0], second[0]], eol);
    const ordered = (sels: Selection[]) => reverse ? [...sels].reverse() : sels;
    const s = createSession(before.text, ordered(before.selections), { align: reverse });
    let jumps = 0;
    if (reverse) s.placeholder(() => { jumps++; return false; });
    const replay = `${first[0]} / ${second[0]} / reverse=${reverse}`;
    await s.command(reverse ? 'hsnips.matrixTab' : 'hsnips.smartTab');
    const eligible = first[1] !== undefined && second[1] !== undefined;
    const after = eligible ? markedRows([first[1]!, second[1]!], eol) : before;
    assert.strictEqual(s.document.getText(), after.text, replay);
    assert.deepStrictEqual(Array.from(s.editor.selections, p => [p.anchor, p.active]),
      ordered(after.selections).map(p => [p.anchor, p.active]), replay);
    assert.deepStrictEqual(s.writes, before.text === after.text ? [] : [{ undoStopBefore: true, undoStopAfter: !reverse }], replay);
    assert.strictEqual(jumps, Number(!eligible && reverse), replay);
    assert.deepStrictEqual(s.calls, eligible ? [] : [reverse ? 'jumpToNextSnippetPlaceholder' : 'editor.action.insertTab'], replay);
  }
  const fallback = createSession('plain', [new Selection(2)], { rejectTab: true });
  let left = 2;
  fallback.placeholder(() => --left > 0);
  for (let n = 0; n < 3; n++) await fallback.command('hsnips.smartTab');
  assert.strictEqual(left, 0);
  assert.deepStrictEqual(fallback.calls, ['jumpToNextSnippetPlaceholder', 'jumpToNextSnippetPlaceholder', 'editor.action.insertTab', 'type:\t']);
}

export async function tabAcknowledgements() {
  for (const mixed of [false, true]) {
    const rows = (...r: string[]) => markedRows(mixed ? r : r.slice(0, 1), mixed ? '\r\n' : '\n');
    const before = rows('a|&b \\\\', 'x| & y \\\\', 'c|d \\\\');
    const native = rows('a|& b \\\\', 'x| & y \\\\', 'c| & d \\\\');
    const planned = rows('a& |b \\\\', 'x & |y \\\\', 'c & |d \\\\');
    for (const event of ['none', 'own', 'mouse', 'keyboard', 'switch', 'switch-back']) for (const early of [true, false]) {
      const replay = `${mixed ? 'mixed' : 'a|&b'} / ${event} ${early ? 'before' : 'after'} Tab acknowledgement`;
      const s = createSession(before.text, before.selections);
      let release: (() => void) | undefined, reveals = 0;
      s.editor.revealRange = () => { reveals++; };
      s.hooks.beforeAck = () => new Promise(resolve => { release = resolve; });
      const running = s.command('hsnips.smartTab');
      await settle();
      assert.ok(release, replay);
      assert.strictEqual(s.document.getText(), planned.text, replay + ': edit already applied');
      let expected = native.selections;
      s.editor.selections = [...expected]; // provisional positions before explicit Tab navigation
      const positions = (selections: Selection[]) => Array.from(selections, p => [p.anchor, p.active]);
      function deliverEvent() {
        if (event === 'own') s.select(s.editor.selections);
        if (event === 'mouse' || event === 'keyboard') {
          expected = [event === 'mouse' ? new Selection(0) : new Selection(3, 1)];
          s.select([...expected], event === 'mouse' ? 2 : 1);
          s.select(s.editor.selections); // a subsequent implicit notification cannot undo the user intent
        }
        if (event === 'switch' || event === 'switch-back') {
          s.switchEditor();
          if (event === 'switch-back') s.focus(true);
        }
      }
      if (early) deliverEvent();
      release();
      await running;
      const current = !early || event === 'none' || event === 'own';
      if (current) expected = planned.selections;
      assert.deepStrictEqual(positions(s.editor.selections), positions(expected), replay);
      if (!early) {
        deliverEvent();
        assert.deepStrictEqual(positions(s.editor.selections), positions(expected), replay);
      }
      assert.strictEqual(reveals, Number(current), replay + ': only a current request reveals its cell');
      assert.strictEqual(s.document.getText(), planned.text, replay);
      assert.strictEqual(s.writes.length, 1, replay);
      if (early && event === 'switch-back') {
        s.hooks.beforeAck = undefined;
        await s.command('hsnips.smartTab');
        assert.deepStrictEqual(positions(s.editor.selections), positions(planned.selections), replay + ': a fresh Tab navigates');
        assert.strictEqual(s.writes.length, 1, 'the fresh Tab reuses the separator already written');
      }
    }
  }
  // VS Code may acknowledge earlier selections as Commands after Tab starts but before its text edit.
  for (const sequence of ['echo', 'new-command', 'user-then-echo']) {
    const before = markedRows(['a|x \\\\', 'b| & c \\\\'], '\n');
    const native = markedRows(['a & |x \\\\', 'b| & c \\\\'], '\n');
    const planned = markedRows(['a & |x \\\\', 'b & |c \\\\'], '\n');
    const s = createSession(before.text, before.selections);
    s.hooks.beforeCommit = () => {
      s.select([before.selections[0]], sequence === 'user-then-echo' ? 2 : 3);
      if (sequence !== 'new-command') s.select(before.selections, 3);
    };
    s.hooks.beforeAck = async () => s.select(native.selections);
    await s.command('hsnips.smartTab');
    assert.deepStrictEqual(Array.from(s.editor.selections, p => p.active),
      (sequence === 'echo' ? planned : native).selections.map(p => p.active), `pre-edit selection: ${sequence}`);
  }
}

if (require.main === module) void (async () => {
  keyEligibility();
  await nativeDeletionTraces();
  await multiCaretTab();
  await tabAcknowledgements();
  console.log('Key eligibility, native deletion and mixed multi-caret Tab dispatch passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
