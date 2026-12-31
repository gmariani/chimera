import { describe, expect, it } from 'vitest';
import type { Field, Parsed, Preview } from '../../core/types';
import { BINARY_LOOKS, binaryPackage, type BinarySample, excelBinarySample, excelSample } from '../../testing/samples';
import { columnName } from '../cfb/office-art';
import { inspect } from '../inspect';
import zip from '../zip';
import { cell, chars, formula, part, ptg, rec, shared, shares, w16, w32, w8, wf64, wide } from './excel-binary.test-util';
import partParser from './excel-part';
import { formulaText } from './excel-tokens';

const parse = (data: Uint8Array, name = 'workbook.xlsb') => zip.parse(data, { name, names: [] }) as Parsed;
const items = (r: Parsed) => (r.preview?.kind === 'stack' ? r.preview.items : []);
const rows = (r: Parsed, title: string): Record<string, string>[] => {
    const p: Preview | undefined = items(r).find((i) => i.title.startsWith(title))?.preview;
    return p?.kind === 'table' ? p.rows.map((x) => x.cells) : [];
};
/** A sheet's cells by name. */
const cells = (r: Parsed, sheet = 'Sheet1') =>
    Object.fromEntries(
        rows(r, `Sheet: ${sheet}`).flatMap((row) => Object.entries(row).flatMap(([k, v]) => (k === 'row' ? [] : [[`${columnName(Number(k.slice(1)))}${row.row.replace(/,/g, '')}`, v]])))
    );
const formulas = (r: Parsed) => Object.fromEntries(rows(r, 'Formulas').map((x) => [x.cell, x.formula]));
const book = (records: number[][], more: Omit<BinarySample, 'sheets'> = {}) =>
    parse(binaryPackage({ styles: BINARY_LOOKS, ...more, sheets: [{ name: 'Sheet1', records: [rec(145), ...records, rec(146)] }] }));
const flat = (fields: Field[] = []): Field[] => fields.flatMap((f) => [f, ...flat(f.children)]);

describe('Excel binary workbooks (.xlsb)', () => {
    // LibreOffice shows the same values for both samples.
    it('reads the sample as it reads the same workbook in XML', async () => {
        const { parsed: r, checks } = await inspect(excelBinarySample(), { name: 'workbook.xlsb', names: [] });
        const xml = parse(excelSample(), 'workbook.xlsx');
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Excel binary workbook (.xlsb)');
        for (const row of [1, 2, 3, 4]) for (const col of 'ABCDE') expect(cells(r, 'Orders')[`${col}${row}`], `${col}${row}`).toBe(cells(xml, 'Orders')[`${col}${row}`]);
        expect(cells(r, 'Orders')).toMatchObject({ A2: 'Blue paper', B2: '2026-12-30', D6: '20%', E6: '$13.80', F6: 'TRUE' });
        expect(cells(r, 'Rates')).toEqual(cells(xml, 'Rates'));
        expect(formulas(r)).toEqual(formulas(xml));
        for (const title of ['Names', 'Comments']) expect(rows(r, title)).toEqual(rows(xml, title));
        expect(rows(r, 'Links')[0]).toMatchObject({ cell: 'A2' });
    });

    it('reads each kind of cell, and cells that leave out their column', () => {
        const r = book([
            cell.row(0),
            rec(1, w32(0, 0)),
            rec(3, w32(1, 0), w8(7)),
            rec(4, w32(2, 0), w8(1)),
            rec(6, w32(3, 0), wide('In the cell')),
            rec(62, w32(4, 0), w8(0), wide('Rich')),
            // RK numbers: a double's high part, over 100, and a whole number over 100.
            rec(2, w32(5, 0), w32(0x3ff80000)),
            rec(2, w32(6, 0), w32((1250 << 2) | 3)),
            cell.row(1),
            cell.number(3, 1.25),
            // As LibreOffice reads them: the next column over, its format first.
            rec(16, w32(0), wf64(2.5)),
            rec(17, w32(0), wide('Next')),
            rec(12, w32(0)),
            rec(15, w32(0), w8(0)),
        ]);
        expect(r.warnings).toEqual([]);
        expect(cells(r)).toMatchObject({ B1: '#DIV/0!', C1: 'TRUE', D1: 'In the cell', E1: 'Rich', F1: '1.5', G1: '12.5', D2: '1.25', E2: '2.5', F2: 'Next', H2: 'FALSE' });
    });

    it('puts array formulas and data tables on the cells they fill', () => {
        const r = book([
            cell.row(0),
            cell.formula(0, 2, shares(0, 0)),
            rec(426, w32(0, 1, 0, 0), w8(0), formula([...ptg.range(0, 1, 2, 2), ...ptg.int(2), ...ptg.times])),
            cell.row(1),
            cell.formula(0, 4, shares(0, 0)),
            cell.row(3),
            cell.number(1, 5),
            rec(428, w32(3, 4, 1, 1), w32(0, 2, 0, 0), w8(0)),
        ]);
        expect(r.warnings).toEqual([]);
        expect(rows(r, 'Formulas')).toMatchObject([
            { cell: 'A1', formula: '=C1:C2*2', result: '2', fills: 'A1:A2' },
            { cell: 'B4', formula: '=TABLE(,C1)', result: '5', fills: 'B4:B5' },
        ]);
    });

    it('names other workbooks, tables, and functions newer than the format', () => {
        const table = part(
            rec(343, w32(0, 2, 0, 1), w32(0), w32(7), new Array<number>(40).fill(0), wide('Sales'), wide('Sales')),
            ...['Item', 'Price'].map((c) => rec(347, new Array<number>(24).fill(0), wide(c), wide(c))),
            rec(344)
        );
        const list = (flags: number, first: number, last: number) => [0x18, 0x19, ...w16(1, flags), ...w32(7), ...w16(first, last)];
        const r = book(
            [
                cell.row(0),
                cell.formula(0, 1, formula(ptg.sheet(0, 4, 0))),
                cell.formula(1, 1, formula([...list(1, 1, 1), ...ptg.funcOf(1, 4)])),
                cell.formula(2, 1, formula([...ptg.name(1), ...ptg.int(3), ...ptg.funcOf(2, 255)])),
                cell.formula(3, 1, formula([0x39, ...w16(0), ...w32(1)])),
            ],
            {
                book: [
                    ...[rec(353), rec(355, wide('rId4')), rec(357), rec(362, w32(2, 0, 0, 0, 1, 0, 0)), rec(354)],
                    rec(39, w32(0x20000), w8(0), w32(0xffffffff), wide('_xlfn.SINGLE'), formula([0x1c, 0x1d]), w32(0xffffffff)),
                ],
                parts: [
                    {
                        rel: 'externalLink',
                        name: 'externalLinks/externalLink1.bin',
                        type: 'application/vnd.ms-excel.externalLink',
                        data: part(rec(360, w16(0), wide('rId1'), wide('')), rec(359, w32(1), wide('My prices')), rec(577, wide('Rate')), rec(579), rec(588)),
                        uses: [{ type: 'externalLinkPath', target: 'prices.xlsx', external: true }],
                    },
                    { rel: 'table', name: 'tables/table1.bin', type: 'application/vnd.ms-excel.table', data: table },
                ],
            }
        );
        expect(formulas(r)).toMatchObject({ A1: "='[prices.xlsx]My prices'!A5", B1: '=SUM(Sales[Price])' });
        expect(formulas(r).C1).toBe('=@3');
        expect(formulas(r).D1).toContain('Rate');
    });

    it('says when a part is cut short, and reads what comes before', () => {
        const whole = binaryPackage({ sheets: [{ name: 'Sheet1', records: [] }], styles: [] });
        expect(parse(whole).warnings).toEqual([]);
        const cut = book([cell.row(0), cell.number(0, 7), [5, 0x7f, 0, 0]]);
        expect(cells(cut).A1).toBe('7');
        expect(cut.warnings).toContainEqual(expect.stringContaining('ends in the middle of a record'));
    });

    it('says which formulas can’t be read, for the first few', () => {
        const bad = (col: number) => cell.formula(col, 1, formula([0x7f]));
        const r = book([cell.row(0), ...[0, 1, 2, 3, 4].map(bad), cell.formula(5, 1, formula(ptg.int(1)))]);
        expect(r.warnings.filter((w) => /formula/.test(w))).toHaveLength(4);
        expect(r.warnings).toContainEqual(expect.stringMatching(/has a formula that can’t be read, in A1: it has a code there isn’t/));
        expect(r.warnings).toContainEqual(expect.stringContaining('has more formulas that can’t be read'));
        expect(cells(r)).toMatchObject({ A1: '1', F1: '1' });
    });

    it('stays in bounds when records say they hold more than they do', () => {
        const r = book([
            rec(0, w32(0xffffffff)),
            rec(5),
            cell.row(0),
            rec(6, w32(0, 0), w32(0x7fffffff), chars('ab')),
            rec(7, w32(1, 0), w32(99)),
            rec(5, w32(0x00ffffff, 0), wf64(1)),
            rec(8, w32(2, 0), w32(0xfffffff0)),
        ]);
        expect(cells(r).A1).toBe('ab');
    });
});

describe('formulas kept as codes', () => {
    const BOOK = { name: () => 'Tax', sheet: () => 'Rates!', outside: () => undefined, table: () => undefined };
    const text = (codes: readonly number[], extra: number[] = [], row = 0, col = 0) => {
        const data = Uint8Array.from([...codes, ...extra]);
        return formulaText(data, 0, codes.length, codes.length, extra.length, BOOK, row, col);
    };
    const [one, two, three] = [1, 2, 3].map(ptg.int);
    // Each is how [MS-XLSB] 2.5.97 says Excel keeps the text beside it.
    it.each<[string, number[], number[]?]>([
        ['1+2*3', [...one, ...two, ...three, 0x05, 0x03]],
        ['(1+2)*3', [...one, ...two, 0x03, 0x15, ...three, 0x05]],
        ['-1%', [...one, 0x14, 0x13]],
        ['"a""b"&TRUE', [...ptg.text('a"b'), 0x1d, 1, 0x08]],
        ['A1:B2 B2', [...ptg.range(0, 1, 0, 1), ...ptg.cell(1, 1), 0x0f]],
        ['$A$1<>#N/A', [...ptg.cell(0, 0, true, true), 0x1c, 0x2a, 0x0e]],
        ['A:B', ptg.range(0, 1_048_575, 0, 1)],
        ['3:4', ptg.range(2, 3, 0, 16_383)],
        ['PI()', ptg.func(19)],
        ['IF(1,2,)', [...one, 0x19, 0x02, 0, 0, ...two, 0x19, 0x08, 0, 0, 0x16, ...ptg.funcOf(3, 1)]],
        ['SUM(1)', [...one, 0x19, 0x10, 0, 0]],
        ['1 +  2', [...one, 0x19, 0x40, 0, 2, ...two, 0x19, 0x40, 0, 1, 0x03]],
        ['{1,"x";TRUE,#REF!}', [0x20, ...new Array<number>(14).fill(0)], [...w32(2, 2), 0, ...wf64(1), 1, ...w16(1), ...chars('x'), 2, 1, 4, 0x17, 0, 0, 0]],
        ['Rates!#REF!', [0x3c, ...w16(0), 0, 0, 0, 0, 0, 0]],
        ['1.5', [0x1f, ...wf64(1.5)]],
    ])('%s', (want, codes, extra) => expect(text(codes, extra)).toEqual({ text: want, shares: undefined }));

    it('moves a shared formula’s cells with the cell it’s for, round the edges of the sheet', () => {
        expect(text(ptg.off(-1, 2), [], 4, 1).text).toBe('D4');
        expect(text(ptg.off(-1, -1), [], 0, 0).text).toBe('XFD1048576');
    });

    it.each<[string, number[], number[]?]>([
        ['it’s cut short', [0x1e, 1]],
        ['it works on more values than it has', [0x03]],
        ['it ends with values nothing is done with', [...one, ...two]],
        ['it’s empty', []],
        ['it calls a function there isn’t (number 9,999)', ptg.func(9999)],
        ['values that go with it are missing', [0x20, ...new Array<number>(14).fill(0)]],
        ['a list of values in it has no size a formula’s can have', [0x20, ...new Array<number>(14).fill(0)], w32(0xffffffff, 0xffffffff)],
    ])('says why: %s', (problem, codes, extra) => expect(text(codes, extra).problem).toContain(problem));

    it('stops when a formula’s text would be far longer than one can be', () => {
        const codes = Uint8Array.from(Array.from({ length: 400 }, () => ptg.name(1)).flat());
        expect(formulaText(codes, 0, codes.length, codes.length, 0, { ...BOOK, name: () => 'y'.repeat(255) }).problem).toContain('far longer than a formula can be');
    });
});

describe('a part of an Excel binary workbook', () => {
    const open = (data: Uint8Array, inside?: { data: Uint8Array; entry: string }) =>
        partParser.parse(data, { name: 'x.bin', names: [], ...(inside ? { inside: { name: 'workbook.xlsb', ...inside } } : {}) }) as Parsed;
    const sample = excelBinarySample();
    const entries = parse(sample).entries!.filter((e) => e.format === 'xlsb-part');

    it('is opened from the workbook, with every byte of it marked', () => {
        expect(entries.map((e) => e.name)).toEqual([
            'xl/workbook.bin',
            'xl/worksheets/sheet1.bin',
            'xl/worksheets/sheet2.bin',
            'xl/sharedStrings.bin',
            'xl/styles.bin',
            'xl/calcChain.bin',
            'xl/comments1.bin',
        ]);
        for (const e of entries) {
            const r = open(e.data, { data: sample, entry: e.name! });
            expect(r.warnings, e.name!).toEqual([]);
            let at = 0;
            for (const f of r.fields) {
                expect(f.offset, `${e.name}: ${f.name}`).toBe(at);
                at += f.length;
            }
            expect(at).toBe(e.data.length);
            expect(flat(r.fields).filter((f) => f.name === 'The rest' || f.name === 'Contents')).toEqual([]);
        }
    });

    it('nests lists and rows, and says what numbers stand for from the rest of the workbook', () => {
        const sheet = entries.find((e) => e.name === 'xl/worksheets/sheet1.bin')!;
        const r = open(sheet.data, { data: sample, entry: sheet.name! });
        expect(r.title).toBe('Sheet “Orders”, a part of “workbook.xlsb”');
        const list = r.fields.find((f) => f.term === 'BrtBeginSheetData')!;
        expect(list.children!.filter((f) => f.name.startsWith('Row ')).map((f) => [f.name, f.value])).toEqual([
            ['Row 1', '5 cells'],
            ['Row 2', '5 cells'],
            ['Row 3', '5 cells'],
            ['Row 4', '5 cells'],
            ['Row 6', '4 cells'],
        ]);
        const all = flat(list.children);
        expect(all.find((f) => f.name.startsWith('A2: '))?.value).toContain('Blue paper');
        expect(all.find((f) => f.name.startsWith('D6: '))?.value).toContain('Rates!B1');
        expect(all.find((f) => f.term === 'PtgFuncVar')?.value).toBe('SUM, of 1');
    });

    it('opens by itself, without the names of what it refers to', () => {
        const r = open(entries[1].data);
        expect(r.title).toBe('Sheet, a part of an Excel binary workbook');
        expect(r.warnings).toEqual([]);
    });

    it('says when it’s cut short, has no end, or has records nobody has described', () => {
        const data = entries[1].data;
        expect(open(data.subarray(0, data.length - 20)).warnings).toContainEqual(expect.stringContaining('It ends in the middle of a record'));
        expect(open(part(rec(129), rec(145), cell.row(0))).warnings).toEqual([expect.stringContaining('It has no record that ends it')]);
        const strange = open(part(rec(129), rec(9999, [1, 2, 3]), rec(130)));
        expect(Object.fromEntries(strange.summary)['Unknown records']).toBe('9,999 (0x270F), 1 time');
        expect(open(part(rec(129), shared(0, 0, 0, 0, ptg.int(1)), rec(130))).warnings).toEqual([]);
    });

    it('refuses what isn’t one', () => {
        for (const data of [new Uint8Array(0), new TextEncoder().encode('<worksheet/>'), Uint8Array.of(0xff, 0x7f, 0)]) expect(() => open(data)).toThrow('isn’t a part of an Excel binary workbook');
    });
});
