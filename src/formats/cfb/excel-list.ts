import { n } from '../../core/field-reader';
import type { Preview, TableRow } from '../../core/types';

/** Rows of each list of what's in a workbook: formulas, names, comments, links. */
export const MOST_LISTED = 5_000;
/** Characters of one item in a list; the rest is in the file's structure. */
export const MOST_LISTED_TEXT = 1_000;

/** One list shown as a table: its rows up to what's worth showing, and how many there are. */
export class List {
    readonly rows: TableRow[] = [];
    count = 0;
    constructor(
        readonly title: string,
        readonly columns: [key: string, label: string][]
    ) {}
    get full(): boolean {
        return this.rows.length >= MOST_LISTED;
    }
    add(group: string, cells: Record<string, string>): void {
        this.count++;
        if (this.full) return;
        for (const key in cells) if (cells[key].length > MOST_LISTED_TEXT) cells[key] = `${cells[key].slice(0, MOST_LISTED_TEXT)}…`;
        this.rows.push({ group, cells });
    }
    item(): { title: string; preview: Preview }[] {
        if (!this.rows.length) return [];
        // A column nothing has isn't shown; groups past a few would be more buttons than rows.
        const columns = this.columns.filter(([key]) => this.rows.some((r) => r.cells[key])).map(([key, label]) => ({ key, label }));
        const groups = [...new Set(this.rows.map((r) => r.group))];
        return [
            {
                title: `${this.title}${this.count > this.rows.length ? ` (the first ${n(this.rows.length)} of ${n(this.count)})` : ''}`,
                preview: { kind: 'table', columns, groups: groups.length > 30 ? [] : groups, rows: this.rows },
            },
        ];
    }
}

export const formulaList = () =>
    new List('Formulas', [
        ['sheet', 'Sheet'],
        ['cell', 'Cell'],
        ['formula', 'Formula'],
        ['result', 'Result, as saved'],
        ['fills', 'Fills'],
    ]);
export const nameList = () =>
    new List('Names', [
        ['name', 'Name'],
        ['is', 'Stands for'],
        ['where', 'Where it can be used'],
        ['about', 'About it'],
    ]);
