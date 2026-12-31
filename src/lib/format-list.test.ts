import { describe, expect, it } from 'vitest';
import { FORMATS } from '../formats';
import { listFormats, OFFICE } from './format-list';

describe('the list of formats', () => {
    const list = listFormats();
    const named = (extension: string) => list.filter((f) => f.extensions.includes(extension)).map((f) => f.name);

    it('has Office’s files as themselves, together, old and new', () => {
        const at = list.flatMap((f, i) => (f.name.startsWith('Office: ') ? [i] : []));
        expect(at).toHaveLength(OFFICE.length);
        expect(at.at(-1)! - at[0]).toBe(OFFICE.length - 1);
        for (const [old, since2007, name] of [
            ['doc', 'docx', 'Office: Word document'],
            ['xls', 'xlsx', 'Office: Excel workbook'],
            ['ppt', 'pptx', 'Office: PowerPoint presentation'],
        ]) {
            expect(named(old)).toEqual([name]);
            expect(named(since2007)).toEqual([name]);
        }
    });

    it('has every extension the readers open, and no others', () => {
        const extensions = (all: { extensions: string[] }[]) => [...new Set(all.flatMap((f) => f.extensions))].sort();
        expect(extensions(list)).toEqual(extensions(FORMATS));
    });

    it('leaves out what’s only a part of another file, and has each name once', () => {
        const names = list.map((f) => f.name);
        for (const f of FORMATS) if (f.partOf) expect(names).not.toContain(f.name);
        expect(new Set(names).size).toBe(names.length);
        expect(list.filter((f) => !f.card)).toEqual([]);
    });
});
