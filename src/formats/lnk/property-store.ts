import { bytesLabel, field, guid } from '../../core/bytes';
import { type Budget, FieldReader, glimpse, h, n, plural, wideText, within } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { readTypedValue } from '../cfb/properties';
import { PROPERTY_SETS } from './names';

/**
 * Property stores, as [MS-PROPSTORE] lays them out (https://learn.microsoft.com/openspecs/windows_protocols/ms-propstore):
 * sets of properties ("Serialized Property Storage"), each with its size, "1SPS", the ID that says which set it is, and
 * its properties, to a size of 0; and after the last set a size of 0. A property is its size, its number (or, in the
 * user-defined set, the length of a name and the name), a zero, and a value with its type ([MS-OLEPS]'s
 * TypedPropertyValue). Shortcuts keep one about the app they're for, and shell items keep them about what they stand for.
 */

const VERSION = 0x53505331;
/** The set whose properties have names, not numbers. */
const NAMED = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}';

export interface StoredProperty {
    set: string;
    id: number;
    name: string;
    value: string;
}

/** Whether a property storage starts at `at`. */
export const storageAt = (r: FieldReader, at: number, end: number) => at + 24 <= end && r.u32At(at + 4) === VERSION;

/** Reads the sets from `r.at`, at most to `end`, and the 0 that ends them. `where` names what they're in, for problems. */
export function readPropertyStore(r: FieldReader, end: number, budget: Budget, where: string, problems: string[]): StoredProperty[] {
    const out: StoredProperty[] = [];
    while (r.at + 4 <= end) {
        const size = r.u32At(r.at);
        if (!size) {
            r.u32('End', 'Terminator', { note: 'A size of 0, where another set would start: there are no more.' });
            break;
        }
        if (size < 28 || r.at + size > end || !storageAt(r, r.at, end)) {
            problems.push(`${where} has a set that says it’s ${bytesLabel(size)}, which doesn’t fit, or that doesn’t start with "1SPS".`);
            break;
        }
        const stop = r.at + size;
        const more = within(r, budget, end, 'the rest of the properties', () => {
            const id = guid(r.data, r.at + 8);
            const set = PROPERTY_SETS[id];
            return r.group(
                set ? set.name : id === NAMED ? 'Named properties' : 'Properties',
                'Serialized Property Storage',
                () => {
                    r.u32('Size', 'Storage Size', { show: bytesLabel, note: 'How big the set is, these 4 bytes included.' });
                    r.push(field('Version', r.at, 4, '1SPS', 'Always 1SPS: a property set in this form.', 'Version', h(VERSION, 8)));
                    r.at += 4;
                    r.push(field('Set', r.at, 16, id, 'Which set of properties it is: what each one’s number means depends on it.', 'Format ID'));
                    r.at += 16;
                    let count = 0;
                    let ended = false;
                    while (r.at + 4 <= stop) {
                        const length = r.u32At(r.at);
                        if (!length) {
                            r.u32('End', 'Terminator', { note: 'A size of 0, where another property would start: there are no more.' });
                            ended = true;
                            break;
                        }
                        if (length < 9 || r.at + length > stop) {
                            problems.push(`${where} has a property that says it’s ${bytesLabel(length)}, which doesn’t fit in its set.`);
                            break;
                        }
                        const p = readProperty(r, r.at + length, id, budget, where, problems);
                        out.push(p);
                        count++;
                    }
                    if (!ended && r.at === stop) problems.push(`${where} has a set of properties that doesn’t end with a 0.`);
                    r.bytes('Left over', undefined, stop - r.at, 'After the last property.');
                    return plural(count, 'property');
                },
                set?.note ?? 'A set of properties this app has no names for: its ID says whose they are.'
            );
        });
        if (!more) break;
    }
    return out;
}

function readProperty(r: FieldReader, stop: number, set: string, budget: Budget, where: string, problems: string[]): StoredProperty {
    const id = r.u32At(r.at + 4);
    const known = PROPERTY_SETS[set]?.properties[id];
    const named = set === NAMED;
    let name = named ? 'Property' : (known?.[0] ?? `Property ${n(id)}`);
    let value = '';
    const f = r.group(
        name,
        known?.[1] ?? 'Serialized Property Value',
        () => {
            r.u32('Size', 'Value Size', { show: bytesLabel, note: 'How big the property is, these 4 bytes included.' });
            if (named) r.u32('Name’s size', 'Name Size', { show: bytesLabel, note: 'How big its name is.' });
            else r.u32('Property', 'Id', { note: 'Which property of the set it is.' });
            r.u8('Reserved', 'Reserved', { note: 'Always 0.' });
            if (named) {
                const size = Math.min(id, stop - r.at);
                name = wideText(r.data.subarray(r.at, r.at + size)).replace(/\0.*$/s, '') || name;
                r.push(field('Name', r.at, size, name, 'Its name, in UTF-16, ending in 0.', 'Name'));
                r.at += size;
            }
            const inside = new FieldReader(r.data.subarray(0, stop), r.at, r.shift);
            value = readTypedValue(inside, stop, budget, name, where, problems);
            const read: Field[] = inside.fields;
            r.push({ ...field('Value', r.at, inside.at - r.at, glimpse(value), 'The value, after its type.', 'Value'), children: read });
            r.at = inside.at;
            r.bytes('Padding', undefined, stop - r.at, 'To the end of the property.');
            return glimpse(value);
        },
        known ? (known[2] ?? 'One of the properties of the set.') : 'What it says isn’t known.'
    );
    if (f && named) f.name = name;
    return { set, id, name, value };
}
