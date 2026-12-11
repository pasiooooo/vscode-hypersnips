import * as vscode from 'vscode';
import { lineRange } from './utils';
import { HSnippet } from './hsnippet';

export class CompletionInfo {
  range: vscode.Range;
  completionRange: vscode.Range;
  snippet: HSnippet;
  label: string;
  groups: string[];

  constructor(snippet: HSnippet, label: string, range: vscode.Range, groups: string[]) {
    this.snippet = snippet;
    this.label = label;
    this.range = range;
    this.completionRange = new vscode.Range(range.start, range.start.translate(0, label.length));
    this.groups = groups;
  }

  toCompletionItem() {
    let completionItem = new vscode.CompletionItem(this.label);
    completionItem.range = this.range;
    completionItem.detail = this.snippet.description;
    completionItem.insertText = this.label;
    completionItem.command = {
      command: 'hsnips.expand',
      title: 'expand',
      arguments: [this],
    };

    return completionItem;
  }
}

function matchSuffixPrefix(context: string, trigger: string) {
  if (trigger.length > context.length) trigger = trigger.substring(0, context.length);
  while (trigger.length) {
    if (context.endsWith(trigger)) return trigger;
    trigger = trigger.substring(0, trigger.length - 1);
  }

  return null;
}

interface CompletionMatchContext {
  line: string;
  contextRange: vscode.Range;
  context: string;
  isPrecedingContextWhitespace: boolean;
  wordContext: string;
  longContext?: string;
}

function createCompletionMatchContext(
  document: vscode.TextDocument,
  position: vscode.Position
): CompletionMatchContext {
  // Grab everything until previous whitespace as our matching context.
  const line = document.getText(lineRange(0, position));
  const contextStart = /\S*$/.exec(line)!.index;
  const contextRange = lineRange(contextStart, position);
  const context = line.slice(contextStart);
  const word = document.getWordRangeAtPosition(position);
  return {
    line,
    contextRange,
    context,
    wordContext: word ? document.getText(new vscode.Range(word.start, position)) : context,
    isPrecedingContextWhitespace: /^\s*$/.test(line.slice(0, contextStart)),
  };
}

function getLongContext(
  document: vscode.TextDocument,
  position: vscode.Position,
  context: CompletionMatchContext
) {
  if (context.longContext === undefined) {
    let numberPrevLines = vscode.workspace
      .getConfiguration('hsnips')
      .get('multiLineContext') as number;

    context.longContext = document
      .getText(
        new vscode.Range(
          new vscode.Position(Math.max(position.line - numberPrevLines, 0), 0),
          position
        )
      )
      .replace(/\r/g, '');
  }

  return context.longContext;
}

function matchSnippet(
  document: vscode.TextDocument,
  position: vscode.Position,
  snippet: HSnippet,
  context: CompletionMatchContext,
  prefixes?: CompletionInfo[]
): CompletionInfo | undefined {
  let snippetMatches = false;
  let range = context.contextRange;
  let label = snippet.trigger;
  let groups: string[] = [];
  let matchingPrefix: string | null = null;

  if (snippet.trigger) {
    if (snippet.inword) {
      snippetMatches = context.context.endsWith(snippet.trigger);
      if (snippetMatches) matchingPrefix = snippet.trigger;
      else if (prefixes) matchingPrefix = matchSuffixPrefix(context.context, snippet.trigger);
    } else {
      const token = snippet.wordboundary ? context.wordContext : context.context;
      const lineOnly = !snippet.wordboundary && snippet.beginningofline;
      if (!lineOnly || context.isPrecedingContextWhitespace) {
        snippetMatches = lineOnly ? token.endsWith(snippet.trigger) : token === snippet.trigger;
        if ((prefixes || snippetMatches) && snippet.trigger.startsWith(token)) {
          matchingPrefix = token;
        }
      }
    }
  } else if (snippet.regexp) {
    const regexContext = snippet.multiline ? getLongContext(document, position, context) : context.line;
    const match = snippet.regexp.exec(regexContext);
    if (match) {
      const charOffset = match.index - regexContext.lastIndexOf('\n', match.index) - 1;
      const lineOffset = match[0].split('\n').length - 1;
      range = new vscode.Range(
        new vscode.Position(position.line - lineOffset, charOffset),
        position
      );
      snippetMatches = true;
      groups = match;
      label = match[0];
    }
  }

  const expand = snippet.automatic && snippetMatches;
  if (!expand && !matchingPrefix) return;
  if (matchingPrefix) {
    range = new vscode.Range(position.translate(0, -matchingPrefix.length), position);
  }
  const info = new CompletionInfo(snippet, label, range, groups);
  if (expand) return info;
  prefixes?.push(info);
}

// Either path stops on the first automatic match. Only the suggestion provider collects prefixes.
function completeSnippets(
  document: vscode.TextDocument,
  position: vscode.Position,
  snippets: HSnippet[],
  prefixes?: CompletionInfo[]
): CompletionInfo | undefined {
  const context = createCompletionMatchContext(document, position);
  for (const snippet of snippets) {
    if (!prefixes && !snippet.automatic) continue;
    const expansion = matchSnippet(document, position, snippet, context, prefixes);
    if (expansion) return expansion;
  }
}

export function getAutomaticCompletion(
  document: vscode.TextDocument,
  position: vscode.Position,
  snippets: HSnippet[]
): CompletionInfo | undefined {
  return completeSnippets(document, position, snippets);
}

export function getCompletions(
  document: vscode.TextDocument,
  position: vscode.Position,
  snippets: HSnippet[]
): CompletionInfo[] | CompletionInfo | undefined {
  const prefixes: CompletionInfo[] = [];
  return completeSnippets(document, position, snippets, prefixes) ?? prefixes;
}
