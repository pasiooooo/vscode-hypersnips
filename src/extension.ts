import { LatexDocumentState } from './latexDocumentState';
import * as vscode from 'vscode';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { openExplorer } from './openFileExplorer';
import { HSnippet } from './hsnippet';
import { HSnippetInstance } from './hsnippetInstance';
import { getAutoAlignmentEdits, mapAlignmentOffset } from './latexAlignment';
import { getAlignmentStructure } from './latexColumns';
import { getFontCharacterWidths } from './fontMetrics';
import { parse } from './parser';
import { getSnippetDir } from './utils';
import { getAutomaticCompletion, getCompletions, CompletionInfo } from './completion';
import {
    getLatexContext,
    getSmartEnterPlan,
    getSmartEnterRecoveryPlan,
    getSmartTabPlan,
    shouldInsertAlignmentSeparator,
    ALIGNMENT_SEPARATOR_ENVIRONMENTS,
    LatexContextOptions,
    SmartEnterPlan,
    TextEdit,
} from './latexEdit';
import {
    CONVERTIBLE_ENVIRONMENTS,
    WRAPPABLE_MATH_ENVIRONMENTS,
    conversionNeedsTableArguments,
    createEnvironmentNameOnlyRenamePlan,
    createEnvironmentNameSyncPlan,
    createEnvironmentConversionPlan,
    createUnwrapMathStructurePlan,
    createWrapCurrentMathStructurePlan,
    createWrapEnvironmentPlan,
    EnvironmentNameLink,
    findDisplayMathDelimiterAt,
    findLatexEnvironmentPairAt,
    formatTableArguments,
    isValidEnvironmentName,
    isTableLikeEnvironment,
    SingleTextChange,
} from './environmentConvert';
import { registerSnippetManager } from './snippetManager';
import {
    discoverSnippetProfiles,
    ensureProfileDir,
    getSnippetFilesForProfile,
    normalizeProfileName,
} from './snippetProfiles';

let SNIPPETS_BY_LANGUAGE: Map<string, HSnippet[]> = new Map();
let pendingSnippetLoad: { key: string; promise: Promise<void> } | undefined;
let profileReload: {
    key: string;
    promise?: Promise<void>;
    updating: boolean;
    observed: boolean;
} | undefined;
let snippetLoadSequence = 0;
const SNIPPET_STACK: HSnippetInstance[] = [];

let insertingSnippet = false;
let applyingLatexEdit: boolean | 'nameSync' = false;
let pendingEnvironmentName: { document: vscode.TextDocument; version: number; link: EnvironmentNameLink;
    edits: TextEdit[] } | undefined;
interface AlignmentRequest {
    editor: vscode.TextEditor;
    version: number;
    targets: Map<number, number>; // environment begin -> last edited position
    timer?: ReturnType<typeof setTimeout>;
}
let pendingAlignment: AlignmentRequest | undefined;
const DEFAULT_ALIGNMENT_DELAY_MS = 500;
interface ExpectedWrite { version: number; edits: Map<number, TextEdit> }
const alignmentWrites = new WeakMap<vscode.TextDocument, ExpectedWrite>();
const enterWrites = new WeakMap<vscode.TextDocument, ExpectedWrite & { caretReady: Promise<void> }>();
let cursorRequest = 0;
let columnRemovalSequence = 0;
let pendingColumnRemovals = new WeakMap<vscode.TextDocument, {
    version: number; tokens: Map<number, { id: number; offset: number }>;
}>();
let latexContextOptionsCache:
    | {
        options: LatexContextOptions;
        key: string;
    }
    | undefined;
let documentStates = new WeakMap<vscode.TextDocument, { current: LatexDocumentState; previous?: LatexDocumentState }>();
const contextValues = new Map<string, boolean>();

function getDocumentState(document: vscode.TextDocument) {
    const { options, key } = getLatexContextOptionsState();
    const cached = documentStates.get(document);
    if (cached && cached.current.version == document.version && cached.current.optionsKey == key) return cached.current;
    const current = new LatexDocumentState(document.getText(), document.version, options);
    const previous = cached?.current.version == document.version - 1 && cached.current.optionsKey == key
        ? cached.current : undefined;
    documentStates.set(document, { current, previous });
    return current;
}

function updateDocumentState(event: vscode.TextDocumentChangeEvent) {
    const { options, key } = getLatexContextOptionsState();
    const cached = documentStates.get(event.document);
    const previous = cached?.current;
    if (previous && previous.version == event.document.version && previous.optionsKey == key) return cached!;
    let current: LatexDocumentState;
    if (previous && previous.version + 1 == event.document.version && previous.optionsKey == key) {
        try {
            current = previous.update(event.contentChanges, event.document.version, options);
        } catch {
            current = new LatexDocumentState(event.document.getText(), event.document.version, options);
        }
    } else {
        current = new LatexDocumentState(event.document.getText(), event.document.version, options);
    }
    const states = { current, previous: previous?.version == event.document.version - 1 ? previous : undefined };
    documentStates.set(event.document, states);
    return states;
}

function isLatexLikeDocument(document: vscode.TextDocument) {
    return ['latex', 'tex', 'markdown'].includes(document.languageId.toLowerCase());
}

function getStringArrayConfiguration(path: string) {
    let value = vscode.workspace.getConfiguration('hsnips').get<string[]>(path);
    return Array.isArray(value) ? value.filter((item) => typeof item == 'string') : [];
}

function getActiveSnippetProfile() {
    return normalizeProfileName(
        vscode.workspace.getConfiguration('hsnips').get<string>('profiles.activeProfile')
    );
}

function readLatexContextOptions(): LatexContextOptions {
    return {
        extraMathEnvironments: getStringArrayConfiguration('context.extraMathEnvironments'),
        extraRowBreakEnvironments: getStringArrayConfiguration('context.extraRowBreakEnvironments'),
        extraAlignmentEnvironments: getStringArrayConfiguration('context.extraAlignmentEnvironments'),
        extraTextLikeCommands: getStringArrayConfiguration('context.extraTextLikeCommands'),
    };
}

function getLatexContextOptionsState() {
    if (!latexContextOptionsCache) {
        let options = readLatexContextOptions();
        latexContextOptionsCache = {
            options,
            key: JSON.stringify(options),
        };
    }
    return latexContextOptionsCache;
}

function getLatexContextOptions(): LatexContextOptions {
    return getLatexContextOptionsState().options;
}

function getCachedLatexContext(document: vscode.TextDocument, position: vscode.Position) {
    if (!isLatexLikeDocument(document)) {
        return undefined;
    }

    return getDocumentState(document).contextAt(document.offsetAt(position));
}

function updateMathContext(editor: vscode.TextEditor | undefined) {
    let inLatexMath = false;
    let canSmartEnter = false;
    let canSmartTab = false;

    if (editor) {
        let context = getCachedLatexContext(editor.document, editor.selection.active);
        if (context) {
            inLatexMath = context.inMath;
            canSmartEnter = context.canSmartEnter;
            canSmartTab = context.canSmartTab;
        }
    }

    setMathContext('hsnips.inLatexMath', inLatexMath);
    setMathContext('hsnips.canSmartEnter', canSmartEnter);
    setMathContext('hsnips.canSmartTab', canSmartTab);
    setMathContext('hsnips.canInsertAlignmentSeparator', canSmartTab);
}

function setMathContext(key: string, value: boolean) {
    if (contextValues.get(key) == value) return;
    contextValues.set(key, value);
    void vscode.commands.executeCommand('setContext', key, value);
}

async function typeText(text: string) {
    await vscode.commands.executeCommand('type', { text });
}

async function applyEdits(editor: vscode.TextEditor, edits: TextEdit[], undoStopBefore = true, undoStopAfter = true,
    kind: true | 'nameSync' = true) {
    applyingLatexEdit = kind;
    try {
        return await editor.edit((editBuilder) => {
            for (let edit of edits) {
                editBuilder.replace(
                    new vscode.Range(
                        editor.document.positionAt(edit.start),
                        editor.document.positionAt(edit.end)
                    ),
                    edit.text
                );
            }
        }, { undoStopBefore, undoStopAfter });
    } finally {
        applyingLatexEdit = false;
    }
}

function alignmentConfig(document: vscode.TextDocument) {
    return vscode.workspace.getConfiguration('hsnips', { uri: document.uri, languageId: document.languageId });
}

function isAutoAlignEnabled(document: vscode.TextDocument) {
    return alignmentConfig(document).get<boolean>('autoAlign.enabled', true);
}

function cancelAlignment() {
    if (pendingAlignment?.timer !== undefined) clearTimeout(pendingAlignment.timer);
    pendingAlignment = undefined;
}

// Changes are sorted and expressed in the previous document's coordinates. Discard a
// replaced environment opener; keep a row anchor beside its text (before a new newline).
function mapChangedOffset(offset: number, changes: readonly SingleTextChange[], row: true): number;
function mapChangedOffset(offset: number, changes: readonly SingleTextChange[], row?: false): number | undefined;
function mapChangedOffset(offset: number, changes: readonly SingleTextChange[], row = false) {
    let delta = 0;
    for (const change of changes) {
        if (change.rangeOffset > offset) break;
        if (row && change.rangeOffset === offset) return offset + delta;
        if (offset < change.rangeOffset + change.rangeLength) {
            return row ? change.rangeOffset + delta + Math.min(offset - change.rangeOffset, change.text.length) : undefined;
        }
        delta += change.text.length - change.rangeLength;
    }
    return offset + delta;
}

function isAlignmentEnvironment(name: string) {
    return ALIGNMENT_SEPARATOR_ENVIRONMENTS.includes(name) || getLatexContextOptions().extraAlignmentEnvironments?.includes(name);
}

function trackColumnRemovals(event: vscode.TextDocumentChangeEvent, changes: readonly SingleTextChange[],
    ownEdit: boolean, previous?: LatexDocumentState) {
    const pending = pendingColumnRemovals.get(event.document);
    if (pending?.version == event.document.version) return;
    if (!pending && (ownEdit || !changes.some((change) =>
        previous?.text.slice(change.rangeOffset, change.rangeOffset + change.rangeLength).includes('&')))) return;
    const tokens = new Map<number, { id: number; offset: number }>();
    if (pending && pending.version === previous?.version) {
        for (const [begin, token] of pending.tokens) {
            const mapped = mapChangedOffset(begin, changes);
            if (mapped !== undefined) tokens.set(mapped, { id: token.id, offset: mapChangedOffset(token.offset, changes, true) });
        }
    }
    for (const change of changes) {
        if (!ownEdit && previous && previous.text.slice(change.rangeOffset, change.rangeOffset + change.rangeLength).includes('&')) {
            const pair = previous.environmentPairAt(change.rangeOffset);
            if (pair && isAlignmentEnvironment(pair.name) && change.rangeOffset >= pair.beginEnd &&
                change.rangeOffset + change.rangeLength <= pair.endStart) {
                const structure = getAlignmentStructure(previous.text, pair, previous);
                if (!structure) continue;
                const start = change.rangeOffset - structure.base, end = start + change.rangeLength;
                const row = structure.rows.find(row => row.valid && row.start <= start && end <= row.end);
                const removed = row?.separators.filter(separator => start <= separator.start && separator.start < end).length || 0;
                // A whole-row deletion or a replacement retaining its separators is not a request to shrink peers.
                if (removed <= (change.text.match(/&/g)?.length || 0)) continue;
                const begin = mapChangedOffset(pair.beginStart, changes);
                if (begin !== undefined) tokens.set(begin,
                    { id: ++columnRemovalSequence, offset: mapChangedOffset(change.rangeOffset, changes, true) });
            }
        }
    }
    if (tokens.size) pendingColumnRemovals.set(event.document, { version: event.document.version, tokens });
    else pendingColumnRemovals.delete(event.document);
}

function takeMatchingWrite<T extends ExpectedWrite>(writes: WeakMap<vscode.TextDocument, T>, event: vscode.TextDocumentChangeEvent) {
    const write = writes.get(event.document);
    if (!write || !event.contentChanges.length) return;
    writes.delete(event.document);
    if (!event.reason && write.version === event.document.version && write.edits.size === event.contentChanges.length &&
        event.contentChanges.every(({ rangeOffset, rangeLength, text }) => {
            const edit = write.edits.get(rangeOffset);
            return edit && edit.end - edit.start === rangeLength && edit.text === text;
        })) return write;
}

function scheduleAlignment(editor: vscode.TextEditor, event: vscode.TextDocumentChangeEvent, previous?: LatexDocumentState,
    ownEdit = !!takeMatchingWrite(alignmentWrites, event), enter = takeMatchingWrite(enterWrites, event), nativeEnter = false) {
    const document = event.document;
    if (!event.contentChanges.length) return; // e.g. dirty-state notifications are not edits
    if (event.reason || !isLatexLikeDocument(document) || !isAutoAlignEnabled(document)) {
        cancelAlignment();
        pendingColumnRemovals.delete(document);
        return;
    }
    const changes = [...event.contentChanges].sort((a, b) => a.rangeOffset - b.rangeOffset);
    trackColumnRemovals(event, changes, ownEdit || !!enter, previous);
    if (ownEdit) return;

    const pending = pendingAlignment;
    cancelAlignment(); // also invalidates a font measurement already in flight
    const targets = new Map<number, number>();
    if (pending?.editor === editor && pending.version === document.version - 1) {
        for (const [begin, offset] of pending.targets) {
            const mapped = mapChangedOffset(begin, changes);
            if (mapped !== undefined) targets.set(mapped, mapChangedOffset(offset, changes, true));
        }
    }
    const snapshot = getDocumentState(document);
    let touchedEnvironment = false;
    function mark(offset: number) {
        const context = snapshot.contextAt(offset);
        const frame = context.currentEnvironmentFrame;
        if (frame && !context.inMarkdownCode && !context.inVerbatimLikeEnvironment &&
            isAlignmentEnvironment(frame.name)) {
            targets.set(frame.beginStart, offset);
            touchedEnvironment = true;
        }
    }
    let delta = 0;
    for (const change of changes) {
        const start = change.rangeOffset + delta;
        mark(start);
        if (change.text.length) mark(start + change.text.length);
        for (const match of change.text.matchAll(/\\begin\s*\{[^}]+\}/g)) mark(start + match.index! + match[0].length);
        delta += change.text.length - change.rangeLength;
    }
    // A deliberate column removal belongs to its row, even if the next edit or the caret is elsewhere.
    for (const [begin, removal] of pendingColumnRemovals.get(document)?.tokens || []) targets.set(begin, removal.offset);
    if (!targets.size) return;
    const request: AlignmentRequest = { editor, version: document.version, targets };
    pendingAlignment = request;
    // A managed Enter can write several ranges, or only '&' when recovering a native newline.
    // Never race its first-cell caret restoration. A new keystroke invalidates this request as usual.
    if (touchedEnvironment && enter) {
        void enter.caretReady.then(() => flushAlignment(request));
    } else if (touchedEnvironment && nativeEnter) {
        return request; // the event handler flushes after native Enter recovery (if still current)
    } else {
        const delay = alignmentConfig(document).get<number>('autoAlign.delayMs', DEFAULT_ALIGNMENT_DELAY_MS);
        request.timer = setTimeout(() => flushAlignment(request),
            Number.isFinite(delay) ? Math.max(300, Math.min(10000, delay)) : DEFAULT_ALIGNMENT_DELAY_MS);
    }
}

async function flushAlignment(request: AlignmentRequest) {
    const { editor, version, targets } = request;
    const document = editor.document;
    const requestIsCurrent = () => pendingAlignment === request && vscode.window.activeTextEditor === editor &&
        document.version === version && isAutoAlignEnabled(document);
    try {
        if (!requestIsCurrent()) return;
        request.timer = undefined;
        const snapshot = getDocumentState(document);
        const text = snapshot.text;
        const options = getLatexContextOptions();
        const removals = pendingColumnRemovals.get(document)?.tokens;
        const environments = [];
        for (const [begin, offset] of targets) {
            const context = snapshot.contextAt(offset);
            if (context.inMarkdownCode || context.inVerbatimLikeEnvironment || context.currentEnvironmentFrame?.beginStart !== begin) continue;
            const pair = snapshot.environmentPairAt(offset);
            if (pair?.beginStart === begin && isAlignmentEnvironment(pair.name)) environments.push({ offset, pair, removal: removals?.get(begin) });
        }
        if (!environments.length) return;
        let font = vscode.workspace.getConfiguration('editor', {
            uri: editor.document.uri, languageId: editor.document.languageId,
        });
        let characterWidths = vscode.env.remoteName ? new Map<string, number>() : await getFontCharacterWidths({
            family: font.get<string>('fontFamily', 'Consolas, monospace'),
            size: font.get<number>('fontSize', 14),
            weight: font.get<string>('fontWeight', 'normal'),
            letterSpacing: font.get<number>('letterSpacing', 0),
        }, ' &' + environments.map(({ pair }) => text.slice(pair.beginEnd, pair.endStart)).join(''),
        requestIsCurrent);
        if (!requestIsCurrent()) return;
        let tabSize = typeof editor.options.tabSize == 'number' ? editor.options.tabSize : 4;
        let edits = new Map<number, TextEdit>();
        const consumed = new Set<number>();
        for (const { offset, pair, removal } of environments) {
            if (removal) {
                const structure = getAlignmentStructure(text, pair, snapshot);
                const row = structure?.rows.find(row => row.start <= offset - structure.base && offset - structure.base <= row.end);
                if (structure?.closed && row?.valid && (row.content || !row.nonData)) consumed.add(removal.id);
            }
            for (const edit of getAutoAlignmentEdits(text, offset, options, tabSize, characterWidths, snapshot, !!removal)) {
                edits.set(edit.start, edit);
            }
        }
        function consumeRemovals() {
            const pending = pendingColumnRemovals.get(editor.document);
            for (const [begin, token] of pending?.tokens || []) {
                if (consumed.has(token.id)) pending!.tokens.delete(begin);
            }
            if (!pending?.tokens.size) pendingColumnRemovals.delete(editor.document);
        }
        if (!edits.size) { consumeRemovals(); return; }
        let alignmentEdits = [...edits.values()];
        let selections = editor.selections.map((selection) => ({
            anchor: mapAlignmentOffset(editor.document.offsetAt(selection.anchor), alignmentEdits),
            active: mapAlignmentOffset(editor.document.offsetAt(selection.active), alignmentEdits),
        }));
        const selectionRequest = cursorRequest;
        const write = { version: version + 1, edits };
        alignmentWrites.set(document, write);
        let applied = false;
        try {
            applied = await editor.edit(builder => {
                for (const edit of alignmentEdits) {
                    builder.replace(new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text);
                }
            }, { undoStopBefore: false, undoStopAfter: false });
        } finally {
            if (!applied && alignmentWrites.get(document) === write) alignmentWrites.delete(document);
        }
        if (applied) consumeRemovals();
        if (applied && pendingAlignment === request && document.version === version + 1 && cursorRequest === selectionRequest &&
            vscode.window.activeTextEditor === editor) {
            editor.selections = selections.map(({ anchor, active }) => new vscode.Selection(
                document.positionAt(anchor), document.positionAt(active)));
        }
    } catch (error) {
        console.error(error);
    } finally {
        if (pendingAlignment === request) pendingAlignment = undefined;
    }
}

function hasPendingColumnRemoval(editor: vscode.TextEditor, snapshot: LatexDocumentState, offset: number) {
    const frame = snapshot.contextAt(offset).currentEnvironmentFrame;
    return Boolean(frame && pendingColumnRemovals.get(editor.document)?.tokens.has(frame.beginStart));
}

async function applyEnterPlan(editor: vscode.TextEditor, version: number, plan: SmartEnterPlan,
    autoAlign: boolean, undoStopBefore: boolean) {
    const document = editor.document;
    const selectionRequest = cursorRequest;
    let signalCaret: (() => void) | undefined;
    const write = autoAlign ? { version: version + 1, edits: new Map(plan.edits.map(edit => [edit.start, edit])),
        caretReady: new Promise<void>(resolve => { signalCaret = resolve; }) } : undefined;
    if (write) enterWrites.set(document, write);
    let applied = false;
    try {
        applied = await applyEdits(editor, plan.edits, undoStopBefore, !autoAlign);
        if (applied && plan.cursorOffset !== undefined && document.version === version + 1 &&
            cursorRequest === selectionRequest && vscode.window.activeTextEditor === editor) {
            const position = document.positionAt(plan.cursorOffset);
            editor.selection = new vscode.Selection(position, position);
            editor.revealRange(new vscode.Range(position, position));
        }
        return applied;
    } finally {
        if (!applied && write && enterWrites.get(document) === write) enterWrites.delete(document);
        signalCaret?.();
    }
}

async function smartEnter(editor: vscode.TextEditor) {
    if (editor.selections.length != 1 || !editor.selection.isEmpty) {
        await typeText('\n');
        return;
    }

    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let offset = editor.document.offsetAt(editor.selection.active);
    const autoAlign = isAutoAlignEnabled(editor.document);
    let plan = getSmartEnterPlan(text, offset, getLatexContextOptions(), snapshot, autoAlign,
        editor.document.eol == vscode.EndOfLine.CRLF ? '\r\n' : '\n',
        hasPendingColumnRemoval(editor, snapshot, offset));

    if (!plan.handled) {
        await typeText('\n');
        return;
    }

    await applyEnterPlan(editor, snapshot.version, plan, autoAlign, true);
}

function isPlainEnterChange(change: vscode.TextDocumentContentChangeEvent) {
    return change.rangeLength == 0 && /^\r?\n[ \t]*$/.test(change.text);
}

async function recoverSmartEnterAfterPlainEnter(
    editor: vscode.TextEditor,
    change: vscode.TextDocumentContentChangeEvent,
    previous: LatexDocumentState | undefined,
    current: LatexDocumentState
) {
    if (applyingLatexEdit || !isPlainEnterChange(change)) {
        return false;
    }

    let currentText = current.text;
    let beforeEnterText = previous?.text ?? (currentText.slice(0, change.rangeOffset) + currentText.slice(change.rangeOffset + change.text.length));
    const autoAlign = isAutoAlignEnabled(editor.document);
    let plan = getSmartEnterRecoveryPlan(
        beforeEnterText,
        change.rangeOffset,
        currentText,
        getLatexContextOptions(),
        previous,
        editor.selections.length == 1 && autoAlign,
        editor.document.eol == vscode.EndOfLine.CRLF ? '\r\n' : '\n',
        hasPendingColumnRemoval(editor, previous ?? current, change.rangeOffset)
    );

    if (!plan.handled || editor.document.version != current.version || vscode.window.activeTextEditor != editor) {
        return false;
    }

    return applyEnterPlan(editor, current.version, plan, autoAlign, false);
}

async function recoverEnvironmentNameSyncAfterChange(
    editor: vscode.TextEditor,
    change: vscode.TextDocumentContentChangeEvent,
    previous: LatexDocumentState | undefined,
    current: LatexDocumentState
) {
    if ((applyingLatexEdit && applyingLatexEdit !== 'nameSync') || !previous || !isLatexLikeDocument(editor.document)) {
        return false;
    }

    const pending = pendingEnvironmentName;
    pendingEnvironmentName = undefined;
    const plan = createEnvironmentNameSyncPlan(
        previous.text,
        current.text,
        change,
        getLatexContextOptions(),
        previous,
        pending?.document === editor.document && pending.version === previous.version ? pending.link : undefined
    );

    if (editor.document.version !== current.version || vscode.window.activeTextEditor !== editor) return false;
    if (plan.pendingNameLink) {
        pendingEnvironmentName = { document: editor.document, version: current.version, link: plan.pendingNameLink, edits: plan.edits };
    }
    if (!plan.handled || applyingLatexEdit) return plan.handled;

    let next = pendingEnvironmentName;
    while (next?.edits.length && next.document === editor.document && next.version === editor.document.version &&
        vscode.window.activeTextEditor === editor) {
        await applyEdits(editor, next.edits, false, false, 'nameSync');
        if (next === pendingEnvironmentName) break;
        next = pendingEnvironmentName;
    }
    return true;
}

async function nextSnippetPlaceholder() {
    if (SNIPPET_STACK[0] && !SNIPPET_STACK[0].nextPlaceholder()) {
        SNIPPET_STACK.shift();
    }
    await vscode.commands.executeCommand('jumpToNextSnippetPlaceholder');
}

async function fallbackTab() {
    if (SNIPPET_STACK.length) {
        await nextSnippetPlaceholder();
        return;
    }

    try {
        await vscode.commands.executeCommand('editor.action.insertTab');
    } catch {
        await typeText('\t');
    }
}

async function smartTab(editor: vscode.TextEditor) {
    cursorRequest++;
    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let options = getLatexContextOptions();
    const plans = editor.selections.map((selection) => {
        const offset = editor.document.offsetAt(selection.active);
        if (selection.isEmpty) return getSmartTabPlan(text, offset, options, snapshot);
        if (!shouldInsertAlignmentSeparator(text, offset, options, snapshot)) return undefined;
        const start = editor.document.offsetAt(selection.start);
        return { edits: [{ start, end: editor.document.offsetAt(selection.end), text: ' & ' }], cursorOffset: start + 3 };
    });

    if (plans.some((plan) => !plan)) {
        await fallbackTab();
        return;
    }

    const edits = [...new Map(plans.flatMap((plan) => plan!.edits).map((edit) =>
        [`${edit.start}:${edit.end}`, edit] as const)).values()];
    const cursors = plans.map((plan) => {
        const own = plan!.edits[0];
        if (!own) return mapAlignmentOffset(plan!.cursorOffset, edits);
        // Each plan includes its own edit; only earlier edits from other carets shift it.
        return plan!.cursorOffset + edits.reduce((delta, edit) => delta +
            (edit.start != own.start && edit.end <= own.start ? edit.text.length - (edit.end - edit.start) : 0), 0);
    });
    if (edits.length && !await applyEdits(editor, edits, true, !isAutoAlignEnabled(editor.document))) return;
    if (editor.document.version != snapshot.version + (edits.length ? 1 : 0) ||
        vscode.window.activeTextEditor != editor) return;
    editor.selections = cursors.map((offset) => {
        const position = editor.document.positionAt(offset);
        return new vscode.Selection(position, position);
    });
    editor.revealRange(new vscode.Range(editor.selection.active, editor.selection.active));
}

async function convertEnvironment(editor: vscode.TextEditor) {
    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let options = getLatexContextOptions();
    let selection = editor.selection;
    let offset = editor.document.offsetAt(selection.active);
    let selectionStart = editor.document.offsetAt(selection.start);
    let selectionEnd = editor.document.offsetAt(selection.end);
    let environmentPair = findLatexEnvironmentPairAt(text, offset, options, snapshot);
    let delimiterPair = findDisplayMathDelimiterAt(text, offset, snapshot);
    let currentName = environmentPair?.name;
    let target = await vscode.window.showQuickPick(
        CONVERTIBLE_ENVIRONMENTS
            .filter((environment) => environment != currentName)
            .map((environment) => ({
                label: environment,
                description: isTableLikeEnvironment(environment) ? 'table-like environment' : 'math environment',
            })),
        {
            placeHolder: currentName
                ? `Convert ${currentName} to...`
                : selection.isEmpty
                    ? 'Convert display math to...'
                    : 'Wrap selection with...',
        }
    );

    if (!target) {
        return;
    }

    let targetArguments = '';
    if (isTableLikeEnvironment(target.label)) {
        let needsArguments = !environmentPair || conversionNeedsTableArguments(text, offset, target.label, snapshot);
        if (needsArguments) {
            let columnSpec = await vscode.window.showInputBox({
                prompt: `Column specification for ${target.label}`,
                value: 'c',
                ignoreFocusOut: true,
            });
            if (columnSpec === undefined) {
                return;
            }
            targetArguments = formatTableArguments(target.label, columnSpec);
        }
    }

    let plan = !selection.isEmpty && !environmentPair && !delimiterPair
        ? createWrapEnvironmentPlan(text, selectionStart, selectionEnd, target.label, targetArguments)
        : createEnvironmentConversionPlan(text, offset, target.label, targetArguments, options, snapshot);

    if (!plan.handled) {
        vscode.window.showInformationMessage('No LaTeX environment or display math delimiter found at the cursor.');
        return;
    }

    let inserted = await applyEdits(editor, plan.edits);
    if (inserted && typeof plan.cursorOffset == 'number') {
        let newPosition = editor.document.positionAt(plan.cursorOffset);
        editor.selection = new vscode.Selection(newPosition, newPosition);
        editor.revealRange(new vscode.Range(newPosition, newPosition));
    }
}

async function renameMatchingEnvironment(editor: vscode.TextEditor) {
    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let offset = editor.document.offsetAt(editor.selection.active);
    let pair = findLatexEnvironmentPairAt(text, offset, getLatexContextOptions(), snapshot);
    if (!pair) {
        vscode.window.showInformationMessage('No LaTeX environment found at the cursor.');
        return;
    }

    let targetName = await vscode.window.showInputBox({
        prompt: `Rename matching \\begin/\\end for ${pair.name}`,
        value: pair.name,
        ignoreFocusOut: true,
        validateInput(value) {
            return isValidEnvironmentName(value.trim()) ? undefined : 'Environment name cannot be empty or contain braces/whitespace.';
        },
    });
    if (targetName === undefined) {
        return;
    }

    let plan = createEnvironmentNameOnlyRenamePlan(pair, targetName);
    if (!plan.handled) {
        return;
    }

    let inserted = await applyEdits(editor, plan.edits);
    if (inserted && typeof plan.cursorOffset == 'number') {
        let newPosition = editor.document.positionAt(plan.cursorOffset);
        editor.selection = new vscode.Selection(newPosition, newPosition);
        editor.revealRange(new vscode.Range(newPosition, newPosition));
    }
}

async function pickMathStructureTarget() {
    let target = await vscode.window.showQuickPick(
        WRAPPABLE_MATH_ENVIRONMENTS.map((environment) => ({
            label: environment,
            description: isTableLikeEnvironment(environment) ? 'matrix/table-like environment' : 'math environment',
        })),
        { placeHolder: 'Wrap with...' }
    );
    return target?.label;
}

async function getTargetArgumentsIfNeeded(targetName: string) {
    if (!isTableLikeEnvironment(targetName)) {
        return '';
    }

    let columnSpec = await vscode.window.showInputBox({
        prompt: `Column specification for ${targetName}`,
        value: 'c',
        ignoreFocusOut: true,
    });
    if (columnSpec === undefined) {
        return undefined;
    }
    return formatTableArguments(targetName, columnSpec);
}

async function wrapMathStructure(editor: vscode.TextEditor) {
    let targetName = await pickMathStructureTarget();
    if (!targetName) {
        return;
    }

    let targetArguments = await getTargetArgumentsIfNeeded(targetName);
    if (targetArguments === undefined) {
        return;
    }

    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let selection = editor.selection;
    let selectionStart = editor.document.offsetAt(selection.start);
    let selectionEnd = editor.document.offsetAt(selection.end);
    let plan = !selection.isEmpty
        ? createWrapEnvironmentPlan(text, selectionStart, selectionEnd, targetName, targetArguments)
        : createWrapCurrentMathStructurePlan(
            text,
            editor.document.offsetAt(selection.active),
            targetName,
            targetArguments,
            getLatexContextOptions(),
            snapshot
        );

    if (!plan.handled) {
        vscode.window.showInformationMessage('Select text or place the cursor inside a math structure to wrap.');
        return;
    }

    let inserted = await applyEdits(editor, plan.edits);
    if (inserted && typeof plan.cursorOffset == 'number') {
        let newPosition = editor.document.positionAt(plan.cursorOffset);
        editor.selection = new vscode.Selection(newPosition, newPosition);
        editor.revealRange(new vscode.Range(newPosition, newPosition));
    }
}

async function unwrapMathStructure(editor: vscode.TextEditor) {
    let snapshot = getDocumentState(editor.document);
    let text = snapshot.text;
    let plan = createUnwrapMathStructurePlan(
        text,
        editor.document.offsetAt(editor.selection.active),
        getLatexContextOptions(),
        snapshot
    );

    if (!plan.handled) {
        vscode.window.showInformationMessage('No supported math structure found at the cursor.');
        return;
    }

    let inserted = await applyEdits(editor, plan.edits);
    if (inserted && typeof plan.cursorOffset == 'number') {
        let newPosition = editor.document.positionAt(plan.cursorOffset);
        editor.selection = new vscode.Selection(newPosition, newPosition);
        editor.revealRange(new vscode.Range(newPosition, newPosition));
    }
}

function snippetLoadKey() {
    return JSON.stringify([getSnippetDir(), getActiveSnippetProfile()]);
}

function loadSnippets(): Promise<void> {
    const snippetDir = getSnippetDir();
    const profile = getActiveSnippetProfile();
    const key = JSON.stringify([snippetDir, profile]);
    if (pendingSnippetLoad?.key == key) return pendingSnippetLoad.promise;
    const sequence = ++snippetLoadSequence;
    const promise = Promise.resolve().then(() => {
        const next = new Map<string, HSnippet[]>();
        if (!existsSync(snippetDir)) mkdirSync(snippetDir);
        for (let entry of getSnippetFilesForProfile(snippetDir, profile)) {
            let snippetList = next.get(entry.language);
            if (!snippetList) {
                snippetList = [];
                next.set(entry.language, snippetList);
            }
            snippetList.push(...parse(readFileSync(entry.filePath, 'utf8')));
        }
        const globalSnippets = next.get('all');
        if (globalSnippets) {
            for (let [language, snippetList] of next) {
                if (language != 'all') snippetList.push(...globalSnippets);
            }
        }
        for (let snippetList of next.values()) {
            snippetList.sort((a, b) => b.priority - a.priority);
        }
        if (sequence == snippetLoadSequence) SNIPPETS_BY_LANGUAGE = next;
    }).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Failed to load snippets: ${message}`);
    }).finally(() => {
        if (pendingSnippetLoad?.promise == promise) pendingSnippetLoad = undefined;
    });
    pendingSnippetLoad = { key, promise };
    return promise;
}

function loadSnippetProfile(): Promise<void> {
    const operation = profileReload;
    if (operation && operation.key == snippetLoadKey()) {
        operation.observed = true;
        operation.promise ??= loadSnippets();
        if (!operation.updating) profileReload = undefined;
        return operation.promise;
    }
    profileReload = undefined;
    return loadSnippets();
}

async function selectSnippetProfile() {
    let snippetDir = getSnippetDir();
    if (!existsSync(snippetDir)) {
        mkdirSync(snippetDir);
    }

    let activeProfile = getActiveSnippetProfile();
    let profiles = discoverSnippetProfiles(snippetDir);
    let picked = await vscode.window.showQuickPick(
        [
            {
                label: 'Base only',
                description: activeProfile ? undefined : 'current',
                profile: '',
            },
            ...profiles.map((profile) => ({
                label: profile,
                description: profile == activeProfile ? 'current' : undefined,
                profile,
            })),
        ],
        { placeHolder: 'Select active snippet profile' }
    );

    if (!picked) {
        return;
    }

    const configuration = vscode.workspace.getConfiguration('hsnips');
    const unchanged = picked.profile == (configuration.get<string>('profiles.activeProfile') ?? '');
    const operation = {
        key: JSON.stringify([snippetDir, picked.profile]),
        promise: undefined as Promise<void> | undefined,
        updating: true,
        observed: false,
    };
    profileReload = operation;
    let updated = false;
    try {
        await configuration.update('profiles.activeProfile', picked.profile, vscode.ConfigurationTarget.Global);
        updated = true;
        await (operation.promise ??= loadSnippets());
    } finally {
        operation.updating = false;
        if (profileReload == operation && (!updated || unchanged || operation.observed)) {
            profileReload = undefined;
        }
    }
    vscode.window.showInformationMessage(
        picked.profile ? `vscode-hypersnips profile: ${picked.profile}` : "vscode-hypersnips profile: base only"
    );
}

async function openActiveSnippetProfile() {
    let snippetDir = getSnippetDir();
    let activeProfile = getActiveSnippetProfile();
    if (!activeProfile) {
        vscode.window.showInformationMessage('No active snippet profile selected. Opening the base snippets directory.');
        openExplorer(snippetDir);
        return;
    }

    openExplorer(ensureProfileDir(snippetDir, activeProfile));
}

// This function may be called after a snippet expansion, in which case the original text was
// replaced by the snippet label, or it may be called directly, as in the case of an automatic
// expansion. Depending on which case it is, we have to delete a different editor range before
// triggering the real hsnip expansion.
export async function expandSnippet(
    completion: CompletionInfo,
    editor: vscode.TextEditor,
    snippetExpansion = false
) {
    let snippetInstance = new HSnippetInstance(
        completion.snippet,
        editor,
        completion.range.start,
        completion.groups
    );

    let insertionRange: vscode.Range | vscode.Position = completion.range.start;

    // The separate deletion is a workaround for a VsCodeVim bug, where when we trigger a snippet which
    // has a replacement range, it will go into NORMAL mode, see issues #28 and #36.

    // TODO: Go back to inserting the snippet and removing in a single command once the VsCodeVim bug
    // is fixed.

    insertingSnippet = true;
    await editor.edit(
        (eb) => {
            eb.delete(snippetExpansion ? completion.completionRange : completion.range);
        },
        { undoStopAfter: false, undoStopBefore: !snippetExpansion }
    );

    await editor.insertSnippet(snippetInstance.snippetString, insertionRange, {
        undoStopAfter: false,
        undoStopBefore: false,
    });

    if (snippetInstance.selectedPlaceholder != 0) SNIPPET_STACK.unshift(snippetInstance);
    insertingSnippet = false;
}

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(new vscode.Disposable(cancelAlignment));
    loadSnippets();
    if (vscode.window.activeTextEditor && isLatexLikeDocument(vscode.window.activeTextEditor.document)) {
        getDocumentState(vscode.window.activeTextEditor.document);
    }
    updateMathContext(vscode.window.activeTextEditor);
    registerSnippetManager(context, loadSnippets, getActiveSnippetProfile);

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.openSnippetsDir', () => openExplorer(getSnippetDir()))
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.openSnippetFile', async () => {
            let snippetDir = getSnippetDir();
            let files = readdirSync(snippetDir);
            let selectedFile = await vscode.window.showQuickPick(files);

            if (selectedFile) {
                let document = await vscode.workspace.openTextDocument(path.join(snippetDir, selectedFile));
                vscode.window.showTextDocument(document);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.reloadSnippets', () => loadSnippets())
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.selectProfile', () => selectSnippetProfile())
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.openActiveProfile', () => openActiveSnippetProfile())
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.leaveSnippet', () => {
            while (SNIPPET_STACK.length) SNIPPET_STACK.pop();
            vscode.commands.executeCommand('leaveSnippet');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.nextPlaceholder', () => {
            return nextSnippetPlaceholder();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('hsnips.prevPlaceholder', () => {
            if (SNIPPET_STACK[0] && !SNIPPET_STACK[0].prevPlaceholder()) {
                SNIPPET_STACK.shift();
            }
            vscode.commands.executeCommand('jumpToPrevSnippetPlaceholder');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.smartEnter', (editor) => {
            return smartEnter(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.matrixTab', (editor) => {
            return smartTab(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.smartTab', (editor) => {
            return smartTab(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.convertEnvironment', (editor) => {
            return convertEnvironment(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.renameMatchingEnvironment', (editor) => {
            return renameMatchingEnvironment(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.wrapMathStructure', (editor) => {
            return wrapMathStructure(editor);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand('hsnips.unwrapMathStructure', (editor) => {
            return unwrapMathStructure(editor);
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.languageId == 'hsnips') {
                loadSnippets();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerTextEditorCommand(
            'hsnips.expand',
            (editor, _, completion: CompletionInfo) => {
                expandSnippet(completion, editor, true);
            }
        )
    );

    function getDocumentLatexContext(document: vscode.TextDocument, offset: number) {
        return getCachedLatexContext(document, document.positionAt(offset));
    }

    function getEditorLatexContext(editor: vscode.TextEditor, position = editor.selection.start) {
        return getDocumentLatexContext(editor.document, editor.document.offsetAt(position));
    }

    function canExpandSnippetInContext(
        snippet: HSnippet,
        latexContext: ReturnType<typeof getEditorLatexContext>
    ) {
        if (snippet.math) {
            return Boolean(latexContext?.canExpandMathSnippet);
        }
        if (snippet.text && latexContext?.inMath) {
            return false;
        }
        return true;
    }

    // Forward all document changes so that the active snippet can update its related blocks.
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(async (e) => {
            const states = isLatexLikeDocument(e.document) ? updateDocumentState(e) : undefined;
            const ownAlignment = !!takeMatchingWrite(alignmentWrites, e);
            const enter = takeMatchingWrite(enterWrites, e);
            const nativeEnter = !enter && !ownAlignment && !applyingLatexEdit && !insertingSnippet && !e.reason &&
                e.contentChanges.length > 0 && e.contentChanges.every(change => /^\r?\n[ \t]*$/.test(change.text));
            let newlineAlignment: AlignmentRequest | undefined;
            let activeEditor = vscode.window.activeTextEditor;
            try {
                if (activeEditor && e.document == activeEditor.document) {
                    updateMathContext(activeEditor);
                    newlineAlignment = scheduleAlignment(activeEditor, e, states?.previous, ownAlignment, enter, nativeEnter);
                }

                if (SNIPPET_STACK.length && SNIPPET_STACK[0].editor.document == e.document) {
                    SNIPPET_STACK[0].update(e.contentChanges);
                }

                if (insertingSnippet || ownAlignment || enter) return;

                let mainChange = e.contentChanges[0];

                if (!mainChange) return;

                if (
                    activeEditor &&
                    !e.reason &&
                    e.document == activeEditor.document &&
                    e.contentChanges.length == 1 && states &&
                    await recoverEnvironmentNameSyncAfterChange(
                        activeEditor,
                        mainChange,
                        states.previous,
                        states.current
                    )
                ) {
                    return;
                }

                if (activeEditor && e.document === activeEditor.document && (nativeEnter || isPlainEnterChange(mainChange))) {
                    if (nativeEnter && e.contentChanges.length === 1 && isPlainEnterChange(mainChange)) {
                        await recoverSmartEnterAfterPlainEnter(
                            activeEditor, mainChange, states?.previous, states?.current ?? getDocumentState(e.document)
                        );
                    }
                    return;
                }

                // Let's try to detect only events that come from keystrokes.
                if (mainChange.text.length != 1) return;

                let snippets = SNIPPETS_BY_LANGUAGE.get(e.document.languageId.toLowerCase());
                if (!snippets) snippets = SNIPPETS_BY_LANGUAGE.get('all');
                if (!snippets) return;
                let editor = vscode.window.activeTextEditor;
                if (!editor || e.document != editor.document) return;

                let latexContext = getEditorLatexContext(editor);
                snippets = snippets.filter((snippet) => snippet.automatic && canExpandSnippetInContext(snippet, latexContext));

                let mainChangePosition = mainChange.range.start.translate(0, mainChange.text.length);
                let completion = getAutomaticCompletion(e.document, mainChangePosition, snippets);

                if (completion) {
                    expandSnippet(completion, editor);
                    return;
                }
            } catch (error) {
                console.error(error);
            } finally {
                if (newlineAlignment && pendingAlignment === newlineAlignment) void flushAlignment(newlineAlignment);
            }
        })
    );

    context.subscriptions.push(vscode.workspace.onDidCloseTextDocument((document) => {
        documentStates.delete(document);
        pendingColumnRemovals.delete(document);
        alignmentWrites.delete(document);
        enterWrites.delete(document);
        if (pendingAlignment?.editor.document === document) cancelAlignment();
    }));

    // Remove any stale snippet instances.
    context.subscriptions.push(
        vscode.window.onDidChangeVisibleTextEditors(() => {
            while (SNIPPET_STACK.length) SNIPPET_STACK.pop();
            updateMathContext(vscode.window.activeTextEditor);
        })
    );

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            if (pendingAlignment && pendingAlignment.editor !== editor) cancelAlignment();
            pendingEnvironmentName = undefined;
            if (editor) {
                if (isLatexLikeDocument(editor.document)) getDocumentState(editor.document);
            }
            updateMathContext(editor);
        })
    );

    context.subscriptions.push(
        vscode.window.onDidChangeTextEditorSelection((e) => {
            if (e.kind) cursorRequest++;
            while (SNIPPET_STACK.length) {
                if (e.selections.some((s) => SNIPPET_STACK[0].range.contains(s))) {
                    break;
                }
                SNIPPET_STACK.shift();
            }
            updateMathContext(e.textEditor);
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('hsnips.autoAlign') || event.affectsConfiguration('hsnips.context')) {
                cancelAlignment();
                pendingColumnRemovals = new WeakMap();
            }
            if (event.affectsConfiguration('hsnips.context')) {
                documentStates = new WeakMap();
                latexContextOptionsCache = undefined;
                updateMathContext(vscode.window.activeTextEditor);
            }
            if (event.affectsConfiguration('hsnips.profiles.activeProfile')) {
                void loadSnippetProfile();
            }
        })
    );

    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider([{ scheme: 'untitled' }, { scheme: 'file' }], {
            provideCompletionItems(document: vscode.TextDocument, position: vscode.Position) {
                let snippets = SNIPPETS_BY_LANGUAGE.get(document.languageId.toLowerCase());
                if (!snippets) snippets = SNIPPETS_BY_LANGUAGE.get('all');
                if (!snippets) return;
                let editor = vscode.window.activeTextEditor;
                if (!editor || document != editor.document) return;
                let latexContext = getDocumentLatexContext(document, document.offsetAt(position));
                snippets = snippets.filter((snippet) => canExpandSnippetInContext(snippet, latexContext));

                let completions = getCompletions(document, position, snippets);
                if (completions && Array.isArray(completions)) {
                    return completions.map((c) => c.toCompletionItem());
                }
            },
        })
    );
}
