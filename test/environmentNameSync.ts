import * as assert from 'assert';
import { createEnvironmentNameSyncPlan, EnvironmentNameLink } from '../src/environmentConvert';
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
