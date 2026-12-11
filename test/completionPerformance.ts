import * as assert from 'assert';
import { readFileSync } from 'fs';
import * as path from 'path';
import { runInNewContext } from 'vm';
import { performance } from 'perf_hooks';
import { HSnippet } from '../src/hsnippet';

class Position {
  constructor(public line: number, public character: number) {}
  translate(line: number, character: number) {
    return new Position(this.line + line, this.character + character);
  }
}
class Range {
  start: Position;
  end: Position;
  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    this.start = typeof a === 'number' ? new Position(a, b as number) : a;
    this.end = typeof a === 'number' ? new Position(c!, d!) : b as Position;
  }
}
function load(relative: string, instrument = true) {
  const exports: any = {};
  const code = readFileSync(path.join(__dirname, relative), 'utf8');
  runInNewContext(
    (instrument ? 'let checks = 0; const endsWith = String.prototype.endsWith;' +
      'String.prototype.endsWith = function(...args) { checks++; return endsWith.apply(this, args); };\n' : '') +
    code + (instrument ? '\nexports.checks = () => checks; exports.reset = () => { checks = 0; };' : ''),
    { exports, require: (name: string) => {
      if (name === 'vscode') return {
        Position, Range, workspace: { getConfiguration: () => ({ get: () => 2 }) },
        CompletionItem: class { constructor(public label: string) {} },
      };
      if (name === './utils') return {
        lineRange: (character: number, position: Position) =>
          new Range(position.line, character, position.line, position.character),
      };
      throw new Error('Unexpected completion dependency: ' + name);
    } }
  );
  return exports;
}
const current = load('../src/completion.js');
const baseline = load('./reference/completion.js');
function documentAt(text: string) {
  const lines = text.split('\n');
  const position = new Position(lines.length - 1, lines[lines.length - 1].length);
  const offset = (p: Position) => lines.slice(0, p.line).reduce((sum, line) => sum + line.length + 1, 0) + p.character;
  return {
    position,
    document: {
      getText: (range: Range) => text.slice(offset(range.start), offset(range.end)),
      getWordRangeAtPosition: () => undefined,
    },
  };
}
function snippet(trigger: string | RegExp, flags: string) {
  return new HSnippet({ trigger, flags, description: 'Synthetic completion' }, () => [[], []], 0);
}
function normalize(value: any): any {
  if (Array.isArray(value)) return Array.from(value, normalize);
  return value && {
    label: value.label, trigger: value.snippet.trigger, flags: {
      automatic: value.snippet.automatic, inword: value.snippet.inword,
    }, start: [value.range.start.line, value.range.start.character],
    end: [value.range.end.line, value.range.end.character], groups: Array.from(value.groups),
  };
}
for (const text of ['', 'a', 'alpha', 'prefixalpha', '  alpha', 'x alpha', 'x\nalpha', '\u793a\u4f8b']) {
  for (const flag of ['A', 'iA', 'wA', 'bA', 'i', 'w', 'b']) {
    for (const method of ['getAutomaticCompletion', 'getCompletions']) {
      const { document, position } = documentAt(text);
      const make = () => [snippet('alphabet', flag), snippet('alpha', flag),
        snippet(/\w+$/, 'A'), snippet(/x\n(\w+)$/, 'AM'), snippet('\u793a\u4f8b', flag)];
      assert.deepStrictEqual(normalize(current[method](document, position, make())),
        normalize(baseline[method](document, position, make())), method + ': ' + text + ': ' + flag);
    }
  }
}
// The trigger starts on the second line. The configured window includes it at
// distances one and two, but not three. Captures use LF even for a CRLF file.
for (const eol of ['\n', '\r\n']) for (const distance of [1, 2, 3]) {
  const matched = ['p17', ...Array<string>(distance - 1).fill('mid'), 'qq'];
  const { document, position } = documentAt('previous' + eol + 'left ' + matched.join(eol));
  const auto = snippet(/p(\d+)\n(?:mid\n)*(q+)$/, 'AM');
  const hit = current.getAutomaticCompletion(document, position, [snippet('qq', 'w'), auto]);
  const id = `EOL=${JSON.stringify(eol)} distance=${distance}`;
  if (distance <= 2) {
    assert.strictEqual(hit.snippet, auto, id);
    assert.strictEqual(hit.label, matched.join('\n'), id);
    assert.deepStrictEqual(Array.from(hit.groups), [matched.join('\n'), '17', 'qq'], id);
    assert.deepStrictEqual([hit.range.start.line, hit.range.start.character, hit.range.end.line, hit.range.end.character],
      [1, 5, distance + 1, 2], id);
  } else {
    assert.strictEqual(hit, undefined, id);
  }
}

const { document, position } = documentAt('q');
const snippets = Array.from({ length: 1000 }, (_, i) => snippet('synthetic' + i + '_suffix', 'iA'));
current.reset();
assert.strictEqual(current.getAutomaticCompletion(document, position, snippets), undefined);
assert.ok(current.checks() <= snippets.length, 'automatic misses must not compute unused trigger prefixes');
current.reset();
assert.deepStrictEqual(normalize(current.getCompletions(document, position, snippets)), []);
assert.ok(current.checks() <= snippets.length * 2, 'manual prefixes longer than the context cannot match');
console.log('Completion/reference parity and bounded automatic prefix work passed.');

if (process.argv.includes('--benchmark')) {
  const original = load('./reference/completion.js', false);
  const optimized = load('../src/completion.js', false);
  for (const count of [1000, 10000]) {
    const candidates = Array.from({ length: count }, (_, i) => snippet('synthetic' + i + '_suffix', 'iA'));
    for (const method of ['getAutomaticCompletion', 'getCompletions']) {
      for (const [name, api] of [['baseline', original], ['current', optimized]] as const) {
        const run = () => api[method](document, position, candidates);
        for (let i = 0; i < 10; i++) run();
        const samples = [];
        for (let i = 0; i < 200; i++) {
          const start = performance.now();
          run();
          samples.push(performance.now() - start);
        }
        samples.sort((a, b) => a - b);
        console.log(JSON.stringify({ name, method, count, samples: samples.length,
          medianMs: samples[100], p95Ms: samples[189] }));
      }
    }
  }
}

async function checkCatalogs() {
  // Each entry stands in for a discovered .hsnips file. Use the real loader,
  // context classifier, provider and matcher; stop just before editing the buffer.
  const files = ['base/tex', 'profile/tex', 'base/all', 'profile/all'];
  const contents = new Map<string, string>(files.map(file => [file, ''] as const));
  const regs = [2, 0, 3, 1].map(i => ({ filePath: files[i], language: i < 2 ? 'tex' : 'all' }));
  let reload!: () => Promise<void>;
  let change!: (e: unknown) => Promise<void>;
  let provide!: (doc: unknown, cursor: Position) => any[] | undefined;
  let editor: any, auto: any, attempted: string[];
  const noop = () => {};
  const exports: any = {};
  const vscode = {
    Disposable: class {},
    window: { get activeTextEditor() { return editor; }, onDidChangeVisibleTextEditors: noop,
      onDidChangeActiveTextEditor: noop, onDidChangeTextEditorSelection: noop },
    workspace: {
      getConfiguration: () => ({ get: (key: string) => key === 'profiles.activeProfile' ? 'profile' : false }),
      onDidSaveTextDocument: noop, onDidCloseTextDocument: noop, onDidChangeConfiguration: noop,
      onDidChangeTextDocument: (f: typeof change) => { change = f; },
    },
    languages: { registerCompletionItemProvider: (_: unknown, p: { provideCompletionItems: typeof provide }) => { provide = p.provideCompletionItems; } },
    commands: { executeCommand: noop, registerTextEditorCommand: noop, registerCommand: (name: string, f: typeof reload) => {
      if (name === 'hsnips.reloadSnippets') reload = f;
    } },
  };
  runInNewContext(readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8'), {
    exports, console, setTimeout, clearTimeout, require: (name: string) => {
      if (name === 'vscode') return vscode;
      if (name === 'fs') return { existsSync: () => true, readFileSync: (file: string) => contents.get(file) };
      if (name === './utils') return { getSnippetDir: () => 'catalog' };
      if (name === './snippetProfiles') return { normalizeProfileName: (s: string) => s, getSnippetFilesForProfile: () => regs };
      if (name === './snippetManager') return { registerSnippetManager: noop };
      if (name === './completion') return {
        getCompletions: current.getCompletions,
        getAutomaticCompletion: (doc: unknown, pos: Position, list: HSnippet[]) => {
          attempted = Array.from(list, s => s.description);
          auto = current.getAutomaticCompletion(doc, pos, list);
        },
      };
      if (name === './parser' || name === './latexDocumentState') return require(path.join(__dirname, '../src', name));
      return name.startsWith('.') ? {} : require(name);
    },
  });
  exports.activate({ subscriptions: [] });
  await reload();

  const contexts = [
    { prefix: '  ', gates: ['', 't'], modes: ['', 'b', 'i', 'w'] },
    { prefix: 'note ', gates: ['', 't'], modes: ['', 'i', 'w'] },
    { prefix: 'note left.', gates: ['', 't'], modes: ['i', 'w'] },
    { prefix: '$ ', gates: ['', 'm'], modes: ['', 'i', 'w'] },
    { prefix: '$ z $ ', gates: ['', 't'], modes: ['', 'i', 'w'] },
  ];
  for (let layout = 0; layout < 12; layout++) {
    const specs = files.flatMap((file, f) => Array.from({ length: 5 }, (_, j) => ({
      file, id: `f${f}s${j}`, priority: layout === 0 ? 0 : (j + layout * f) % 3 - 1,
      trigger: ['qq', 'qqq', 'miss', 'qq', 'qqq'][(j + f + layout) % 5],
      gate: ['', 'm', 't'][(j + 2 * f + layout) % 3],
      mode: ['', 'w', 'b', 'i'][(j + f + layout) % 4], auto: (j + layout + f) % 3 !== 0,
    })));
    for (const file of files) {
      contents.set(file, specs.filter(s => s.file === file).map(s => [
        'priority ' + s.priority, `snippet ${s.trigger} "${s.id}" ${s.mode}${s.gate}${s.auto ? 'A' : ''}`, 'body', 'endsnippet',
      ].join('\n')).join('\n'));
    }
    await reload();

    // Bucket the catalog by priority. Ties keep file/declaration order, with
    // language-specific entries before all-language entries, regardless of discovery order.
    const ranked = [1, 0, -1].flatMap(rank => specs.filter(s => s.priority === rank));
    for (const { prefix, gates, modes } of contexts) for (const typed of ['q', 'qq', 'x']) {
      const text = prefix + typed + 'tail';
      const pos = new Position(0, prefix.length + typed.length);
      const doc = {
        languageId: 'tex', version: 1, uri: {},
        getText: (r?: Range) => r ? text.slice(r.start.character, r.end.character) : text,
        getWordRangeAtPosition: () => new Range(0, prefix.length, 0, text.length),
        positionAt: (offset: number) => new Position(0, offset), offsetAt: (p: Position) => p.character,
      };
      editor = { document: doc, selection: { start: pos, active: pos } };
      const start = pos.translate(0, -1);
      attempted = [];
      auto = undefined;
      await change({ document: doc, contentChanges: [{ range: new Range(start, start), rangeOffset: start.character,
        rangeLength: 0, text: typed.slice(-1) }] });
      const id = JSON.stringify({ layout, prefix, typed });
      const eligible = ranked.filter(s => gates.includes(s.gate));
      const matches = eligible.filter(s => modes.includes(s.mode) && s.trigger.startsWith(typed));
      const winner = matches.find(s => s.auto && s.trigger === typed);
      assert.deepStrictEqual(attempted, eligible.filter(s => s.auto).map(s => s.id), id);
      assert.strictEqual(auto?.snippet.description, winner?.id, id);
      const items = provide(doc, pos);
      if (winner) {
        assert.strictEqual(items, undefined, id + ': automatic expansion takes precedence');
        assert.deepStrictEqual([auto.range.start.character, auto.range.end.character], [prefix.length, pos.character], id);
      } else {
        assert.deepStrictEqual(items && Array.from(items, item => [item.detail, item.label, item.insertText,
          item.range.start.character, item.range.end.character, item.command.arguments[0].completionRange.end.character]),
        matches.map(s => [s.id, s.trigger, s.trigger, prefix.length, pos.character, prefix.length + s.trigger.length]), id);
      }
    }
  }
}
checkCatalogs().then(() => console.log('Completion: generated catalog order, context and ranges passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
