import * as assert from 'assert';
import { createSession, Selection as Caret, settle } from './alignmentSelection';

type Gesture = 'typing' | 'switch' | 'moveMouse' | 'moveKeyboard' | 'tab';
type Step = Gesture | 'own' | 'ack';
async function check(kind: 'direct' | 'recovery', steps: Step[]) {
  const marked = '\\begin{tabular}{lc}\n a & b & c \\\\\n d|\n\\end{tabular}';
  const offset = marked.indexOf('|'), before = marked.replace('|', '');
  const s = createSession(before, [new Caret(offset)]);
  const afterEnter = '\\begin{tabular}{lcl}\n a & b & c \\\\\n d & & \\\\\n  & & \n\\end{tabular}';
  const caret = afterEnter.indexOf('\n  & &') + 2;
  const replay = `${kind} / ${steps.join(' -> ')}`;
  let finish: (() => void) | undefined, endMeasurement: (() => void) | undefined;
  let reveals = 0;
  s.editor.revealRange = () => { reveals++; };
  s.hooks.measure = () => new Promise(resolve => { endMeasurement = resolve; });
  s.hooks.beforeAck = () => {
    // The document change can arrive before the edit acknowledgement.
    s.select([new Caret(s.document.getText().indexOf('\n\\end{tabular}'))]);
    s.hooks.beforeAck = undefined;
    return new Promise(resolve => { finish = resolve; });
  };
  const running = kind === 'recovery' ? s.user(offset, offset, '\n') : s.command('hsnips.smartEnter');
  await settle();
  assert.equal(typeof finish, 'function', replay);
  assert.equal(s.document.getText(), afterEnter, replay);
  const [editOptions] = s.writes;
  assert.strictEqual(editOptions?.undoStopBefore, kind === 'direct', 'direct Enter starts an undo step; recovery joins native Enter');
  assert.strictEqual(editOptions?.undoStopAfter, false, 'Enter leaves its undo step open for pending alignment');
  let current = true, expectedCaret = afterEnter.indexOf('\n\\end{tabular}'), expectedText = afterEnter, expectedReveals = 0;
  for (const step of steps) {
    if (step === 'ack') {
      finish!();
      await running;
      if (current) { expectedCaret = caret; expectedReveals++; }
    } else if (step === 'own') {
      s.select(s.editor.selections); // another host notification, not a new user intent
    } else {
      current = false;
      if (step === 'typing') {
        await s.user(caret, caret, 'n');
        expectedText = afterEnter.slice(0, caret) + 'n' + afterEnter.slice(caret);
        expectedCaret = caret + 1;
      } else if (step === 'tab') {
        s.select([new Caret(caret)]);
        await s.command('hsnips.smartTab');
        expectedCaret = afterEnter.indexOf('&', caret) + 2;
        expectedReveals++;
      } else {
        if (step === 'switch') {
          s.editor.selection = new Caret(0);
          s.switchEditor();
        } else s.select([new Caret(0)], step === 'moveMouse' ? 2 : 1);
        expectedCaret = 0;
      }
    }
    assert.equal(s.document.getText(), expectedText, replay);
    assert.equal(s.editor.selection.active, expectedCaret, `${replay}: late completion must preserve the newer selection`);
    assert.equal(reveals, expectedReveals, `${replay}: stale completion must not reveal an editor`);
  }
  s.align(false);
  endMeasurement?.();
  await settle();
}

async function undoTraces() {
  // All legal four-step undo/redo walks from state 2 on [before key, after key, after typing].
  const walks: number[][] = [];
  function walk(head: number, steps: number[]) {
    if (steps.length === 4) { walks.push(steps); return; }
    if (head > 0) walk(head - 1, [...steps, -1]);
    if (head < 2) walk(head + 1, [...steps, 1]);
  }
  walk(2, []);
  for (const key of ['Tab', 'Enter', 'native Enter']) for (const align of [false, true]) {
    const tab = key === 'Tab';
    const input = tab ? ['\\begin{tabular}{ll}', '  key & value \\\\', '  |\\\\', '\\end{tabular}'] :
      ['\\begin{tabular}{lc}', '  a & b & c \\\\', '  d|', '\\end{tabular}'];
    const output = tab ? [input[0], input[1], align ? '      & |      \\\\' : '   & |\\\\', input[3]] :
      [align ? '\\begin{tabular}{lcl}' : input[0], input[1], align ? '  d &   &   \\\\' : '  d \\\\',
        align ? '  |  &   & ' : '  |', input[3]];
    for (const eol of ['\n', '\r\n']) for (const steps of walks) {
      const replay = `${key}/${align}/${JSON.stringify(eol)}/${steps}`;
      const start = input.join(eol), end = output.join(eol), offset = start.indexOf('|'), caret = end.indexOf('|');
      const states = [start.replace('|', ''), end.replace('|', ''), end.replace('|', 'Q')];
      const s = createSession(states[0], [new Caret(offset)], { align, delay: 10000 });
      if (key === 'native Enter') await s.user(offset, offset, eol + '\t');
      else await s.command(tab ? 'hsnips.smartTab' : 'hsnips.smartEnter');
      await settle();
      assert.deepStrictEqual(s.timers.map(t => t.ms), tab && align ? [10000] : [], replay + ': Enter never waits for idle');
      if (tab && align) await s.timers[0].fire();
      assert.strictEqual(s.document.getText(), states[1], replay);
      assert.strictEqual(s.editor.selection.active, caret, replay + ': first insertion point');
      const stops = [{ undoStopBefore: key !== 'native Enter', undoStopAfter: !align }];
      if (align) stops.push({ undoStopBefore: false, undoStopAfter: false });
      assert.deepStrictEqual(s.writes, stops, replay);
      await s.user(caret, caret, 'Q');
      assert.strictEqual(s.document.getText(), states[2], replay);
      const posted = s.timers.filter(t => t.live);
      assert.strictEqual(posted.length, Number(align), replay);
      let head = 2;
      for (const step of steps) {
        await s.historyStep(step < 0 ? -1 : 1);
        for (const timer of posted.splice(0)) await timer.fire();
        head += step;
        assert.strictEqual(s.document.getText(), states[head], replay + `: history[${head}]`);
        assert.deepStrictEqual(s.writes, stops, replay + ': no write-back on undo/redo');
        assert.ok(!s.timers.some(t => t.live), replay);
      }
    }
  }
}

async function nativeEnterEligibility() {
  const rows = ['  ax', '  by'];
  for (const eol of ['\n', '\r\n']) for (const count of [1, 2]) for (const replaced of [0, 1]) {
    for (const tail of ['\t', '\tZ']) for (const reason of [undefined, 1, 2]) {
      const replay = JSON.stringify({ eol, count, replaced, tail, reason });
      const delimit = (body: string[]) => ['\\begin{gather}', ...body, '\\end{gather}'].join(eol);
      const before = delimit(rows);
      const changes = rows.slice(0, count).map(row => {
        const end = before.indexOf(row) + row.length;
        return { start: end - replaced, end, text: eol + tail };
      });
      const s = createSession(before, [new Caret(changes[0].start)]);
      await s.userChanges(changes, reason);
      const recover = count === 1 && replaced === 0 && tail === '\t' && reason === undefined;
      const expected = rows.flatMap((row, index) => index >= count ? [row] : recover ? [row + ' \\\\', '  '] :
        [row.slice(0, row.length - replaced), tail]);
      assert.strictEqual(s.document.getText(), delimit(expected), replay);
      assert.strictEqual(s.writes.length, Number(recover), replay);
      assert.strictEqual(s.timers.length, 0, replay + ': gather is a row-break, not an alignment environment');
    }
  }
  const text = '\\begin{matrix}\n  x\n\\end{matrix}', at = text.indexOf('  x') + 3;
  for (const selections of [[new Caret(at, at - 1)], [new Caret(at), new Caret(at - 1)]]) {
    const s = createSession(text, selections);
    await s.command('hsnips.smartEnter');
    assert.deepStrictEqual(s.calls, ['type:\n']);
    assert.strictEqual(s.writes.length, 0, 'ranged or multiple selections delegate the whole Enter to the editor');
  }
}

async function main() {
  const failures: unknown[] = [];
  for (const kind of ['direct', 'recovery'] as const) {
    for (const interaction of ['none', 'typing', 'switch', 'moveMouse', 'moveKeyboard'] as const) {
      try { await check(kind, interaction === 'none' ? ['ack'] : [interaction, 'ack']); }
      catch (error) { failures.push(error); console.error(error); }
    }
    for (const gesture of ['typing', 'switch', 'moveMouse', 'moveKeyboard', 'tab'] as const) {
      for (let ack = 0; ack < 3; ack++) for (let own = 0; own < 3; own++) {
        if (own === ack) continue;
        const steps: Step[] = [gesture, gesture, gesture];
        steps[ack] = 'ack';
        steps[own] = 'own';
        await check(kind, steps);
      }
    }
  }
  await undoTraces();
  await nativeEnterEligibility();
  assert.equal(failures.length, 0, 'Enter selection restoration checks failed');
  console.log('Enter caret restoration: current/late edits, own notifications, mouse/keyboard moves and undo options passed.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
