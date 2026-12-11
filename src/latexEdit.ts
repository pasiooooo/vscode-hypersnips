import type { LatexDocumentSnapshot } from './latexDocumentState';
import { getAlignmentColumnCompletion, getAlignmentStructure, getNewAlignmentRow } from './latexColumns';
import {
  findInlineLatexLiteralEnd,
  findLatexCommentStart,
  getLatexContext,
  INLINE_LATEX_LITERAL_COMMAND,
  LatexContextOptions,
  resolveLatexContextOptions,
  sanitizeLatexForParsing,
  startsLatexOption,
} from './latexContext';

export {
  ALIGNMENT_SEPARATOR_ENVIRONMENTS,
  findLatexCommentStart,
  getLatexContext,
  getOpenLatexEnvironmentFrames,
  getOpenLatexEnvironmentStack,
  isInsideLatexLineComment,
  isInsideMarkdownCode,
  isInsideTextLikeCommand,
  LatexContext,
  LatexContextOptions,
  LatexEditorContext,
  LatexEnvironmentFrame,
  MATH_ENVIRONMENTS,
  ROW_BREAK_ENVIRONMENTS,
  sanitizeLatexForParsing,
  stripLatexComments,
} from './latexContext';

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface SmartEnterPlan {
  handled: boolean;
  edits: TextEdit[];
  cursorOffset?: number;
}

function getLineBounds(text: string, offset: number) {
  let start = text.lastIndexOf('\n', Math.max(offset - 1, 0)) + 1;
  let nextNewline = text.indexOf('\n', offset);
  let end = nextNewline == -1 ? text.length : nextNewline;
  return { start, end };
}

function getLineIndent(line: string) {
  let match = line.match(/^\s*/);
  return match ? match[0] : '';
}

export function applyTextEditsToString(text: string, edits: TextEdit[]) {
  return edits
    .slice()
    .sort((a, b) => b.start - a.start)
    .reduce((result, edit) => {
      return result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }, text);
}

function getTextReplacement(fromText: string, toText: string): TextEdit | undefined {
  if (fromText == toText) {
    return undefined;
  }

  let start = 0;
  while (
    start < fromText.length &&
    start < toText.length &&
    fromText[start] == toText[start]
  ) {
    start++;
  }

  let fromEnd = fromText.length;
  let toEnd = toText.length;
  while (
    fromEnd > start &&
    toEnd > start &&
    fromText[fromEnd - 1] == toText[toEnd - 1]
  ) {
    fromEnd--;
    toEnd--;
  }

  return {
    start,
    end: fromEnd,
    text: toText.slice(start, toEnd),
  };
}

function shouldAppendMathLineBreak(line: string) {
  let commentStart = findLatexCommentStart(line);
  let formulaPart = commentStart == -1 ? line : line.substring(0, commentStart);
  let trimmed = formulaPart.trim();

  if (!trimmed) return false;
  if (/^\\(?:begin|end)\s*\{[^}]+\}$/.test(trimmed)) return false;
  if (/\\\\(?:\[[^\]]+\])?$/.test(trimmed)) return false;

  return true;
}

export function getSmartEnterPlan(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  snapshot?: LatexDocumentSnapshot,
  completeAlignmentColumns = false,
  eol?: '\n' | '\r\n',
  shrinkAlignmentColumns = false
): SmartEnterPlan {
  let context = getLatexContext(text, offset, options, snapshot);
  if (!context.canSmartEnter && !(completeAlignmentColumns && context.canSmartTab)) {
    return { handled: false, edits: [] };
  }

  let lineBounds = getLineBounds(text, offset);
  const hasCarriageReturn = text[lineBounds.end] == '\n' && text[lineBounds.end - 1] == '\r';
  const newline = eol ?? (completeAlignmentColumns && (hasCarriageReturn || text[lineBounds.start - 2] == '\r') ? '\r\n' : '\n');
  if ((completeAlignmentColumns || eol !== undefined) && hasCarriageReturn) lineBounds.end--;
  let line = text.substring(lineBounds.start, lineBounds.end);
  let column = offset - lineBounds.start;
  let commentStart = findLatexCommentStart(line);
  let formulaLimit = commentStart == -1 ? line.length : commentStart;

  if (column > formulaLimit) {
    return { handled: false, edits: [] };
  }

  const frame = context.currentEnvironmentFrame;
  const complete = completeAlignmentColumns && context.canSmartTab && frame &&
    resolveLatexContextOptions(options).alignmentEnvironments.includes(frame.name);
  const tail = line.slice(column, formulaLimit).trim();
  // Empty cells to the right are part of the row scaffold; never jump over actual cell contents.
  if (tail && !(complete && /^(?:&[ \t]*)*(?:(?:\\\\|\\tabularnewline)\*?(?:\[[^\]]*\])?)?$/.test(tail))) {
    return { handled: false, edits: [] };
  }

  let indent = getLineIndent(line);
  let formulaEnd = line.substring(0, formulaLimit).replace(/\s+$/, '').length;
  const existingBreak = line.slice(0, formulaEnd).match(/(?:\\\\|\\tabularnewline)\*?(?:\[[^\]]*\])?$/);
  let cells = '';
  let missing = 0;
  let columnSpecEdit: TextEdit | undefined;
  if (complete) {
    const bodyEnd = existingBreak ? line.slice(0, existingBreak.index).trimEnd().length : formulaEnd;
    if (['\\]', '\\)', '$', '$$'].includes(line.slice(0, formulaLimit).trim())) return { handled: false, edits: [] };
    const structure = getAlignmentStructure(text, frame, snapshot);
    const position = lineBounds.start + bodyEnd - frame.beginEnd;
    const row = structure?.rows.find((row) => row.start <= position && position <= row.end);
    if (structure && position >= 0 && position <= structure.declared.start) return { handled: false, edits: [] };
    if (tail) {
      const right = line.slice(column, existingBreak?.index ?? formulaLimit);
      const from = offset - frame.beginEnd;
      const separators = row?.separators.filter(s => from <= s.start && s.start < from + right.length);
      if (separators?.length !== (right.match(/&/g)?.length || 0)) return { handled: false, edits: [] };
      if (column < indent.length) indent = indent.slice(0, column);
    }
    if (row && (frame.beginEnd + (row.complete ? row.end : row.bodyEnd) > lineBounds.end ||
        (!existingBreak && row.dataStart !== undefined && frame.beginEnd + row.dataStart < lineBounds.start))) {
      return { handled: false, edits: [] };
    }
    if (structure) {
      const completion = getAlignmentColumnCompletion(text, lineBounds.start + bodyEnd, frame, snapshot, structure, shrinkAlignmentColumns);
      ({ missing, columnSpecEdit } = completion);
      if (row?.valid && completion.nextRowColumns && completion.nextRowColumns > 1 &&
          (!existingBreak || (row.complete && frame.beginEnd + row.end === lineBounds.start + existingBreak.index!))) {
        ({ indent, cells } = getNewAlignmentRow(text, structure, row, completion.nextRowColumns, indent, lineBounds.end));
      }
    }
  }
  if (tail && !cells) return { handled: false, edits: [] };
  const newLine = newline + indent;
  if (completeAlignmentColumns && existingBreak) {
    if (!missing && !columnSpecEdit) {
      if (!cells) return { handled: false, edits: [] };
      // The existing terminator (including optional spacing) and its comment need no edits.
      return { handled: true, edits: [{ start: lineBounds.end, end: lineBounds.end, text: newLine + cells }],
        cursorOffset: lineBounds.end + newLine.length };
    }
    formulaEnd = line.slice(0, existingBreak.index).trimEnd().length;
  } else if (!shouldAppendMathLineBreak(line)) {
    return { handled: false, edits: [] };
  }
  const completedBreak = ' &'.repeat(missing) + ' ' +
    (completeAlignmentColumns && existingBreak ? existingBreak[0] : '\\\\');
  const declarationEdits = columnSpecEdit ? [columnSpecEdit] : [];
  const declarationDelta = columnSpecEdit ? columnSpecEdit.text.length - (columnSpecEdit.end - columnSpecEdit.start) : 0;

  if (commentStart == -1) {
    let replaceStart = lineBounds.start + formulaEnd;
    let insertText = completedBreak + newLine;
    return {
      handled: true,
      edits: [...declarationEdits, { start: replaceStart, end: lineBounds.end, text: insertText + cells }],
      cursorOffset: replaceStart + insertText.length + declarationDelta,
    };
  }

  let replaceStart = lineBounds.start + formulaEnd;
  let replaceEnd = lineBounds.start + commentStart;
  let insertText = completedBreak + ' ';

  return {
    handled: true,
    edits: [
      ...declarationEdits,
      { start: replaceStart, end: replaceEnd, text: insertText },
      { start: lineBounds.end, end: lineBounds.end, text: newLine + cells },
    ],
    cursorOffset: lineBounds.end + insertText.length - (replaceEnd - replaceStart) + newLine.length + declarationDelta,
  };
}

export function getSmartEnterRecoveryPlan(
  beforeEnterText: string,
  offsetBeforeEnter: number,
  currentText: string,
  options: LatexContextOptions = {},
  snapshot?: LatexDocumentSnapshot,
  completeAlignmentColumns = false,
  eol?: '\n' | '\r\n',
  shrinkAlignmentColumns = false
): SmartEnterPlan {
  let desiredPlan = getSmartEnterPlan(beforeEnterText, offsetBeforeEnter, options, snapshot, completeAlignmentColumns, eol, shrinkAlignmentColumns);
  if (!desiredPlan.handled || typeof desiredPlan.cursorOffset != 'number') {
    return { handled: false, edits: [] };
  }

  let desiredText = applyTextEditsToString(beforeEnterText, desiredPlan.edits);
  let replacement = getTextReplacement(currentText, desiredText);
  if (!replacement) {
    return { handled: false, edits: [] };
  }

  return {
    handled: true,
    edits: [replacement],
    cursorOffset: desiredPlan.cursorOffset,
  };
}

export function shouldInsertAlignmentSeparator(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  snapshot?: LatexDocumentSnapshot
) {
  let context = getLatexContext(text, offset, options, snapshot);
  if (!context.canSmartTab) {
    return false;
  }

  let lineBounds = getLineBounds(text, offset);
  let line = text.substring(lineBounds.start, lineBounds.end);
  let column = offset - lineBounds.start;
  let commentStart = findLatexCommentStart(line);
  let formulaLimit = commentStart == -1 ? line.length : commentStart;
  let formulaPart = line.substring(0, formulaLimit).trim();

  if (column > formulaLimit) return false;
  if (!formulaPart && line.trim().startsWith('%')) return false;
  if (/^\\(?:begin|end)\s*\{[^}]+\}$/.test(formulaPart)) return false;

  return true;
}

export function getSmartTabPlan(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  snapshot?: LatexDocumentSnapshot
): { edits: TextEdit[]; cursorOffset: number } | undefined {
  if (!shouldInsertAlignmentSeparator(text, offset, options, snapshot)) return undefined;
  const bounds = getLineBounds(text, offset);
  const context = getLatexContext(text, offset, options, snapshot);
  const sanitized = snapshot?.sanitizedText ?? sanitizeLatexForParsing(text);
  const tokens = /\\(?:begin|end)\s*\{[^}]+\}|\\[a-zA-Z]+\*?|\\[^\r\n]|\$\$?|[{}\[\]&]/g;
  tokens.lastIndex = context.currentEnvironmentFrame?.beginEnd ?? bounds.start;
  let braces = 0, brackets = 0, nested = 0;
  let rowBreak: number | undefined;
  let mathEnd: string | undefined;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(sanitized))) {
    const symbol = token[0];
    if (mathEnd) {
      if (symbol === mathEnd) mathEnd = undefined;
      continue;
    }
    if (symbol === '\\[' || symbol === '\\(' || symbol === '$' || symbol === '$$') {
      mathEnd = symbol === '\\[' ? '\\]' : symbol === '\\(' ? '\\)' : symbol;
      continue;
    }
    if (/^\\begin\b/.test(symbol)) nested++;
    else if (/^\\end\b/.test(symbol)) {
      if (!nested) break;
      nested--;
    }
    else if (INLINE_LATEX_LITERAL_COMMAND.test(symbol)) {
      const end = findInlineLatexLiteralEnd(text, symbol, tokens.lastIndex);
      if (end === undefined || (offset > token.index && offset < end)) return undefined;
      tokens.lastIndex = end;
    } else if (symbol === '{') braces++;
    else if (symbol === '}') braces--;
    else if (symbol === '[' && !braces && (brackets || startsLatexOption(sanitized, token.index))) brackets++;
    else if (symbol === ']' && !braces && brackets) brackets--;
    else if (!nested && !braces && !brackets) {
      if (symbol === '&' && token.index >= offset) {
        const after = token.index + 1;
        const edits = text[after] === ' ' ? [] : [{ start: after,
          end: after + (text[after] === '\t' ? 1 : 0), text: ' ' }];
        return { edits, cursorOffset: after + 1 };
      }
      if (symbol === '\\\\' || /^\\tabularnewline\*?$/.test(symbol)) {
        if (token.index < bounds.start) continue;
        const lineEnd = sanitized.indexOf('\n', tokens.lastIndex);
        const suffix = /^\*?(?:\[[^\]]*\])?/.exec(sanitized.slice(tokens.lastIndex, lineEnd < 0 ? undefined : lineEnd))![0];
        const end = tokens.lastIndex + suffix.length;
        if (offset <= end || !sanitized.slice(end, offset).trim()) {
          rowBreak = token.index;
          break;
        }
      }
    }
  }
  const indentEnd = bounds.start + text.slice(bounds.start, bounds.end).match(/^[ \t]*/)![0].length;
  let start = Math.min(offset, rowBreak ?? offset), end = start;
  while (start > indentEnd && /[ \t]/.test(text[start - 1])) start--;
  while (end < bounds.end && /[ \t]/.test(text[end])) end++;
  return { edits: [{ start, end, text: ' & ' }], cursorOffset: start + 3 };
}
