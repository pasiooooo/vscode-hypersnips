import type { LatexDocumentSnapshot } from './latexDocumentState';
export const ROW_BREAK_ENVIRONMENTS = [
  'align',
  'align*',
  'aligned',
  'alignedat',
  'alignedat*',
  'alignat',
  'alignat*',
  'xalignat',
  'xalignat*',
  'xxalignat',
  'flalign',
  'flalign*',
  'eqnarray',
  'eqnarray*',
  'gather',
  'gather*',
  'gathered',
  'lgathered',
  'rgathered',
  'split',
  'multline',
  'multline*',
  'multlined',
  'matrix',
  'matrix*',
  'pmatrix',
  'pmatrix*',
  'bmatrix',
  'bmatrix*',
  'Bmatrix',
  'Bmatrix*',
  'vmatrix',
  'vmatrix*',
  'Vmatrix',
  'Vmatrix*',
  'smallmatrix',
  'smallmatrix*',
  'psmallmatrix',
  'psmallmatrix*',
  'bsmallmatrix',
  'bsmallmatrix*',
  'Bsmallmatrix',
  'Bsmallmatrix*',
  'vsmallmatrix',
  'vsmallmatrix*',
  'Vsmallmatrix',
  'Vsmallmatrix*',
  'cases',
  'cases*',
  'dcases',
  'dcases*',
  'rcases',
  'rcases*',
  'drcases',
  'drcases*',
  'array',
  'tabular',
  'tabular*',
  'tabularx',
  'longtable',
];

const ROW_BREAK_ONLY = new Set(['gather', 'gather*', 'gathered', 'lgathered', 'rgathered', 'multline', 'multline*', 'multlined']);
export const ALIGNMENT_SEPARATOR_ENVIRONMENTS = ROW_BREAK_ENVIRONMENTS.filter(name => !ROW_BREAK_ONLY.has(name));

export const MATH_ENVIRONMENTS = [
  'math',
  'displaymath',
  'equation',
  'equation*',
  ...ROW_BREAK_ENVIRONMENTS,
];

export const TEXT_LIKE_COMMANDS = [
  'text',
  'textrm',
  'textnormal',
  'mbox',
  'operatorname',
  'mathrm',
  'label',
  'tag',
];

export const VERBATIM_LIKE_ENVIRONMENTS = [
  'verbatim',
  'verbatim*',
  'Verbatim',
  'lstlisting',
  'minted',
  'comment',
];

export const LATEX_ENVIRONMENT_TOKEN = /\\(begin|end)\s*\{([^}]+)\}/;
export const INLINE_LATEX_LITERAL_COMMAND = /^\\(?:verb\*?|Verb\*?|lstinline\*?|mintinline)$/;

export type LatexMathKind =
  | 'none'
  | 'inlineDollar'
  | 'displayDollar'
  | 'paren'
  | 'bracket'
  | 'environment';

export interface LatexContextOptions {
  extraMathEnvironments?: string[];
  extraRowBreakEnvironments?: string[];
  extraAlignmentEnvironments?: string[];
  extraTextLikeCommands?: string[];
}

export interface ResolvedLatexContextOptions {
  mathEnvironments: string[];
  rowBreakEnvironments: string[];
  alignmentEnvironments: string[];
  textLikeCommands: string[];
  verbatimLikeEnvironments: string[];
}

export interface LatexEnvironmentFrame {
  name: string;
  beginStart: number;
  beginEnd: number;
  nameStart: number;
  nameEnd: number;
}

export interface LatexEditorContext {
  environmentStack: string[];
  environmentFrames: LatexEnvironmentFrame[];
  currentEnvironment: string | undefined;
  currentEnvironmentFrame: LatexEnvironmentFrame | undefined;
  inComment: boolean;
  inMarkdownCode: boolean;
  inTextLikeCommand: boolean;
  inVerbatimLikeEnvironment: boolean;
  inMath: boolean;
  mathKind: LatexMathKind;
  canSmartEnter: boolean;
  canSmartTab: boolean;
  canInsertAlignmentSeparator: boolean;
  canExpandMathSnippet: boolean;
}

export type LatexContext = LatexEditorContext;

interface MathDelimiterFrame {
  kind: Exclude<LatexMathKind, 'none' | 'environment'>;
  start: number;
}

interface SourceRange {
  start: number;
  end: number;
}

interface LatexParsingPrefix {
  original: string;
  sanitized: string;
  markdownFenceRanges: SourceRange[];
}

function unique(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

export function resolveLatexContextOptions(
  options: LatexContextOptions = {}
): ResolvedLatexContextOptions {
  let rowBreakEnvironments = unique([
    ...ROW_BREAK_ENVIRONMENTS,
    ...(options.extraRowBreakEnvironments || []),
  ]);
  let alignmentEnvironments = unique([
    ...ALIGNMENT_SEPARATOR_ENVIRONMENTS,
    ...(options.extraAlignmentEnvironments || []),
  ]);

  return {
    rowBreakEnvironments,
    alignmentEnvironments,
    mathEnvironments: unique([
      ...MATH_ENVIRONMENTS,
      ...rowBreakEnvironments,
      ...alignmentEnvironments,
      ...(options.extraMathEnvironments || []),
    ]),
    textLikeCommands: unique([
      ...TEXT_LIKE_COMMANDS,
      ...(options.extraTextLikeCommands || []),
    ]),
    verbatimLikeEnvironments: VERBATIM_LIKE_ENVIRONMENTS,
  };
}

export function isEscaped(text: string, index: number) {
  let slashCount = 0;
  for (let i = index - 1; i >= 0 && text[i] == '\\'; i--) {
    slashCount++;
  }
  return slashCount % 2 == 1;
}

/** A bare math bracket is data; only a command, its argument or a row ending can take an option. */
export function startsLatexOption(text: string, bracket: number) {
  let i = bracket;
  const skipGap = () => { while (i > 0 && /\s/.test(text[i - 1])) i--; };
  skipGap();
  const sameLine = !text.slice(i, bracket).includes('\n');
  while (text[i - 1] === '}' || text[i - 1] === ']') {
    if (sameLine) return true;
    // A later line may continue a command's arguments, or start the first data row after a preamble.
    const opens: string[] = [];
    do {
      const ch = text[--i];
      if (!'{}[]'.includes(ch) || isEscaped(text, i)) continue;
      const top = opens[opens.length - 1];
      if (ch === '}') opens.push('{');
      else if (ch === ']' && top !== '{') opens.push('[');
      else if (ch === top) opens.pop();
    } while (i > 0 && opens.length);
    if (opens.length) return false;
    skipGap();
  }
  if (text[i - 1] === '*') i--;
  const end = i;
  while (i > 0 && /[A-Za-z]/.test(text[i - 1])) i--;
  if (text[i - 1] !== '\\') return false;
  if (i === end) return sameLine && isEscaped(text, i - 1);
  const command = text.slice(i, end);
  return !isEscaped(text, i - 1) && (sameLine || (command !== 'begin' && command !== 'end'));
}

export function findLatexCommentStart(line: string) {
  for (let at = line.indexOf('%'); at !== -1; at = line.indexOf('%', at + 1)) {
    if (!isEscaped(line, at)) return at;
  }
  return -1;
}

function maskRange(chars: string[], start: number, end: number) {
  for (let index = Math.max(start, 0); index < Math.min(end, chars.length); index++) {
    if (chars[index] != '\n' && chars[index] != '\r') {
      chars[index] = ' ';
    }
  }
}

function getMarkdownFenceRanges(text: string) {
  let ranges: SourceRange[] = [];
  if (!text.includes('```') && !text.includes('~~~')) return ranges;
  let open: { start: number; marker: string; length: number } | undefined;
  let lineStart = 0;

  while (lineStart <= text.length) {
    let newline = text.indexOf('\n', lineStart);
    let lineEnd = newline == -1 ? text.length : newline;
    let nextLineStart = newline == -1 ? text.length + 1 : newline + 1;
    let line = text.substring(lineStart, lineEnd);
    let match = /^ {0,3}(`{3,}|~{3,})/.exec(line);

    if (match) {
      let marker = match[1][0];
      let length = match[1].length;
      if (!open) {
        open = { start: lineStart, marker, length };
      } else if (marker == open.marker && length >= open.length) {
        ranges.push({ start: open.start, end: nextLineStart - 1 });
        open = undefined;
      }
    }

    lineStart = nextLineStart;
  }

  if (open) {
    ranges.push({ start: open.start, end: text.length });
  }

  return ranges;
}

function maskRegexRanges(chars: string[], text: string, regexp: RegExp) {
  let match: RegExpExecArray | null;
  while ((match = regexp.exec(text)) !== null) {
    maskRange(chars, match.index, match.index + match[0].length);
  }
}

/** Hide Markdown regions without hiding LaTeX comment markers; all source offsets stay valid. */
export function maskMarkdownForParsing(text: string, markdownFenceRanges = getMarkdownFenceRanges(text)) {
  if (!markdownFenceRanges.length && !text.includes('`') && !text.includes('<!--')) return text;
  let chars = text.split('');

  for (let range of markdownFenceRanges) {
    maskRange(chars, range.start, range.end);
  }

  maskRegexRanges(chars, text, /<!--[\s\S]*?-->/g);
  maskRegexRanges(chars, text, /`[^`\n]*`/g);

  return chars.join('');
}

export function sanitizeLatexForParsing(text: string, markdownFenceRanges = getMarkdownFenceRanges(text)) {
  const latex = maskMarkdownForParsing(text, markdownFenceRanges);
  if (!latex.includes('%')) return latex;
  return latex.replace(/[^\n]+/g, line => {
    const comment = findLatexCommentStart(line);
    return comment === -1 ? line : line.slice(0, comment) + line.slice(comment).replace(/[^\r]/g, ' ');
  });
}

export function stripLatexComments(text: string) {
  return sanitizeLatexForParsing(text);
}

function createLatexParsingPrefix(text: string, offset: number): LatexParsingPrefix {
  let original = text.substring(0, offset);
  let markdownFenceRanges = getMarkdownFenceRanges(original);
  return {
    original,
    markdownFenceRanges,
    sanitized: sanitizeLatexForParsing(original, markdownFenceRanges),
  };
}

function getOpenLatexEnvironmentFramesFromSanitized(
  beforeCursor: string,
  resolved: ResolvedLatexContextOptions
) {
  let verbatimEnvironments = new Set(resolved.verbatimLikeEnvironments);
  const stack: LatexEnvironmentFrame[] = [];
  const environmentReg = new RegExp(LATEX_ENVIRONMENT_TOKEN.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = environmentReg.exec(beforeCursor)) !== null) {
    let kind = match[1];
    let rawEnvironment = match[2];
    let environment = rawEnvironment.trim();
    let rawNameStart = match.index + match[0].indexOf('{') + 1;
    let leadingWhitespace = rawEnvironment.search(/\S/);
    let nameStart = rawNameStart + (leadingWhitespace == -1 ? 0 : leadingWhitespace);
    let nameEnd = nameStart + environment.length;
    let currentVerbatimIndex = -1;

    for (let index = stack.length - 1; index >= 0; index--) {
      if (verbatimEnvironments.has(stack[index].name)) {
        currentVerbatimIndex = index;
        break;
      }
    }

    if (currentVerbatimIndex != -1) {
      if (kind == 'end' && environment == stack[currentVerbatimIndex].name) {
        stack.splice(currentVerbatimIndex, 1);
      }
      continue;
    }

    if (kind == 'begin') {
      stack.push({
        name: environment,
        beginStart: match.index,
        beginEnd: environmentReg.lastIndex,
        nameStart,
        nameEnd,
      });
      continue;
    }

    for (let index = stack.length - 1; index >= 0; index--) {
      if (stack[index].name == environment) {
        stack.splice(index, 1);
        break;
      }
    }
  }

  return stack;
}

export function getOpenLatexEnvironmentFrames(
  text: string,
  offset: number,
  options: LatexContextOptions = {}
) {
  let resolved = resolveLatexContextOptions(options);
  let beforeCursor = sanitizeLatexForParsing(text.substring(0, offset));
  return getOpenLatexEnvironmentFramesFromSanitized(beforeCursor, resolved);
}

export function getOpenLatexEnvironmentStack(
  text: string,
  offset: number,
  options: LatexContextOptions = {}
) {
  return getOpenLatexEnvironmentFrames(text, offset, options).map((frame) => frame.name);
}

function isInAnyEnvironment(stack: string[], environments: Set<string>) {
  return stack.some((environment) => environments.has(environment));
}

export function isInsideLatexLineComment(text: string, offset: number) {
  let lineStart = text.lastIndexOf('\n', Math.max(offset - 1, 0)) + 1;
  let lineBeforeCursor = text.substring(lineStart, offset);
  return findLatexCommentStart(lineBeforeCursor) != -1;
}

export function isInsideMarkdownCode(text: string, offset: number) {
  let beforeCursor = text.substring(0, offset);
  return isInsideMarkdownCodeInPrefix(beforeCursor, getMarkdownFenceRanges(beforeCursor));
}

function isInsideMarkdownCodeInPrefix(beforeCursor: string, markdownFenceRanges: SourceRange[]) {
  if (markdownFenceRanges.some((range) => range.end == beforeCursor.length)) {
    return true;
  }

  let lineStart = beforeCursor.lastIndexOf('\n') + 1;
  let lineBeforeCursor = beforeCursor.substring(lineStart);
  let inlineBackticks = lineBeforeCursor.match(/`/g);
  return inlineBackticks ? inlineBackticks.length % 2 == 1 : false;
}

export function findMatchingBrace(text: string, openBrace: number, limit: number) {
  let depth = 0;
  for (let index = openBrace; index < limit; index++) {
    if (isEscaped(text, index)) {
      continue;
    }

    if (text[index] == '{') {
      depth++;
      continue;
    }

    if (text[index] == '}') {
      depth--;
      if (depth == 0) {
        return index;
      }
    }
  }

  return -1;
}

export function findInlineLatexLiteralEnd(text: string, command: string, offset: number) {
  const verb = /^\\verb\*?$/.test(command);
  // shortcut: nested literal options fall back to native editing; extend only if their syntax is needed.
  const header = verb ? '' : (command === '\\mintinline' ?
    /^(?:\[[^\[\]{}\r\n]*\])?\{[^{}\r\n]*\}/ : /^(?:\[[^\[\]{}\r\n]*\])?/).exec(text.slice(offset))?.[0];
  if (header === undefined) return undefined;
  const start = offset + header.length;
  const delimiter = text[start];
  if (!delimiter || /\s/.test(delimiter) || (!verb && '[]}'.includes(delimiter))) return undefined;
  const end = delimiter === '{' && !verb ?
    findMatchingBrace(text, start, text.length) : text.indexOf(delimiter, start + 1);
  return end < 0 || /[\r\n]/.test(text.slice(start, end)) ? undefined : end + 1;
}

export function isInsideTextLikeCommand(
  text: string,
  offset: number,
  options: LatexContextOptions = {}
) {
  let resolved = resolveLatexContextOptions(options);
  let sanitized = sanitizeLatexForParsing(text.substring(0, offset));
  return isInsideTextLikeCommandInSanitized(sanitized, resolved);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isInsideTextLikeCommandInSanitized(
  sanitized: string,
  resolved: ResolvedLatexContextOptions
) {
  if (resolved.textLikeCommands.length == 0) {
    return false;
  }

  const commandReg = new RegExp(
    '\\\\(' + resolved.textLikeCommands.map(escapeRegExp).join('|') + ')\\s*\\{',
    'g'
  );
  while (commandReg.exec(sanitized)) {
    let openBrace = commandReg.lastIndex - 1;
    let closeBrace = findMatchingBrace(sanitized, openBrace, sanitized.length);
    if (closeBrace == -1 || closeBrace >= sanitized.length) {
      return true;
    }
  }

  return false;
}

function getMathDelimiterStackFromSanitized(beforeCursor: string) {
  let stack: MathDelimiterFrame[] = [];

  for (let index = 0; index < beforeCursor.length; index++) {
    let char = beforeCursor[index];

    if (char == '\\') {
      let next = beforeCursor[index + 1];
      if (next == '(' || next == '[') {
        stack.push({ kind: next == '(' ? 'paren' : 'bracket', start: index });
        index++;
        continue;
      }
      if (next == ')' && stack[stack.length - 1]?.kind == 'paren') {
        stack.pop();
        index++;
        continue;
      }
      if (next == ']' && stack[stack.length - 1]?.kind == 'bracket') {
        stack.pop();
        index++;
        continue;
      }

      index++;
      continue;
    }

    if (char == '$' && !isEscaped(beforeCursor, index)) {
      let delimiter = beforeCursor[index + 1] == '$' ? '$$' : '$';
      let kind: MathDelimiterFrame['kind'] = delimiter == '$$' ? 'displayDollar' : 'inlineDollar';
      if (stack[stack.length - 1]?.kind == kind) {
        stack.pop();
      } else {
        stack.push({ kind, start: index });
      }
      if (delimiter == '$$') {
        index++;
      }
    }
  }

  return stack;
}

export function getLatexContext(
  text: string,
  offset: number,
  options: LatexContextOptions = {},
  snapshot?: LatexDocumentSnapshot
): LatexEditorContext {
  if (snapshot) return snapshot.contextAt(offset);
  let resolved = resolveLatexContextOptions(options);
  let parsedPrefix = createLatexParsingPrefix(text, offset);
  let environmentFrames = getOpenLatexEnvironmentFramesFromSanitized(
    parsedPrefix.sanitized,
    resolved
  );
  let environmentStack = environmentFrames.map((frame) => frame.name);
  let currentEnvironmentFrame = environmentFrames[environmentFrames.length - 1];
  let currentEnvironment = currentEnvironmentFrame?.name;
  let inComment = isInsideLatexLineComment(text, offset);
  let inMarkdownCode = isInsideMarkdownCodeInPrefix(
    parsedPrefix.original,
    parsedPrefix.markdownFenceRanges
  );
  let inTextLikeCommand = isInsideTextLikeCommandInSanitized(parsedPrefix.sanitized, resolved);
  let verbatimEnvironments = new Set(resolved.verbatimLikeEnvironments);
  let rowBreakEnvironments = new Set(resolved.rowBreakEnvironments);
  let alignmentEnvironments = new Set(resolved.alignmentEnvironments);
  let mathEnvironments = new Set(resolved.mathEnvironments);
  let inVerbatimLikeEnvironment = isInAnyEnvironment(environmentStack, verbatimEnvironments);
  let delimiterStack = getMathDelimiterStackFromSanitized(parsedPrefix.sanitized);
  let delimiterFrame = delimiterStack[delimiterStack.length - 1];
  let delimiterMathKind = delimiterFrame?.kind;
  const editingEnvironment = currentEnvironmentFrame &&
    (!delimiterFrame || delimiterFrame.start < currentEnvironmentFrame.beginEnd);
  let inMathEnvironment = isInAnyEnvironment(environmentStack, mathEnvironments);
  let blocked = inComment || inMarkdownCode || inTextLikeCommand || inVerbatimLikeEnvironment;
  let inMath = (Boolean(delimiterMathKind) || inMathEnvironment) && !blocked;
  let mathKind: LatexMathKind = 'none';

  if (inMath) {
    mathKind = delimiterMathKind || 'environment';
  }

  return {
    environmentStack,
    environmentFrames,
    currentEnvironment,
    currentEnvironmentFrame,
    inComment,
    inMarkdownCode,
    inTextLikeCommand,
    inVerbatimLikeEnvironment,
    inMath,
    mathKind,
    canSmartEnter: Boolean(editingEnvironment && rowBreakEnvironments.has(currentEnvironment!)) && !blocked,
    canSmartTab: Boolean(editingEnvironment && alignmentEnvironments.has(currentEnvironment!)) && !blocked,
    canInsertAlignmentSeparator: Boolean(editingEnvironment && alignmentEnvironments.has(currentEnvironment!)) && !blocked,
    canExpandMathSnippet: inMath && !blocked,
  };
}
