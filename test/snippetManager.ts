import * as assert from 'assert';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import * as path from 'path';
import { runInNewContext } from 'vm';
import { parseSnippetDocument, hashText } from '../src/snippetDocument';
class Element {
  children:Element[]=[];textContent='';value='';disabled=false;checked=false;style:any={};classList={add(){},contains(){return false;}};className='';type='';writes=0;
  oninput?:()=>void;onclick?:()=>void;onchange?:()=>void;
  set innerHTML(_v:string){this.children=[];this.writes++;} append(...e:Element[]){this.children.push(...e);} appendChild(e:Element){this.children.push(e);} focus(){} setSelectionRange(){} get options(){return this.children;}
  querySelector(selector:string):Element|undefined{return this.children.find(e=>selector==='h2'&&e.type==='h2')||this.children.map(e=>e.querySelector(selector)).find(Boolean);}
}
const filePath='synthetic.tex.hsnips',source='snippet sample\nbody\nendsnippet\n';
let diskContent=source,diskMtime=42,diskWrites=0,openDirty=false;
let openPath = filePath;
const managerCode = readFileSync(process.env.HSNIPS_TEST_MANAGER_JS || path.join(__dirname, '../src/snippetManager.js'), 'utf8');
const exported:any={};
runInNewContext(managerCode+'\nexports.testing={getHtml,analyzeSnippetDocument,writeSnippetDocument};',{exports:exported,console,require:(name:string)=>{
  if(name==='vscode')return {Uri:{joinPath:(...parts:any[])=>parts.join('/')},workspace:{get textDocuments(){return [{uri:{fsPath:openPath},isDirty:openDirty}];}}};
  if(name==='fs')return {readFileSync:()=>diskContent,statSync:()=>({mtimeMs:diskMtime}),writeFileSync:(_p:string,c:string)=>{diskContent=c;diskWrites++;}};
  if(name==='./utils'||name==='./snippetProfiles')return {};
  return name.startsWith('.')?require(path.join(__dirname,'../src',name)):require(name);
}});
const api=exported.testing,doc={...parseSnippetDocument(source,filePath,'tex'),mtimeMs:42};
const html=api.getHtml({asWebviewUri:(uri:string)=>uri,cspSource:'synthetic'},'extension',[doc]);
const elements=new Map<string,Element>();const el=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
const timers=new Map<number,()=>void>();let timerId=0;let receive:(event:any)=>void=()=>{};const messages:any[]=[];
function mount(markup: string) {
  elements.clear();
  timers.clear();
  messages.length = 0;
  const script = Array.from(markup.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), m => m[1]).find(s => s.includes('acquireVsCodeApi'))!;
  runInNewContext(script, {
    acquireVsCodeApi: () => ({ postMessage: (m: any) => messages.push(m) }),
    document: { getElementById: el, createElement: (tag: string) => { const e = new Element(); e.type = tag; return e; } },
    window: { addEventListener: (_: string, cb: typeof receive) => { receive = cb; } },
    setTimeout: (cb: () => void) => { timers.set(++timerId, cb); return timerId; },
    clearTimeout: (id: number) => timers.delete(id), console,
  });
}
mount(html);
function clickReload() {
  el('reload').onclick!();
  const request = messages[messages.length - 1];
  assert.strictEqual(request.type, 'reload');
  return request;
}
function loadFixture(documents: any[]) {
  const { requestId } = clickReload();
  receive({ data: { type: 'state', requestId, state: { documents } } });
}
const flush=()=>{const callbacks=[...timers.values()];timers.clear();callbacks.forEach(cb=>cb());};
const deliver=(r:any)=>receive({data:{type:'documentAnalyzed',requestId:r.requestId,document:api.analyzeSnippetDocument(r)}});
const edit=(text:string)=>{el('fallbackEditor').value=text;el('fallbackEditor').oninput!();};
const initialListWrites=el('snippetList').writes;
const initialInspectorWrites=el('inspector').writes;
const firstEdit=source.replace('body','one');
edit(firstEdit);
assert.strictEqual(el('snippetList').writes,initialListWrites,'input must not rebuild snippet list');
assert.strictEqual(el('inspector').writes,initialInspectorWrites,'input must not rebuild inspector');
assert.strictEqual(el('deleteSnippet').disabled,true,'stale ranges disable Delete immediately');
assert.strictEqual(el('save').disabled,false,'dirty document enables Save');
assert.ok(el('fileSelect').options[0].textContent.startsWith('* '));
assert.ok(el('inspector').querySelector('h2')!.textContent.endsWith(' *'));
flush(); const oldRequest=messages[messages.length-1];
edit(source.replace('body','two')); flush(); const currentRequest=messages[messages.length-1];
assert.ok(currentRequest.requestId>oldRequest.requestId);
deliver(oldRequest);
assert.strictEqual(el('snippetList').writes,initialListWrites,'obsolete request ignored');
receive({data:{type:'documentAnalyzed',requestId:currentRequest.requestId,document:api.analyzeSnippetDocument(oldRequest)}});
assert.strictEqual(el('snippetList').writes,initialListWrites,'mismatched content ignored');
deliver(currentRequest);
assert.strictEqual(el('snippetList').writes,initialListWrites+1,'fresh analysis refreshes results');
assert.strictEqual(el('deleteSnippet').disabled,false);
assert.strictEqual(el('save').disabled,false,'analysis keeps dirty flag');
el('save').onclick!(); const saveRequest=messages[messages.length-1];
assert.strictEqual(saveRequest.type,'saveDocument');
assert.strictEqual(saveRequest.documentHash,hashText(source),'analysis retains saved version hash');
assert.strictEqual(saveRequest.mtimeMs,42);
edit(source.replace('body','during save'));
assert.strictEqual(el('save').disabled,true,'typing during save cannot start another save');
receive({data:{type:'error',requestId:saveRequest.requestId,message:'synthetic conflict'}});
assert.strictEqual(el('save').disabled,false);
const successful={...saveRequest,content:firstEdit};
api.writeSnippetDocument(successful);
assert.strictEqual(diskWrites,1);
assert.throws(()=>api.writeSnippetDocument({...successful,documentHash:'wrong'}));
assert.throws(()=>api.writeSnippetDocument({...successful,documentHash:undefined,mtimeMs:41}));
openDirty=true;
assert.throws(()=>api.writeSnippetDocument({...successful,documentHash:hashText(diskContent)}));
assert.strictEqual(diskWrites,1,'conflicts never write');
console.log('Manager input, freshness, dirty/save controls and disk conflict checks passed.');

// The user edits A, B, A. Each debounce fires before the following edit, but its
// response may arrive at any later step (including between an edit and its timer).
const timeline = ['edit0', 'send0', 'edit1', 'send1', 'edit2', 'send2'];
function* schedules(next = 0, pending: string[] = [], steps: string[] = []): Generator<string[]> {
  if (next === timeline.length && !pending.length) yield steps;
  if (next < timeline.length) {
    const step = timeline[next];
    const ready = step.startsWith('send') ? [...pending, 'recv' + step.slice(-1)] : pending;
    yield* schedules(next + 1, ready, [...steps, step]);
  }
  for (const reply of pending) {
    yield* schedules(next, pending.filter(other => other !== reply), [...steps, reply]);
  }
}

const drafts = ['A', 'B', 'A'].map(body => source.replace('body', body));
const baseHash = createHash('sha256').update(source).digest('hex');
const initial = JSON.stringify(api.analyzeSnippetDocument({ filePath, content: source, mtimeMs: 42 }));
let caseNumber = 0;
for (const steps of schedules()) {
  for (let saveAt = 0; saveAt < steps.length; saveAt++, caseNumber++) {
    const trace = `${steps.join(',')} save after ${saveAt + 1} (case ${caseNumber})`;
    diskContent = source;
    diskMtime = 42;
    diskWrites = 0;
    loadFixture([JSON.parse(initial)]);
    const requests: any[] = [];
    let latest = -1, draft = source, fresh = true, submitted = '', save: any;
    for (const [index, step] of steps.entries()) {
      const revision = Number(step.slice(-1));
      if (step.startsWith('edit')) {
        draft = drafts[revision];
        edit(draft);
        fresh = false;
      } else if (step.startsWith('send')) {
        const before = messages.length;
        flush();
        assert.strictEqual(messages.length, before + 1, trace);
        const request = messages[before];
        assert.deepStrictEqual([request.type, request.filePath, request.content, request.documentHash, request.mtimeMs],
          ['analyzeDocument', filePath, draft, baseHash, 42], trace);
        requests.push(request);
        latest = revision;
      } else {
        const accept = revision === latest && drafts[revision] === draft;
        const before = el('snippetList').writes;
        deliver(requests[revision]);
        assert.strictEqual(el('snippetList').writes - before, Number(accept), trace);
        if (accept) fresh = true;
      }
      if (index === saveAt) {
        assert.strictEqual(el('save').disabled, false, trace);
        el('save').onclick!();
        save = messages[messages.length - 1];
        submitted = draft;
        assert.deepStrictEqual([save.type, save.filePath, save.content, save.documentHash, save.mtimeMs],
          ['saveDocument', filePath, submitted, baseHash, 42], trace);
      }
      assert.strictEqual(el('fallbackEditor').value, draft, trace);
      assert.strictEqual(el('deleteSnippet').disabled, !fresh, trace);
      assert.strictEqual(el('save').disabled, index >= saveAt, trace);
      assert.strictEqual(diskWrites, 0, trace);
    }

    // Intervene after the request was captured, before the host handles it.
    const legacy = Math.floor(caseNumber / 12) % 2 === 1;
    const bytesChanged = caseNumber % 2 !== 0;
    // A legacy mtime-only request cannot distinguish equal-time byte replacements.
    const timeChanged = Math.floor(caseNumber / 2) % 2 !== 0 || (legacy && bytesChanged);
    const dirty = Math.floor(caseNumber / 4) % 3; // clean, this editor dirty, unrelated editor dirty
    openPath = dirty === 2 ? 'other.hsnips' : '.' + path.sep + filePath;
    openDirty = dirty !== 0;
    if (bytesChanged) diskContent = source.replace('body', 'external');
    if (timeChanged) diskMtime++;
    const before = diskContent;
    const guardedSave = legacy ? { ...save, documentHash: undefined } : save;
    const conflict = dirty === 1 || (legacy ? timeChanged : bytesChanged);
    if (conflict) {
      assert.throws(() => api.writeSnippetDocument(guardedSave), /unsaved changes|changed on disk/, trace);
      receive({ data: { type: 'error', requestId: save.requestId, message: 'conflict' } });
      assert.strictEqual(el('save').disabled, false, trace);
      assert.strictEqual(el('fallbackEditor').value, draft, trace);
    } else {
      api.writeSnippetDocument(guardedSave);
    }
    assert.strictEqual(diskWrites, conflict ? 0 : 1, trace);
    assert.strictEqual(diskContent, conflict ? before : submitted, trace);
    if (!conflict && submitted === draft) {
      const saved = api.analyzeSnippetDocument({ filePath, content: diskContent, mtimeMs: diskMtime });
      receive({ data: { type: 'state', requestId: save.requestId, savedHash: saved.savedHash, state: { documents: [saved] } } });
      const writes = el('snippetList').writes;
      deliver(requests[latest]);
      assert.strictEqual(el('snippetList').writes, writes, trace + ': reply predates refresh');
      assert.strictEqual(el('save').disabled, true, trace);
      assert.strictEqual(el('fallbackEditor').value, submitted, trace);
    }
  }
}
assert.strictEqual(caseNumber, 252, '28 legal analysis schedules × 9 save points');

const paths = [filePath, 'peer.hsnips'];
const selectFile = (i: number) => {
  el('fileSelect').value = paths[i];
  el('fileSelect').onchange!();
};
for (const first of [0, 1]) for (const replied of [0, 1]) for (const active of [0, 1]) {
  const saved = paths.map((p, i) => api.analyzeSnippetDocument({ filePath: p, content: source + '# ' + i, mtimeMs: i }));
  const edited = paths.map(p => source.replace('body', 'draft of ' + p));
  loadFixture(saved);
  const start = messages.length;
  for (const i of [first, 1 - first]) {
    selectFile(i);
    edit(source.replace('body', 'superseded'));
    edit(edited[i]);
  }
  selectFile(active);
  flush();
  const pending = messages.slice(start);
  const id = JSON.stringify({ first, replied, active });
  assert.strictEqual(pending.length, 2, id);
  const fresh = new Set<number>();
  for (const i of [replied, 1 - replied]) {
    const r = pending.find(request => request.filePath === paths[i]);
    const hash = createHash('sha256').update(source + '# ' + i).digest('hex');
    assert.ok(r, id);
    assert.deepStrictEqual([r.content, r.documentHash, r.mtimeMs], [edited[i], hash, i], id);
    deliver(r);
    fresh.add(i);
    assert.strictEqual(el('fallbackEditor').value, edited[active], id);
    assert.strictEqual(el('deleteSnippet').disabled, !fresh.has(active), id);
  }
  selectFile(1 - active);
  assert.strictEqual(el('deleteSnippet').disabled, false, id);
  assert.strictEqual(el('fallbackEditor').value, edited[1 - active], id);
}

const cards = [
  { trigger: 'x', label: 'first', flags: 'Am', body: 'α', regex: false },
  { trigger: 'x', label: 'second', flags: 'A', body: '$1', regex: false },
  { trigger: 'x', label: 'manual', flags: 't', body: 'third', regex: false },
  { trigger: 'x', label: 'pattern', flags: 'Aw', body: 'pattern', regex: true },
  { trigger: 'y', label: 'computed', flags: 'm', body: '``rv=1;``', regex: false },
  { trigger: 'y', label: 'only auto y', flags: 'A', body: 'y', regex: false },
  { trigger: 'z', label: 'plain', flags: '', body: 'clean', regex: false },
];
const filters = ['Issues', 'Duplicates', 'Automatic', 'Math', 'Dynamic', 'Regex'];
for (const eol of ['\n', '\r\n']) {
  for (const trailing of ['', eol]) {
    let content = '# source' + eol;
    const rows = cards.map((c, i) => {
      const start = content.length;
      const priority = i % 2;
      if (priority) content += 'priority 1' + eol + eol;
      const header = content.length;
      const startLine = content.split('\n').length - 1;
      const trigger = c.regex ? '`' + c.trigger + '`' : c.trigger;
      content += [`snippet ${trigger} "${c.label}" ${c.flags}`, c.body, 'endsnippet'].join(eol);
      content += i + 1 === cards.length ? trailing : eol;
      const dynamic = c.body.includes('``');
      const simple = !c.regex && !dynamic;
      const duplicate = cards.filter(s => !s.regex && s.trigger === c.trigger);
      const warnings: string[] = [];
      if (duplicate.length > 1 && !c.regex) warnings.push(`Duplicate trigger "${c.trigger}".`);
      if (!c.regex && c.flags.includes('A') && duplicate.filter(s => s.flags.includes('A')).length > 1) {
        warnings.push(`Multiple automatic snippets use trigger "${c.trigger}".`);
      }
      return { id: `${filePath}:${header}`, start, end: content.length, startLine, priority, simple, warnings,
        matches: [!simple || !!warnings.length, !!warnings.length, c.flags.includes('A'), c.flags.includes('m'), dynamic, c.regex] };
    });
    const view = api.analyzeSnippetDocument({ filePath, content, documentHash: baseHash, mtimeMs: 42 });
    assert.strictEqual(view.savedHash, baseHash);
    assert.strictEqual(view.contentHash, createHash('sha256').update(content).digest('hex'));
    for (const [i, row] of rows.entries()) {
      const item = view.snippets[i];
      const c = cards[i];
      assert.deepStrictEqual([item.id, item.trigger, item.description, item.flags, item.priority, item.body,
        item.filePath, item.startLine, item.endLine, item.sourceStart, item.sourceEnd, item.isSimple, item.isRegex, item.isDynamic],
      [row.id, c.trigger, c.label, c.flags, row.priority, c.body,
        filePath, row.startLine, row.startLine + 2, row.start, row.end, row.simple, c.regex, row.matches[4]]);
      assert.deepStrictEqual(Array.from(item.diagnostics.filter((d: any) => d.severity === 'warning'), (d: any) => d.message), row.warnings);
    }
    loadFixture([view]);
    for (let mask = 0; mask < 1 << filters.length; mask++) {
      filters.forEach((name, bit) => el('filter' + name).checked = Boolean(mask & (1 << bit)));
      el('filter' + filters[mask % filters.length]).onchange!();
      const expected = cards.filter((_, i) => rows[i].matches.every((matches, bit) => !(mask & (1 << bit)) || matches));
      assert.deepStrictEqual(el('snippetList').children.map(row => row.children[1].textContent), expected.map(c => c.label), `mask=${mask}`);
      if (mask === 0) {
        for (const [i, card] of cards.entries()) {
          el('snippetList').children[i].onclick!();
          const flags = el('snippetList').children[i].children[0].children[1];
          assert.strictEqual(flags.type, 'span');
          assert.deepStrictEqual(flags.children.map(b => b.textContent), [card.flags || '-', 'p' + rows[i].priority,
            card.regex ? 'regex' : '', rows[i].matches[4] ? 'dynamic' : ''].filter(Boolean));
          const detail = el('inspector').children.slice(-1)[0];
          assert.strictEqual(detail.children[2].type, 'div');
          assert.deepStrictEqual(detail.children[2].children.map(b => b.textContent), [card.flags || 'no flags',
            card.regex ? 'regex' : 'literal', rows[i].matches[4] ? 'dynamic' : 'static', rows[i].simple ? 'simple' : 'complex']);
          assert.strictEqual(detail.children[3].textContent, card.body);
        }
      }
    }
  }
}
console.log('Manager: 252 analysis/save schedules, two-file debounce and all 64 filter masks passed.');

async function checkSaveConfirmations() {
  // Connect the real registered host handler to the HTML script above. Hold the
  // outgoing state until after typing; never manufacture a save acknowledgement.
  const disk = new Map<string, { text: string; time: number }>();
  let writes = 0;
  let open!: () => Promise<void>;
  let toHost!: (m: any) => Promise<void>;
  const replies: any[] = [];
  let dispose!: () => void;
  const makePanel = () => ({
    reveal() {}, onDidDispose: (f: () => void) => { dispose = f; }, webview: {
      asWebviewUri: String, cspSource: 'test', html: '',
      onDidReceiveMessage: (f: typeof toHost) => { toHost = f; },
      postMessage: (m: any) => replies.push(m),
    },
  });
  let panel!: ReturnType<typeof makePanel>;
  const host: any = {};
  runInNewContext(managerCode, { exports: host, console, require: (name: string) => {
    if (name === 'vscode') return {
      Uri: { joinPath: (...parts: string[]) => parts.join('/') }, ViewColumn: { One: 1 },
      workspace: { textDocuments: [], onDidChangeConfiguration() {} },
      window: { createWebviewPanel: () => (panel = makePanel()) },
      commands: { registerCommand: (_: string, f: typeof open) => { open = f; } },
    };
    if (name === 'fs') return { existsSync: () => true, readFileSync: (p: string) => {
      const entry = disk.get(p);
      if (!entry) throw new Error('File not found: ' + p);
      return entry.text;
    },
      statSync: (p: string) => ({ mtimeMs: disk.get(p)!.time }),
      writeFileSync: (p: string, text: string) => { disk.set(p, { text, time: (disk.get(p)?.time ?? 0) + 1 }); writes++; },
    };
    if (name === './utils') return { getSnippetDir: () => 'test' };
    if (name === './snippetProfiles') return { getSnippetFilesForProfile: () => Array.from(disk.keys(), filePath => ({ filePath, language: 'tex', scope: 'base' })) };
    return name.startsWith('.') ? require(path.join(__dirname, '../src', name)) : require(name);
  } });
  host.registerSnippetManager({ subscriptions: [], extensionUri: 'test' }, async () => {}, () => '');
  const reset = () => {
    disk.clear();
    paths.forEach((p, i) => disk.set(p, { text: source, time: 10 + i }));
  };
  reset();
  await open();
  mount(panel.webview.html);
  const send = () => {
    el('save').onclick!();
    const request = messages[messages.length - 1];
    assert.strictEqual(request.type, 'saveDocument');
    return request;
  };
  const respond = async (request: any) => {
    await toHost(request);
    assert.strictEqual(replies.length, 1);
    return replies.pop();
  };
  const dispatch = (reply: any) => receive({ data: JSON.parse(JSON.stringify(reply)) });
  const a = source.replace('body', 'submitted A');
  const b = source.replace('body', 'newer B');
  const peer = source.replace('body', 'other file draft');
  const external = source.replace('body', 'external writer');
  let cases = 0;
  for (const target of [0, 1]) for (const active of [target, 1 - target]) {
    for (const timing of ['after', 'before']) for (const conflict of ['none', 'before refresh', 'after refresh', 'revert', 'peer']) {
      const id = JSON.stringify({ target, active, timing, conflict });
      const other = 1 - target;
      reset();
      dispatch(await respond(clickReload()));
      selectFile(target);
      edit(a);
      const first = send();
      // The host writes synchronously before awaiting the snippet reload.
      const saving = toHost(first);
      assert.strictEqual(disk.get(paths[target])!.text, a, id);
      if (conflict === 'before refresh') disk.get(paths[target])!.text = external;
      if (conflict === 'revert') disk.get(paths[target])!.text = source;
      if (conflict === 'peer') disk.get(paths[other])!.text = external;
      edit(b);
      selectFile(other);
      edit(peer);
      selectFile(active);
      await saving;
      const ack = replies.pop();
      assert.strictEqual(ack.type, 'state', id);
      if (conflict === 'after refresh') disk.get(paths[target])!.text = external;

      const start = messages.length;
      flush();
      const analyses = [];
      for (const req of messages.slice(start)) analyses.push(await respond(req));
      assert.strictEqual(analyses.length, 2, id);
      if (timing === 'before') analyses.forEach(dispatch);
      dispatch(ack);
      assert.strictEqual(el('fallbackEditor').value, active === target ? b : peer,
        'save confirmation replaced a newer draft: ' + id);
      assert.ok(Number.isInteger(first.requestId), id);
      assert.strictEqual(ack.requestId, first.requestId, id);
      assert.strictEqual(ack.savedHash, createHash('sha256').update(a).digest('hex'), id);
      if (timing === 'after') analyses.forEach(dispatch);
      assert.strictEqual(el('deleteSnippet').disabled, true, id + ': no stale source range');
      assert.ok(el('fileSelect').options.every(option => option.textContent.startsWith('* ')), id);
      assert.strictEqual(el('save').disabled, false, id);

      const at = messages.length;
      flush();
      for (const req of messages.slice(at)) dispatch(await respond(req));
      assert.strictEqual(el('deleteSnippet').disabled, false, id);
      selectFile(target);
      assert.strictEqual(el('fallbackEditor').value, b, id);
      const retry = send();
      assert.strictEqual(retry.documentHash, createHash('sha256').update(a).digest('hex'), id);
      assert.notStrictEqual(retry.requestId, first.requestId, id);
      dispatch(ack); // a duplicate acknowledgement cannot finish the new save
      assert.strictEqual(el('save').disabled, true, id);
      assert.strictEqual(el('fallbackEditor').value, b, id);
      const before = writes;
      const result = await respond(retry);
      assert.strictEqual(result.requestId, retry.requestId, id);
      const failed = ['before refresh', 'after refresh', 'revert'].includes(conflict);
      assert.strictEqual(result.type, failed ? 'error' : 'state', id);
      dispatch(result);
      assert.strictEqual(writes - before, failed ? 0 : 1, id);
      assert.strictEqual(disk.get(paths[target])!.text, conflict === 'revert' ? source : failed ? external : b, id);
      assert.strictEqual(el('save').disabled, !failed, id + ': normal confirmation clears only its own draft');
      selectFile(other);
      assert.strictEqual(el('fallbackEditor').value, peer, id);
      assert.strictEqual(el('save').disabled, false, id);
      const otherResult = await respond(send());
      assert.strictEqual(otherResult.type, conflict === 'peer' ? 'error' : 'state', id);
      dispatch(otherResult);
      assert.strictEqual(disk.get(paths[other])!.text, conflict === 'peer' ? external : peer, id);
      cases++;
    }
  }
  assert.strictEqual(cases, 40);
  console.log(`${cases} host/webview save-confirmation races passed.`);

  const failures: string[] = [];
  async function check(name: string, run: () => Promise<void>) {
    try {
      dispose();
      reset();
      replies.length = 0;
      await open();
      mount(panel.webview.html);
      await run();
    } catch (error) {
      console.error(name, error);
      failures.push(name);
    }
  }
  const editorText = () => el('fallbackEditor').value;
  const diskText = () => disk.get(filePath)!.text;
  const save = async () => dispatch(await respond(send()));

  await check('replayed save after X → A → X', async () => {
    edit(a);
    const first = send();
    dispatch(await respond(first));
    assert.strictEqual(diskText(), a);
    edit(source);
    await save();
    assert.strictEqual(diskText(), source);
    const before = writes;
    await toHost(first);
    assert.strictEqual(writes, before, 'same request must never write again, even with a matching hash');
    assert.strictEqual(diskText(), source);
  });

  await check('save IDs belong to one panel', async () => {
    const oldHost = toHost;
    edit(a);
    const first = send();
    dispatch(await respond(first));
    edit(peer);
    const delayed = send();
    const oldRefresh = oldHost(clickReload());
    dispose();
    await open();
    mount(panel.webview.html);
    await oldRefresh;
    await oldHost(delayed); // unused ID, valid hash, disposed sender
    assert.strictEqual(diskText(), a);
    assert.strictEqual(replies.length, 0, 'disposed panel emitted a reply');
    edit(b);
    const fresh = send();
    assert.strictEqual(fresh.requestId, first.requestId, 'new panel starts a new ID sequence');
    dispatch(await respond(fresh));
    assert.strictEqual(diskText(), b);
  });

  await check('late Reload(X) before Save(A) while editing B', async () => {
    const old = await respond(clickReload());
    await open();
    const unsolicited = replies.pop();
    edit(a);
    const ack = await respond(send());
    edit(b);
    dispatch(old);
    assert.strictEqual(editorText(), b);
    assert.strictEqual(el('save').disabled, true, 'old reload cannot finish the pending save');
    dispatch(unsolicited);
    assert.strictEqual(el('save').disabled, true, 'initial state cannot finish a save either');
    dispatch(ack);
    assert.strictEqual(editorText(), b);
    assert.strictEqual(diskText(), a);
    assert.strictEqual(el('save').disabled, false);
    await save();
    assert.strictEqual(diskText(), b);
  });

  await check('explicit reload discards only edits preceding the click', async () => {
    edit(a);
    dispatch(await respond(clickReload()));
    assert.strictEqual(editorText(), source);
    assert.strictEqual(el('save').disabled, true);
    const old = await respond(clickReload());
    edit(b); // no save request; input alone invalidates that reload
    dispatch(old);
    assert.strictEqual(editorText(), b);
    assert.strictEqual(el('save').disabled, false);
  });

  for (const edited of [false, true]) await check(`first unsolicited snapshot, edited=${edited}`, async () => {
    if (!edited) disk.get(filePath)!.text = external;
    await open();
    const first = replies.pop();
    if (edited) edit(a);
    dispatch(first);
    assert.strictEqual(editorText(), edited ? a : external, 'initialize when clean, preserve intervening input');
    if (!edited) edit(a);
    await save();
    dispatch(first);
    assert.strictEqual(editorText(), a, 'an old snapshot cannot roll back a newer, now clean view');
    assert.strictEqual(el('status').textContent, 'Ready');
  });

  for (const renamed of [false, true]) await check(renamed ? 'renamed dirty peer' : 'deleted dirty peer', async () => {
    const g = paths[1], newPath = 'renamed.hsnips';
    selectFile(1);
    edit(peer);
    const original = disk.get(g)!;
    disk.delete(g);
    if (renamed) disk.set(newPath, original);
    const before = writes;
    selectFile(0);
    edit(a);
    const ack = await respond(send());
    selectFile(1);
    dispatch(ack);
    assert.ok(el('fileSelect').options.some(option => option.value === g && option.textContent.startsWith('* ')));
    assert.strictEqual(editorText(), peer);
    const start = messages.length;
    flush();
    for (const analysis of messages.slice(start)) dispatch(await respond(analysis));
    assert.strictEqual(editorText(), peer);
    assert.strictEqual(writes, before + 1, 'only the explicitly saved file was written');
    assert.strictEqual(diskText(), a);
    assert.ok(!disk.has(g));
    assert.strictEqual(disk.get(newPath)?.text, renamed ? source : undefined);
  });

  await check('old save error after a successful retry', async () => {
    edit(a);
    disk.get(filePath)!.text = external;
    const failure = await respond(send());
    assert.strictEqual(failure.type, 'error');
    dispatch(failure);
    assert.strictEqual(el('status').textContent, failure.message, 'a live error is visible');
    disk.get(filePath)!.text = source;
    await save();
    assert.strictEqual(el('status').textContent, 'Ready');
    dispatch(failure);
    assert.strictEqual(el('status').textContent, 'Ready', 'the completed save owns the status');
    assert.strictEqual(el('save').disabled, true);
    assert.strictEqual(diskText(), a);
  });
  assert.deepStrictEqual(failures, [], 'manager message regressions (independent panel sessions)');
  console.log('Manager: save replay, panel isolation, reload ordering, missing drafts and obsolete errors passed.');
}
checkSaveConfirmations().catch(error => { console.error(error); process.exitCode = 1; });
