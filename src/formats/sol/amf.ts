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
    /** For an object or array: its members or elements, by name. */
    children?: { name: string; value: AmfValue; at: number }[];
    /** The value it's a reference to, when it's one. */
    target?: AmfValue;
    /** A byte array's bytes. */
    bytes?: Uint8Array;
    /** What a number, string, boolean or date (its milliseconds) is, as a value. */
    raw?: number | string | boolean;
    /** The parts of its bytes: the type marker, a length, a class name. */
    parts: { name: string; at: number; length: number; value: string; note?: string }[];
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
    /** AMF0's string: a 16-bit length and UTF-8. */
    utf() {
        return this.text(this.u16());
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
        const v: AmfValue = { type: '', text: '', at, length: 0, path, parts: [{ name: 'Type', at, length: 1, value: MARKERS0[type] ?? `0x${type.toString(16)}` }] };
        const register = (counts: boolean) => {
            if (this.rule === 'values') this.table0[slot] = v;
            else if (counts) this.table0.push(v);
        };
        const part = (name: string, from: number, value: string, note?: string) => v.parts.push({ name, at: from, length: this.pos - from, value, ...(note ? { note } : {}) });
        switch (type) {
            case 0x00: {
                const p = this.pos;
                const n = this.f64();
                v.type = 'Number';
                v.text = n.text;
                v.raw = n.value;
                part('Value', p, n.text, 'A double.');
                break;
            }
            case 0x01: {
                const p = this.pos;
                const b = this.u8();
                v.type = 'Boolean';
                v.text = b ? 'true' : 'false';
                v.raw = b !== 0;
                part('Value', p, v.text);
                break;
            }
            case 0x02:
            case 0x0c: {
                const p = this.pos;
                const n = type === 0x02 ? this.u16() : this.u32();
                part('Length', p, `${n.toLocaleString('en-US')} bytes`);
                const q = this.pos;
                const s = this.text(n);
                v.type = 'String';
                v.text = s;
                v.raw = s;
                part('Text', q, shown(s), 'UTF-8.');
                break;
            }
            case 0x0f: {
                register(true);
                const p = this.pos;
                const n = this.u32();
                part('Length', p, `${n.toLocaleString('en-US')} bytes`);
                const q = this.pos;
                v.type = 'XML document';
                v.text = this.text(n);
                v.raw = v.text;
                part('XML', q, shown(v.text), 'UTF-8.');
                break;
            }
            case 0x03:
            case 0x10:
            case 0x08: {
                if (type === 0x10) {
                    const p = this.pos;
                    const name = this.utf();
                    part('Class', p, name);
                    v.type = `Object (${name})`;
                } else v.type = type === 0x08 ? 'Associative array' : 'Object';
                if (type === 0x08) {
                    const p = this.pos;
                    const n = this.u32();
                    // Flash writes an array's length, which for a sparse one is more than its members: not checked.
                    part('Length', p, n.toLocaleString('en-US'), 'The array’s length, as ActionScript has it: its highest index and one.');
                }
                register(true);
                v.children = [];
                for (;;) {
                    const p = this.pos;
                    const name = this.utf();
                    const markerAt = this.pos;
                    const m = this.u8();
                    if (!name || m === 0x09) {
                        part('End', p, '', 'An empty name and the marker 0x09.');
                        if (name || m !== 0x09)
                            this.notes.add(
                                `${path} ends with ${name ? `a member named “${shown(name)}”` : 'an empty name'} and the marker 0x${m.toString(16).padStart(2, '0')}, where an empty name and 0x09 belong.`
                            );
                        break;
                    }
                    const child = this.read0(type === 0x08 && /^\d+$/.test(name) ? `${path}[${name}]` : memberPath(path, name), depth + 1, { type: m, at: markerAt });
                    v.children.push({ name, value: child, at: p });
                }
                v.text = `${v.children.length.toLocaleString('en-US')} member${v.children.length === 1 ? '' : 's'}`;
                break;
            }
            case 0x0a: {
                register(true);
                const p = this.pos;
                const n = this.count(this.u32(), 1, path);
                part('Count', p, n.toLocaleString('en-US'));
                v.type = 'Array';
                v.children = [];
                for (let i = 0; i < n; i++) {
                    const q = this.pos;
                    v.children.push({ name: `[${i}]`, value: this.read0(`${path}[${i}]`, depth + 1), at: q });
                }
                v.text = `${n.toLocaleString('en-US')} element${n === 1 ? '' : 's'}`;
                break;
            }
            case 0x0b: {
                const p = this.pos;
                const ms = this.f64();
                part('Time', p, dateText(ms.value), 'Milliseconds since 1970, in UTC.');
                const q = this.pos;
                const zone = this.i16();
                // The specification reserves it as 0; Flash Player writes the computer's offset from UTC, in minutes west.
                part(
                    'Time zone',
                    q,
                    zone ? `UTC${zone > 0 ? '−' : '+'}${String(Math.floor(Math.abs(zone) / 60)).padStart(2, '0')}:${String(Math.abs(zone) % 60).padStart(2, '0')}` : 'none',
                    'Where it was saved.'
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
                part('Reference', p, `#${n}`, 'A value already read, by its number.');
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
                v.parts[0].note = 'What follows is AMF3.';
                v.parts.push(...inner.parts);
                break;
            }
            case 0x04:
            case 0x0e:
            case 0x09:
                throw new Stop(
                    type === 0x09
                        ? `At ${path || 'the start'} there’s the marker that ends an object (0x09), outside one: what’s from there on isn’t read.`
                        : `At ${path} there’s type 0x${type.toString(16).padStart(2, '0')}, which AMF0 reserves (${MARKERS0[type]}) and nothing writes: what’s from there on isn’t read.`
                );
            default:
                throw new Stop(`At ${path} there’s type 0x${type.toString(16).padStart(2, '0')}, which isn’t an AMF0 type: what’s from there on isn’t read.`);
        }
        v.length = this.pos - at;
        return v;
    }

    // ---- AMF3 ------------------------------------------------------------------------------------------------------

    /** An AMF3 string (a name or a value): new, or one already read. */
    string3(): { text: string; ref: number | null } {
        const r = this.u29();
        if (!(r & 1)) {
            const n = r >>> 1;
            this.references++;
            if (n >= this.strings3.length) {
                this.badReferences++;
                return { text: '', ref: n };
            }
            return { text: this.strings3[n], ref: n };
        }
        const s = this.text(this.count(r >>> 1, 1, 'A string’s length'));
        // The empty string is never kept for referring to.
        if (s) this.strings3.push(s);
        return { text: s, ref: null };
    }

    /** An AMF3 value. */
    read3(path: string, depth: number): AmfValue {
        if (depth > MOST_DEPTH) throw new Stop(`Its values are nested more than ${MOST_DEPTH} deep, at ${path}: what’s from there on isn’t read.`);
        const at = this.pos;
        const type = this.u8();
        const v: AmfValue = { type: '', text: '', at, length: 0, path, parts: [{ name: 'Type', at, length: 1, value: MARKERS3[type] ?? `0x${type.toString(16)}` }] };
        const part = (name: string, from: number, value: string, note?: string) => v.parts.push({ name, at: from, length: this.pos - from, value, ...(note ? { note } : {}) });
        /** The U29 most values start with: a reference to one already read, or how long the new one is. */
        const header = (what: string): number | null => {
            const p = this.pos;
            const r = this.u29();
            if (r & 1) {
                part(what, p, (r >>> 1).toLocaleString('en-US'));
                return r >>> 1;
            }
            const n = r >>> 1;
            this.references++;
            const target = this.objects3[n];
            part('Reference', p, `#${n}`, 'A value already read, by its number.');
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
                const n = (this.u29() << 3) >> 3;
                v.type = 'Integer';
                v.text = String(n);
                v.raw = n;
                part('Value', p, v.text, 'A 29-bit integer in 1 to 4 bytes.');
                break;
            }
            case 0x05: {
                const p = this.pos;
                const n = this.f64();
                v.type = 'Number';
                v.text = n.text;
                v.raw = n.value;
                part('Value', p, n.text, 'A double.');
                break;
            }
            case 0x06: {
                const p = this.pos;
                const s = this.string3();
                v.type = 'String';
                v.text = s.ref === null ? s.text : s.ref >= this.strings3.length ? `a reference to string #${s.ref}, which is nothing` : s.text;
                v.raw = s.text;
                part(
                    s.ref === null ? 'Text' : 'Reference',
                    p,
                    s.ref === null ? shown(s.text) : `string #${s.ref}`,
                    s.ref === null ? 'Its length, then UTF-8.' : 'A string already read, by its number.'
                );
                break;
            }
            case 0x07:
            case 0x0b: {
                const n = header('Length');
                if (n === null) break;
                const q = this.pos;
                v.type = type === 0x07 ? 'XML document' : 'XML';
                v.text = this.text(this.count(n, 1, path));
                v.raw = v.text;
                part('XML', q, shown(v.text), 'UTF-8.');
                this.objects3.push(v);
                break;
            }
            case 0x08: {
                if (header('Kind') === null) break;
                const p = this.pos;
                const ms = this.f64();
                v.type = 'Date';
                v.text = dateText(ms.value);
                v.raw = ms.value;
                part('Time', p, v.text, 'Milliseconds since 1970, in UTC.');
                this.objects3.push(v);
                break;
            }
            case 0x09: {
                const n = header('Dense elements');
                if (n === null) break;
                this.count(n, 1, path);
                v.type = 'Array';
                v.children = [];
                this.objects3.push(v);
                for (;;) {
                    const p = this.pos;
                    const key = this.string3();
                    if (!key.text && key.ref === null) {
                        part('End of named elements', p, '', 'The empty string.');
                        break;
                    }
                    v.children.push({ name: key.text, value: this.read3(memberPath(path, key.text), depth + 1), at: p });
                }
                for (let i = 0; i < n; i++) {
                    const p = this.pos;
                    v.children.push({ name: `[${i}]`, value: this.read3(`${path}[${i}]`, depth + 1), at: p });
                }
                v.text = `${v.children.length.toLocaleString('en-US')} element${v.children.length === 1 ? '' : 's'}`;
                break;
            }
            case 0x0a: {
                const p = this.pos;
                const r = this.u29();
                if (!(r & 1)) {
                    this.pos = p;
                    header('');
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
                    part('Class', p, `${t.name || 'Object'} (description #${n})`, 'A class described already, by its number.');
                } else {
                    const name = this.string3().text;
                    const n = this.count(r >>> 4, 1, path);
                    const members: string[] = [];
                    for (let i = 0; i < n; i++) members.push(this.string3().text);
                    traits = { name, members, dynamic: (r & 8) !== 0, external: (r & 4) !== 0 };
                    this.traits3.push(traits);
                    part(
                        'Class',
                        p,
                        `${name || 'Object'}${traits.external ? ', writes its own data' : ''}${traits.dynamic ? ', dynamic' : ''}${n ? `; ${n.toLocaleString('en-US')} sealed member${n === 1 ? '' : 's'}` : ''}`,
                        'Its name, whether it writes its own data or has members of its own (dynamic), and its sealed members’ names.'
                    );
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
                    v.children.push({ name: known, value: this.read3(memberPath(path, known), depth + 1), at: this.pos });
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
                                part('End of dynamic members', q, '', 'The empty string.');
                                break;
                            }
                            v.children.push({ name: key.text, value: this.read3(memberPath(path, key.text), depth + 1), at: q });
                        }
                }
                v.text = `${v.children.length.toLocaleString('en-US')} member${v.children.length === 1 ? '' : 's'}`;
                break;
            }
            case 0x0c: {
                const n = header('Length');
                if (n === null) break;
                this.count(n, 1, path);
                const q = this.pos;
                v.bytes = this.data.slice(q, q + n);
                this.pos += n;
                v.type = 'Byte array';
                v.text = `${n.toLocaleString('en-US')} byte${n === 1 ? '' : 's'}`;
                part('Bytes', q, v.text);
                this.objects3.push(v);
                break;
            }
            case 0x0d:
            case 0x0e:
            case 0x0f:
            case 0x10: {
                const n = header('Count');
                if (n === null) break;
                const p = this.pos;
                const fixed = this.u8();
                part('Fixed length', p, fixed ? 'yes' : 'no');
                const of = type === 0x0d ? 'int' : type === 0x0e ? 'uint' : type === 0x0f ? 'Number' : null;
                let cls = of;
                if (!of) {
                    const q = this.pos;
                    cls = this.string3().text || 'Object';
                    part('Class', q, cls);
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
                        item = { type: of === 'Number' ? 'Number' : 'Integer', text: n.text || String(n.value), raw: n.value, at: q, length: this.pos - q, path: `${path}[${i}]`, parts: [] };
                    } else item = this.read3(`${path}[${i}]`, depth + 1);
                    v.children.push({ name: `[${i}]`, value: item, at: q });
                }
                v.text = `${n.toLocaleString('en-US')} element${n === 1 ? '' : 's'}`;
                break;
            }
            case 0x11: {
                const n = header('Count');
                if (n === null) break;
                this.count(n, 2, path);
                const p = this.pos;
                const weak = this.u8();
                part('Weak keys', p, weak ? 'yes' : 'no');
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

const MARKERS0: Record<number, string> = {
    0x00: 'Number',
    0x01: 'Boolean',
    0x02: 'String',
    0x03: 'Object',
    0x04: 'Movie clip (reserved)',
    0x05: 'Null',
    0x06: 'Undefined',
    0x07: 'Reference',
    0x08: 'Associative array',
    0x09: 'Object end',
    0x0a: 'Array',
    0x0b: 'Date',
    0x0c: 'Long string',
    0x0d: 'Unsupported',
    0x0e: 'Record set (reserved)',
    0x0f: 'XML document',
    0x10: 'Typed object',
    0x11: 'AMF3 value',
};

const MARKERS3: Record<number, string> = {
    0x00: 'Undefined',
    0x01: 'Null',
    0x02: 'False',
    0x03: 'True',
    0x04: 'Integer',
    0x05: 'Number',
    0x06: 'String',
    0x07: 'XML document',
    0x08: 'Date',
    0x09: 'Array',
    0x0a: 'Object',
    0x0b: 'XML',
    0x0c: 'Byte array',
    0x0d: 'Vector of int',
    0x0e: 'Vector of uint',
    0x0f: 'Vector of Number',
    0x10: 'Vector of objects',
    0x11: 'Dictionary',
};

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
    const f: Field = { name, offset: at, length: v.at + v.length - at, value: shown(v.text), note: v.type };
    if (budget.left-- <= 0) return f;
    const children: Field[] = [...nameParts];
    for (const p of v.parts) if (budget.left-- > 0) children.push({ name: p.name, offset: p.at, length: p.length, value: p.value, ...(p.note ? { note: p.note } : {}) });
    if (!v.target)
        for (const c of v.children ?? []) {
            if (budget.left <= 0) break;
            children.push(amfField(c.name, c.at, c.value, c.at < c.value.at ? [{ name: 'Name', offset: c.at, length: c.value.at - c.at, value: c.name }] : [], budget));
        }
    children.sort((x, y) => x.offset - y.offset);
    if (children.length) f.children = children;
    return f;
}
