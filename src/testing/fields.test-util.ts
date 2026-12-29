import { expect } from 'vitest';
import type { Field } from '../core/types';

/** What tests of a reader's fields look for in them. */

/** The field at a path of names, from the top. */
export function fieldAt(fields: Field[], ...path: string[]): Field {
    let list = fields;
    let found: Field | undefined;
    for (const name of path) {
        found = list.find((f) => f.name === name);
        if (!found) throw new Error(`No ${name} among ${list.map((f) => f.name).join(', ')}`);
        list = found.children ?? [];
    }
    return found!;
}

/** What the fields in one say, by name. */
export const says = (f: Field): Record<string, string | undefined> => Object.fromEntries((f.children ?? []).map((c) => [c.name, c.value]));

/** Every field, those inside others too. */
export const allFields = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...allFields(f.children ?? [])]);

/** Every field's parts fill it, one after another; the parts of a number's bits are all at its bytes. */
export function expectTiled(fields: Field[], from: number, to: number): void {
    let p = from;
    let before: Field | undefined;
    for (const f of fields) {
        // Two parts of one byte, side by side.
        if (before?.length === 1 && f.length === 1 && f.offset === before.offset) continue;
        before = f;
        // A code that starts partway into a byte shares it with the code before; the first in a group has none before it there.
        const shared = f !== fields[0] && f.facts?.some(([name, value]) => name === 'Size' && /bits?, from bit [1-7] of its first byte$/.test(value)) ? 1 : 0;
        expect([f.name, f.offset]).toEqual([f.name, p - shared]);
        p = f.offset + f.length;
        const bits = f.children?.length && f.length <= 8 && f.children.every((c) => c.offset === f.offset && c.length <= f.length);
        if (f.children?.length && !bits) expectTiled(f.children, f.offset, p);
    }
    expect(p).toBe(to);
}
