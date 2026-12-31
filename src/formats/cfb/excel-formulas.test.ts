import { describe, expect, it } from 'vitest';
import type { Field, Parsed, Preview } from '../../core/types';
import { compoundFile, excelWorkbook, formulasWorkbook, type WorkbookOptions } from '../../testing/samples';
import { inspect } from '../inspect';
import { array, cell, chars, formula, latin, name, own, ptg, rec, references, shared, shares, short, table, w16, w32, w8, wf64 } from './excel.test-util';
import cfb from './index';

const parse = (data: Uint8Array) => cfb.parse(data, { name: 'workbook.xls', names: [] }) as Parsed;
const open = (options: WorkbookOptions) => parse(excelWorkbook(options));
const rows = (r: Parsed, title: string): Record<string, string>[] => {
    const p: Preview | undefined = r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.title.startsWith(title))?.preview : undefined;
    return p?.kind === 'table' ? p.rows.map((x) => x.cells) : [];
};
/** The formulas by cell, without the sample's own in C3. */
const formulas = (r: Parsed) =>
    Object.fromEntries(
        rows(r, 'Formulas')
            .filter((x) => x.cell !== 'C3')
            .map((x) => [x.cell, x.formula])
    );
const names = (r: Parsed) => Object.fromEntries(rows(r, 'Names').map((x) => [x.name, x.is]));
const flat = (fields: Field[] = []): Field[] => fields.flatMap((f) => [f, ...flat(f.children)]);
/** Formulas in A4 and down, each its codes and what goes with them. */
const inCells = (...list: [codes: readonly number[], extra?: readonly number[]][]) => list.flatMap(([codes, extra], i) => cell.formula(3 + i, 0, 0, formula(codes, extra)));

describe('The formulas of Excel 97 to 2003', () => {
    // LibreOffice shows the same formulas for the sample, and works out the same results.
    it('shows shared and array formulas, names, lists of values and other sheets’ cells', async () => {
        const { parsed: r, checks } = await inspect(formulasWorkbook(), { name: 'formulas.xls', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(formulas(r)).toEqual({ B4: '=A4*Rate', C4: '=SUM(A4:A6)', B5: '=A5*Rate', C5: '=SUM(A4:A6*B4:B6)', B6: '=A6*Rate', C6: '=Rates!A1&" each"', D6: '=SUM({1,2;3,4})' });
        expect(rows(r, 'Formulas').find((x) => x.cell === 'C6')!.result).toBe('0.25 each');
        expect(names(r)).toEqual({ Rate: '=Rates!$A$1' });
        expect(r.summary).toContainEqual(['Formulas', '8']);
    });

    it('breaks a formula down into its codes, in the record that has it', async () => {
        const fields = flat(parse(formulasWorkbook()).fields);
        const codes = fields.find((f) => f.term === 'rgce' && f.value === '=SUM(A4:A6)')!;
        expect(codes.children!.map((f) => [f.term, f.value])).toEqual([
            ['PtgArea', 'A4:A6'],
            ['PtgAttrSum', 'SUM, of one value'],
        ]);
        expect(codes.children!.reduce((sum, f) => sum + f.length, 0)).toBe(codes.length);
        expect(fields.filter((f) => f.term === 'rgce' && f.value === 'Shared with B4')).toHaveLength(3);
        expect(fields.find((f) => f.term === 'ShrFmla')!.value).toBe('B4:B6: =A4*Rate');
    });

    it('puts array formulas and data tables on the first cell they fill', () => {
        const r = open({
            cells: [
                ...cell.formula(3, 0, 1, shares(3, 0)),
                ...array(3, 4, 0, 0, [...ptg.range(0, 1, 0, 0, 0x65), ...ptg.int(2), ...ptg.times]),
                ...cell.formula(4, 0, 2, shares(3, 0)),
                // It tries values in A1 for its rows and B1 for its columns.
                ...cell.formula(5, 1, 1, shares(5, 1, 2)),
                ...table(5, 6, 1, 1, 0x0c, 0, 0, 0, 1),
                ...cell.formula(6, 1, 2, shares(5, 1, 2)),
            ],
        });
        expect(rows(r, 'Formulas').slice(1)).toMatchObject([
            { cell: 'A4', formula: '=A1:A2*2', fills: 'A4:A5' },
            { cell: 'B6', formula: '=TABLE(A1,B1)', fills: 'B6:B7' },
        ]);
    });

    it('says when a cell’s formula is another’s that isn’t there, or that doesn’t reach it', () => {
        const r = open({
            cells: [
                ...cell.formula(3, 0, 1, shares(3, 0)),
                ...array(3, 3, 0, 0, ptg.int(1)),
                // As LibreOffice wrote a copied array formula (its bug 100582).
                ...cell.formula(4, 1, 1, shares(3, 0)),
                ...cell.formula(5, 0, 1, shares(9, 9)),
            ],
        });
        expect(formulas(r)).toEqual({ A4: '=1', B5: '(said to be part of A4, which it’s not in)', A6: '(shared with a cell that doesn’t have it)' });
    });

    it('names other workbooks, add-ins, other programs, and other sheets’ own names', () => {
        const r = open({
            sheets: [{ name: 'More rates', records: [] }],
            settings: [
                ...own(2),
                ...rec(430, w16(1), short('\x01Book two.xls').slice(0, 1), [0], chars('\x01Book two.xls'), w16(3), chars('Old')),
                ...rec(35, w16(0), w32(0), short('Prices')),
                ...rec(430, w16(1, 0x3a01)),
                ...rec(35, w16(0), w32(0), short('EDATE')),
                ...rec(430, w16(0), w16(13), chars('cmd\x03/c calc.a')),
                ...rec(35, w16(2), w32(0), short('a 1')),
                ...references([0, 0, 1], [1, 0, 0], [1, -2, -2], [2, -2, -2], [3, -2, -2], [0, -2, -2], [0, 1, 1]),
                ...name('Local', [0x3a, ...w16(6, 1, 0)], 2),
                ...name('Everywhere', [0x3a, ...w16(6, 1, 0)]),
            ],
            cells: inCells(
                [[...ptg.sheet(0, 0, 0), ...ptg.sum]],
                [ptg.sheet(1, 1, 2, true)],
                [ptg.outside(2, 1)],
                [[...ptg.outside(3, 1), ...ptg.int(1), ...ptg.int(2), ...ptg.funcOf(3, 255)]],
                [ptg.outside(4, 1)],
                [ptg.outside(5, 1)],
                [ptg.outside(5, 2)]
            ),
        });
        expect(formulas(r)).toEqual({
            A4: "=SUM('Sheet1:More rates'!A1)",
            A5: "='[Book two.xls]Old'!$C$2",
            A6: "='Book two.xls'!Prices",
            A7: '=EDATE(1,2)',
            A8: "=cmd|'/c calc.a'!'a 1'",
            A9: "='More rates'!Local",
            A10: '=Everywhere',
        });
        expect(rows(r, 'Names')).toMatchObject([
            { name: 'Local', is: "='More rates'!$A$2", where: 'More rates' },
            { name: 'Everywhere', is: "='More rates'!$A$2", where: 'Every sheet' },
        ]);
    });

    it('reads what only this generation has: labels as names, 1-byte text, kept results, 8-byte values in lists', () => {
        const r = open({
            cells: inCells(
                [[0x18, 0x0a, ...w16(0, 1), ...ptg.range(1, 2, 1, 1), ...ptg.sum]],
                [[0x17, 2, 1, ...w16(0x3a9, 0x22)]],
                // Cells it unites, worked out beforehand: they go after the codes.
                [[0x26, ...w32(0), ...w16(9), ...ptg.range(0, 1, 0, 0), ...ptg.sum], [...w16(1, 0, 1, 0, 0)]],
                [[...ptg.array], [4, ...w16(0), 2, ...w16(2), 0, ...latin('a"'), 4, 1, 0, 0, 0, 0, 0, 0, 0, 16, 7, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(0, 0), 1, ...wf64(0.1 + 0.2)]],
                [[...ptg.range(0, 65535, 0, 1)]],
                [[...ptg.range(0, 1, 0, 255)]]
            ),
        });
        expect(formulas(r)).toEqual({
            A4: expect.stringContaining('SUM(B2:B3)'),
            A5: '="Ω"""',
            A6: '=SUM(A1:A2)',
            A7: '={"a""",TRUE,#DIV/0!,,0.3}',
            A8: '=A:B',
            A9: '=1:2',
        });
        expect(r.warnings).toEqual([]);
    });

    it('reads formula records under the numbers Excel 3.0 and 4.0 gave them', () => {
        const r = open({ cells: [...cell.formula(3, 0, 3, formula([...ptg.int(1), ...ptg.int(2), ...ptg.add]), 0x406), ...cell.formula(4, 0, 4, formula(ptg.int(4)), 0x206)] });
        expect(formulas(r)).toEqual({ A4: '=1+2', A5: '=4' });
        expect(rows(r, 'Sheet: Sheet1').at(-1)!.c0).toBe('4');
        expect(flat(r.fields).filter((f) => f.term === 'Formula')).toHaveLength(3);
    });

    it('says which formulas can’t be read, and keeps their cells', () => {
        const r = open({ cells: inCells([ptg.add], [[0x7f, 0]], [[0x44, 0]], [[...ptg.int(1), ...ptg.int(2)]]) });
        expect(r.warnings).toEqual([
            '4 formulas can’t be read: Sheet1, A4 (it works on more values than it has); Sheet1, A5 (it has a code there isn’t (127)); Sheet1, A6 (it’s cut short); and others. Their cells still show the value saved.',
        ]);
        expect(formulas(r)).toEqual({ A4: '(can’t be read)', A5: '(can’t be read)', A6: '(can’t be read)', A7: '(can’t be read)' });
        expect(rows(r, 'Sheet: Sheet1').at(-1)!.c0).toBe('0');
    });

    it('stays in the record when a formula says it’s longer', () => {
        const r = open({ cells: [...rec(6, w16(3, 0, 1), wf64(0), w16(0), w32(0), w16(0xffff), ptg.int(5)), ...cell.number(4, 0, 9)] });
        expect(formulas(r)).toEqual({ A4: '=5' });
        for (const f of flat(r.fields)) for (const c of f.children ?? []) expect(c.offset + c.length, `${f.name}: ${c.name}`).toBeLessThanOrEqual(f.offset + f.length);
    });

    it('stops putting formulas into text when one long formula is shared by thousands of cells', () => {
        const long = [...ptg.int(1), ...Array.from({ length: 1990 }, () => [...ptg.int(1), ...ptg.add]).flat()];
        const cells = [...cell.shares(3, 0, 1, 3, 0), ...shared(3, 8000, 0, 0, long)];
        for (let r = 4; r < 8000; r++) cells.push(...cell.shares(r, 0, 1, 3, 0));
        const r = open({ cells });
        expect(r.summary).toContainEqual(['Formulas', '7,998']);
        const listed = rows(r, 'Formulas');
        expect(listed.length).toBeLessThan(3000);
        // What's shown of each is cut short too.
        expect(listed[1].formula.length).toBeLessThan(1100);
    });

    it('shows a macro sheet’s formulas in its cells, and what a button runs', () => {
        const sheet = excelWorkbook({
            macroSheet: true,
            sheets: [],
            settings: [...own(2), ...references([0, 1, 1])],
            macros: [...cell.formula(0, 0, 0, formula([...ptg.text('calc'), ...ptg.funcOf(1, 110)])), ...cell.formula(1, 0, 0, formula([...ptg.int(1), ...ptg.funcOf(1, 0x8000 | 1)]))],
            cells: rec(93, w16(21, 18, 7, 1, 1), w32(0, 0, 0), w16(4, 14, 7), w32(0), ptg.sheet(0, 0, 0, true), [0], w16(0, 0)),
        });
        const r = parse(sheet);
        expect(rows(r, 'Sheet: Macro1').map((x) => x.c0)[0]).toBe('=EXEC("calc")');
        expect(flat(r.fields).find((f) => f.term === 'Obj')!.value).toContain('runs Macro1!$A$1');
    });

    it('names the control or the program an object is from, and where its data is', () => {
        const source = (options: number, after: number[]) => {
            const program = chars('Forms.CommandButton.1');
            const fmla = [...w16(5), ...w32(0), 2, 0, 0, 0, 0, 3, 21, 0, ...program, 0];
            return rec(93, w16(21, 18, 8, 5, 1), w32(0, 0, 0), w16(8, 2, options), w16(9, fmla.length + 2 + after.length, fmla.length), fmla, after, w16(0, 0));
        };
        const control = flat(open({ cells: source(0x31, [...w32(0x40, 0x60, 0), ...w16(0, 12, 5), ...w32(0), ...ptg.cell(1, 0), 0, 0].slice(0, 28)) }).fields);
        expect(control.find((f) => f.term === 'Obj')!.value).toBe('Picture 5, Forms.CommandButton.1');
        expect(control.find((f) => f.term === 'lPosInCtlStm')).toMatchObject({ name: 'Starts at', value: '64' });
        expect(control.find((f) => f.term === 'cbBufInCtlStm')!.value).toBe('96 bytes');
        expect(control.find((f) => f.term === 'key.fmlaListFillRange.fmla.rgce')!.value).toBe('=A2');
        const object = flat(open({ cells: source(1, w32(0x1234abcd)) }).fields);
        expect(object.find((f) => f.term === 'lPosInCtlStm')).toMatchObject({ name: 'Storage', value: 'MBD1234ABCD' });
    });
});

describe('The formulas of Excel 5.0 and 95', () => {
    // Its layout is as OpenOffice.org's documentation has it: a cell is a row with what moves, then a column in 1 byte.
    const at = (row: number, col: number, code = 0x44) => [code, ...w16(row | 0xc000), col];
    const on = (reference: number, first: number, last: number, ...place: number[]) => [0x5a, ...w16(reference), 0, 0, 0, 0, 0, 0, 0, 0, ...w16(first, last), ...place];
    const text = (s: string) => [0x17, s.length, ...latin(s)];
    const outside = (reference: number, number: number) => [0x59, ...w16(reference), 0, 0, 0, 0, 0, 0, 0, 0, ...w16(number), ...Array.from({ length: 12 }, () => 0)];
    const called = (s: string, codes: number[]) => rec(24, w16(0), w8(0, s.length), w16(codes.length, 0, 0), w32(0), latin(s), codes);
    const from = (s: string, own = false) => rec(23, w8(s.length), own ? [3] : [], latin(s));
    const bof = (kind: number) => rec(0x809, w16(0x500, kind, 0x1234, 1995));
    const book = (cells: number[], settings: number[] = []) => {
        const sheets = ['First', 'Two words'];
        const listed = (starts: number[]) => sheets.flatMap((s, i) => rec(133, w32(starts[i]), w16(0), w8(s.length), latin(s)));
        const [head, tail] = [
            [...bof(5), ...rec(66, w16(1252))],
            [...rec(22, w16(3)), ...settings, ...rec(10)],
        ];
        const start = head.length + listed([0, 0]).length + tail.length;
        const first = [...bof(16), ...cells, ...rec(10)];
        return parse(compoundFile([{ name: 'Book', data: Uint8Array.from([...head, ...listed([start, start + first.length]), ...tail, ...first, ...bof(16), ...rec(10)]) }]));
    };

    it('reads its references, text, names and lists of values, and other sheets’ and workbooks’ cells', () => {
        const r = book(
            inCells(
                [[...at(0, 1), ...text('é'), ...ptg.join]],
                // Less than 0, it's this workbook's own sheets, by their place.
                [on(-1, 0, 1, ...w16(1), 0)],
                [on(-1, -1, -1, ...w16(1), 0)],
                [on(1, 0, 0, ...w16(0xc002), 3)],
                [[0x43, ...w16(1), ...Array.from({ length: 12 }, () => 0)]],
                [outside(-1, 1)],
                [[...ptg.array], [2, ...w16(1), 2, 1, ...latin('x'), 1, ...wf64(7)]]
            ),
            [...from('\x01[TWO.XLS]Prices'), ...from('Two words', true), ...called('Rate', [0x3a, ...w16(-1), 0, 0, 0, 0, 0, 0, 0, 0, ...w16(1, 1), ...w16(0), 0])]
        );
        expect(r.summary[0]).toEqual(['Excel', 'Excel 5.0 or 95 (BIFF5)']);
        expect(r.warnings).toEqual([]);
        expect(formulas(r)).toEqual({ A4: '=B1&"é"', A5: "='First:Two words'!$A$2", A6: '=#REF!$A$2', A7: '=[TWO.XLS]Prices!D3', A8: '=Rate', A9: '=Rate', A10: '={"x",7}' });
        expect(names(r)).toEqual({ Rate: "='Two words'!$A$1" });
    });

    it('moves a shared formula’s cells with each cell it’s for, round the edges of the sheet', () => {
        const off = [0x4c, ...w16(0xffff), 0xff];
        const r = book([...cell.shares(3, 1, 0, 3, 1), ...rec(1212, w16(3, 4), w8(1, 1, 0, 2), formula(off)), ...cell.shares(4, 1, 0, 3, 1), ...cell.formula(0, 0, 0, formula(at(16383, 255)))]);
        expect(formulas(r)).toEqual({ B4: '=A3', B5: '=A4', A1: '=IV16384' });
    });
});
