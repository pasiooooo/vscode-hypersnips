import * as vscode from 'vscode';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import * as path from 'path';
import { getSnippetDir } from './utils';
import {
  assertExpectedSnippetDocumentHash,
  hashText,
  parseSnippetDocument,
  SnippetDocument,
} from './snippetDocument';
import { getSnippetFilesForProfile } from './snippetProfiles';

interface SnippetManagerMessage {
  type: string;
  filePath?: string;
  line?: number;
  content?: string;
  documentHash?: string;
  mtimeMs?: number;
  requestId?: number;
}

interface SnippetManagerDocument extends SnippetDocument {
  sourceScope?: 'base' | 'profile';
  profile?: string;
}

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

export function readSnippetDocuments(snippetDir = getSnippetDir(), activeProfile = '') {
  if (!existsSync(snippetDir)) {
    mkdirSync(snippetDir, { recursive: true });
  }

  return getSnippetFilesForProfile(snippetDir, activeProfile)
    .map((entry) => {
      let content = readFileSync(entry.filePath, 'utf8');
      let stat = statSync(entry.filePath);
      let document = parseSnippetDocument(content, entry.filePath, entry.language) as SnippetManagerDocument;
      document.mtimeMs = stat.mtimeMs;
      document.sourceScope = entry.scope;
      document.profile = entry.profile;
      return document;
    });
}

function toWebviewDocument(document: SnippetManagerDocument, savedHash = document.hash) {
  return {
    filePath: document.filePath,
    fileName: path.basename(document.filePath),
    sourceScope: document.sourceScope || 'base',
    profile: document.profile || '',
    language: document.language,
    savedHash,
    contentHash: document.hash,
    mtimeMs: document.mtimeMs,
    content: document.content,
    diagnostics: document.diagnostics,
    snippets: document.snippets.map((snippet) => ({
      id: snippet.id,
      trigger: snippet.trigger,
      description: snippet.description,
      flags: snippet.flags,
      priority: snippet.priority,
      body: snippet.body,
      language: snippet.language,
      filePath: snippet.filePath,
      startLine: snippet.startLine,
      endLine: snippet.endLine,
      sourceStart: snippet.priorityStart ?? snippet.headerStart,
      sourceEnd: snippet.endOffset,
      isRegex: snippet.isRegex,
      isDynamic: snippet.isDynamic,
      isSimple: snippet.isSimple,
      diagnostics: snippet.diagnostics,
    })),
  };
}

function getWebviewState(documents: SnippetManagerDocument[], activeProfile = '') {
  return {
    activeProfile,
    documents: documents.map((document) => toWebviewDocument(document)),
  };
}

function escapeScriptJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function getHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  documents: SnippetDocument[],
  activeProfile = ''
) {
  let nonce = getNonce();
  let state = escapeScriptJson(getWebviewState(documents, activeProfile));
  let monacoVsUri = vscode.Uri.joinPath(extensionUri, 'media', 'monaco', 'vs');
  let monacoBaseUri = webview.asWebviewUri(monacoVsUri).toString();
  let monacoLoaderUri = webview
    .asWebviewUri(vscode.Uri.joinPath(monacoVsUri, 'loader.js'))
    .toString();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource} 'unsafe-eval'; worker-src ${webview.cspSource} blob: data:; connect-src ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Snippet Manager</title>
  <style>
    :root {
      color-scheme: light dark;
      --border: var(--vscode-panel-border);
      --muted: var(--vscode-descriptionForeground);
      --danger: var(--vscode-errorForeground);
      --warn: var(--vscode-editorWarning-foreground);
      --bg: var(--vscode-editor-background);
      --side: var(--vscode-sideBar-background);
      --input: var(--vscode-input-background);
      --button: var(--vscode-button-background);
      --button-fg: var(--vscode-button-foreground);
      --active: var(--vscode-list-activeSelectionBackground);
      --active-fg: var(--vscode-list-activeSelectionForeground);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      overflow: hidden;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--bg);
    }
    .toolbar {
      display: grid;
      grid-template-columns: minmax(170px, 250px) minmax(180px, 1fr) auto;
      gap: 8px;
      align-items: center;
      height: 48px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      background: var(--side);
    }
    .filters, .actions, .summary, .snippet-main, .badges {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .filters {
      grid-column: 1 / -1;
      gap: 12px;
      color: var(--muted);
      white-space: nowrap;
    }
    .filters label {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    input, select, textarea {
      width: 100%;
      border: 1px solid var(--vscode-input-border, transparent);
      background: var(--input);
      color: var(--vscode-input-foreground);
      padding: 6px 8px;
      font: inherit;
    }
    button {
      border: 0;
      background: var(--button);
      color: var(--button-fg);
      padding: 6px 10px;
      cursor: pointer;
      white-space: nowrap;
    }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.icon {
      min-width: 32px;
      padding: 6px;
    }
    button:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .layout {
      display: grid;
      grid-template-columns: minmax(260px, 28%) minmax(360px, 1fr) minmax(240px, 24%);
      height: calc(100vh - 84px);
      min-height: 420px;
    }
    .sidebar, .inspector {
      overflow: auto;
      background: var(--side);
    }
    .sidebar {
      border-right: 1px solid var(--border);
    }
    .inspector {
      border-left: 1px solid var(--border);
      padding: 12px;
    }
    .editor-wrap {
      min-width: 0;
      min-height: 0;
      position: relative;
    }
    #editor, #fallbackEditor {
      width: 100%;
      height: 100%;
    }
    #fallbackEditor {
      display: none;
      resize: none;
      border: 0;
      padding: 12px;
      font-family: var(--vscode-editor-font-family);
      line-height: 1.45;
    }
    .summary {
      justify-content: space-between;
      padding: 9px 10px;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
    }
    .snippet-list {
      display: grid;
    }
    .snippet-row {
      display: grid;
      gap: 3px;
      width: 100%;
      padding: 8px 10px;
      border: 0;
      border-bottom: 1px solid var(--border);
      text-align: left;
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
    }
    .snippet-row.active {
      background: var(--active);
      color: var(--active-fg);
    }
    .trigger {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: var(--vscode-editor-font-family);
      font-weight: 600;
    }
    .meta, .diag, .body-preview, .empty, .status {
      color: var(--muted);
      font-size: 0.92em;
    }
    .meta, .diag {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge {
      flex: 0 0 auto;
      border: 1px solid var(--border);
      padding: 1px 5px;
      color: var(--muted);
      font-size: 0.85em;
    }
    .diag.error, .count.error { color: var(--danger); }
    .diag.warning, .count.warning { color: var(--warn); }
    .inspector h2 {
      margin: 0 0 8px;
      font-size: 1.05em;
      font-weight: 600;
    }
    .section {
      display: grid;
      gap: 8px;
      margin-bottom: 14px;
    }
    .diagnostic-row {
      display: grid;
      gap: 2px;
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
    }
    .body-preview {
      margin: 0;
      max-height: 220px;
      overflow: auto;
      white-space: pre-wrap;
      font-family: var(--vscode-editor-font-family);
      background: var(--vscode-textCodeBlock-background);
      padding: 8px;
    }
    .empty {
      padding: 16px 10px;
    }
    .status {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    @media (max-width: 920px) {
      body { overflow: auto; }
      .toolbar { height: auto; grid-template-columns: 1fr; }
      .filters, .actions { flex-wrap: wrap; }
      .layout {
        grid-template-columns: 1fr;
        height: auto;
      }
      .sidebar { max-height: 36vh; border-right: 0; border-bottom: 1px solid var(--border); }
      .editor-wrap { height: 48vh; }
      .inspector { border-left: 0; border-top: 1px solid var(--border); }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <select id="fileSelect"></select>
    <input id="search" type="search" placeholder="Search trigger, description, flags, body">
    <div class="actions">
      <button id="openSource" class="secondary">Open Source</button>
      <button id="newSnippet" class="secondary">New</button>
      <button id="deleteSnippet" class="secondary">Delete</button>
      <button id="reload" class="secondary">Reload</button>
      <button id="save">Save</button>
    </div>
    <div class="filters">
      <label><input id="filterIssues" type="checkbox"> issues</label>
      <label><input id="filterDuplicates" type="checkbox"> duplicates</label>
      <label><input id="filterAutomatic" type="checkbox"> automatic</label>
      <label><input id="filterMath" type="checkbox"> math</label>
      <label><input id="filterDynamic" type="checkbox"> dynamic</label>
      <label><input id="filterRegex" type="checkbox"> regex</label>
      <span id="status" class="status"></span>
    </div>
  </div>
  <main class="layout">
    <section class="sidebar">
      <div id="summary" class="summary"></div>
      <div id="snippetList" class="snippet-list"></div>
    </section>
    <section class="editor-wrap">
      <div id="editor"></div>
      <textarea id="fallbackEditor" spellcheck="false"></textarea>
    </section>
    <section id="inspector" class="inspector"></section>
  </main>
  <script nonce="${nonce}" src="${monacoLoaderUri}"></script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const initialState = ${state};
    const monacoBaseUri = ${JSON.stringify(monacoBaseUri)};
    let state = initialState;
    let selectedFile = state.documents[0]?.filePath || '';
    let selectedSnippetId = state.documents[0]?.snippets[0]?.id || '';
    let editor;
    let suppressEditorChange = false;
    let pendingState;
    let lastStateRevision = 0;
    let requestSequence = 0;
    const dirtyFiles = new Set();
    const freshAnalysis = new Map();
    const analysisTimers = new Map();
    const latestAnalysisRequest = new Map();

    const fileSelect = document.getElementById('fileSelect');
    const search = document.getElementById('search');
    const list = document.getElementById('snippetList');
    const summary = document.getElementById('summary');
    const inspector = document.getElementById('inspector');
    const fallbackEditor = document.getElementById('fallbackEditor');
    const status = document.getElementById('status');
    const filters = [
      ['filterIssues', snippet => snippet.diagnostics.length > 0],
      ['filterDuplicates', hasDuplicate],
      ['filterAutomatic', snippet => snippet.flags.includes('A')],
      ['filterMath', snippet => snippet.flags.includes('m')],
      ['filterDynamic', snippet => snippet.isDynamic],
      ['filterRegex', snippet => snippet.isRegex],
    ].map(([id, matches]) => ({ control: document.getElementById(id), matches }));
    const saveButton = document.getElementById('save');
    const deleteButton = document.getElementById('deleteSnippet');

    function currentDocument() {
      return state.documents.find(doc => doc.filePath === selectedFile) || state.documents[0];
    }

    function currentSnippet() {
      const doc = currentDocument();
      return doc?.snippets.find(snippet => snippet.id === selectedSnippetId);
    }

    function selectAvailableSnippet(snippets = []) {
      if (!snippets.some(snippet => snippet.id === selectedSnippetId)) {
        selectedSnippetId = snippets[0]?.id || '';
      }
    }

    function getEditorContent() {
      if (editor) return editor.getValue();
      return fallbackEditor.value;
    }

    function setEditorContent(content) {
      suppressEditorChange = true;
      if (editor) {
        if (editor.getValue() !== content) {
          editor.setValue(content);
        }
      } else {
        fallbackEditor.value = content;
      }
      suppressEditorChange = false;
    }

    function setStatus(message) {
      status.textContent = message || '';
    }

    function replaceDocument(nextDocument) {
      const index = state.documents.findIndex(doc => doc.filePath === nextDocument.filePath);
      if (index == -1) {
        state.documents.push(nextDocument);
      } else {
        state.documents[index] = nextDocument;
      }
      freshAnalysis.set(nextDocument.filePath, true);
    }

    function applyState(nextState, request, savedHash) {
      // Only a still-current explicit Reload is allowed to discard drafts.
      const drafts = request?.type === 'reload' ? [] : state.documents.filter(doc => dirtyFiles.has(doc.filePath) &&
        (doc.filePath !== request?.filePath || doc.content !== request?.content));
      state = nextState;
      dirtyFiles.clear();
      latestAnalysisRequest.clear();
      analysisTimers.forEach(timer => clearTimeout(timer));
      analysisTimers.clear();
      for (const doc of state.documents) {
        freshAnalysis.set(doc.filePath, true);
      }
      for (const draft of drafts) {
        let disk = state.documents.find(doc => doc.filePath === draft.filePath);
        if (!disk) {
          disk = draft;
          state.documents.push(disk);
        }
        // An external edit may have landed between writing and refreshing. Rebase only
        // the acknowledged file, and only on the bytes we actually submitted.
        if (disk.filePath === request?.filePath) {
          disk.savedHash = savedHash;
        } else {
          disk.savedHash = draft.savedHash;
          disk.mtimeMs = draft.mtimeMs;
        }
        disk.content = draft.content;
        dirtyFiles.add(disk.filePath);
        freshAnalysis.set(disk.filePath, false);
        scheduleAnalyze(documentSnapshot(disk, disk.content));
      }
      if (!state.documents.some(doc => doc.filePath === selectedFile)) {
        selectedFile = state.documents[0]?.filePath || '';
      }
      const doc = currentDocument();
      selectAvailableSnippet(doc?.snippets);
      setEditorContent(doc?.content || '');
      render();
      setStatus(dirtyFiles.has(selectedFile) ? 'Unsaved changes' : 'Ready');
    }

    function hasDuplicate(snippet) {
      return snippet.diagnostics.some(d => d.message.includes('Duplicate') || d.message.includes('Multiple automatic'));
    }

    function filteredSnippets(doc) {
      const q = search.value.trim().toLowerCase();
      return doc.snippets.filter(snippet => {
        const haystack = [snippet.trigger, snippet.description, snippet.body, snippet.flags].join('\\n').toLowerCase();
        if (q && !haystack.includes(q)) return false;
        return filters.every(({ control, matches }) => !control.checked || matches(snippet));
      });
    }

    function diagnosticCounts(doc) {
      const counts = { error: 0, warning: 0, info: 0 };
      for (const diagnostic of doc?.diagnostics || []) {
        counts[diagnostic.severity] = (counts[diagnostic.severity] || 0) + 1;
      }
      return counts;
    }

    function element(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function section(title) {
      const node = element('div', 'section');
      node.appendChild(element('h2', '', title));
      return node;
    }

    function badges(tag, labels) {
      const node = element(tag, 'badges');
      for (const label of labels.filter(Boolean)) {
        node.appendChild(element('span', 'badge', label));
      }
      return node;
    }

    function renderFiles() {
      fileSelect.innerHTML = '';
      for (const doc of state.documents) {
        const option = document.createElement('option');
        const counts = diagnosticCounts(doc);
        option.value = doc.filePath;
        const sourceLabel = doc.sourceScope === 'profile' ? 'profile:' + doc.profile : 'base';
        option.textContent = (dirtyFiles.has(doc.filePath) ? '* ' : '') +
          doc.fileName + ' · ' + sourceLabel + ' (' + doc.snippets.length + ', ' +
          (counts.error + counts.warning) + ' issues)';
        fileSelect.appendChild(option);
      }
      fileSelect.value = selectedFile;
    }

    function renderSummary(doc, snippets) {
      summary.innerHTML = '';
      if (!doc) {
        summary.textContent = 'No .hsnips files';
        return;
      }
      const counts = diagnosticCounts(doc);
      const left = document.createElement('span');
      left.textContent = snippets.length + ' / ' + doc.snippets.length + ' snippets · profile: ' +
        (state.activeProfile || 'base');
      const right = document.createElement('span');
      right.innerHTML =
        '<span class="count error">' + counts.error + ' errors</span> · ' +
        '<span class="count warning">' + counts.warning + ' warnings</span>';
      summary.append(left, right);
    }

    function renderList() {
      const doc = currentDocument();
      list.innerHTML = '';
      if (!doc) {
        list.innerHTML = '<div class="empty">No .hsnips files found.</div>';
        renderSummary(doc, []);
        return;
      }

      const snippets = filteredSnippets(doc);
      renderSummary(doc, snippets);
      selectAvailableSnippet(snippets);

      for (const snippet of snippets) {
        const row = element('button', 'snippet-row' + (snippet.id === selectedSnippetId ? ' active' : ''));
        row.type = 'button';
        row.onclick = () => {
          selectedSnippetId = snippet.id;
          goToLine(snippet.startLine);
          render();
        };

        const main = element('div', 'snippet-main');
        const trigger = element('span', 'trigger', snippet.trigger || '(empty)');
        main.append(trigger, badges('span', [
          snippet.flags || '-',
          snippet.priority ? 'p' + snippet.priority : 'p0',
          snippet.isRegex ? 'regex' : '',
          snippet.isDynamic ? 'dynamic' : '',
        ]));

        const meta = element('div', 'meta', snippet.description || snippet.body.split('\\n')[0] || ' ');
        const diag = element('div', 'diag');
        const firstDiag = snippet.diagnostics[0];
        if (firstDiag) {
          diag.textContent = firstDiag.message;
          diag.classList.add(firstDiag.severity);
        }

        row.append(main, meta, diag);
        list.appendChild(row);
      }

      if (snippets.length == 0) {
        list.innerHTML = '<div class="empty">No matching snippets.</div>';
      }
    }

    function renderInspector() {
      const doc = currentDocument();
      const snippet = currentSnippet();
      inspector.innerHTML = '';
      deleteButton.disabled = !snippet || freshAnalysis.get(selectedFile) === false;
      saveButton.disabled = isSaving() || !doc || !dirtyFiles.has(selectedFile);

      if (!doc) {
        inspector.innerHTML = '<div class="empty">Create a .hsnips file first.</div>';
        return;
      }

      const docSection = section(doc.fileName + (dirtyFiles.has(doc.filePath) ? ' *' : ''));
      docSection.appendChild(element('div', 'meta', doc.filePath));
      inspector.appendChild(docSection);

      const diagnostics = doc.diagnostics.slice(0, 12);
      if (diagnostics.length > 0) {
        const diagSection = section('Diagnostics');
        for (const diagnostic of diagnostics) {
          const row = element('div', 'diagnostic-row diag ' + diagnostic.severity);
          row.onclick = () => goToLine(diagnostic.line);
          row.append(
            element('div', '', diagnostic.severity + ': ' + diagnostic.message),
            element('div', 'meta', 'line ' + (diagnostic.line + 1))
          );
          diagSection.appendChild(row);
        }
        inspector.appendChild(diagSection);
      }

      if (!snippet) {
        inspector.appendChild(element('div', 'empty', 'Select a snippet.'));
        return;
      }

      const snippetSection = section(snippet.trigger || '(empty)');
      const meta = element('div', 'meta', 'line ' + (snippet.startLine + 1) + ' · ' +
        (snippet.description || 'no description'));
      const labels = [
        snippet.flags || 'no flags',
        snippet.isRegex ? 'regex' : 'literal',
        snippet.isDynamic ? 'dynamic' : 'static',
        snippet.isSimple ? 'simple' : 'complex',
      ];
      snippetSection.append(meta, badges('div', labels), element('pre', 'body-preview', snippet.body || ''));
      inspector.appendChild(snippetSection);
    }

    function render() {
      renderFiles();
      renderList();
      renderInspector();
    }

    function goToLine(line) {
      if (editor) {
        const lineNumber = Math.max(line + 1, 1);
        editor.revealLineInCenter(lineNumber);
        editor.setPosition({ lineNumber, column: 1 });
        editor.focus();
      } else {
        const content = fallbackEditor.value;
        let offset = 0;
        for (let currentLine = 0; currentLine < line; currentLine++) {
          const next = content.indexOf('\\n', offset);
          if (next == -1) break;
          offset = next + 1;
        }
        fallbackEditor.focus();
        fallbackEditor.setSelectionRange(offset, offset);
      }
    }

    function selectSnippetAtLine(line) {
      const doc = currentDocument();
      if (!doc || freshAnalysis.get(doc.filePath) === false) return;
      const snippet = doc.snippets.find(item => line >= item.startLine && line <= item.endLine);
      if (snippet && snippet.id !== selectedSnippetId) {
        selectedSnippetId = snippet.id;
        render();
      }
    }

    function markEdited() {
      const doc = currentDocument();
      if (!doc || suppressEditorChange) return;
      if (pendingState?.type === 'reload') pendingState = undefined;
      const wasDirty = dirtyFiles.has(doc.filePath);
      doc.content = getEditorContent();
      dirtyFiles.add(doc.filePath);
      freshAnalysis.set(doc.filePath, false);
      scheduleAnalyze(documentSnapshot(doc, doc.content));
      deleteButton.disabled = true;
      saveButton.disabled = isSaving();
      if (!wasDirty) {
        for (const option of fileSelect.options) {
          if (option.value === doc.filePath) {
            option.textContent = '* ' + option.textContent;
            break;
          }
        }
        const title = inspector.querySelector('h2');
        if (title) title.textContent = doc.fileName + ' *';
      }
      setStatus('Unsaved changes');
    }

    function documentSnapshot(doc, content) {
      return { filePath: doc.filePath, documentHash: doc.savedHash, mtimeMs: doc.mtimeMs, content };
    }

    function scheduleAnalyze(snapshot) {
      const filePath = snapshot.filePath;
      const existing = analysisTimers.get(filePath);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        const requestId = ++requestSequence;
        latestAnalysisRequest.set(filePath, requestId);
        vscode.postMessage({ type: 'analyzeDocument', ...snapshot, requestId });
      }, 250);
      analysisTimers.set(filePath, timer);
    }

    function requestState(type, fields = {}) {
      pendingState = { type, ...fields, requestId: ++requestSequence };
      vscode.postMessage(pendingState);
    }

    function isSaving() {
      return pendingState?.type === 'saveDocument';
    }

    function saveDocument() {
      const doc = currentDocument();
      if (!doc || isSaving()) return;
      saveButton.disabled = true;
      setStatus('Saving...');
      requestState('saveDocument', documentSnapshot(doc, getEditorContent()));
    }

    function insertNewSnippet() {
      const content = getEditorContent();
      const separator = content.length == 0 ? '' : content.endsWith('\\n') ? '\\n' : '\\n\\n';
      const snippet = separator + 'snippet newSnippet "New snippet" w\\n$0\\nendsnippet\\n';
      if (editor) {
        const model = editor.getModel();
        const end = model.getFullModelRange().getEndPosition();
        editor.executeEdits('hsnips-new', [{ range: new monaco.Range(end.lineNumber, end.column, end.lineNumber, end.column), text: snippet }]);
        editor.setPosition(model.getFullModelRange().getEndPosition());
        editor.focus();
      } else {
        fallbackEditor.value = content + snippet;
        markEdited();
      }
    }

    function deleteCurrentSnippet() {
      const doc = currentDocument();
      const snippet = currentSnippet();
      if (!doc || !snippet) return;
      if (freshAnalysis.get(doc.filePath) === false) {
        setStatus('Waiting for diagnostics before deleting');
        scheduleAnalyze(documentSnapshot(doc, getEditorContent()));
        return;
      }

      const content = getEditorContent();
      const next = content.slice(0, snippet.sourceStart) + content.slice(snippet.sourceEnd);
      setEditorContent(next);
      suppressEditorChange = false;
      markEdited();
    }

    function openCurrentSource() {
      const snippet = currentSnippet();
      const doc = currentDocument();
      if (snippet) {
        vscode.postMessage({ type: 'openSource', filePath: snippet.filePath, line: snippet.startLine });
      } else if (doc) {
        vscode.postMessage({ type: 'openSource', filePath: doc.filePath, line: 0 });
      }
    }

    function setupMonaco() {
      fallbackEditor.oninput = markEdited;
      if (typeof require !== 'function') {
        activateFallback();
        return;
      }

      window.MonacoEnvironment = {
        getWorkerUrl: function() {
          const workerSource = 'self.MonacoEnvironment={baseUrl:' + JSON.stringify(monacoBaseUri + '/') + '};importScripts(' + JSON.stringify(monacoBaseUri + '/base/worker/workerMain.js') + ');';
          return 'data:text/javascript;charset=utf-8,' + encodeURIComponent(workerSource);
        }
      };

      require.config({ paths: { vs: monacoBaseUri } });
      require(['vs/editor/editor.main'], function() {
        monaco.languages.register({ id: 'hsnips' });
        monaco.languages.setMonarchTokensProvider('hsnips', {
          tokenizer: {
            root: [
              [/^\\s*priority\\s+\\d+/, 'keyword'],
              [/^\\s*(snippet|endsnippet|global|endglobal)\\b/, 'keyword'],
              [/\`[^\`]*\`/, 'regexp'],
              [/"[^"]*"/, 'string'],
              [/\\$\\{?\\d+[^\\s}]*\\}?/, 'number'],
              [/\`\`/, 'delimiter'],
            ]
          }
        });
        editor = monaco.editor.create(document.getElementById('editor'), {
          value: currentDocument()?.content || '',
          language: 'hsnips',
          automaticLayout: true,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          fontFamily: 'var(--vscode-editor-font-family)',
          fontSize: parseInt(getComputedStyle(document.body).fontSize, 10) || 13,
          theme: document.body.classList.contains('vscode-light') ? 'vs' : 'vs-dark',
        });
        editor.onDidChangeModelContent(markEdited);
        editor.onDidChangeCursorPosition(event => selectSnippetAtLine(event.position.lineNumber - 1));
        render();
      }, activateFallback);
    }

    function activateFallback() {
      document.getElementById('editor').style.display = 'none';
      fallbackEditor.style.display = 'block';
      fallbackEditor.value = currentDocument()?.content || '';
      setStatus('Using fallback editor');
    }

    fileSelect.onchange = () => {
      selectedFile = fileSelect.value;
      selectedSnippetId = currentDocument()?.snippets[0]?.id || '';
      setEditorContent(currentDocument()?.content || '');
      render();
    };
    search.oninput = render;
    for (const { control } of filters) control.onchange = render;
    document.getElementById('reload').onclick = () => requestState('reload');
    document.getElementById('newSnippet').onclick = insertNewSnippet;
    deleteButton.onclick = deleteCurrentSnippet;
    saveButton.onclick = saveDocument;
    document.getElementById('openSource').onclick = openCurrentSource;

    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'state') {
        if (message.requestId !== pendingState?.requestId) return;
        // Unsolicited snapshots have no request ID. Their host revision still orders them
        // against save/reload replies; an unversioned initial state cannot supersede a request.
        if (message.requestId === undefined && message.revision === undefined && requestSequence > 0) return;
        if (message.revision !== undefined && message.revision <= lastStateRevision) return;
        lastStateRevision = message.revision ?? lastStateRevision;
        const request = pendingState;
        pendingState = undefined;
        applyState(message.state, request, message.savedHash);
        return;
      }
      if (message.type === 'documentAnalyzed') {
        const doc = state.documents.find(item => item.filePath === message.document.filePath);
        if (latestAnalysisRequest.get(message.document.filePath) !== message.requestId) return;
        if (doc && doc.content !== message.document.content) return;
        replaceDocument(message.document);
        selectAvailableSnippet(currentDocument()?.snippets);
        render();
        setStatus(dirtyFiles.has(message.document.filePath) ? 'Unsaved changes' : 'Ready');
        return;
      }
      if (message.type === 'error') {
        if (message.requestId !== undefined) {
          if (message.requestId === pendingState?.requestId) pendingState = undefined;
          else if (![...latestAnalysisRequest.values()].includes(message.requestId)) return;
        }
        render();
        setStatus(message.message);
      }
    });

    setupMonaco();
    render();
  </script>
</body>
</html>`;
}

async function openSource(filePath: string, line = 0) {
  let document = await vscode.workspace.openTextDocument(filePath);
  let editor = await vscode.window.showTextDocument(document, { preview: false });
  let position = new vscode.Position(Math.max(line, 0), 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
}

function ensureFreshDocument(
  filePath: string,
  expectedHash: string | undefined,
  expectedMtimeMs: number | undefined
) {
  let openDocument = vscode.workspace.textDocuments.find((document) => {
    return path.resolve(document.uri.fsPath) == path.resolve(filePath);
  });
  if (openDocument?.isDirty) {
    throw new Error('The snippet file has unsaved changes in the editor. Save or discard them before using the manager.');
  }

  let content = readFileSync(filePath, 'utf8');
  let stat = statSync(filePath);
  assertExpectedSnippetDocumentHash(content, expectedHash);
  if (!expectedHash && expectedMtimeMs !== undefined && stat.mtimeMs != expectedMtimeMs) {
    throw new Error('The snippet file timestamp changed on disk. Reload the manager before saving.');
  }

  return { content, stat };
}

function writeSnippetDocument(message: SnippetManagerMessage) {
  if (!message.filePath || message.content === undefined) {
    throw new Error('Invalid snippet manager save request.');
  }

  ensureFreshDocument(message.filePath, message.documentHash, message.mtimeMs);
  writeFileSync(message.filePath, message.content, 'utf8');
  return hashText(message.content);
}

function analyzeSnippetDocument(message: SnippetManagerMessage) {
  if (!message.filePath || message.content === undefined) {
    throw new Error('Invalid snippet manager analysis request.');
  }

  let document = parseSnippetDocument(
    message.content,
    message.filePath,
    path.basename(message.filePath, '.hsnips')
  );
  document.mtimeMs = message.mtimeMs;
  return toWebviewDocument(document, message.documentHash || document.hash);
}

export function registerSnippetManager(
  context: vscode.ExtensionContext,
  reloadSnippets: () => void | Promise<void>,
  getActiveProfile: () => string
) {
  let panel: vscode.WebviewPanel | undefined;
  let stateRevision = 0;

  function postState(requestId?: number, savedHash?: string) {
    if (!panel) return;
    let activeProfile = getActiveProfile();
    panel.webview.postMessage({
      type: 'state',
      revision: ++stateRevision,
      requestId,
      savedHash,
      state: getWebviewState(readSnippetDocuments(getSnippetDir(), activeProfile), activeProfile),
    });
  }

  async function refresh(requestId?: number, savedHash?: string) {
    const owner = panel;
    if (!owner) return;
    await reloadSnippets();
    if (panel === owner) postState(requestId, savedHash);
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('hsnips.profiles.activeProfile')) {
        // The extension reloads the registry; the manager only needs the new file view.
        postState();
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('hsnips.openSnippetManager', async () => {
      if (panel) {
        panel.reveal(vscode.ViewColumn.One);
        postState();
        return;
      }

      let monacoRoot = vscode.Uri.joinPath(context.extensionUri, 'media', 'monaco');
      panel = vscode.window.createWebviewPanel(
        'hsnipsSnippetManager',
        "vscode-hypersnips",
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [monacoRoot],
        }
      );
      let activeProfile = getActiveProfile();
      panel.webview.html = getHtml(
        panel.webview,
        context.extensionUri,
        readSnippetDocuments(getSnippetDir(), activeProfile),
        activeProfile
      );

      const owner = panel;
      let lastSaveId = 0;
      owner.onDidDispose(() => {
        if (panel === owner) panel = undefined;
      });

      owner.webview.onDidReceiveMessage(async (message: SnippetManagerMessage) => {
        if (panel !== owner) return;
        try {
          if (message.type == 'openSource' && message.filePath) {
            await openSource(message.filePath, message.line);
            return;
          }

          if (message.type == 'reload') {
            await refresh(message.requestId);
            return;
          }

          if (message.type == 'analyzeDocument') {
            let document = analyzeSnippetDocument(message);
            owner.webview.postMessage({
              type: 'documentAnalyzed',
              requestId: message.requestId,
              document,
            });
            return;
          }

          if (message.type == 'saveDocument') {
            // IDs increase within this panel. Consume even failed attempts before any disk I/O.
            if (message.requestId !== undefined) {
              if (!Number.isSafeInteger(message.requestId) || message.requestId <= lastSaveId) return;
              lastSaveId = message.requestId;
            }
            const savedHash = writeSnippetDocument(message);
            await refresh(message.requestId, savedHash);
            return;
          }
        } catch (error) {
          if (owner !== panel) return;
          let messageText = error instanceof Error ? error.message : String(error);
          owner.webview.postMessage({ type: 'error', requestId: message.requestId, message: messageText });
        }
      });
    })
  );
}
