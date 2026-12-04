import { describe, expect, it } from 'vitest';
import { field } from '../core/bytes';
import type { Field } from '../core/types';
import { pathOf } from './fields';

const group = (name: string, offset: number, length: number, children: Field[]): Field => ({ ...field(name, offset, length), children });

describe('pathOf: the field a preview asks the structure to show', () => {
    // An object (10–30) with its header (10–14) and dictionary (14–30), which has one entry (14–30) and a key in it (14–18).
    const fields = [field('Header', 0, 10), group('Object', 10, 20, [field('Head', 10, 4), group('Dictionary', 14, 16, [group('Entry', 14, 16, [field('Key', 14, 4)])])])];

    it('picks the field that is exactly the bytes, not a smaller one starting there', () => {
        expect(pathOf(fields, 10, 20)).toEqual([1]);
    });

    it('picks the deepest of several that are exactly the bytes', () => {
        expect(pathOf(fields, 14, 16)).toEqual([1, 1, 0]);
    });

    it('picks the most specific field at the first byte when none is exactly the bytes', () => {
        expect(pathOf(fields, 15, 3)).toEqual([1, 1, 0, 0]);
        expect(pathOf(fields, 40, 2)).toBeNull();
    });
});
