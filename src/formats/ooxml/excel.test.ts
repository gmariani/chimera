import { describe, expect, it } from 'vitest';
import type { Parsed, Preview } from '../../core/types';
import { excelMacroSample, excelPackage, type ExcelSample, excelSample } from '../../testing/samples';
import { columnName } from '../cfb/office-art';
import { inspect } from '../inspect';
import zip from '../zip';
import { calls, shown } from './formulas';

const parse = (data: Uint8Array, name = 'workbook.xlsx') => zip.parse(data, { name, names: [] }) as Parsed;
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
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const book = (sheetData: string, more: Omit<ExcelSample, 'sheets'> & { before?: string; after?: string; uses?: ExcelSample['sheets'][number]['uses'] } = {}) =>
    parse(excelPackage({ ...more, sheets: [{ name: 'Sheet1', body: `${more.before ?? ''}<sheetData>${sheetData}</sheetData>${more.after ?? ''}`, uses: more.uses }] }));
const row = (r: number, inside: string) => `<row r="${r}">${inside}</row>`;

describe('Excel workbooks (.xlsx)', () => {
    // The sample's values and formulas are as LibreOffice reads the same file.
    it('reads the sample: cells as their formats show them, formulas, names, links, comments, a picture', async () => {
        const { parsed: r, checks } = await inspect(excelSample(), { name: 'workbook.xlsx', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Excel workbook (.xlsx)');
        expect(items(r).map((i) => i.title)).toEqual([
            'Sheet: Orders',
            'Sheet: Rates (hidden)',
            'Formulas',
            'Names',
            'Pictures, charts and text over the cells',
            'Comments',
            'Links',
            'How its parts connect',
            'Files',
        ]);
        expect(cells(r, 'Orders')).toMatchObject({ A2: 'Blue paper', B2: '2026-12-30', C2: '3', D2: '$12.50', E2: '$37.50', D6: '20%', E6: '$13.80', F6: '=E6>10' });
        expect(rows(r, 'Formulas').map((x) => [x.cell, x.formula, x.result])).toEqual([
            ['E2', '=C2*$D2', '$37.50'],
            ['E3', '=C3*$D3', '$16.50'],
            ['E4', '=C4*$D4', '$15.00'],
            ['D6', '=Rates!B1', '20%'],
            ['E6', '=SUM(E2:E4)*Tax', '$13.80'],
            ['F6', '=E6>10', 'None saved'],
        ]);
        expect(rows(r, 'Names')).toEqual([{ name: 'Tax', is: '=Rates!$B$1', where: 'Every sheet', about: '' }]);
        expect(rows(r, 'Links')).toMatchObject([{ cell: 'A2', to: 'https://example.com/paper' }]);
        expect(rows(r, 'Comments')).toMatchObject([{ sheet: 'Orders', cell: 'C4', who: 'Chimera', text: 'Enough for the year?' }]);
        expect(summary(r)).toMatchObject({ Sheets: '2: Orders, Rates (hidden)', Pictures: '1' });
        const over = items(r).find((i) => i.title.startsWith('Pictures'))!.preview;
        expect(over).toMatchObject({ pictures: [{ width: 64, height: 64, about: 'image1.png: Colors blending' }], pages: [{ body: [{ runs: [{ text: 'Orders, at G2' }] }, {}] }] });
    });

    it('marks which rows, columns and sheets are hidden, and names them', () => {
        const cell = (at: string) => `<c r="${at}"><v>1</v></c>`;
        const r = book(
            row(1, cell('A1') + cell('F1')) +
                `<row r="2" hidden="1">${cell('A2')}</row><row r="3" hidden="1"/><row r="4" ht="0" customHeight="1">${cell('A4')}</row>${row(5, cell('A5'))}<row r="6" hidden="1">${cell('A6')}</row><row r="7" hidden="1"/>`,
            { before: '<cols><col min="2" max="3" width="9" hidden="1"/><col min="4" max="4" width="0"/><col min="6" max="6" hidden="1"/><col min="8" max="16384" hidden="1"/></cols>' }
        );
        const { preview } = items(r)[0];
        if (preview.kind !== 'table') throw new Error('no table');
        // Empty rows, and columns after the last with something in it, hide nothing.
        expect(preview.note).toBe('Hidden in Excel, and marked here: columns B to D and F, and rows 2 to 4 and 6.');
        expect(preview.columns.filter((c) => c.hidden).map((c) => c.label)).toEqual(['B', 'C', 'D', 'F']);
        expect(preview.rows.filter((x) => x.hidden).map((x) => x.cells.row)).toEqual(['2', '4', '6']);
        expect(summary(r)['Hidden rows and columns']).toBe('Sheet1: columns B to D and F, and rows 2 to 4 and 6');
        const [orders, rates] = items(parse(excelSample())).map((i) => i.preview as Extract<Preview, { kind: 'table' }>);
        expect(orders.note).toBe('Hidden in Excel, and marked here: column F.');
        expect(rates.note).toBe('Excel hides this sheet: it can be shown from the menu on the sheets’ tabs.');
    });

    it('reads every kind of value, and cells that don’t say where they are', () => {
        const r = book(
            '<row><c t="inlineStr"><is><t>here</t><rPh sb="0" eb="1"><t>aloud</t></rPh></is></c><c t="b"><v>1</v></c><c t="e"><v>#N/A</v></c><c t="str"><f>"a"</f><v>a_x000A_b_x005F_</v></c><c t="d"><v>2026-12-30T00:00:00</v></c><c><v>1E-3</v></c></row><row><c r="C2"><v>5</v></c><c><v>6</v></c></row>'
        );
        expect(cells(r)).toEqual({ A1: 'here', B1: 'TRUE', C1: '#N/A', D1: 'a b_', E1: '2026-12-30', F1: '0.001', C2: '5', D2: '6' });
        expect(r.warnings).toEqual([]);
    });

    it('counts days from 1904 when the workbook does', () => {
        const styles = '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>';
        expect(cells(book(row(1, '<c r="A1" s="1"><v>0</v></c>'), { styles, book: '<workbookPr date1904="1"/>' })).A1).toBe('1904-01-01');
        expect(cells(book(row(1, '<c r="A1" s="1"><v>61</v></c>'), { styles })).A1).toBe('1900-03-01');
    });

    it('names arrays, tables of what-ifs and other workbooks in formulas as Excel does', () => {
        const r = book(
            row(1, '<c r="A1"><f t="array" ref="A1:A3">TRANSPOSE(C1:E1)</f><v>1</v></c>') +
                row(2, '<c r="B2"><f t="dataTable" ref="B2:C3" dt2D="1" dtr="1" r1="D1" r2="E1"/><v>2</v></c>') +
                row(3, '<c r="B3"><f>[1]Costs!A1+\'[1]Two words\'!B2+[1]!Rate</f><v>3</v></c>'),
            {
                book: '<externalReferences><externalReference r:id="rId4"/></externalReferences>',
                parts: [
                    {
                        rel: 'externalLink',
                        name: 'externalLinks/externalLink1.xml',
                        data: '<externalLink><externalBook r:id="rId1"><sheetNames><sheetName val="Costs"/></sheetNames><sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1"><v>99</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>',
                        uses: [{ type: 'externalLinkPath', target: 'file:///C:/Budget%202026.xlsx', external: true }],
                    },
                ],
            }
        );
        expect(rows(r, 'Formulas').map((x) => [x.formula, x.fills])).toEqual([
            ['=TRANSPOSE(C1:E1)', 'A1:A3'],
            ['=TABLE(D1,E1)', 'B2:C3'],
            ["='[Budget 2026.xlsx]Costs'!A1+'[Budget 2026.xlsx]Two words'!B2+'Budget 2026.xlsx'!Rate", ''],
        ]);
        expect(rows(r, 'Kept from other workbooks')).toEqual([{ book: 'Budget 2026.xlsx', sheet: 'Costs', cell: 'A1', value: '99' }]);
        expect(summary(r).Uses).toBe('file:///C:/Budget%202026.xlsx');
        expect(r.warnings).toEqual([]);
    });

    it('moves a shared formula’s cells, and nothing else in it', () => {
        const moved = (f: string) => shown(f, [], 2, 1);
        expect(moved('A1+$A1+A$1+$A$1')).toBe('B3+$A3+B$1+$A$1');
        expect(moved('SUM(A:A,1:1,$A:B,Sheet1!C3:D4)')).toBe('SUM(B:B,3:3,$A:C,Sheet1!D5:E6)');
        expect(moved('LOG10(5)&"A1 ""B2"""&\'A1 B2\'!A1&Table1[A1]&Table1[[#This Row],[B2]]')).toBe('LOG10(5)&"A1 ""B2"""&\'A1 B2\'!B3&Table1[A1]&Table1[[#This Row],[B2]]');
        expect(moved('A1:A3!B2+ABCD1+Rate_A1+1E5+XFD1+XFE1')).toBe('A1:A3!C4+ABCD1+Rate_A1+1E5+A3+XFE1');
        expect(shown('_xlfn._xlws.FILTER(A1:A9,_xlfn.ANCHORARRAY(C1)>0)+_xlfn.SINGLE(B1:B2)')).toBe('FILTER(A1:A9,C1#>0)+SINGLE(B1:B2)');
        // Another workbook's name can need quotes that its number didn't.
        expect(shown("[1]Costs!A1+[1]!Rate+[2]Costs!A1+[2]Jan:Mar!A1+[2]!Rate+'[2]Two words'!B2+[3]!x", ['Plan.xlsx', "It's 2026.xlsx", 'cmd|/c calc'])).toBe(
            "[Plan.xlsx]Costs!A1+Plan.xlsx!Rate+'[It''s 2026.xlsx]Costs'!A1+'[It''s 2026.xlsx]Jan:Mar'!A1+'It''s 2026.xlsx'!Rate+'[It''s 2026.xlsx]Two words'!B2+cmd|'/c calc'!x"
        );
        expect(calls('_xlfn.WEBSERVICE("IMAGE(1)")&SUM(1)&\'RTD(\'!A1')).toEqual(['WEBSERVICE', 'SUM']);
    });

    it('shows the macro sample for what it is', () => {
        const r = parse(excelMacroSample(), 'macros.xlsm');
        expect(summary(r).Sheets).toBe('2: Sheet1, Macro1 (Excel 4.0 macro sheet, hidden so only a macro can show it)');
        expect(cells(r, 'Macro1')).toEqual({ A1: '=ALERT("This would have been a program")', A2: '=HALT()' });
        expect(rows(r, 'Names')).toMatchObject([{ name: 'Auto_Open', about: 'Hidden: Excel doesn’t list it.' }]);
        expect(rows(r, 'Formulas')[0].formula).toBe('=example|nothing!A0');
    });

    it('finds a program named in a cell’s own formula', () => {
        const r = book(row(1, '<c r="A1"><f>cmd|\'/c example\'!A0</f></c><c r="B1"><f>"a|b!c"</f></c>'));
        expect(r.alerts).toEqual([expect.stringContaining("DDE: “cmd|'/c example'!A0”")]);
    });

    it('warns of what it would fetch, and of passwords written out', () => {
        const r = book(row(1, '<c r="A1"><f>_xlfn.WEBSERVICE("http://example.com/?"&amp;B1)</f></c>') + row(2, '<c r="A2"><f>RTD("example.server",,"x")</f></c>'), {
            parts: [
                {
                    rel: 'connections',
                    name: 'connections.xml',
                    data: '<connections><connection id="1" name="Sales" type="1" refreshOnLoad="1"><dbPr connection="DSN=sales;PWD=secret" command="SELECT 1"/></connection><connection id="2" name="Page" type="4"><webPr url="http://example.com/"/></connection></connections>',
                },
            ],
        });
        expect(r.warnings).toEqual([
            expect.stringContaining('each time it’s opened, once Excel is allowed to (Sales: DSN=sales;PWD=secret)'),
            expect.stringContaining('A password is written out, for anyone to read, in how it connects to its data (Sales)'),
            expect.stringContaining('fetches something from the web (WEBSERVICE, in Sheet1, A1: =WEBSERVICE("http://example.com/?"&B1))'),
            expect.stringContaining('(RTD, in Sheet1, A2: =RTD('),
        ]);
        expect(rows(r, 'Where it gets data')).toMatchObject([
            { name: 'Sales', kind: 'A database', asks: 'SELECT 1', when: 'Each time it’s opened' },
            { name: 'Page', kind: 'A web page or file', from: 'http://example.com/', when: 'When asked to' },
        ]);
    });

    it('says which shapes run a macro, and which objects are a danger', () => {
        const drawing = `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:absoluteAnchor><xdr:sp macro="[0]!Module1.Start"><xdr:nvSpPr><xdr:cNvPr id="1" name="Button"/></xdr:nvSpPr><xdr:txBody><a:p><a:r><a:t>Click</a:t></a:r></a:p><a:p><a:r><a:t>me</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:absoluteAnchor></xdr:wsDr>`;
        const r = book('', {
            after: '<drawing r:id="rId1"/><oleObjects><oleObject progId="Equation.3" shapeId="1" r:id="rId2"/></oleObjects>',
            uses: [
                { type: 'drawing', target: '../drawings/drawing1.xml' },
                { type: 'oleObject', target: '../embeddings/oleObject1.bin' },
            ],
            others: [
                { name: 'drawings/drawing1.xml', data: drawing },
                { name: 'embeddings/oleObject1.bin', data: new Uint8Array(4) },
            ],
        });
        expect(items(r).find((i) => i.title.startsWith('Pictures'))?.preview).toMatchObject({
            pages: [{ body: [{ runs: [{ text: 'Sheet1' }] }, { runs: [{ text: 'Click me' }, { text: ' [Runs the macro Module1.Start when it’s clicked]' }] }] }],
        });
        expect(r.warnings).toEqual([expect.stringContaining('(xl/embeddings/oleObject1.bin) is an Equation Editor 3.0 equation, which Excel started')]);
    });

    it('says what’s damaged, and reads what comes before it', () => {
        const r = book(row(1, '<c r="A1"><v>1</v></c><c r="B1" t="s"><v>7</v></c>') + '<row r="2"><c r="A2"><v>2</v></c><c r="B2"></row>');
        expect(cells(r)).toEqual({ A1: '1', B1: '(text that isn’t in the file)', A2: '2' });
        expect(r.warnings).toEqual([expect.stringContaining('1 cell names text'), expect.stringContaining('xl/worksheets/sheet1.xml isn’t well-formed XML: “c” is ended by “row”')]);
        const twice = parse(
            excelPackage({
                sheets: [
                    { name: 'One', body: '<sheetData><row><c><v>1</v></c></row></sheetData>' },
                    { name: 'Two', body: '' },
                ],
            })
        );
        expect(items(twice).filter((i) => i.title.startsWith('Sheet'))).toHaveLength(1);
        expect(parse(excelPackage({ sheets: [] })).warnings).toEqual(['xl/workbook.xml lists no sheets: Excel wouldn’t open it.']);
    });

    it('shows as much of a long sheet as is worth it, and says what’s left', () => {
        const r = book(Array.from({ length: 2_100 }, (_, i) => row(i + 1, `<c r="A${i + 1}"><f t="shared" si="0"${i ? '/>' : ' ref="A1:A2100">ROW()+B1</f>'}<v>${i}</v></c>`)).join(''));
        expect(items(r)[0].title).toBe('Sheet: Sheet1, without 100 cells past its first 2,000 rows and 60 columns');
        expect(rows(r, 'Formulas').at(-1)).toMatchObject({ cell: 'A2100', formula: '=ROW()+B2100' });
    });
});
