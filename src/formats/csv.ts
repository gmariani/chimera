import { field } from '../core/bytes';
import type { Field, FormatParser, TableRow } from '../core/types';
import { readText, textParts } from './text';

/**
 * Tables as text: a line for each row, with its values separated by commas (.csv) or tabs (.tsv). RFC 4180 (2005)
 * describes what programs had long done: a value with a separator, a line break or a quote in it goes in quotes, and a
 * quote inside it is written twice. Programs take more than it allows, and so does this: other separators (Excel writes
 * semicolons where the comma is the decimal mark, and tabs as "Unicode text"), rows of different lengths, blank lines,
 * and Excel's own first line, "sep=;". Where a quote is out of place, it's read as Python's csv module does.
 *
 * Nothing in the file says what separates its values, or whether its first row is headings: both are worked out from it.
 * Any text can be a table, so a file is only taken for one by its name.
 *
 * What a spreadsheet program does with the values is the danger: one that starts with = is a formula to it, and a
 * formula can start a program (DDE) or send data to an address.
 */

const SEPARATORS: Record<string, [one: string, many: string]> = {
    ',': ['a comma', 'Commas'],
    ';': ['a semicolon', 'Semicolons'],
    '\t': ['a tab', 'Tabs'],
    '|': ['a vertical bar', 'Vertical bars (|)'],
};
/** What's shown, at most. */
const MOST_COLUMNS = 200;
const MOST_CELLS = 300_000;
const MOST_SHOWN = 500;
/** Values in the structure, at most. */
const MOST_FIELDS = 20_000;
/** Rows looked at to tell the separator, and the headings. */
const SAMPLED = 50;

const n = (v: number) => v.toLocaleString('en-US');
const count = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const short = (s: string, most: number) => (s.length > most ? `${s.slice(0, most)}…` : s);

interface Cell {
    value: string;
    /** Where it ends in the text, its separator or line break with it. */
    end: number;
}
interface Row {
    cells: Cell[];
    start: number;
    /** The line it starts on, from 1. */
    line: number;
}
interface Problems {
    /** The line of a quote that's never closed. */
    open?: number;
    /** Values with more after their closing quote: how many, and the first one's line. */
    after: number;
    firstAfter: number;
}

/** Reads rows from `at` on, giving each to `take` until it says to stop. Blank lines are passed over. */
function readRows(text: string, separator: string, at: number, firstLine: number, take: (row: Row) => boolean): Problems {
    const problems: Problems = { after: 0, firstAfter: 0 };
    const stop = new RegExp(`[${/[\w\s]/.test(separator) ? separator : `\\${separator}`}\\r\\n]`, 'g');
    let line = firstLine;
    while (at < text.length) {
        const row: Row = { cells: [], start: at, line };
        for (;;) {
            let value = '';
            let quoted = false;
            if (text[at] === '"') {
                const opened = line;
                let from = at + 1;
                quoted = true;
                for (;;) {
                    const quote = text.indexOf('"', from);
                    const piece = text.slice(from, quote < 0 ? text.length : quote);
                    value += piece;
                    line += piece.match(/\r\n|\n|\r/g)?.length ?? 0;
                    if (quote < 0) {
                        problems.open ??= opened;
                        from = text.length;
                        break;
                    }
                    from = quote + 1;
                    if (text[from] !== '"') break;
                    value += '"';
                    from++;
                }
                at = from;
            }
            stop.lastIndex = at;
            const end = stop.exec(text)?.index ?? text.length;
            if (quoted && end > at && !problems.after++) problems.firstAfter = line;
            value += text.slice(at, end);
            const separated = text[end] === separator;
            at = separated || end >= text.length ? end + 1 : text[end] === '\r' && text[end + 1] === '\n' ? end + 2 : end + 1;
            row.cells.push({ value, end: Math.min(at, text.length) });
            if (!separated) break;
            // A separator at the very end has an empty value after it.
            if (at >= text.length) {
                row.cells.push({ value: '', end: text.length });
                break;
            }
        }
        line++;
        const blank = row.cells.length === 1 && !row.cells[0].value && !/"/.test(text.slice(row.start, row.cells[0].end));
        if (!blank && !take(row)) break;
    }
    return problems;
}

/** What separates the values: what splits the first rows into the same number of values, more than one. */
function findSeparator(text: string, name: string): string {
    let best = /\.tsv$/i.test(name) ? '\t' : ',';
    let score = 0;
    // The comma last: it's in numbers and text too. A tab or a semicolon that fits every row isn't there by chance.
    for (const separator of ['\t', ';', '|', ',']) {
        const widths: number[] = [];
        readRows(text, separator, 0, 1, (row) => widths.push(row.cells.length) < SAMPLED);
        const width = widths[0] ?? 0;
        // (Rows may leave off values at their end, but not add any.)
        const fits = widths.filter((w) => w === width).length + widths.filter((w) => w > 1 && w < width).length / 2;
        const found = width > 1 ? fits / widths.length : widths.filter((w) => w > 1).length / (widths.length || 1) / 4;
        if (found > score) {
            best = separator;
            score = found;
        }
    }
    return best;
}

const isNumber = (s: string) => /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(s);
/** Numbers and dates however they're written: values, not headings. */
const isValue = (s: string) => /^\s*[-+$€£(]*(?:0x[\da-f]+|[\d.,:/\s-]*\d[\d.,:/\s-]*)[%)]*\s*$/i.test(s.slice(0, 100));

/** Whether the first row is headings: names, each different, with no numbers or dates among them. */
function hasHeadings(rows: Row[]): boolean {
    if (rows.length < 2) return false;
    const names = rows[0].cells.map((c) => c.value.trim());
    const given = names.filter(Boolean);
    return given.length > names.length / 2 && new Set(given).size === given.length && !given.some((v) => isValue(v) || v.length > 200);
}

/** What a formula would do in a spreadsheet program. */
function formulaKind(value: string): 'program' | 'address' | 'formula' | null {
    if (!/^\s*[=+@-]/.test(value) || isValue(value)) return null;
    const start = value.slice(0, 2000);
    // cmd|'/c calc'!A1: the program, what it's told, and a cell.
    if (/[=+@-]\s*['"]?[\w.\\/: ]{1,100}['"]?\|\s*(?:'[^']*'|"[^"]*"|[^\s!'"]{1,300})\s*!/.test(start)) return 'program';
    if (/\b(?:HYPERLINK|WEBSERVICE|IMPORTXML|IMPORTDATA|IMPORTHTML|IMPORTFEED|IMPORTRANGE|IMAGE)\s*\(/i.test(start)) return 'address';
    // A minus or a plus also starts ordinary text, such as a list's dash or a phone number.
    return /^\s*=/.test(value) ? 'formula' : null;
}

/** How far into the file each place in the text is, asked in order. */
function byteCounter(text: string, encoding: string, from: number): (at: number) => number {
    if (encoding !== 'utf-8') return (at) => from + at * (encoding === 'latin1' ? 1 : 2);
    let [seen, bytes] = [0, from];
    return (at) => {
        for (; seen < at; seen++) {
            const c = text.charCodeAt(seen);
            // (Half of a pair is 2 of the 4 bytes the two take.)
            bytes += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3;
        }
        return bytes;
    };
}

const parser: FormatParser = {
    parse(data, context) {
        const { text: all, encoding } = readText(data);
        const fields = textParts(data, encoding, all.split(/\r\n|\n|\r/).length);
        const body = fields.find((f) => f.name === 'Text');
        const from = body?.offset ?? 0;
        const text = new TextDecoder(encoding).decode(data.subarray(from, from + (body?.length ?? 0)));

        // Excel's first line that says what the separator is, which it doesn't show.
        const said = /^sep=([^\r\n"])(?:\r\n|\n|\r|$)/i.exec(text);
        const separator = said?.[1] ?? findSeparator(text, context.name ?? context.label ?? '');
        const [by, separators] = SEPARATORS[separator] ?? [`“${separator}”`, `“${separator}”`];
        const begins = said?.[0].length ?? 0;
        const first: Row[] = [];
        readRows(text, separator, begins, said ? 2 : 1, (row) => first.push(row) < SAMPLED);
        const headed = hasHeadings(first);
        const names = headed ? first[0].cells.map((c) => c.value.trim()) : [];
        const nameOf = (c: number) => (names[c] ? short(names[c], 100) : `Column ${c + 1}`);

        const warnings: string[] = [];
        const alerts: string[] = [];
        const children: Field[] = [];
        const byteAt = byteCounter(text, encoding, from);
        if (said) children.push(field('Separator', from, byteAt(begins) - from, separator, 'Tells Excel what separates the values. Excel doesn’t show this line; other programs take it for a row.'));
        const group = 'Values';
        const shown: TableRow[] = [];
        let [rows, width, cells, unshown, made, described, before] = [0, 0, 0, 0, 0, 0, byteAt(begins)];
        let [shorter, longer, firstLonger] = [0, 0, 0];
        const widthWanted = first[0]?.cells.length ?? 0;
        /** For each column, how many of its values there are, and how many are numbers. */
        const numbers: [filled: number, numeric: number][] = [];
        const formulas = { program: [] as [number, string][], address: [] as [number, string][], formula: 0, programs: 0, addresses: 0 };
        const problems = readRows(text, separator, begins, said ? 2 : 1, (row) => {
            const index = rows++;
            const heading = headed && index === 0;
            const many = row.cells.length;
            width = Math.max(width, many);
            if (many < widthWanted) shorter++;
            if (many > widthWanted && !longer++) firstLonger = row.line;
            const show = cells < MOST_CELLS;
            const made1: Record<string, string> = { line: String(row.line) };
            for (const [c, { value }] of row.cells.entries()) {
                if (!heading && value) {
                    cells++;
                    if (c < MOST_COLUMNS) {
                        const column = (numbers[c] ??= [0, 0]);
                        column[0]++;
                        if (isNumber(value)) column[1]++;
                    }
                    if (show && c < MOST_COLUMNS) made1[`c${c}`] = short(value, MOST_SHOWN);
                    else unshown++;
                }
                const kind = value.length > 1 ? formulaKind(value) : null;
                if (kind === 'formula') formulas.formula++;
                else if (kind) {
                    formulas[kind === 'program' ? 'programs' : 'addresses']++;
                    if (formulas[kind].length < 5) formulas[kind].push([row.line, short(value.replace(/\s+/g, ' ').trim(), 200)]);
                }
            }
            // Where it is in the file, after any blank lines.
            const start = byteAt(row.start);
            if (start > before && made <= MOST_FIELDS) children.push(field('Blank lines', before, start - before));
            let at = start;
            const inside: Field[] = [];
            const describe = made + many <= MOST_FIELDS;
            for (const [c, cell] of row.cells.entries()) {
                const end = byteAt(cell.end);
                // (A last value that's empty, at the very end of the file, has no bytes to mark.)
                if (describe && end > at) inside.push(field(heading ? `Column ${c + 1}` : nameOf(c), at, end - at, short(cell.value, MOST_SHOWN) || 'empty'));
                at = end;
            }
            made += many;
            if (describe) {
                described++;
                children.push({
                    ...field(
                        heading ? 'Headings' : `Row ${n(headed ? index : index + 1)}`,
                        start,
                        at - start,
                        short(row.cells.map((c) => c.value).join(' · '), 200),
                        heading ? 'The first row: what each column is called.' : `Each value ends at ${by}, the last one at the end of the line.`,
                        heading ? 'header' : 'record'
                    ),
                    children: inside,
                });
            }
            before = at;
            if (!heading && show) shown.push({ group, cells: made1, places: { line: { offset: start, length: at - start } } });
            return true;
        });
        const end = from + (body?.length ?? 0);
        const told = children.length ? children[children.length - 1].offset + children[children.length - 1].length : from;
        if (children.length && told < end)
            children.push(
                described < rows
                    ? field('The rest', told, end - told, count(rows - described, 'row'), 'The file is long: only its first rows are explained value by value.')
                    : field('Blank lines', told, end - told)
            );
        if (body && children.length) {
            body.children = children;
            body.note = `A table: each line is a row, and ${by} separates its values. A value with ${by}, a quote or a line break in it is in quotes. ${body.note?.replace(/^What the file says\. /, '') ?? ''}`;
        }

        const dataRows = rows - (headed ? 1 : 0);
        if (problems.open) warnings.push(`A quote opened on line ${n(problems.open)} is never closed, so everything after it is one value.`);
        if (problems.after)
            warnings.push(
                `${count(problems.after, 'value has', 'values have')} more text after the closing quote, the first on line ${n(problems.firstAfter)}: quotes inside a value should be written twice, and programs differ on how to read this.`
            );
        // (Logs put rows of several kinds in one file: when more than a few are longer, they're meant to be.)
        if (longer && longer * 10 <= rows)
            warnings.push(
                `${count(longer, 'row has', 'rows have')} more values than the first row’s ${n(widthWanted)}, the first on line ${n(firstLonger)}: ${by} in a value that isn’t in quotes does this, and moves what’s after it to the wrong column.`
            );
        const quoted = (list: [number, string][]) => list.map(([line, s]) => `“${s}” (line ${n(line)})`).join(', ');
        if (formulas.programs)
            alerts.push(
                `${count(formulas.programs, 'value is a formula that starts', 'values are formulas that start')} another program (DDE) when the file is opened in a spreadsheet program and the person allows it: ${quoted(formulas.program)}.`
            );
        if (formulas.addresses)
            warnings.push(
                `${count(formulas.addresses, 'value is a formula that leads to or fetches', 'values are formulas that lead to or fetch')} an address in a spreadsheet program, which can send what’s in other cells along: ${quoted(formulas.address)}.`
            );

        const columns = Math.min(width, MOST_COLUMNS);
        const summary: [string, string][] = [
            ['Rows', headed ? `${n(dataRows)}, and the headings` : n(dataRows)],
            ['Columns', n(width)],
            ['Separated by', `${separators}${said ? ', as its first line says' : ''}`],
            ['Line endings', all.includes('\r\n') ? 'CRLF (DOS)' : 'LF'],
        ];
        if (shorter) summary.push(['Shorter rows', `${n(shorter)}, with fewer values than the first`]);
        if (longer) summary.push(['Longer rows', `${n(longer)}, with more values than the first`]);
        if (formulas.formula) summary.push(['Formulas', `${count(formulas.formula, 'value starts', 'values start')} with =, which a spreadsheet program works out`]);
        const past = unshown ? `, without ${count(unshown, 'value')} past ${shown.length < dataRows ? `its first ${count(shown.length, 'row')}` : `its first ${n(MOST_COLUMNS)} columns`}` : '';
        const written = { title: 'As written', preview: { kind: 'text' as const, text: all, maxLines: 30 } };
        return {
            title: separator === '\t' ? 'Table, separated by tabs' : `Table, separated by ${separators.toLowerCase().replace(/ \(.*/, '')}`,
            summary,
            fields,
            warnings,
            ...(alerts.length ? { alerts } : {}),
            preview: !shown.length
                ? written.preview
                : {
                      kind: 'stack',
                      items: [
                          {
                              title: `Table${past}`,
                              preview: {
                                  kind: 'table',
                                  sheet: true,
                                  columns: [
                                      { key: 'line', label: 'Line', numeric: true },
                                      ...Array.from({ length: columns }, (_, c) => ({ key: `c${c}`, label: nameOf(c), ...(numbers[c] && numbers[c][1] === numbers[c][0] ? { numeric: true } : {}) })),
                                  ],
                                  groups: [group],
                                  rows: shown,
                              },
                          },
                          written,
                      ],
                  },
        };
    },
};

/** The rows of a table as text, for checking them against other programs. */
export function readTable(text: string, separator: string): string[][] {
    const rows: string[][] = [];
    readRows(text, separator, 0, 1, (row) => rows.push(row.cells.map((c) => c.value)) > 0);
    return rows;
}

export default parser;
