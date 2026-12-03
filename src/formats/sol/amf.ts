/**
 * AMF, Action Message Format: how Flash Player writes ActionScript values, here as a shared object keeps them. AMF0
 * (ActionScript 1 and 2, and 3 when told to) gives each value a type marker byte and then its data, big-endian: a
 * number as a double, a string as a 16-bit length and UTF-8, an object as its members (each a name and a value) ending
 * in an empty name and the marker 0x09. An object met again is written as a reference: its number in a table of the
 * values already read. AMF3 (ActionScript 3) is smaller: integers of up to 29 bits in 1 to 4 bytes ("U29"), and
 * strings, objects and classes' descriptions ("traits") each in a table of its own, a value's U29 saying whether what
 * follows is a new one or the number of one already read.
 *
 * Which values get a number in AMF0's table depends on what wrote the file. Flash Player 11.4 numbers them two ways,
 * as tested with it: ActionScript 2 counts the shared object's data object as 0, then objects, arrays and XML
 * documents, not dates; ActionScript 3 (writing AMF0) counts objects, arrays, XML documents and dates from 0. Ruffle's
 * writer of 2023 counted every value. The specification says only "complex objects", from 0. A file is read the first
 * way, then the others, and the reading where every reference points at something is kept.
 *
 * An object of a class that writes its own data ("externalizable") is in a layout only that class knows. Flex's
 * collections and proxies (flex.messaging.io.ArrayCollection, ArrayList, ObjectProxy) write one value, and are read;
 * any other can't be, and nothing after it can be found.
 *
 * See Adobe's "Action Message Format -- AMF 0" and "Action Message Format -- AMF 3" specifications (2007).
 *
 * Ported from .minerva's AMF0.js, AMF3.js and SOLReaderWorker.js (https://github.com/gmariani/minerva, 5.0.1), which
 * carry this notice:
 *
 *   Copyright (c) 2010-2026, Gabriel Mariani
 *
 *   Permission to use, copy, modify, and/or distribute this software for any
 *   purpose with or without fee is hereby granted, provided that the above
 *   copyright notice and this permission notice appear in all copies.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 *   REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
 *   AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 *   INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
 *   LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
 *   OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
 *   PERFORMANCE OF THIS SOFTWARE.
 *
 * Changed: translated to TypeScript; reading only; every value keeps where its bytes are; counts and lengths are
 * checked against the bytes left before they're used, and nesting is limited; what minerva read as a guess (an
 * unknown externalizable class's data, AMF0's reserved types, a reference to nothing) stops or is said instead.
 */

import { bytesLabel, field } from '../../core/bytes';
import type { Field } from '../../core/types';

/** Values nested deeper than this aren't read: no real file comes near it, and a file can nest to overflow the stack. */
export const MOST_DEPTH = 200;

/** A value as read: what it is, what it says, where its bytes are, and what's in it. */
export interface AmfValue {
    /** What it is, in words: "Number", "Object", "Vector of int". */
    type: string;
    /** What it says, as a person would read it. */
    text: string;
    at: number;
    length: number;
    /** Where it is in the data, written as ActionScript would: "player.items[2]". */
    path: string;
    /** For an object or array: its members or elements, by name, and the bytes of the name when it's written there. */
    children?: { name: string; value: AmfValue; at: number; nameField?: Field }[];
    /** The value it's a reference to, when it's one. */
    target?: AmfValue;
    /** A byte array's bytes. */
    bytes?: Uint8Array;
    /** What a number, string, boolean or date (its milliseconds) is, as a value. */
    raw?: number | string | boolean;
    /** The parts of its bytes: the type marker, a length, a class name. */
    parts: Field[];
    /** What it is, said in a sentence, and what the specifications call it, when that isn't said by its type (a vector's elements). */
    note?: string;
    term?: string;
}

/** Ran past the end of the data. */
export class Cut extends Error {}
/** Can't go on: what follows can't be found. */
export class Stop extends Error {}

/** How AMF0's references are numbered (see above). */
export type ReferenceRule = 'as2' | 'as3' | 'values';

const utf8 = new TextDecoder('utf-8');
const strict = new TextDecoder('utf-8', { fatal: true });

/** Where a member is, written as ActionScript would: .name, or ["odd name"]. */
export function memberPath(parent: string, name: string): string {
    if (/^[A-Za-z_$][\w$]*$/.test(name)) return parent ? `${parent}.${name}` : name;
    return `${parent}[${JSON.stringify(name)}]`;
}

const shown = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);
/** A byte or a U29 as stored: 0x0B. */
const hexOf = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** How each numbering of AMF0's references counts, for a reference's note. */
const COUNTED: Record<ReferenceRule, string> = {
    as2: 'counting the shared object’s own data as 0, then its objects, arrays and XML documents in the order they were read (dates aren’t counted)',
    as3: 'counting its objects, arrays, XML documents and dates from 0, in the order they were read',
    values: 'counting every value from 0, in the order they were read',
};

/**
 * Fields as one, named `name`: a group of them, or the one alone. `term` is what the specifications call the whole;
 * a field alone keeps its own.
 */
export function grouped(name: string, fields: Field[], value: string, term?: string): Field {
    if (fields.length === 1) return { ...fields[0], name };
    const last = fields[fields.length - 1];
    return { name, offset: fields[0].offset, length: last.offset + last.length - fields[0].offset, value, ...(term ? { term } : {}), children: fields };
}

export class AmfReader {
    readonly view: DataView;
    pos: number;
    /** Strings that aren't valid UTF-8, by where they are. */
    badText: number[] = [];
    /** References that point at nothing. */
    badReferences = 0;
    /** References that pointed somewhere. */
    references = 0;
    /** What couldn't be read as written, said once each. */
    notes = new Set<string>();
    /** AMF0's table of values read, and the rule it's numbered by. */
    private table0: (AmfValue | null)[] = [];
    // AMF3's tables, one set for the whole file.
    private strings3: string[] = [];
    private objects3: AmfValue[] = [];
    private traits3: Traits[] = [];

    constructor(
        readonly data: Uint8Array,
        start: number,
        readonly end: number,
        readonly rule: ReferenceRule = 'as2'
    ) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        this.pos = start;
        // ActionScript 2 counts the shared object's data object as 0: nothing can refer to it.
        if (rule === 'as2') this.table0.push(null);
    }

    need(n: number) {
        if (n < 0 || this.pos + n > this.end) throw new Cut('The data ends partway through a value.');
    }
    u8() {
        this.need(1);
        return this.data[this.pos++];
    }
    u16() {
        this.need(2);
        const v = this.view.getUint16(this.pos);
        this.pos += 2;
        return v;
    }
    u32() {
        this.need(4);
        const v = this.view.getUint32(this.pos);
        this.pos += 4;
        return v;
    }
    i32() {
        this.need(4);
        const v = this.view.getInt32(this.pos);
        this.pos += 4;
        return v;
    }
    i16() {
        this.need(2);
        const v = this.view.getInt16(this.pos);
        this.pos += 2;
        return v;
    }
    f64(): { value: number; text: string } {
        this.need(8);
        const value = this.view.getFloat64(this.pos);
        const raw = this.data.subarray(this.pos, this.pos + 8);
        this.pos += 8;
        return { value, text: numberText(value, raw) };
    }
    /** `n` bytes of UTF-8. */
    text(n: number): string {
        this.need(n);
        const bytes = this.data.subarray(this.pos, this.pos + n);
        try {
            strict.decode(bytes);
        } catch {
            this.badText.push(this.pos);
        }
        this.pos += n;
        return utf8.decode(bytes);
    }
    /** AMF0's string: a 16-bit length and UTF-8 (32 bits for a long one), and its bytes as fields. */
    utf(long = false): { text: string; fields: Field[] } {
        const at = this.pos;
        const n = long ? this.u32() : this.u16();
        const fields = [
            field(
                'Length',
                at,
                this.pos - at,
                n ? bytesLabel(n) : 'none: the empty string',
                n ? `How many bytes of text follow, as ${long ? 32 : 16} bits.` : 'A length of 0: the empty string.',
                n ? (long ? 'U32' : 'U16') : 'UTF-8-empty',
                n
            ),
        ];
        const t = this.pos;
        const text = this.text(n);
        if (n) fields.push(field('Text', t, n, shown(text), 'The text, in UTF-8.', 'UTF8-char'));
        return { text, fields };
    }
    /** AMF3's variable-length integer: 7 bits a byte for up to three bytes, then 8. */
    u29(): number {
        let v = 0;
        for (let i = 0; i < 3; i++) {
            const b = this.u8();
            if (b < 0x80) return (v << 7) | b;
            v = (v << 7) | (b & 0x7f);
        }
        return ((v << 8) | this.u8()) >>> 0;
    }
    /** A count from the file, of things of at least `each` bytes: no more than the bytes left can hold. */
    count(n: number, each: number, what: string): number {
        if (n * each > this.end - this.pos)
            throw new Stop(
                `${what} says it holds ${n.toLocaleString('en-US')}, but only ${(this.end - this.pos).toLocaleString('en-US')} bytes are left: the file’s been cut short, or the count is wrong. What’s from there on isn’t read.`
            );
        return n;
    }

    // ---- AMF0 ------------------------------------------------------------------------------------------------------

    /** An AMF0 value, its marker read first unless given. */
    read0(path: string, depth: number, marker?: { type: number; at: number }): AmfValue {
        if (depth > MOST_DEPTH) throw new Stop(`Its values are nested more than ${MOST_DEPTH} deep, at ${path}: what’s from there on isn’t read.`);
        const at = marker?.at ?? this.pos;
        const type = marker?.type ?? this.u8();
        // Under Ruffle's numbering every value takes a number; objects fill theirs in before reading their members.
        const slot = this.table0.length;
        if (this.rule === 'values') this.table0.push(null);
        const [word, term] = MARKERS0[type] ?? [hexOf(type), undefined];
        const v: AmfValue = { type: '', text: '', at, length: 0, path, parts: [field('Type', at, 1, word, 'Which of AMF0’s types the value is.', term, hexOf(type))] };
        const register = (counts: boolean) => {
            if (this.rule === 'values') this.table0[slot] = v;
            else if (counts) this.table0.push(v);
        };
        const part = (name: string, from: number, value: string, note: string, term?: string, raw?: string | number) => v.parts.push(field(name, from, this.pos - from, value, note, term, raw));
        switch (type) {
            case 0x00: {
                const p = this.pos;
                const n = this.f64();
                v.type = 'Number';
                v.text = n.text;
                v.raw = n.value;
                part('Value', p, n.text, 'A 64-bit floating-point number, big-endian.', 'DOUBLE');
                break;
            }
            case 0x01: {
                const p = this.pos;
                const b = this.u8();
                v.type = 'Boolean';
                v.text = b ? 'true' : 'false';
                v.raw = b !== 0;
                part('Value', p, v.text, '0 is false; anything else is true.', 'U8', b);
                break;
            }
            case 0x02:
            case 0x0c: {
                const s = this.utf(type === 0x0c);
                v.type = 'String';
                v.text = s.text;
                v.raw = s.text;
                v.parts.push(...s.fields);
                break;
            }
            case 0x0f: {
                register(true);
                const s = this.utf(true);
                v.type = 'XML document';
                v.text = s.text;
                v.raw = s.text;
                v.parts.push(...s.fields);
                break;
            }
            case 0x03:
            case 0x10:
            case 0x08: {
                if (type === 0x10) {
                    const name = this.utf();
                    v.parts.push(grouped('Class name', name.fields, shown(name.text), 'class-name'));
                    v.type = `Object (${name.text})`;
                } else v.type = type === 0x08 ? 'Associative array' : 'Object';
                if (type === 0x08) {
                    const p = this.pos;
                    const n = this.u32();
                    // Flash writes an array's length, which for a sparse one is more than its members: not checked.
                    part(
                        'Length',
                        p,
                        n.toLocaleString('en-US'),
                        'The array’s length, as ActionScript has it: its highest numbered index and one. Its members follow as an object’s do, each a name and a value.',
                        'associative-count',
                        n
                    );
                }
                register(true);
                v.children = [];
                for (;;) {
                    const p = this.pos;
                    const name = this.utf();
                    const markerAt = this.pos;
                    const m = this.u8();
                    if (!name.text || m === 0x09) {
                        const [mWord, mTerm] = MARKERS0[m] ?? [hexOf(m), undefined];
                        v.parts.push({
                            name: 'End',
                            offset: p,
                            length: this.pos - p,
                            value: 'the end of its members',
                            note: 'An empty name and the marker 0x09: no more members.',
                            children: [
                                { ...grouped('Name', name.fields, shown(name.text), 'UTF-8'), ...(name.text ? {} : { note: 'A length of 0: no name, which ends the members.' }) },
                                field('End marker', markerAt, 1, mWord, 'The marker that ends an object.', mTerm, hexOf(m)),
                            ],
                        });
                        if (name.text || m !== 0x09)
                            this.notes.add(
                                `${path} ends with ${name.text ? `a member named “${shown(name.text)}”` : 'an empty name'} and the marker 0x${m.toString(16).padStart(2, '0')}, where an empty name and 0x09 belong.`
                            );
                        break;
                    }
                    const child = this.read0(type === 0x08 && /^\d+$/.test(name.text) ? `${path}[${name.text}]` : memberPath(path, name.text), depth + 1, { type: m, at: markerAt });
                    v.children.push({ name: name.text, value: child, at: p, nameField: grouped('Name', name.fields, shown(name.text), 'UTF-8') });
                }
                v.text = plural(v.children.length, 'member');
                break;
            }
            case 0x0a: {
                register(true);
                const p = this.pos;
                const n = this.count(this.u32(), 1, path);
                part('Count', p, n.toLocaleString('en-US'), 'How many elements follow, each a value.', 'array-count', n);
                v.type = 'Array';
                v.children = [];
                for (let i = 0; i < n; i++) {
                    const q = this.pos;
                    v.children.push({ name: `[${i}]`, value: this.read0(`${path}[${i}]`, depth + 1), at: q });
                }
                v.text = plural(n, 'element');
                break;
            }
            case 0x0b: {
                const p = this.pos;
                const ms = this.f64();
                part('Time', p, dateText(ms.value), 'Milliseconds since the start of 1970, in UTC, as a 64-bit floating-point number.', 'DOUBLE', ms.text);
                const q = this.pos;
                const zone = this.i16();
                // The specification reserves it as 0; Flash Player writes the computer's offset from UTC, in minutes west.
                part(
                    'Time zone',
                    q,
                    zone ? `UTC${zone > 0 ? '−' : '+'}${String(Math.floor(Math.abs(zone) / 60)).padStart(2, '0')}:${String(Math.abs(zone) % 60).padStart(2, '0')}` : 'none',
                    'The computer’s time zone when it was saved, in minutes west of UTC. The specification reserves it as 0; Flash Player writes it.',
                    'time-zone',
                    zone
                );
                v.type = 'Date';
                v.text = dateText(ms.value);
                v.raw = ms.value;
                register(this.rule !== 'as2');
                break;
            }
            case 0x05:
                v.type = 'Null';
                v.text = 'null';
                break;
            case 0x06:
                v.type = 'Undefined';
                v.text = 'undefined';
                break;
            case 0x0d:
                v.type = 'Unsupported';
                v.text = 'a value AMF can’t hold';
                break;
            case 0x07: {
                const p = this.pos;
                const n = this.u16();
                this.references++;
                const target = this.table0[n];
                if (!target) {
                    this.badReferences++;
                    v.type = 'Undefined';
                    v.text = `a reference to #${n}, which is nothing`;
                } else {
                    v.type = target.type;
                    v.text = `the same as ${target.path || 'the data'}`;
                    v.target = target;
                    v.raw = target.raw;
                }
                part(
                    'Reference',
                    p,
                    target ? `#${n}: ${target.path || 'the data'}` : `#${n}, which is nothing`,
                    `Which value already read this one is the same as: its number, ${COUNTED[this.rule]}.`,
                    'U16',
                    n
                );
                break;
            }
            case 0x11: {
                // Switches to AMF3 for one value.
                const inner = this.read3(path, depth + 1);
                v.type = inner.type;
                v.text = inner.text;
                v.children = inner.children;
                v.target = inner.target;
                v.bytes = inner.bytes;
                v.raw = inner.raw;
                v.parts[0].name = 'Switch to AMF3';
                v.parts[0].note = 'The value that follows is in AMF3, as ActionScript 3 writes it.';
                v.parts.push(...inner.parts);
                break;
            }
            case 0x04:
            case 0x0e:
            case 0x09:
                throw new Stop(
                    type === 0x09
                        ? `At ${path || 'the start'} there’s the marker that ends an object (0x09), outside one: what’s from there on isn’t read.`
                        : `At ${path} there’s type 0x${type.toString(16).padStart(2, '0')}, which AMF0 reserves (${word}) and nothing writes: what’s from there on isn’t read.`
                );
            default:
                throw new Stop(`At ${path} there’s type 0x${type.toString(16).padStart(2, '0')}, which isn’t an AMF0 type: what’s from there on isn’t read.`);
        }
        v.length = this.pos - at;
        return v;
    }

    // ---- AMF3 ------------------------------------------------------------------------------------------------------

    /** An AMF3 string (a name or a value): new, or one already read, and its bytes as fields. */
    string3(): { text: string; ref: number | null; fields: Field[] } {
        const at = this.pos;
        const r = this.u29();
        if (!(r & 1)) {
            const n = r >>> 1;
            this.references++;
            const known = n < this.strings3.length;
            if (!known) this.badReferences++;
            const text = known ? this.strings3[n] : '';
            const note =
                'A U29 whose lowest bit, 0, says it’s a string already read: the rest is its number in the table of strings, counting from 0 in the order they first appeared (the empty string isn’t counted).';
            return { text, ref: n, fields: [field('Reference', at, this.pos - at, known ? `string #${n}: “${shown(text)}”` : `string #${n}, which is nothing`, note, 'U29S-ref', hexOf(r))] };
        }
        const n = this.count(r >>> 1, 1, 'A string’s length');
        const fields = [
            field(
                'Length',
                at,
                this.pos - at,
                n ? bytesLabel(n) : 'none: the empty string',
                n ? 'A U29 whose lowest bit, 1, says a new string follows: the rest is its length in bytes.' : 'A U29 of 1: the empty string.',
                n ? 'U29S-value' : 'UTF-8-empty',
                hexOf(r)
            ),
        ];
        const t = this.pos;
        const s = this.text(n);
        if (n) fields.push(field('Text', t, n, shown(s), 'The text, in UTF-8.', 'UTF8-char'));
        // The empty string is never kept for referring to.
        if (s) this.strings3.push(s);
        return { text: s, ref: null, fields };
    }

    /** An AMF3 value. */
    read3(path: string, depth: number): AmfValue {
        if (depth > MOST_DEPTH) throw new Stop(`Its values are nested more than ${MOST_DEPTH} deep, at ${path}: what’s from there on isn’t read.`);
        const at = this.pos;
        const type = this.u8();
        const [word, term] = MARKERS3[type] ?? [hexOf(type), undefined];
        const v: AmfValue = { type: '', text: '', at, length: 0, path, parts: [field('Type', at, 1, word, 'Which of AMF3’s types the value is.', term, hexOf(type))] };
        const part = (name: string, from: number, value: string, note: string, term?: string, raw?: string | number) => v.parts.push(field(name, from, this.pos - from, value, note, term, raw));
        /**
         * The U29 most values start with: a reference to one already read, or, for a new `what`, the rest of its bits
         * (`rest` says what they are, `says` shows them).
         */
        const header = (name: string, term: string, what: string, rest: string, says: (n: number) => string): number | null => {
            const p = this.pos;
            const r = this.u29();
            if (r & 1) {
                part(name, p, says(r >>> 1), `A U29 whose lowest bit, 1, says a new ${what} follows: the rest is ${rest}.`, term, hexOf(r));
                return r >>> 1;
            }
            const n = r >>> 1;
            this.references++;
            const target = this.objects3[n];
            part(
                'Reference',
                p,
                target ? `#${n}: ${target.path}` : `#${n}, which is nothing`,
                'A U29 whose lowest bit, 0, says it’s the same as a value already read: the rest is that value’s number in the table of objects, arrays, dates, XML and byte arrays, counting from 0 in the order they were read.',
                'U29O-ref',
                hexOf(r)
            );
            if (!target) {
                this.badReferences++;
                v.type = 'Undefined';
                v.text = `a reference to #${n}, which is nothing`;
            } else {
                v.type = target.type;
                v.text = `the same as ${target.path}`;
                v.target = target;
                v.raw = target.raw;
            }
            return null;
        };
        const count = (n: number) => n.toLocaleString('en-US');
        switch (type) {
            case 0x00:
                v.type = 'Undefined';
                v.text = 'undefined';
                break;
            case 0x01:
                v.type = 'Null';
                v.text = 'null';
                break;
            case 0x02:
            case 0x03:
                v.type = 'Boolean';
                v.text = type === 0x03 ? 'true' : 'false';
                v.raw = type === 0x03;
                break;
            case 0x04: {
                const p = this.pos;
                const r = this.u29();
                const n = (r << 3) >> 3;
                v.type = 'Integer';
                v.text = String(n);
                v.raw = n;
                part(
                    'Value',
                    p,
                    v.text,
                    'A U29: 29 bits in 1 to 4 bytes, 7 in each of the first three (their top bit set when another byte follows) and 8 in a fourth. The top one of the 29 is the sign.',
                    'U29',
                    hexOf(r)
                );
                break;
            }
            case 0x05: {
                const p = this.pos;
                const n = this.f64();
                v.type = 'Number';
                v.text = n.text;
                v.raw = n.value;
                part('Value', p, n.text, 'A 64-bit floating-point number, big-endian.', 'DOUBLE');
                break;
            }
            case 0x06: {
                const s = this.string3();
                v.type = 'String';
                v.text = s.ref === null ? s.text : s.ref >= this.strings3.length ? `a reference to string #${s.ref}, which is nothing` : s.text;
                v.raw = s.text;
                v.parts.push(...s.fields);
                break;
            }
            case 0x07:
            case 0x0b: {
                const kind = type === 0x07 ? 'XML document' : 'XML';
                const n = header('Length', 'U29X-value', kind, 'its length in bytes', bytesLabel);
                if (n === null) break;
                const q = this.pos;
                v.type = kind;
                v.text = this.text(this.count(n, 1, path));
                v.raw = v.text;
                if (n) part('Text', q, shown(v.text), 'The XML, in UTF-8.', 'UTF8-char');
                this.objects3.push(v);
                break;
            }
            case 0x08: {
                if (header('New or already read', 'U29D-value', 'date', 'unused', () => 'new') === null) break;
                const p = this.pos;
                const ms = this.f64();
                v.type = 'Date';
                v.text = dateText(ms.value);
                v.raw = ms.value;
                part('Time', p, v.text, 'Milliseconds since the start of 1970, in UTC, as a 64-bit floating-point number.', 'date-time', ms.text);
                this.objects3.push(v);
                break;
            }
            case 0x09: {
                const n = header('Numbered elements', 'U29A-value', 'array', 'how many numbered elements it has, which follow its named ones', count);
                if (n === null) break;
                this.count(n, 1, path);
                v.type = 'Array';
                v.children = [];
                this.objects3.push(v);
                for (;;) {
                    const p = this.pos;
                    const key = this.string3();
                    if (!key.text && key.ref === null) {
                        part('End of named elements', p, 'the empty string', 'A U29 of 1, the empty string: no more named elements. The numbered ones follow.', 'UTF-8-empty', '0x01');
                        break;
                    }
                    v.children.push({ name: key.text, value: this.read3(memberPath(path, key.text), depth + 1), at: p, nameField: grouped('Name', key.fields, shown(key.text), 'UTF-8-vr') });
                }
                for (let i = 0; i < n; i++) {
                    const p = this.pos;
                    v.children.push({ name: `[${i}]`, value: this.read3(`${path}[${i}]`, depth + 1), at: p });
                }
                v.text = plural(v.children.length, 'element');
                break;
            }
            case 0x0a: {
                const p = this.pos;
                const r = this.u29();
                if (!(r & 1)) {
                    this.pos = p;
                    header('', '', '', '', count);
                    break;
                }
                let traits: Traits;
                if ((r & 3) === 1) {
                    const n = r >>> 2;
                    this.references++;
                    const t = this.traits3[n];
                    if (!t) {
                        this.badReferences++;
                        throw new Stop(`At ${path} there’s an object whose class is the description #${n}, which hasn’t been read: what it holds can’t be found, nor anything after it.`);
                    }
                    traits = t;
                    part(
                        'Class',
                        p,
                        `${t.name || 'Object'} (description #${n})`,
                        'A U29 whose lowest two bits, 01, say a new object of a class described already: the rest is that description’s number, counting from 0 in the order they were read.',
                        'U29O-traits-ref',
                        hexOf(r)
                    );
                } else {
                    const external = (r & 4) !== 0;
                    const dynamic = (r & 8) !== 0;
                    const sealed = r >>> 4;
                    part(
                        'Class',
                        p,
                        external ? 'described here; writes its own data' : `described here; ${dynamic ? 'dynamic' : 'not dynamic'}, ${plural(sealed, 'sealed member')}`,
                        external
                            ? 'A U29 whose lowest three bits, 111, say a new object whose class is described here and writes its own data, in a layout only that class knows.'
                            : `A U29 whose lowest two bits, 11, say a new object whose class is described here. The next bit, 0, says it doesn’t write its own data; the next, ${dynamic ? 1 : 0}, that it ${dynamic ? 'is dynamic: it can have members of its own, besides its class’s' : 'isn’t dynamic: it has only its class’s members'}; the rest, ${sealed.toLocaleString('en-US')}, is how many members its class names (its sealed members).`,
                        external ? 'U29O-traits-ext' : 'U29O-traits',
                        hexOf(r)
                    );
                    const name = this.string3();
                    v.parts.push({
                        ...grouped('Class name', name.fields, name.text ? shown(name.text) : 'none: Object', 'class-name'),
                        ...(name.text ? {} : { note: 'The empty string: an anonymous object, of the class Object.' }),
                    });
                    const n = this.count(sealed, 1, path);
                    const members: string[] = [];
                    const names: Field[] = [];
                    for (let i = 0; i < n; i++) {
                        const m = this.string3();
                        members.push(m.text);
                        names.push(grouped(`Member name ${i + 1}`, m.fields, shown(m.text), 'UTF-8-vr'));
                    }
                    if (names.length)
                        v.parts.push({ ...grouped('Sealed member names', names, members.map(shown).join(', ')), note: 'The names of the members its class has, in the order their values follow.' });
                    traits = { name: name.text, members, dynamic, external };
                    this.traits3.push(traits);
                }
                v.type = traits.name ? `Object (${traits.name})` : 'Object';
                v.children = [];
                this.objects3.push(v);
                if (traits.external) {
                    const known = EXTERNAL[traits.name];
                    if (!known)
                        throw new Stop(
                            `At ${path} there’s an object of class ${traits.name || '(no name)'}, which writes its own data in a layout only that class knows: it, and anything after it, can’t be read.`
                        );
                    const q = this.pos;
                    v.children.push({ name: known, value: this.read3(memberPath(path, known), depth + 1), at: q });
                } else {
                    for (const name of traits.members) {
                        const q = this.pos;
                        v.children.push({ name, value: this.read3(memberPath(path, name), depth + 1), at: q });
                    }
                    if (traits.dynamic)
                        for (;;) {
                            const q = this.pos;
                            const key = this.string3();
                            if (!key.text && key.ref === null) {
                                part('End of dynamic members', q, 'the empty string', 'A U29 of 1, the empty string: no more members.', 'UTF-8-empty', '0x01');
                                break;
                            }
                            v.children.push({
                                name: key.text,
                                value: this.read3(memberPath(path, key.text), depth + 1),
                                at: q,
                                nameField: grouped('Name', key.fields, shown(key.text), 'UTF-8-vr'),
                            });
                        }
                }
                v.text = plural(v.children.length, 'member');
                break;
            }
            case 0x0c: {
                const n = header('Length', 'U29B-value', 'byte array', 'its length in bytes', bytesLabel);
                if (n === null) break;
                this.count(n, 1, path);
                const q = this.pos;
                v.bytes = this.data.slice(q, q + n);
                this.pos += n;
                v.type = 'Byte array';
                v.text = bytesLabel(n);
                if (n) part('Bytes', q, v.text, 'The bytes as they were saved: under Contents, to open or save.', 'U8');
                this.objects3.push(v);
                break;
            }
            case 0x0d:
            case 0x0e:
            case 0x0f:
            case 0x10: {
                const n = header('Count', 'U29V-value', 'vector', 'how many elements it has', count);
                if (n === null) break;
                const p = this.pos;
                const fixed = this.u8();
                part('Fixed length', p, fixed ? 'yes' : 'no', '1 when its length can’t change, 0 when elements can be added and taken away.', 'fixed-vector', fixed);
                const of = type === 0x0d ? 'int' : type === 0x0e ? 'uint' : type === 0x0f ? 'Number' : null;
                let cls = of;
                if (!of) {
                    const name = this.string3();
                    cls = name.text || 'Object';
                    v.parts.push({
                        ...grouped('Class name', name.fields, name.text ? shown(name.text) : 'none: Object', 'object-type-name'),
                        note: 'The class every element is of: the T of Vector.<T>.',
                    });
                }
                v.type = `Vector of ${cls}`;
                v.children = [];
                this.objects3.push(v);
                this.count(n, of === 'Number' ? 8 : of ? 4 : 1, path);
                for (let i = 0; i < n; i++) {
                    const q = this.pos;
                    let item: AmfValue;
                    if (of) {
                        const n = of === 'int' ? { value: this.i32(), text: '' } : of === 'uint' ? { value: this.u32(), text: '' } : this.f64();
                        item = {
                            type: of === 'Number' ? 'Number' : 'Integer',
                            text: n.text || String(n.value),
                            raw: n.value,
                            at: q,
                            length: this.pos - q,
                            path: `${path}[${i}]`,
                            parts: [],
                            note:
                                of === 'Number'
                                    ? 'A 64-bit floating-point number, big-endian.'
                                    : `A 32-bit ${of === 'int' ? 'signed' : 'unsigned'} integer, big-endian. A vector’s elements have no type marker: the vector’s says what they are.`,
                            term: of === 'Number' ? 'DOUBLE' : 'U32',
                        };
                    } else item = this.read3(`${path}[${i}]`, depth + 1);
                    v.children.push({ name: `[${i}]`, value: item, at: q });
                }
                v.text = plural(n, 'element');
                break;
            }
            case 0x11: {
                const n = header('Count', 'U29Dict-value', 'dictionary', 'how many entries it has, each a key and a value', count);
                if (n === null) break;
                this.count(n, 2, path);
                const p = this.pos;
                const weak = this.u8();
                part('Weak keys', p, weak ? 'yes' : 'no', '1 when its keys are weak (the dictionary doesn’t keep alive what they refer to), 0 when not.', 'weak-keys', weak);
                v.type = 'Dictionary';
                v.children = [];
                this.objects3.push(v);
                for (let i = 0; i < n; i++) {
                    const q = this.pos;
                    const key = this.read3(`${path}{key ${i + 1}}`, depth + 1);
                    const value = this.read3(`${path}[${key.type === 'String' ? JSON.stringify(shown(key.text)) : `key ${i + 1}`}]`, depth + 1);
                    v.children.push({ name: `key ${i + 1}`, value: key, at: q });
                    v.children.push({ name: `value ${i + 1}`, value, at: value.at });
                }
                v.text = `${n.toLocaleString('en-US')} entr${n === 1 ? 'y' : 'ies'}`;
                break;
            }
            default:
                throw new Stop(`At ${path} there’s type 0x${type.toString(16).padStart(2, '0')}, which isn’t an AMF3 type: what’s from there on isn’t read.`);
        }
        v.length = this.pos - at;
        return v;
    }
}

interface Traits {
    name: string;
    members: string[];
    dynamic: boolean;
    external: boolean;
}

/** Externalizable classes whose data is one value, and what that value is. From Flex's (BlazeDS's) own classes. */
const EXTERNAL: Record<string, string> = {
    'flex.messaging.io.ArrayCollection': 'source',
    'flex.messaging.io.ArrayList': 'source',
    'flex.messaging.io.ObjectProxy': 'object',
    'flex.messaging.io.ManagedObjectProxy': 'object',
    'flex.messaging.io.SerializationProxy': 'defaultInstance',
};

/** AMF0's type markers: in words, and as the specification names them. */
const MARKERS0: Record<number, [string, string]> = {
    0x00: ['Number', 'number-marker'],
    0x01: ['Boolean', 'boolean-marker'],
    0x02: ['String', 'string-marker'],
    0x03: ['Object', 'object-marker'],
    0x04: ['Movie clip (reserved)', 'movieclip-marker'],
    0x05: ['Null', 'null-marker'],
    0x06: ['Undefined', 'undefined-marker'],
    0x07: ['Reference', 'reference-marker'],
    0x08: ['Associative array', 'ecma-array-marker'],
    0x09: ['Object end', 'object-end-marker'],
    0x0a: ['Array', 'strict-array-marker'],
    0x0b: ['Date', 'date-marker'],
    0x0c: ['Long string', 'long-string-marker'],
    0x0d: ['Unsupported', 'unsupported-marker'],
    0x0e: ['Record set (reserved)', 'recordset-marker'],
    0x0f: ['XML document', 'xml-document-marker'],
    0x10: ['Typed object', 'typed-object-marker'],
    0x11: ['AMF3 value', 'avmplus-object-marker'],
};

/** AMF3's type markers: in words, and as the specification names them. */
const MARKERS3: Record<number, [string, string]> = {
    0x00: ['Undefined', 'undefined-marker'],
    0x01: ['Null', 'null-marker'],
    0x02: ['False', 'false-marker'],
    0x03: ['True', 'true-marker'],
    0x04: ['Integer', 'integer-marker'],
    0x05: ['Number', 'double-marker'],
    0x06: ['String', 'string-marker'],
    0x07: ['XML document', 'xml-doc-marker'],
    0x08: ['Date', 'date-marker'],
    0x09: ['Array', 'array-marker'],
    0x0a: ['Object', 'object-marker'],
    0x0b: ['XML', 'xml-marker'],
    0x0c: ['Byte array', 'byte-array-marker'],
    0x0d: ['Vector of int', 'vector-int-marker'],
    0x0e: ['Vector of uint', 'vector-uint-marker'],
    0x0f: ['Vector of Number', 'vector-double-marker'],
    0x10: ['Vector of objects', 'vector-object-marker'],
    0x11: ['Dictionary', 'dictionary-marker'],
};

/** What each type of value is, in a sentence. */
const TYPE_NOTES: Record<string, string> = {
    Number: 'A number, which can have a fraction.',
    Integer: 'A whole number, which AMF3 writes in as few bytes as it can.',
    String: 'A string of text.',
    Boolean: 'A Boolean: true or false.',
    Null: 'The value null: no object.',
    Undefined: 'The value undefined: never set.',
    Unsupported: 'A value AMF can’t hold, such as a function: Flash Player writes this in its place.',
    Object: 'An object: its members, each a name and a value.',
    'Associative array': 'An array with named members, or with gaps, as ActionScript 2 writes it: its members, each a name and a value.',
    Array: 'An array: its elements, in order.',
    Date: 'A date and time.',
    'XML document': 'An XML document (ActionScript’s XMLDocument), as text.',
    XML: 'XML (ActionScript 3’s XML), as text.',
    'Byte array': 'Bytes, as they were saved (a ByteArray).',
    Dictionary: 'A Dictionary: entries, each a key (which can be any value) and a value.',
};

/** What a value is, in a sentence. */
function noteOf(v: AmfValue): string {
    if (v.note) return v.note;
    if (v.target) return `The same ${v.type.toLowerCase().replace(/ \(.*/, '')} as ${v.target.path || 'the shared object’s data'}, by reference: not a copy of it, but it.`;
    if (v.type.startsWith('Object (')) return `An object of the class ${v.type.slice(8, -1)}: its members, each a name and a value.`;
    if (v.type.startsWith('Vector of ')) return `A vector (a typed array, Vector.<${v.type.slice(10)}>): its elements, in order, each of the type ${v.type.slice(10)}.`;
    if (v.text.startsWith('a reference to')) return 'A reference to a value that isn’t there: Flash Player reads it as undefined.';
    return TYPE_NOTES[v.type] ?? v.type;
}

/** A double as ActionScript shows it; a NaN that isn't the usual one has its bytes said, as they may hold something. */
function numberText(value: number, raw: Uint8Array): string {
    if (!Number.isNaN(value)) return String(value);
    const usual = (raw[0] === 0x7f || raw[0] === 0xff) && raw[1] === 0xf8 && raw.subarray(2).every((b) => !b);
    return usual ? 'NaN' : `NaN (its bytes: ${Array.from(raw, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')})`;
}

function dateText(ms: number): string {
    const d = new Date(ms);
    return Number.isFinite(d.getTime())
        ? d
              .toISOString()
              .replace('T', ' ')
              .replace(/\.000Z$/, ' UTC')
              .replace(/Z$/, ' UTC')
        : `not a date (${ms})`;
}

/**
 * A value as a field: its parts and members as its children, in the order of their bytes, each member's name with it.
 * `budget.left` is how many more fields may be made: past it, values are shown without their parts.
 */
export function amfField(name: string, at: number, v: AmfValue, nameParts: Field[], budget: { left: number }): Field {
    const f: Field = { name, offset: at, length: v.at + v.length - at, value: shown(v.text), note: noteOf(v), ...(v.term ? { term: v.term } : {}) };
    if (budget.left-- <= 0) return f;
    const children: Field[] = [...nameParts];
    for (const p of v.parts) if (budget.left-- > 0) children.push(p);
    if (budget.left < 0) budget.left = 0;
    if (!v.target)
        for (const c of v.children ?? []) {
            if (budget.left <= 0) break;
            children.push(amfField(c.name, c.at, c.value, c.nameField ? [c.nameField] : [], budget));
        }
    children.sort((x, y) => x.offset - y.offset);
    // Past the budget, what's left of the value is one field, so its bytes are still marked.
    if (budget.left <= 0 && children.length) {
        const all: Field[] = [];
        let covered = f.offset;
        const gap = (to: number) => {
            if (to > covered)
                all.push(field('Not broken down', covered, to - covered, bytesLabel(to - covered), 'More of it, not shown part by part: a file this big has more values than are broken down here.'));
        };
        for (const c of children) {
            gap(c.offset);
            all.push(c);
            covered = Math.max(covered, c.offset + c.length);
        }
        gap(f.offset + f.length);
        f.children = all;
    } else if (children.length) f.children = children;
    return f;
}
