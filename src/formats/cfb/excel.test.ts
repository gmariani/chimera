import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { excelWorkbook, WORKBOOK_CELLS, type WorkbookOptions } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import { formatNumber, rkNumber } from './excel-book';
import { virtualPath } from './excel-records';
import { columnName } from './office-art';

const open = async (options: WorkbookOptions = {}) => (await inspect(excelWorkbook(options), { name: 'workbook.xls', names: [] })).parsed as Parsed;
const all = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...all(f.children ?? [])]);
/** The sheet's cells, by name, as the table shows them. */
function cells(r: Parsed): Record<string, string> {
    const p = r.preview;
    if (p?.kind !== 'stack' || p.items[0].preview.kind !== 'table') throw new Error('no table shown');
    const out: Record<string, string> = {};
    for (const { cells: row } of p.items[0].preview.rows) for (const [key, v] of Object.entries(row)) if (key !== 'row') out[`${columnName(Number(key.slice(1)))}${row.row}`] = String(v);
    return out;
}

describe('Excel workbooks', () => {
    // The sample's values are as xlrd and LibreOffice read the same file.
    it('reads a workbook’s sheets and cells: shared strings in 1 byte and 2, numbers, RK, a date, TRUE, an error, a formula', async () => {
        const data = excelWorkbook();
        expect(detect(data, 'workbook.xls').id).toBe('cfb');
        const inspected = await inspect(data, { name: 'workbook.xls', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Excel workbook');
        expect(r.summary.slice(0, 2)).toEqual([
            ['Excel', 'Excel 97 to 2003 (BIFF8)'],
            ['Sheets', '1: Sheet1'],
        ]);
        expect(cells(r)).toEqual(WORKBOOK_CELLS);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('names each record by the spec’s term, and explains every value in it', async () => {
        // The stream is small, so it's in the mini stream's sectors: its pieces are inside that.
        const fields = all(all((await open()).fields).filter((f) => f.name.startsWith('Workbook')));
        const terms = fields.map((f) => f.term);
        for (const t of ['BOF', 'CodePage', 'Font', 'Format', 'XF', 'BoundSheet8', 'SST', 'EOF', 'Dimensions', 'Row', 'LabelSst', 'Number', 'RK', 'BoolErr', 'Formula']) expect(terms).toContain(t);
        const inBook = fields.filter((f) => /^(rw|col|ixfe|isst|num|RK|cce|rgce)$/.test(f.term ?? ''));
        expect(inBook.length).toBeGreaterThan(20);
        // A formula's codes say what they are, and the formula they make up is above them.
        expect(fields.filter((f) => f.term && !f.note && !f.term.startsWith('Ptg')).map((f) => `${f.name} <${f.term}>`)).toEqual([]);
        const rk = fields.find((f) => f.term === 'RK' && f.name === 'Number')!;
        expect(rk.value).toBe('42');
        expect(fields.find((f) => f.term === 'rgce')!.length).toBe(7);
    });

    it('says when it’s encrypted, and leaves what’s encrypted whole', async () => {
        const r = await open({ encrypted: true });
        expect(r.warnings).toEqual(['The workbook is encrypted: its sheets’ names and cells can’t be read without the password.']);
        expect(all(r.fields).some((f) => f.name === 'Encrypted')).toBe(true);
    });

    it('warns of Excel 4.0 macros, and of a name that runs them on opening', async () => {
        const r = await open({ macroSheet: true });
        expect(r.warnings).toHaveLength(1);
        expect(r.warnings[0]).toMatch(/^It has Excel 4\.0 macros, on “Macro1” \(hidden\)/);
        expect(r.warnings[0]).toContain('Its name “Auto_Open” makes them run by themselves');
    });

    it('warns of data from another program (DDE)', async () => {
        expect((await open({ dde: true })).warnings).toEqual([
            'Its formulas get data from other programs while it’s open (DDE): “cmd”, about “/c calc”. Malware uses this to start programs, if the person who opens it lets it.',
        ]);
    });

    it('says when a record runs past the stream’s end', async () => {
        expect((await open({ cutShort: true })).warnings).toEqual([
            'The workbook’s record at 491 (Number cell) says it holds 30 bytes, but only 6 bytes are left: the rest of the workbook can’t be read.',
        ]);
    });

    it('says when the last sheet has no EOF record', async () => {
        expect((await open({ noEnd: true })).warnings).toEqual(['The workbook stops partway: its last part has no EOF record.']);
    });
});

describe('Excel’s values', () => {
    // [MS-XLS] 2.5.217 RkNumber: the low 2 bits say whether it's divided by 100, and whether it's a whole number.
    it('reads RK numbers: whole, floating-point, and either divided by 100', () => {
        expect(rkNumber((42 << 2) | 2)).toBe(42);
        expect(rkNumber((-7 << 2) | 2)).toBe(-7);
        expect(rkNumber((1234 << 2) | 3)).toBe(12.34);
        // 1.5 as a 64-bit float is 0x3FF8000000000000: its high 30 bits are kept.
        expect(rkNumber(0x3ff80000)).toBe(1.5);
        expect(rkNumber(0x3ff80000 | 1)).toBe(0.015);
    });

    it('shows numbers as their formats do: dates (with Lotus 1-2-3’s leap day), times, percents, grouping', () => {
        expect(formatNumber(37745, 'yyyy-mm-dd', false)).toBe('2003-05-04');
        expect(formatNumber(35155, 'm"月"d"日"', true)).toBe('2000-04-01');
        expect(formatNumber(60, 'm/d/yy', false)).toBe('1900-02-29');
        expect(formatNumber(61, 'm/d/yy', false)).toBe('1900-03-01');
        expect(formatNumber(0.5625, 'h:mm', false)).toBe('13:30');
        // Counted up past a day, an hour, a minute: as LibreOffice shows them.
        expect(formatNumber(1.5, '[h]:mm:ss', false)).toBe('36:00:00');
        expect(formatNumber(0.0625, '[mm]:ss', false)).toBe('90:00');
        expect(formatNumber(3.1415927, '[ss].00', false)).toBe('271,434');
        expect(formatNumber(0.1234, '0.0%', false)).toBe('12.3%');
        expect(formatNumber(-1234567.891, '#,##0.00', false)).toBe('-1,234,567.89');
    });

    it('writes another workbook’s path without Excel’s codes for its parts', () => {
        expect(virtualPath('\x01\x01CData\x03Book.xls')).toBe('C:\\Data\\Book.xls');
        expect(virtualPath('\x01\x01@server\x03share\x03Book.xls')).toBe('\\\\server\\share\\Book.xls');
        expect(virtualPath('\x01\x04Book.xls')).toBe('..\\Book.xls');
    });
});
