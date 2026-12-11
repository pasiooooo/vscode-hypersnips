import type { LatexDocumentSnapshot } from './latexDocumentState';
import {
  findLatexCommentStart,
  getLatexContext,
  LatexContextOptions,
  ALIGNMENT_SEPARATOR_ENVIRONMENTS,
  maskMarkdownForParsing,
  startsLatexOption,
} from './latexContext';
import { findLatexEnvironmentPairAt, LatexEnvironmentPair } from './environmentConvert';
import { TextEdit } from './latexEdit';
import { AlignmentStructure, getAlignmentColumnEdits, getAlignmentStructure } from './latexColumns';

interface Anchor {
  start: number;
  end: number;
  symbol: '&' | '\\\\' | '%';
}

interface AlignmentRow {
  start: number;
  source: string;
  separators: Anchor[];
  rowBreak?: Anchor;
  comment?: Anchor;
  cursor: number;
  leading: string;
  edits: TextEdit[];
  width: number;
}

function displayWidth(
  text: string,
  tabSize: number,
  characterWidths: ReadonlyMap<string, number>,
  width = 0
) {
  if (!characterWidths.size && Number.isSafeInteger(width) && width <= Number.MAX_SAFE_INTEGER - text.length &&
    !/[^\x20-\x7e]/.test(text)) return width + text.length;
  for (let char of text) {
    let code = char.codePointAt(0)!;
    if (char == '\t') {
      width += tabSize - width % tabSize;
    } else if (characterWidths.has(char)) {
      width += characterWidths.get(char)!;
    } else if (!/\p{Mark}/u.test(char)) {
      // Fall back to Unicode columns when native font measurements are unavailable.
      width += code >= 0x1100 && (
        code <= 0x115f || code == 0x2329 || code == 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code != 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff01 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x20000 && code <= 0x3fffd)
      ) ? 2 : 1;
    }
  }
  return width;
}

function setGap(row: AlignmentRow, start: number, end: number, text: string) {
  if (row.source.slice(start, end) !== text) row.edits.push({ start: row.start + start, end: row.start + end, text });
}

function alignAnchors(
  rows: AlignmentRow[], select: (row: AlignmentRow) => Anchor | undefined,
  tabSize: number,
  characterWidths: ReadonlyMap<string, number>
) {
  let column = -Infinity;
  const cells: { row: AlignmentRow; anchor: Anchor; first: number; last: number; width: number }[] = [];
  for (const row of rows) {
    const anchor = select(row);
    if (!anchor) continue;
    let first = row.cursor, last = anchor.start;
    while (last > first && (row.source[last - 1] === ' ' || row.source[last - 1] === '\t')) last--;
    // Keep everything between a row ending and its note, including optional spacing arguments.
    if (!(anchor.symbol === '%' && row.rowBreak)) {
      while (first < last && (row.source[first] === ' ' || row.source[first] === '\t')) first++;
    }
    const width = displayWidth(row.source.slice(first, last), tabSize, characterWidths, row.width);
    column = Math.max(column, width + (last === first && row.leading ? 0 : 1));
    cells.push({ row, anchor, first, last, width });
  }
  for (const { row, anchor, first, last, width } of cells) {
    const pad = ' '.repeat(Math.max(0, Math.round(column - width)));
    if (first === last) setGap(row, row.cursor, anchor.start, row.leading + pad);
    else {
      setGap(row, row.cursor, first, row.leading);
      setGap(row, last, anchor.start, pad);
    }
    row.leading = anchor.symbol === '&' ? ' ' : '';
    row.width = displayWidth(pad + anchor.symbol + row.leading, tabSize, characterWidths, width);
    row.cursor = anchor.end;
  }
}

function whitespaceEdits(row: AlignmentRow): TextEdit[] {
  // A final separator owns the space before the unfinished last cell.
  if (row.leading) {
    let end = row.cursor;
    while (row.source[end] === ' ' || row.source[end] === '\t') end++;
    setGap(row, row.cursor, end, row.leading);
  }
  return row.edits;
}

export function mapAlignmentOffset(offset: number, edits: TextEdit[]) {
  let result = offset;
  for (let edit of edits) {
    if (offset > edit.end) {
      result += edit.text.length - (edit.end - edit.start);
    } else if (offset >= edit.start) {
      // Keep the caret beside its content instead of moving it across new padding.
      result += Math.min(offset - edit.start, edit.text.length) - (offset - edit.start);
    }
  }
  return result;
}

function alignmentPair(text: string, offset: number, options: LatexContextOptions, snapshot?: LatexDocumentSnapshot) {
  const context = snapshot?.alignmentContextAt?.(offset) ?? getLatexContext(text, offset, options, snapshot);
  if (context.inMarkdownCode || context.inVerbatimLikeEnvironment) return;
  const pair = findLatexEnvironmentPairAt(text, offset, options, snapshot);
  return pair?.name && (ALIGNMENT_SEPARATOR_ENVIRONMENTS.includes(pair.name) || options.extraAlignmentEnvironments?.includes(pair.name))
    ? pair : undefined;
}

export function getAlignmentEdits(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  tabSize = 4,
  characterWidths: ReadonlyMap<string, number> = new Map(),
  snapshot?: LatexDocumentSnapshot,
  structure?: AlignmentStructure
): TextEdit[] {
  const pair = alignmentPair(text, offset, options, snapshot);
  return pair ? formatRows(text, pair, tabSize, characterWidths, structure ?? getAlignmentStructure(text, pair, snapshot)) : [];
}

type RowRange = Pick<LatexEnvironmentPair, 'beginStart' | 'beginEnd' | 'endStart'>;

function multilineRows(structure: AlignmentStructure) {
  return structure.rows.filter(row => row.dataStart !== undefined &&
    structure.source.slice(row.dataStart, row.complete ? row.end : row.bodyEnd).includes('\n'));
}

function formatRows(text: string, pair: RowRange, tabSize: number, characterWidths: ReadonlyMap<string, number>,
  structure?: AlignmentStructure): TextEdit[] {
  const multiline = structure && multilineRows(structure).map(row => {
    const first = structure!.base + row.dataStart!;
    const last = text.indexOf('\n', structure!.base + (row.complete ? row.end : row.bodyEnd));
    return { start: text.lastIndexOf('\n', first - 1) + 1, end: last < 0 ? text.length : last + 1 };
  }) || [];
  let multilineIndex = 0;
  let rows: AlignmentRow[] = [];
  let nested = 0;
  let braces = 0;
  let brackets = 0;
  let start = text.indexOf('\n', pair.beginEnd) + 1;
  if (!start) return [];
  // The usual sanitized snapshot blanks comments too. Keep their offsets in this environment,
  // but ignore percent signs in Markdown code and HTML comments just as the parser does.
  const latex = maskMarkdownForParsing(text.slice(pair.beginStart, pair.endStart));
  while (start < pair.endStart) {
    while (multilineIndex < multiline.length && multiline[multilineIndex].end <= start) multilineIndex++;
    if (multiline[multilineIndex]?.start <= start) {
      start = multiline[multilineIndex].end;
      continue;
    }
    let newline = text.indexOf('\n', start);
    let end = newline == -1 ? text.length : newline;
    if (end > pair.endStart) break;
    let source = text.slice(start, end);
    const visible = latex.slice(start - pair.beginStart, end - pair.beginStart);
    const commentStart = visible.includes('%') ? findLatexCommentStart(visible) : -1;
    const line = commentStart < 0 ? visible : visible.slice(0, commentStart);
    let indent = source.match(/^[ \t]*/)![0];
    const separators: Anchor[] = [];
    let rowBreak: Anchor | undefined;
    let skip = nested != 0 || braces != 0 || brackets != 0;
    let mathEnd: string | undefined;
    let tokens = /\\(?:begin|end)\s*\{[^}]+\}|\\[a-zA-Z]+\*?|\\[^\r\n]|\$\$?|[{}\[\]&]/g;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(line)) !== null) {
      let symbol = token[0];
      if (/^\\begin\b/.test(symbol)) {
        nested++;
        skip = true;
      } else if (/^\\end\b/.test(symbol)) {
        nested--;
        skip = true;
      } else if (/^\\(?:verb\*?|Verb\*?|lstinline\*?|mintinline)$/.test(symbol)) {
        skip = true;
        break;
      } else if (nested == 0) {
        if (mathEnd) {
          if (symbol === mathEnd) mathEnd = undefined;
        } else if (symbol === '$' || symbol === '$$' || symbol === '\\(' || symbol === '\\[') {
          mathEnd = symbol === '\\(' ? '\\)' : symbol === '\\[' ? '\\]' : symbol;
        }
        else if (symbol == '{') braces++;
        else if (symbol == '}') braces--;
        else if (symbol == '[' && !braces && (brackets || startsLatexOption(latex, start - pair.beginStart + token.index))) brackets++;
        else if (symbol == ']' && !braces && brackets) brackets--;
        else if (braces == 0 && brackets == 0) {
          if (symbol === '&') {
            separators.push({ start: token.index, end: tokens.lastIndex, symbol });
          } else if (symbol === '\\\\') {
            // Keep the terminator and its optional spacing argument intact.
            if (/^\*?(?:\[[^\]]*\])?\s*$/.test(line.slice(tokens.lastIndex))) {
              rowBreak = { start: token.index, end: tokens.lastIndex, symbol };
            } else skip = true;
            break;
          }
        }
      }
    }
    const comment: Anchor | undefined = commentStart >= 0 && !mathEnd && line.trim()
      ? { start: commentStart, end: commentStart + 1, symbol: '%' } : undefined;
    if (!skip && braces == 0 && brackets == 0 && (separators.length || rowBreak || comment)) {
      rows.push({ start, source, separators, rowBreak, comment,
        cursor: 0, leading: indent, edits: [], width: displayWidth(indent, tabSize, characterWidths) });
    }
    start = end + 1;
  }
  if (!rows.length) return [];

  // Padding before an empty first cell is not document indentation.
  const dataRows = rows.filter(row => row.separators.length || row.rowBreak);
  if (dataRows.length) {
    const contentRows = dataRows.filter(row => row.source.slice(0, (row.separators[0] ?? row.rowBreak!).start).trim());
    const base = (contentRows.length ? contentRows : dataRows).reduce((a, b) => a.width <= b.width ? a : b);
    const indent = base.leading;
    for (const row of dataRows) {
      row.leading = indent;
      row.width = base.width;
    }
  }

  const separatorCount = rows.reduce((max, row) => Math.max(max, row.separators.length), 0);
  for (let cell = 0; cell < separatorCount; cell++) {
    alignAnchors(rows, row => row.separators[cell], tabSize, characterWidths);
  }
  alignAnchors(rows, row => row.rowBreak, tabSize, characterWidths);
  alignAnchors(rows, row => row.comment, tabSize, characterWidths);
  return rows.flatMap(whitespaceEdits);
}

/** Synchronize columns and whitespace in one original-coordinate edit batch. */
export function getAutoAlignmentEdits(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  tabSize = 4,
  characterWidths: ReadonlyMap<string, number> = new Map(),
  snapshot?: LatexDocumentSnapshot,
  removedSeparator = false
): TextEdit[] {
  const pair = alignmentPair(text, offset, options, snapshot);
  if (!pair) return [];
  const structure = getAlignmentStructure(text, pair, snapshot);
  const columns = structure ? getAlignmentColumnEdits(structure, offset, removedSeparator) : [];
  if (!columns.length) return formatRows(text, pair, tabSize, characterWidths, structure);

  // In a flat body, adding missing column markers cannot change the environment or line boundaries.
  // Reparse the whole expanded source when a declaration, opaque markup or multiline row could change scope.
  const local = offset > pair.beginEnd && offset < pair.endStart &&
    columns.every(edit => edit.start === edit.end && edit.start >= structure!.base + structure!.declared.start) &&
    !/`|~~~|<!--|-->|\\(?:begin|end)\b/.test(text.slice(pair.beginEnd, pair.endStart)) && !multilineRows(structure!).length;
  const begin = local ? pair.beginStart : 0, end = local ? pair.endEnd : text.length;
  // Source anchors compose insertions, deletions and whitespace changes without overlapping edits.
  type Piece = { text: string; source?: number };
  const pieces: Piece[] = [];
  let cursor = begin;
  for (const edit of columns) {
    if (cursor < edit.start) pieces.push({ text: text.slice(cursor, edit.start), source: cursor });
    if (edit.text) pieces.push({ text: edit.text });
    cursor = edit.end;
  }
  if (cursor < end) pieces.push({ text: text.slice(cursor, end), source: cursor });
  const expanded = pieces.map(piece => piece.text).join('');
  const whitespace = local ? formatRows(expanded, { beginStart: 0, beginEnd: pair.beginEnd - begin,
    endStart: expanded.length - (pair.endEnd - pair.endStart) }, tabSize, characterWidths) :
    getAlignmentEdits(expanded, mapAlignmentOffset(offset, columns), options, tabSize, characterWidths);
  const result: TextEdit[] = [];
  let index = 0, within = 0, position = 0, replacement = '';
  cursor = begin;
  function flush(until: number) {
    if (text.slice(cursor, until) !== replacement) result.push({ start: cursor, end: until, text: replacement });
    replacement = '';
  }
  function consume(end: number, retain: boolean) {
    while (position < end && index < pieces.length) {
      const piece = pieces[index];
      const length = Math.min(end - position, piece.text.length - within);
      if (retain) {
        if (piece.source === undefined) replacement += piece.text.slice(within, within + length);
        else {
          flush(piece.source + within);
          cursor = piece.source + within + length;
        }
      }
      position += length;
      within += length;
      if (within === piece.text.length) { index++; within = 0; }
    }
  }
  for (const edit of whitespace) {
    consume(edit.start, true);
    consume(edit.end, false);
    replacement += edit.text;
  }
  consume(expanded.length, true);
  flush(end);
  return result;
}
