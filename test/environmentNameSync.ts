import * as assert from 'assert';
import {
  ConversionPlan,
  createEnvironmentConversionPlan,
  createEnvironmentNameSyncPlan,
  createUnwrapMathStructurePlan,
  createWrapCurrentMathStructurePlan,
  createWrapEnvironmentPlan,
  EnvironmentNameLink,
} from '../src/environmentConvert';
import { LatexDocumentState } from '../src/latexDocumentState';
import { applyTextEditsToString } from '../src/latexEdit';

function syncName(marked: string, length: number, name: string, link?: EnvironmentNameLink) {
  const start = marked.indexOf('|');
  const before = marked.replace('|', '');
  const after = before.slice(0, start) + name + before.slice(start + length);
  const plan = createEnvironmentNameSyncPlan(before, after,
    { rangeOffset: start, rangeLength: length, text: name }, {}, undefined, link);
  return { plan, result: applyTextEditsToString(after, plan.edits) };
}

const nested = '\\begin{tabular}x\\begin{tabular}y\\end{|tabular}z\\end{tabular}';
const erased = syncName(nested, 'tabular'.length, '');
assert.strictEqual(erased.result, nested.replace('|tabular', ''), 'erasing the name leaves the other side intact');
assert.ok(erased.plan.pendingNameLink);
assert.strictEqual(syncName(erased.result.replace('\\end{}', '\\end{|}'), 0, 'array', erased.plan.pendingNameLink).result,
  '\\begin{tabular}x\\begin{array}y\\end{array}z\\end{tabular}');
assert.strictEqual(syncName('\\begin{|tabular}x\\end{tabular}', 'tabular'.length, 'array').result, '\\begin{array}x\\end{array}');
for (const [source, length, replacement] of [
  ['\\begin{tabular}x\\end{tabular|}', 1, ''],
  ['\\begin{tabular}x\\end{|tabular}', 'tabular}'.length, 'array'],
  ['\\begin{tabular}x\\end{|tabular}', 0, '%'],
  ['\\begin{|a}\\begin{b}\\end{a}\\end{b}', 1, 'custom'],
  ['\\begin{|a}{broken\\end{a}}', 1, 'custom'],
  ['\\begin{|a}\\iffalse x\\end{a}\\fi', 1, 'custom'],
  ['\\begin{verbatim}\n\\begin{|a}x\\end{a}\n\\end{verbatim}', 1, 'custom'],
  ['\\verb!\\begin{|tabular}x\\end{tabular}!', 1, 'x'],
  ['\\begin{tabular}\\verb!\\end{|tabular}!x\\end{tabular}', 1, 'x'],
] as const) {
  const { plan } = syncName(source, length, replacement);
  assert.ok(!plan.handled && !plan.pendingNameLink, source);
}

console.log('Environment name sync: nested partners, empty names, malformed and literal boundaries passed');

type Tree = Tree[];

function orderedTrees(depth: number): Tree[] {
  if (!depth) return [[]];
  const children = orderedTrees(depth - 1);
  return [
    [],
    ...children.map(child => [child]),
    ...children.flatMap(left => children.map(right => [left, right])),
  ];
}

// Name slots, not name strings or parser offsets, identify the two markers of each node.
function renderTree(tree: Tree, mixedNames: boolean) {
  const parts = ['prefix 🧮 '];
  const pairs: { begin: number; end: number; argument: number }[] = [];
  let serial = 0;
  function marker(kind: 'begin' | 'end', name: string, padding: string) {
    parts.push(`\\${kind}\t{${padding}`);
    const slot = parts.length;
    parts.push(name, `${padding}}`);
    return slot;
  }
  function visit(children: Tree) {
    const id = serial++;
    const name = mixedNames ? ['align*', 'array', 'cases'][id % 3] : 'cases';
    const begin = marker('begin', name, id % 2 ? ' ' : '');
    const argument = parts.length;
    parts.push(`{c{${id}}\\}}`, ` body ${id} % \\end{${name}}\r\n`);
    parts.push(`\\verb!\\begin{${name}}x\\end{${name}}!\n`);
    if (id === 0) parts.push(`\\begin{verbatim}\n\\end{${name}}\n\\end{verbatim}\n`);
    children.forEach(visit);
    const end = marker('end', name, id % 2 ? '' : ' ');
    pairs.push({ begin, end, argument });
  }
  visit(tree);
  parts.push(' suffix');
  return { parts, pairs };
}

function slotRange(parts: string[], slot: number) {
  const start = parts.slice(0, slot).join('').length;
  return { start, end: start + parts[slot].length };
}

function checkNameEdit(
  parts: string[], source: number, mate: number, at: number, remove: number, insert: string,
  snapshot?: LatexDocumentState, link?: EnvironmentNameLink
) {
  const before = parts.join('');
  const changed = parts.slice();
  const next = parts[source].slice(0, at) + insert + parts[source].slice(at + remove);
  changed[source] = next;
  const after = changed.join('');
  const change = { rangeOffset: slotRange(parts, source).start + at, rangeLength: remove, text: insert };
  if (link && !parts[source]) {
    // The identical retype without its tracked link cannot rediscover an empty name.
    assert.deepStrictEqual(createEnvironmentNameSyncPlan(before, after, change), { handled: false, edits: [] });
  }
  const plan = createEnvironmentNameSyncPlan(before, after, change, {}, snapshot, link);
  const partner = slotRange(changed, mate);
  assert.deepStrictEqual(plan.pendingNameLink, { source: slotRange(changed, source), partner }, after);
  assert.deepStrictEqual(plan.edits, next ? [{ ...partner, text: next }] : [], after);
  assert.strictEqual(plan.handled, Boolean(next), after);
  assert.strictEqual(plan.cursorOffset, next ? partner.start : undefined, after);
  const expected = changed.slice();
  if (next) expected[mate] = next;
  assert.strictEqual(applyTextEditsToString(after, plan.edits), expected.join(''), after);
  return { changed, link: plan.pendingNameLink };
}

function testGeneratedNameSync() {
  const trees = orderedTrees(2);
  assert.strictEqual(trees.length, 13, 'all ordered trees up to two edges deep with at most two children per node');
  for (const tree of trees) {
    for (const mixedNames of [false, true]) {
      const { parts, pairs } = renderTree(tree, mixedNames);
      const before = parts.join('');
      for (const snapshot of [undefined, new LatexDocumentState(before)]) {
        for (const { begin, end, argument } of pairs) {
          for (const target of ['tabular', 'equation*']) {
            const plan = createEnvironmentConversionPlan(before, slotRange(parts, begin).start, target, '', {}, snapshot);
            const expected = parts.slice();
            expected[begin] = expected[end] = target;
            if (target === 'equation*') expected[argument] = '';
            assert.strictEqual(applyTextEditsToString(before, plan.edits), expected.join(''), before);
          }
          for (const [source, mate] of [[begin, end], [end, begin]]) {
            const length = parts[source].length;
            const oppositeLink = { source: slotRange(parts, mate), partner: slotRange(parts, source) };
            checkNameEdit(parts, source, mate, length, 0, '*', snapshot, oppositeLink);
            const partial = checkNameEdit(parts, source, mate, 1, length - 2, 'x', snapshot);
            checkNameEdit(partial.changed, source, mate, 0, 0, 'pre', undefined, partial.link);
            const erased = checkNameEdit(parts, source, mate, 0, length, '', snapshot);
            checkNameEdit(erased.changed, source, mate, 0, 0, 'custom*', undefined, erased.link);
          }
        }
      }
    }
  }
}

function testProtectedNames() {
  for (const [left, right] of [
    ['% ', '\r\n'], ['`', '`'], ['```tex\n', '\n```'], ['<!--', '-->'],
    ['\\verb!', '!'], ['\\begin{verbatim}\n', '\n\\end{verbatim}'],
  ]) {
    for (const inner of ['\\begin{|cases}x\\end{cases}', '\\begin{cases}x\\end{|cases}']) {
      const { plan } = syncName(left + inner + right, 5, 'matrix');
      assert.deepStrictEqual(plan, { handled: false, edits: [] }, left + inner + right);
    }
  }
}

function singleEdit(plan: ConversionPlan, start: number, end: number, text: string, cursorOffset: number) {
  assert.deepStrictEqual(plan, { handled: true, edits: [{ start, end, text }], cursorOffset });
}

function testBodyPlans() {
  const prefix = '🧮 ';
  const start = prefix.length;
  const head = '\\begin{matrix}{c}\n';
  const tail = '\n\\end{matrix}';
  const nestedBody = renderTree([[], [[]]], true).parts.join('');
  for (const [body, trimmed] of [
    ['', ''], ['\n', ''], ['x', 'x'], ['\nx', 'x'], ['x\n', 'x'],
    ['\n\nx\n\n', '\nx\n'], ['\r\nx\r\n', '\r\nx\r'], [nestedBody, nestedBody],
  ]) {
    const end = start + body.length;
    const selection = createWrapEnvironmentPlan(prefix + body + ' tail', start, end, 'matrix', '{c}');
    singleEdit(selection, start, end, head + body + tail, start + head.length);
    for (const [open, close] of [
      ['$$', '$$'], ['\\[', '\\]'], ['\\begin{aligned} {c{2}\\}}', '\\end{aligned}'],
    ]) {
      const source = prefix + open + body + close + ' tail';
      const from = start + open.length;
      const to = from + body.length;
      const leading = body.startsWith('\n') ? '\n' : '';
      const trailing = body.endsWith('\n') ? '\n' : '';
      const wrapped = createWrapCurrentMathStructurePlan(source, from, 'matrix', '{c}');
      singleEdit(wrapped, from, to, leading + head + trimmed + tail + trailing, from + leading.length + head.length);
      singleEdit(createUnwrapMathStructurePlan(source, from), start, to + close.length, trimmed, start);
      if (open === '$$' || open === '\\[') {
        const converted = createEnvironmentConversionPlan(source, from, 'matrix', '{c}');
        singleEdit(converted, start, to + close.length, head + trimmed + tail, start + head.length);
      }
    }
  }

  const custom = '\\begin{custom}x\\end{custom}';
  const display = `\\[${custom}\\]`;
  const offset = display.indexOf('x');
  assert.deepStrictEqual(createEnvironmentConversionPlan(display, offset, 'custom'), { handled: false, edits: [] });
  singleEdit(createUnwrapMathStructurePlan(display, offset), 0, display.length, custom, 0);
}

testGeneratedNameSync();
testProtectedNames();
testBodyPlans();
console.log('Generated environment name pairs, tracked edits, protected names and body plans passed');
