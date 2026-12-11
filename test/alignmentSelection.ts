import * as assert from 'assert';
import { readFileSync } from 'fs';
import * as path from 'path';
import { Script } from 'vm';
import type { TextEdit } from '../src/latexEdit';
import { parse } from '../src/parser';

export class Selection {
  constructor(public anchor: number, public active = anchor) {}
  get start() { return Math.min(this.anchor, this.active); }
  get end() { return Math.max(this.anchor, this.active); }
  get isEmpty() { return this.anchor === this.active; }
}
class Range { constructor(public start: number, public end: number) {} }
// The automatic-snippet fixtures are single-line buffers; here a character is also its offset.
class LinePosition {
  readonly line = 0;
  constructor(readonly character: number) {}
  translate(_line: number, delta: number) { return new LinePosition(this.character + delta); }
  valueOf() { return this.character; }
}
type Stops = { undoStopBefore: boolean; undoStopAfter: boolean };
type Timer = { ms: number; live: boolean; fire(): Promise<void> };
const extensionFile = process.env.HSNIPS_TEST_EXTENSION_JS || path.join(__dirname, '../src/extension.js');
const extension = new Script(readFileSync(extensionFile, 'utf8') +
  '\nloadSnippets = () => Promise.resolve(); exports.placeholders = SNIPPET_STACK;' +
  '\nexports.catalog = SNIPPETS_BY_LANGUAGE;' +
  '\nexports.removalCount = doc => pendingColumnRemovals.get(doc)?.tokens.size || 0;');
export const settle = () => new Promise<void>(resolve => setImmediate(resolve));

// Drives the registered listeners and commands. Only the host owns the text, undo groups,
// selections and delivery of callbacks; expected text/carets come from the individual tests.
export function createSession(initial: string, selection: Selection[], options: {
  align?: boolean; delay?: number; language?: string; rejectTab?: boolean;
  snippets?: ReturnType<typeof parse>;
} = {}) {
  let text = initial, enabled = options.align ?? true;
  const timers: Timer[] = [], writes: Stops[] = [], calls: string[] = [];
  const contexts: Record<string, boolean> = {};
  const commands = new Map<string, () => unknown>();
  const hooks: {
    beforeCommit?: () => void;
    beforeAck?: () => Promise<void>;
    measure?: () => Promise<void>;
    intercept?: (edits: TextEdit[]) => Promise<boolean>;
  } = {};
  const history = [text];
  let head = 0, openGroup = false, measurements = 0;
  let changed!: (event: unknown) => Promise<void>, selected!: (event: unknown) => void;
  let focused: (editor: unknown) => void, configured: (event: unknown) => void;
  const document = { version: 1, eol: initial.includes('\r\n') ? 2 : 1, uri: {}, languageId: options.language ?? 'latex',
    getText: (range?: Range) => range ? text.slice(range.start, range.end) : text,
    getWordRangeAtPosition: () => undefined, lineAt: () => ({ firstNonWhitespaceCharacterIndex: 0 }),
    offsetAt: (offset: number) => offset, positionAt: (offset: number) => offset };
  function notify(edits: readonly TextEdit[], reason?: number) {
    return changed({ document, reason, contentChanges: edits.map(({ start, end, text }) =>
      ({ rangeOffset: start, rangeLength: end - start, text,
        range: options.snippets && { start: new LinePosition(start), end: new LinePosition(end) } })) });
  }
  function commit(edits: TextEdit[], stops: Stops, reason?: number) {
    let right = text.length;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
      assert.ok(0 <= edit.start && edit.start <= edit.end && edit.end <= right, 'non-overlapping pre-edit ranges');
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
      right = edit.start;
    }
    document.version++;
    if (!reason) {
      history.splice(head + 1);
      if (stops.undoStopBefore || !openGroup) head++;
      history[head] = text;
      openGroup = !stops.undoStopAfter;
    }
    return notify(edits, reason);
  }
  const editor = {
    document, options: { tabSize: 4 }, selections: selection,
    get selection() { return this.selections[0]; },
    set selection(value: Selection) { this.selections = [value]; },
    revealRange() {},
    async edit(build: (builder: { replace(range: Range, value: string): void; delete(range: Range): void }) => void, stops: Stops) {
      const edits: TextEdit[] = [];
      const replace = (range: Range, value: string) => edits.push({ start: Number(range.start), end: Number(range.end), text: value });
      build({ replace, delete: range => replace(range, '') });
      writes.push({ ...stops });
      if (hooks.intercept) return hooks.intercept(edits);
      // The event need not enumerate the formatter's ranges in builder order.
      hooks.beforeCommit?.();
      await commit(edits.reverse(), stops);
      await hooks.beforeAck?.();
      return true;
    },
    async insertSnippet(snippet: { value: string }, position: LinePosition, stops: Stops) {
      await commit([{ start: position.character, end: position.character, text: snippet.value }], stops);
      return true;
    },
  };
  const register = () => ({});
  const window = { activeTextEditor: editor as typeof editor | undefined,
    onDidChangeVisibleTextEditors: register,
    onDidChangeActiveTextEditor(fn: typeof focused) { focused = fn; return {}; },
    onDidChangeTextEditorSelection(fn: typeof selected) { selected = fn; return {}; } };
  const vscode = { Range, Selection, EndOfLine: { LF: 1, CRLF: 2 }, Disposable: class {}, env: {}, window,
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
    SnippetString: class { constructor(readonly value: string) {} },
    workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) =>
      key === 'autoAlign.enabled' ? enabled : key === 'autoAlign.delayMs' ? options.delay ?? fallback : fallback }),
      onDidSaveTextDocument: register, onDidCloseTextDocument: register,
      onDidChangeTextDocument(fn: typeof changed) { changed = fn; return {}; },
      onDidChangeConfiguration(fn: typeof configured) { configured = fn; return {}; } },
    commands: { registerCommand: (id: string, fn: () => unknown) => commands.set(id, fn),
      registerTextEditorCommand: (id: string, fn: (e: typeof editor) => unknown) => commands.set(id, () => fn(editor)),
      async executeCommand(id: string, key: any, value: boolean) {
        if (id === 'setContext') contexts[key] = value;
        else calls.push(id === 'type' ? 'type:' + key.text : id);
        if (id === 'editor.action.insertTab' && options.rejectTab) throw new Error('no insertTab command');
      } }, languages: { registerCompletionItemProvider: register } };
  const exported: any = {};
  extension.runInNewContext({ exports: exported, console: { ...console, error: (error: unknown) => { throw error; } },
    setTimeout(fn: () => Promise<void>, ms: number) {
      const timer: Timer = { ms, live: true, fire() { this.live = false; return fn(); } };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer: Timer) { timer.live = false; },
    require(name: string) {
      if (name === 'vscode') return vscode;
      if (name === './snippetManager') return { registerSnippetManager() {} };
      if (name === './fontMetrics') return { getFontCharacterWidths: async () => {
        measurements++;
        await hooks.measure?.();
        return new Map();
      } };
      if (options.snippets && (name === './completion' || name === './hsnippetInstance')) {
        const api = {};
        const source = readFileSync(path.join(__dirname, '../src', name + '.js'), 'utf8');
        new Script(source).runInNewContext({ exports: api, require(dep: string) {
          if (dep === 'vscode') return vscode;
          if (dep === './dynamicRange') return { DynamicRange: Range };
          if (dep === './utils') return { getWorkspaceUri: () => '',
            lineRange: (from: number, to: LinePosition) => new Range(from, to.character),
            applyOffset: (p: LinePosition, text: string) => p.translate(0, text.length) };
          throw new Error('Unexpected snippet dependency: ' + dep);
        } });
        return api;
      }
      if (/^\.\/(latex|environmentConvert)/.test(name)) return require(path.join(__dirname, '../src', name));
      return {};
    },
  });
  exported.activate({ subscriptions: [] });
  assert.equal(typeof changed, 'function');
  assert.equal(typeof selected, 'function');
  function userChanges(edits: TextEdit[], reason?: number) {
    editor.selection = new Selection(edits[0].start + edits[0].text.length);
    return commit(edits, { undoStopBefore: true, undoStopAfter: false }, reason);
  }
  return { document, editor, calls, contexts, commands, timers, writes, hooks, notify, userChanges,
    get removalCount(): number { return exported.removalCount(document); },
    get measurements() { return measurements; },
    installSnippets() { exported.catalog.set(document.languageId, options.snippets); },
    user(start: number, end: number, value: string, reason?: number) {
      return userChanges([{ start, end, text: value }], reason);
    },
    async historyStep(step: -1 | 1) {
      assert.ok(head + step >= 0 && head + step < history.length, 'requested undo/redo group exists');
      head += step;
      openGroup = false;
      // Report the restored span, not the entire buffer: undoing a deletion can insert just one character.
      const next = history[head];
      let start = 0, end = text.length, nextEnd = next.length;
      while (start < end && start < nextEnd && text[start] === next[start]) start++;
      while (end > start && nextEnd > start && text[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
      const delta = { start, end, text: next.slice(start, nextEnd) };
      await commit([delta], { undoStopBefore: true, undoStopAfter: true }, step < 0 ? 1 : 2);
      return delta;
    },
    select(selections: Selection[], kind?: number) {
      editor.selections = selections;
      selected({ textEditor: editor, selections, kind });
    },
    focus(on: boolean) { window.activeTextEditor = on ? editor : undefined; focused(window.activeTextEditor); },
    switchEditor() {
      window.activeTextEditor = { ...editor, document: { ...document, uri: {} } };
      focused(window.activeTextEditor);
    },
    align(on: boolean) { enabled = on; configured({ affectsConfiguration: (key: string) => key === 'hsnips.autoAlign' }); },
    placeholder(nextPlaceholder: () => boolean) {
      exported.placeholders.unshift({ editor, nextPlaceholder, range: { contains: () => true }, update() {} });
    },
    async command(id: string) { assert.ok(commands.has(id), id + ' registered'); await commands.get(id)!(); },
  };
}

const initial = '\\begin{matrix}\n  a&b \\\\\n  longer&c \\\\\n\\end{matrix}';
const insertAt = initial.indexOf('a&') + 1;
async function check(navigate: boolean) {
  const offset = insertAt + 1;
  const s = createSession(initial, [new Selection(insertAt)]);
  let finish: (() => void) | undefined;
  s.hooks.beforeAck = () => {
    // Model native right affinity when spaces are inserted exactly at the caret.
    s.select([new Selection(s.document.getText().indexOf('&'))]);
    return new Promise<void>(resolve => { finish = resolve; });
  };
  await s.user(insertAt, insertAt, 'x');
  const running = s.timers[0].fire();
  await settle();
  assert.equal(typeof finish, 'function');
  if (navigate) await s.command('hsnips.smartTab');
  const expected = navigate ? s.document.getText().indexOf('& b') + 2 : offset;
  if (navigate) assert.equal(s.editor.selection.active, expected);
  else assert.notEqual(s.editor.selection.active, expected, 'the ordinary control must actually require caret correction');
  finish!();
  await running;
  assert.equal(s.editor.selection.active, expected, 'late alignment acknowledgement must not undo Tab navigation');
}

async function invalidationTraces() {
  for (const phase of ['timer', 'measurement']) {
    for (const event of ['dirty', 'selection', 'type', 'undo', 'redo', 'switch-back', 'off-on']) {
      const replay = `${phase} -> ${event} -> deliver`;
      const s = createSession(initial, [new Selection(insertAt)]);
      await s.user(insertAt, insertAt, 'x');
      const [timer] = s.timers;
      assert.strictEqual(timer.ms, 500, replay);
      let finish: (() => void) | undefined, running: Promise<void> | undefined;
      if (phase === 'measurement') {
        s.hooks.measure = () => new Promise(resolve => { finish = resolve; });
        running = timer.fire();
        assert.ok(finish, replay);
      }
      if (event === 'dirty') await s.notify([]);
      if (event === 'selection') s.select([new Selection(insertAt)], 2);
      if (event === 'type') await s.user(insertAt + 1, insertAt + 1, 'y');
      if (event === 'undo' || event === 'redo') await s.user(insertAt + 1, insertAt + 1, '\n  ', event === 'undo' ? 1 : 2);
      if (event === 'switch-back') { s.focus(false); s.focus(true); }
      if (event === 'off-on') { s.align(false); s.align(true); }
      const beforeDelivery = s.document.getText();
      finish?.();
      await (running ?? timer.fire()); // even a cancelled callback may already have been posted
      const current = event === 'dirty' || event === 'selection';
      assert.equal(s.measurements, Number(current || phase === 'measurement'), replay);
      assert.equal(s.writes.length, Number(current), replay);
      assert.equal(s.document.getText(), current ? initial.replace('a&b', 'ax     & b').replace('longer&c', 'longer & c') : beforeDelivery, replay);
      assert.equal(s.timers.filter(t => t.live).length, Number(event === 'type'), replay);
      if (event === 'type') {
        s.hooks.measure = undefined;
        await s.timers[1].fire();
        assert.ok(s.document.getText().includes('axy    & b'), replay + ': the newer request still owns the table');
      }
    }
  }
}

async function writeReceiptTraces() {
  for (const receipt of ['accepted-first', 'event-first', 'refused-first']) {
    for (const change of ['exact', 'offset', 'length', 'text', 'subset', 'later-version']) {
      const replay = `formatter / ${receipt} / ${change}`;
      const s = createSession(initial, [new Selection(insertAt)]);
      await s.user(insertAt, insertAt, 'x');
      let release!: (applied: boolean) => void;
      let proposed: TextEdit[] = [];
      s.hooks.intercept = edits => new Promise(resolve => { proposed = edits; release = resolve; });
      const running = s.timers[0].fire();
      await settle();
      assert.ok(proposed.length >= 2, replay + ': needs a real batch');
      if (receipt !== 'event-first') {
        release(receipt === 'accepted-first');
        await running;
      }
      await s.notify([]); // a dirty notification must not consume the expected write
      const edits = proposed.map(edit => ({ ...edit })).sort((a, b) => a.start - b.start);
      const first = edits[0];
      if (change === 'offset') { first.start--; first.end--; }
      if (change === 'length') first.end++;
      if (change === 'text') first.text += ' ';
      if (change === 'subset') edits.pop();
      if (change === 'later-version') s.document.version++;
      await s.userChanges(edits.reverse());
      if (receipt === 'event-first') { release(change === 'exact'); await running; }
      const own = receipt !== 'refused-first' && change === 'exact';
      assert.deepStrictEqual(s.timers.filter(t => t.live).map(t => t.ms), own ? [] : [500], replay);
    }
  }
}

export async function automaticSnippetHistory() {
  for (const trigger of ['qq', 'αq']) for (const [prefix, suffix] of [['', ''], ['left ', ' right']]) {
    const short = prefix + trigger.slice(0, -1), at = short.length;
    const snippets = parse(`snippet ${trigger} "history" A\nZ\nendsnippet`);
    for (const restore of [-1, 1] as const) {
      const undo = restore === -1, replay = `${JSON.stringify([prefix, trigger, suffix])} / ${undo ? 'undo deletion' : 'redo insertion'}`;
      const s = createSession(short + (undo ? 'q' : '') + suffix, [new Selection(at + Number(undo))], { snippets });
      if (undo) {
        s.installSnippets();
        await s.user(at, at + 1, ''); // Backspace the final q from an existing trigger.
      } else {
        await s.user(at, at, 'q'); // Create a redoable literal insertion before loading the snippet.
        await s.historyStep(-1);
        s.installSnippets();
      }
      for (let cycle = 0; cycle < 2; cycle++) {
        const delta = await s.historyStep(restore);
        assert.deepStrictEqual(delta, { start: at, end: at, text: 'q' }, replay + ': one restored character');
        await settle();
        assert.strictEqual(s.document.getText(), prefix + trigger + suffix, replay + ': replay restores the literal trigger');
        assert.strictEqual(s.writes.length, 0, replay + ': no expansion edit');
        await s.historyStep(undo ? 1 : -1);
        assert.strictEqual(s.document.getText(), short + suffix, replay);
      }
      await s.user(at, at, 'q'); // Same range and text as the restore, this time an actual keystroke.
      await settle();
      assert.strictEqual(s.document.getText(), prefix + 'Z' + suffix, replay + ': typing must still expand');
    }
  }
}
if (require.main === module) void (async () => {
  await check(false);
  await check(true);
  await invalidationTraces();
  await writeReceiptTraces();
  await automaticSnippetHistory();
  console.log('Alignment caret restoration: ordinary edits and Tab during delayed acknowledgement passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
