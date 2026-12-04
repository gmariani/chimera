import { bytesLabel, field } from '../../core/bytes';
import type { Entry, Field, FormatParser, TableRow } from '../../core/types';
import { amfField, AmfReader, Cut, grouped, memberPath, shown, Stop, type AmfValue, type ReferenceRule } from './amf';
import { COMPRESSION } from './byte-array';
import { sniffSol } from './sniff';

/**
 * Flash local shared objects (.sol): what a Flash movie saves on the computer it runs on, as a browser cookie is
 * kept, in Flash Player's folder of them. Games kept their saves this way.
 *
 * The file is a tag, as a SWF's are: 2 bytes of its type (2) and a length that says "more than 62" (00 BF), then the
 * length as 32 bits, big-endian, and "TCSO". Then 6 bytes, always 00 04 00 00 00 00; the shared object's name (a
 * 16-bit length and UTF-8); the AMF version its values are in, as 32 bits (0 or 3); then each variable: its name (in
 * AMF0 a 16-bit length and UTF-8, in AMF3 an AMF3 string), its value, and a byte 0. Some files have a second tag
 * after it, of type 3: the path the shared object was saved under.
 *
 * See amf.ts for the values. The layout is the one .minerva reads (https://github.com/gmariani/minerva), from whose
 * SOLReaderWorker.js it was ported (amf.ts carries its notice); flash-lso (Ruffle's reader) reads the same. Checked
 * against BlazeDS, Adobe's AMF implementation, and files Flash Player 11 wrote, from .minerva's samples.
 */

/** Fields past this many aren't broken into their parts: a save can hold hundreds of thousands of values. */
const MOST_FIELDS = 40_000;
/** Rows of the values table past this many aren't listed. */
const MOST_ROWS = 50_000;

/** Who numbers AMF0's references each way (see amf.ts). */
const RULES: Record<ReferenceRule, string> = {
    as2: 'ActionScript 2',
    as3: 'ActionScript 3',
    values: 'Ruffle’s writer of 2023',
};

interface Variable {
    name: string;
    at: number;
    /** Its name's bytes. */
    nameField: Field;
    value: AmfValue;
    /** Where its ending byte is, and what it is. */
    end: number;
    trailer: number;
}

interface Body {
    variables: Variable[];
    reader: AmfReader;
    /** Why reading stopped short, when it did. */
    stopped: string | null;
}

/** The variables from `start` to `end`, read with one numbering of AMF0's references. */
function readBody(data: Uint8Array, start: number, end: number, amf3: boolean, rule: ReferenceRule): Body {
    const reader = new AmfReader(data, start, end, rule);
    const variables: Variable[] = [];
    let stopped: string | null = null;
    while (reader.pos < end) {
        const at = reader.pos;
        let name = '';
        try {
            const read = amf3 ? reader.string3() : reader.utf();
            name = read.text;
            const nameField = grouped('Name', read.fields, name, amf3 ? 'UTF-8-vr' : 'UTF-8');
            const value = amf3 ? reader.read3(memberPath('', name), 0) : reader.read0(memberPath('', name), 0);
            const trailerAt = reader.pos;
            const trailer = reader.u8();
            variables.push({ name, at, nameField, value, end: trailerAt, trailer });
        } catch (e) {
            if (e instanceof Cut) stopped = `It ends partway through ${name ? `the variable “${name}”` : 'a variable'}: it’s been cut short, and only the variables before it are shown.`;
            else if (e instanceof Stop) stopped = e.message;
            else throw e;
            break;
        }
    }
    return { variables, reader, stopped };
}

const parser: FormatParser = {
    parse(data) {
        if (!sniffSol(data)) throw new Error('This isn’t a Flash shared object: it doesn’t start with a tag of type 2 (00 BF) and “TCSO”.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const said = view.getUint32(2);
        const tagEnd = 6 + said;
        if (tagEnd > data.length) warnings.push(`Its header says it’s ${bytesLabel(tagEnd)}, but the file is ${bytesLabel(data.length)}: it’s been cut short.`);
        const end = Math.min(tagEnd, data.length);
        const pad = data.subarray(10, 16);
        const usual = [0, 4, 0, 0, 0, 0];
        if (pad.some((b, i) => b !== usual[i])) warnings.push(`The 6 bytes after “TCSO” are ${hexBytes(pad)}, not the 00 04 00 00 00 00 Flash Player writes.`);
        if (end < 22) throw new Error('This shared object ends before its name and AMF version.');
        const nameLength = view.getUint16(16);
        if (18 + nameLength + 4 > end) throw new Error(`This shared object says its name is ${bytesLabel(nameLength)}, past the end of its data.`);
        const name = new TextDecoder().decode(data.subarray(18, 18 + nameLength));
        const versionAt = 18 + nameLength;
        const version = view.getUint32(versionAt);
        const bodyAt = versionAt + 4;

        const fields: Field[] = [
            {
                name: 'Header',
                offset: 0,
                length: bodyAt,
                value: name,
                note: 'The tag the shared object is in, its name, and the version of AMF its values are written in. Adobe never published this layout, so these parts have no names from a specification but the tag’s, which are the SWF specification’s.',
                children: [
                    field(
                        'Tag',
                        0,
                        2,
                        'type 2, a shared object; its length follows',
                        'Its type in the top 10 bits (2, a shared object), and in the bottom 6 its length, or 0x3F (63) when the length follows as 32 bits, as it always does here. Big-endian, unlike a SWF’s tags.',
                        'TagCodeAndLength',
                        '0x00BF'
                    ),
                    field('Length', 2, 4, bytesLabel(said), 'How many bytes of the shared object follow, to the end of its tag: big-endian.', 'Length', said),
                    field('Signature', 6, 4, 'TCSO', 'What says it’s a shared object.'),
                    field('Reserved', 10, 6, hexBytes(pad), 'Always 00 04 00 00 00 00: what it means isn’t known.'),
                    field('Name length', 16, 2, bytesLabel(nameLength), 'How many bytes the name is, as 16 bits.', undefined, nameLength),
                    ...(nameLength ? [field('Name', 18, nameLength, name, 'The name the movie gave it, in UTF-8: Flash Player saves it as this name, with .sol after it.')] : []),
                    field(
                        'AMF version',
                        versionAt,
                        4,
                        version === 3 ? 'AMF3' : version === 0 ? 'AMF0' : version,
                        version === 3
                            ? 'Its values are in AMF3, as ActionScript 3 writes them.'
                            : version === 0
                              ? 'Its values are in AMF0, as ActionScript 1 and 2 write them, and 3 when told to.'
                              : 'Not a version there is: there are only 0 and 3.',
                        undefined,
                        version
                    ),
                ],
            },
        ];
        const summary: [string, string][] = [
            ['Name', name],
            ['Values in', version === 3 ? 'AMF3 (ActionScript 3)' : version === 0 ? 'AMF0 (ActionScript 1 and 2, or 3 using AMF0)' : `AMF version ${version}, which there isn’t`],
        ];

        let body: Body | null = null;
        /** Other numberings of AMF0's references that fit as well as the one kept. */
        const fits: ReferenceRule[] = [];
        if (version !== 0 && version !== 3) warnings.push(`It says its values are in AMF version ${version}; there are only 0 and 3, so they aren’t read.`);
        else {
            // AMF0's references are numbered one of three ways: keep the first reading where they all point at something,
            // and say which others fit too (a file whose references never point back into what holds them fits several).
            for (const rule of version === 3 ? (['as2'] as const) : (['as2', 'as3', 'values'] as const)) {
                const b = readBody(data, bodyAt, end, version === 3, rule);
                if (!body || b.reader.badReferences < body.reader.badReferences) body = b;
                else if (!b.reader.badReferences && b.reader.references) fits.push(rule);
                if (!b.reader.references) break;
            }
        }

        const entries: Entry[] = [];
        const rows: TableRow[] = [];
        const fieldBudget = { left: MOST_FIELDS };
        let notRead: Field | null = null;
        let values = 0;
        if (body) {
            const { variables, reader, stopped } = body;
            if (stopped) warnings.push(stopped);
            if (reader.badReferences)
                warnings.push(
                    `${reader.badReferences.toLocaleString('en-US')} of its references point${reader.badReferences === 1 ? 's' : ''} at nothing, however they’re numbered: they’re shown as undefined, as Flash Player reads them. The file may be damaged.`
                );
            for (const n of reader.notes) warnings.push(n);
            if (reader.badText.length)
                warnings.push(
                    `${reader.badText.length.toLocaleString('en-US')} of its strings aren’t valid UTF-8 (the first at byte ${reader.badText[0].toLocaleString('en-US')}): Flash Player writes UTF-8, so they’re shown with the bytes that don’t fit replaced.`
                );
            const odd = variables.filter((v) => v.trailer !== 0);
            if (odd.length) warnings.push(`${odd.length.toLocaleString('en-US')} of its variables end in a byte other than the 0 that ends each (the first, “${odd[0].name}”).`);
            if (version === 0 && reader.references)
                summary.push([
                    'References',
                    `numbered as ${RULES[reader.rule]} numbers them${fits.length ? ` (as ${fits.map((r) => RULES[r]).join(' or ')} numbers them, they’d fit too, and some may point elsewhere)` : ''}`,
                ]);

            const walk = (v: AmfValue, depth: number) => {
                values++;
                if (rows.length < MOST_ROWS) rows.push({ group: 'Values', cells: { path: v.path, type: v.type, value: shortened(v.text) } });
                if (v.bytes && !v.target) {
                    const offset = v.parts.find((p) => p.name === 'Bytes')?.offset ?? v.at;
                    const how = v.unpacked && COMPRESSION[v.unpacked.kind];
                    entries.push({
                        name: `${v.path || 'data'}.bin`,
                        label: v.path,
                        offset,
                        size: v.bytes.length,
                        data: v.bytes,
                        meta: { Data: how ? `As saved, compressed with ${how}` : 'As saved' },
                    });
                    if (v.unpacked)
                        entries.push({
                            name: `${v.path || 'data'}.uncompressed.bin`,
                            label: `${v.path} (uncompressed)`,
                            offset,
                            size: v.unpacked.data.length,
                            data: v.unpacked.data,
                            meta: { Data: `Uncompressed, from ${how}` },
                        });
                }
                if (!v.target) for (const c of v.children ?? []) walk(c.value, depth + 1);
            };
            for (const v of variables) walk(v.value, 0);
            summary.push(
                ['Variables', variables.length.toLocaleString('en-US')],
                ['Values', `${values.toLocaleString('en-US')}${values > MOST_ROWS ? ` (the first ${MOST_ROWS.toLocaleString('en-US')} listed)` : ''}`]
            );
            const packed = entries.filter((e) => e.meta?.Data.startsWith('Uncompressed')).length;
            const arrays = entries.length - packed;
            if (arrays) summary.push(['Byte arrays', `${arrays.toLocaleString('en-US')}${packed ? ` (${packed.toLocaleString('en-US')} compressed, each also uncompressed)` : ''}, under Contents`]);

            const valueField = (name: string, at: number, v: AmfValue, nameParts: Field[], term?: string | null) => amfField(name, at, v, nameParts, fieldBudget, term);
            // What couldn't be read: from the variable it stopped in to the end of the shared object.
            const readTo = variables.length ? variables[variables.length - 1].end + 1 : bodyAt;
            if (stopped && readTo < end) notRead = field('Not read', readTo, end - readTo, bytesLabel(end - readTo), 'The variable reading stopped in, and what follows it (see the warning).');
            for (const v of variables) {
                // A variable is its name, its value and a byte 0: a layout of the .sol file's, not of AMF's, so it has no
                // production to be named by. It's named by its type and its name, as ActionScript declares one (an object
                // by its class), so the name it was saved under isn't taken for a part of the format.
                const type = v.value.type.startsWith('Object (') ? v.value.type.slice(8, -1) : v.value.type;
                const f = valueField(`${type} “${shown(v.name)}”`, v.at, v.value, [v.nameField], null);
                f.length = v.end + 1 - v.at;
                f.children?.push(field('End', v.end, 1, v.trailer, v.trailer ? 'Not the byte 0 that ends every variable.' : 'The byte 0 that ends every variable.'));
                fields.push(f);
            }
        }

        if (notRead) fields.push(notRead);

        // What's after the shared object: another tag (the path it was saved under), or not.
        let p = end;
        while (p + 2 <= data.length && tagEnd <= data.length) {
            const head = view.getUint16(p);
            const type = head >> 6;
            let length = head & 0x3f;
            let headLength = 2;
            if (length === 0x3f) {
                if (p + 6 > data.length) break;
                length = view.getUint32(p + 2);
                headLength = 6;
            }
            if (p + headLength + length > data.length || type !== 3) break;
            const pathLength = length >= 2 ? view.getUint16(p + headLength) : 0;
            const path = new TextDecoder().decode(data.subarray(p + headLength + 2, p + headLength + 2 + Math.min(pathLength, length - 2)));
            fields.push({
                name: 'Saved under',
                offset: p,
                length: headLength + length,
                value: path,
                note: 'A second tag, which some files have: the path the shared object was saved under.',
                children: [
                    field(
                        'Tag',
                        p,
                        2,
                        `type 3, a path${headLength === 6 ? '; its length follows' : `, ${bytesLabel(length)}`}`,
                        `Its type in the top 10 bits (3, a path), and in the bottom 6 its length${headLength === 6 ? ', or 0x3F (63) when the length follows as 32 bits, as it does here' : ''}. Big-endian.`,
                        'TagCodeAndLength',
                        `0x${head.toString(16).toUpperCase().padStart(4, '0')}`
                    ),
                    ...(headLength === 6 ? [field('Length', p + 2, 4, bytesLabel(length), 'How many bytes of the tag follow: big-endian.', 'Length', length)] : []),
                    ...(length >= 2 ? [field('Path length', p + headLength, 2, bytesLabel(pathLength), 'How many bytes the path is, as 16 bits.', undefined, pathLength)] : []),
                    ...(length > 2 ? [field('Path', p + headLength + 2, length - 2, path, 'Where the shared object was saved: the movie’s address and the name, in UTF-8.')] : []),
                ],
            });
            summary.push(['Saved under', path]);
            p += headLength + length;
        }

        return {
            title: 'Flash shared object (.sol)',
            summary,
            fields,
            entries,
            end: p,
            warnings,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'path', label: 'Value' },
                    { key: 'type', label: 'Type' },
                    { key: 'value', label: 'What it holds' },
                ],
                groups: ['Values'],
                rows,
            },
        };
    },
};

const shortened = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);
const hexBytes = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' ');

export default parser;
