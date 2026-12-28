import { Bytes, bytesLabel, dosDateTime, field, fillGaps } from '../../core/bytes';
import { dosAttributes, dosDate, dosTime } from '../../core/dos-fields';
import { type BitPart, FieldReader, h, n, plural } from '../../core/field-reader';
import { Listed, type Room } from '../../core/listed';
import { stepBudget, stepFields } from '../../core/steps';
import type { Entry, Field, FormatParser, TableRow } from '../../core/types';
import { runProgram, type ProgramRun } from './program';
import { programSteps } from './steps';
import { sniffRtPatch } from './sniff';

/**
 * RTPatch patches (.rtp, Pocket Soft, 1991 on): the update Counterstrike's installer applies to Red Alert, and many
 * games' patches after it. A header ("K*", a version, flags, default options, the size of its largest file), perhaps a
 * list of folders, then a record for each file it adds, deletes or changes, and an end record. Each record is a word (its
 * kind in the top 4 bits, flags below), 10 bytes not yet understood (zero in every patch seen), counts of the old and new
 * versions of the file, then a 34-byte entry for each: its 8.3 name, attributes, size, DOS date and time, its size mod 31
 * and mod 30, and two rolling checksums of its bytes. A file added is carried whole; a file changed, as a program that
 * makes the new file from the old (see program.ts). Either can be compressed, with RTPatch's own adaptive Huffman and
 * LZSS, which isn't unpacked here.
 *
 * Pocket Soft never published it. This follows rtptool's SPEC.md and SPEC-0x0320.md (Sandy Carter, and kr4uzi's fork,
 * 2026, MIT: https://github.com/bwrsandman/rtptool, https://github.com/kr4uzi/rtptool), checked against Counterstrike's
 * CSTRIKE.RTP, which is format 0x012C: its record kinds are numbered as the fork found them in 3.20 (2 adds, 3 deletes,
 * 4 changes), it has no filename after the record word though bit 2 is set, and its programs and files are stored as
 * they are. The fields' terms are SPEC.md's names, where it has one. Later patches (3.00 on: Battlefield 2's) are laid out differently, and only their header is read.
 */

interface Version {
    name: string;
    attributes: number;
    size: number;
    date: string;
    /** The two rolling checksums, 31 and 30 bits. */
    sums: [number, number];
}

interface FileRecord {
    kind: 'add' | 'delete' | 'change';
    name: string;
    old: Version[];
    new: Version[];
    /** What it carries: a file, or a program; stored as it is, or compressed. */
    payload?: { at: number; stored: number; unpacked: number };
    run?: ProgramRun;
    /** The new file, made here. */
    made?: Uint8Array;
    /** Why a changed file wasn't made from one that's open, in words. */
    note?: string;
}

const KINDS: Record<number, string> = { 1: 'End', 2: 'Add a file', 3: 'Delete a file', 4: 'Change a file', 5: 'History of a file (later versions)' };
const KIND_NOTES: Record<number, string> = { 2: 'A new file, carried whole.', 3: 'A file to be removed.', 4: 'A file to be changed, and the steps that make the new one from the old.' };

const FILE_ATTRIBUTES = dosAttributes([0, 1, 2, 3, 4, 5].map((bit) => `bit ${bit}`));
const OPTIONS: BitPart[] = [[6, 2, 'Has a seek', 'bits 6 and 7', 'When either is set, a number of that name comes in each record.', (v) => (v ? 'Yes' : 'No')]];

/**
 * RTPatch's checksum of a file: from 0, for each byte, XOR it in and rotate the whole left by 8, within `bits` bits.
 * As rtptool's SPEC.md gives it.
 */
export function rtChecksum(data: Uint8Array, bits: 30 | 31): number {
    const mask = 2 ** bits - 1;
    const high = 2 ** (bits - 8);
    let w = 0;
    for (const c of data) {
        const x = (w ^ c) & mask;
        w = ((x % high) * 256 + Math.floor(x / high)) & mask;
    }
    return w >>> 0;
}

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffRtPatch(data)) throw new Error('This isn’t an RTPatch patch: it doesn’t start with "K*", a version and a header that fits.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const fields: Field[] = [];
        const version = b.u16(2);
        const flags = b.u16(4);
        const r = new FieldReader(data, 0);
        r.push(field('Signature', 0, 2, '“K*”', 'What makes it an RTPatch patch.', 'magic'));
        r.at = 2;
        r.u16('Version', 'version', { hex: true, note: 'The format’s version: 0x012C in Counterstrike’s patch, 0x0300 and more in later ones, which are laid out differently.' });
        r.bits(
            'Flags',
            'flags',
            2,
            [
                [9, 1, 'Has a list of folders', 'high byte, bit 1', 'It follows the header.'],
                [15, 1, 'Has more flags', 'bit 15', 'They come next.'],
            ],
            'What else the header has.'
        );
        let extra = 0;
        if (flags & 0x8000) extra = r.bits('More flags', 'ext_type_flags', 4, [[16, 1, 'Longer entries', 'bit 16', 'Its entries carry more, as later versions’ do.']], 'For the whole patch.');
        let p = r.at;
        const later = version >= 0x0300;
        if (later || extra & 0x10000) {
            fields.push({ ...field('Header', 0, p, h(version, 4), 'Which version of the format it is, and what holds for every record.', 'File header'), children: r.fields });
            warnings.push(
                `It’s RTPatch’s format 0x${version.toString(16).toUpperCase()}${later ? '' : ' with longer entries'}, laid out differently from the patches this reader was made from: only its header is read.`
            );
            return {
                title: 'RTPatch patch',
                summary: [['Version', `0x${version.toString(16).toUpperCase()}, not read past its header`]],
                fields: fillGaps(data, fields, 0, data.length, 'Not read'),
                warnings,
            };
        }
        const options = r.bits('Options', 'option_flags', 2, OPTIONS, 'What holds for a record that doesn’t say otherwise.');
        const largest = r.u32('Largest file', 'patch_total_size', {
            note: 'In Counterstrike’s patch, the size of the biggest file it holds or makes; rtptool takes it for the patch’s whole size.',
            show: bytesLabel,
        });
        r.u32('Not known', 'reserved_a', { note: 'What it’s for isn’t known.' });
        r.bits('Attributes', 'default_attrs', 2, FILE_ATTRIBUTES, 'What a file gets when its record doesn’t say.');
        r.u16('Reserved', 'reserved_b', { note: 'Not used, as far as is known.' });
        const command = r.bits('Command flags', 'cmd_flags', 2, [[2, 1, 'Has a number for combining', 'bit 2', 'It comes next.']], 'What it was made with.');
        if (command & 4) r.u32('Combined patch’s number', 'combine_mode_id', { note: 'Not yet understood.' });
        r.u32('Reserved', 'reserved_c', { note: 'Not used, as far as is known.' });
        p = r.at;
        fields.push({ ...field('Header', 0, p, h(version, 4), 'Which version of the format it is, and what holds for every record.', 'File header'), children: r.fields });

        /** A string: its length (0xFF: a 2-byte length follows), the NUL at its end counted. */
        const string = (at: number): { text: string; next: number } | null => {
            let len = data[at];
            let q = at + 1;
            if (len === 0xff) {
                len = b.u16(q);
                q += 2;
            }
            if (q + len > data.length) return null;
            return { text: new TextDecoder('windows-1252').decode(data.subarray(q, q + Math.max(0, len - 1))), next: q + len };
        };
        /** A number: a lead byte (its top bit the sign, then a 1 for each byte after it), then the low bytes. */
        const vli = (at: number): { value: number; next: number } => {
            const lead = data[at] ?? 0;
            let count = 0;
            for (let mask = 0x40; mask && lead & mask; mask >>= 1) count++;
            let value = lead & ((0x40 >> count) - 1);
            let low = 0;
            for (let i = 0, scale = 1; i < count; i++, scale *= 256) low += (data[at + 1 + i] ?? 0) * scale;
            value = value * 256 ** count + low;
            return { value: lead & 0x80 ? -value : value, next: at + 1 + count };
        };

        if (flags & 0x0200) {
            const count = b.u16(p);
            const children = new Listed('More folders', 'lp_string');
            let q = p + 2;
            for (let i = 0; i < count; i++) {
                const s = string(q);
                if (!s) {
                    warnings.push(`Its list of ${n(count)} folders runs past the end of the file.`);
                    q = data.length;
                    break;
                }
                children.add(field(`Folder ${i}`, q, s.next - q, s.text || '(empty)', 'Its size in the first byte, its text, and a zero.', 'lp_string', s.text), () => []);
                q = s.next;
            }
            fields.push({
                ...field('Folders', p, q - p, plural(count, 'folder'), 'The folders its files are in.', 'Directory table'),
                children: [field('Folders', p, 2, n(count), 'How many there are.', 'n_dirs', count), ...children.fields],
            });
            p = q;
        }

        /** A 34-byte entry: a version of a file. */
        const entryAt = (at: number, what: string): { v: Version; whole: Field; parts: () => Field[] } => {
            const name = new TextDecoder('windows-1252').decode(data.subarray(at, at + 13)).replace(/\0.*$/s, '');
            const size = b.u32(at + 16);
            const v: Version = { name, attributes: b.u16(at + 14), size, date: dosDateTime(b.u16(at + 20), b.u16(at + 22)), sums: [b.u32(at + 26) & 0x7fffffff, b.u32(at + 30) & 0x3fffffff] };
            if (data[at + 24] !== size % 31 || data[at + 25] !== size % 30) warnings.push(`The entry for ${what} ${name} says it’s ${bytesLabel(size)}, but its check bytes are for another size.`);
            const whole = field(
                `${what[0].toUpperCase()}${what.slice(1)} ${name}`,
                at,
                34,
                `${bytesLabel(size)}, ${v.date}`,
                what === 'old' ? 'The file as it must be before the patch.' : 'The file as the patch leaves it.',
                'Entry descriptor'
            );
            const parts = () => {
                const q = new FieldReader(data, at);
                q.push(field('Name', at, 13, name, 'In DOS’s 8.3 form, zeros after it.', 'short (8.3) name', name));
                q.at += 13;
                q.u8('Not known', undefined, { note: 'What it’s for isn’t known.' });
                q.bits('Attributes', 'attribute flags', 2, FILE_ATTRIBUTES, 'As MS-DOS keeps them.');
                q.u32('Size', 'file size', { note: 'How big the file is.', show: bytesLabel });
                dosDate(q, undefined);
                dosTime(q, undefined);
                q.u8('Size’s first check', 'b0', { note: 'What’s left of the size divided by 31: a quick check of it.' });
                q.u8('Size’s second check', 'b1', { note: 'What’s left of the size divided by 30.' });
                q.u32('First checksum', 'w1', { hex: true, note: 'Of the file’s bytes: each XORed in, and the whole rotated left by 8, in 31 bits.' });
                q.u32('Second checksum', 'w2', { hex: true, note: 'The same in 30 bits: both must match for a file to be the right one.' });
                return q.fields;
            };
            return { v, whole, parts };
        };

        /** What's wrong with a record's sizes, and its file made or its program checked. */
        const check = (r: FileRecord) => {
            const want = r.new[0];
            if (r.kind === 'add' && r.payload && want) {
                if (r.payload.unpacked !== want.size) warnings.push(`It says ${r.name} is ${bytesLabel(want.size)}, but holds ${bytesLabel(r.payload.unpacked)} of it.`);
                else if (r.payload.stored === r.payload.unpacked) {
                    r.made = data.subarray(r.payload.at, r.payload.at + r.payload.stored);
                    if (rtChecksum(r.made, 31) !== want.sums[0] || rtChecksum(r.made, 30) !== want.sums[1])
                        warnings.push(`${r.name}, which it adds, doesn’t match the checksums it gives for it: it’s been changed since the patch was made, or damaged.`);
                }
            }
            if (r.kind !== 'change' || !r.payload || r.payload.stored !== r.payload.unpacked) return;
            const old = r.old[0];
            if (!old || !want) {
                warnings.push(`It changes ${r.name || 'a file'} without saying what it was or what it becomes.`);
                return;
            }
            const program = data.subarray(r.payload.at, r.payload.at + r.payload.stored);
            r.run = runProgram(program, old.size, want.size, r.old.length, null);
            if (r.run.problem) {
                warnings.push(`The changes to ${r.name} can’t be followed: ${r.run.problem}.`);
                return;
            }
            // The old file, when one's open: the one of its size and checksums.
            const open = context.find?.(old.name) ?? [];
            const match = open.find((c) => c.data.length === old.size && rtChecksum(c.data, 31) === old.sums[0] && rtChecksum(c.data, 30) === old.sums[1]);
            if (!match) {
                if (open.length) r.note = `the ${old.name} that’s open isn’t the version it changes`;
                return;
            }
            const made = runProgram(program, old.size, want.size, r.old.length, match.data);
            if (made.problem || !made.output) {
                r.note = `it couldn’t be made from the ${old.name} that’s open: ${made.problem}`;
                return;
            }
            if (rtChecksum(made.output, 31) !== want.sums[0] || rtChecksum(made.output, 30) !== want.sums[1]) {
                warnings.push(`${r.name}, made from the one that’s open (${match.source}), doesn’t match the checksums the patch gives for it.`);
                return;
            }
            r.made = made.output;
            r.note = `made from ${match.source}`;
        };

        const records: FileRecord[] = [];
        const steps = stepBudget();
        const recordFields = new Listed('More records', 'File record', { fields: 20_000, files: 3_000, steps });
        const recordField = (type: number, name: string, at: number, children: Field[]) =>
            recordFields.add(field(`${KINDS[type]}: ${name}`, at, p - at, undefined, KIND_NOTES[type], 'File record'), () => children);
        /** What's left for all the records' lists of versions together. */
        let left: Room = { fields: 20_000, files: 6_000 };
        let end = -1;
        let ended: Field | null = null;
        while (p + 2 <= data.length) {
            const at = p;
            const word = b.u16(p);
            const type = word >> 12;
            if (type === 1) {
                ended = field('End', p, 2, 'No more records', 'The record that ends the patch.', 'EOF record', h(word, 4));
                end = p + 2;
                break;
            }
            if (type < 2 || type > 4) {
                warnings.push(`It has a record of a kind this reader doesn’t know (${type}${KINDS[type] ? `: ${KINDS[type].toLowerCase()}` : ''}) at ${n(p)}: what’s after it isn’t read.`);
                break;
            }
            const q = new FieldReader(data, p);
            q.bits(
                'Kind and flags',
                'rec_hdr',
                2,
                [
                    [12, 4, 'Kind', 'record type', 'What’s done to the file.', KINDS],
                    [1, 1, 'Has options', 'bit 1', 'They come next, in place of the header’s.'],
                    [2, 1, 'Not known', 'bit 2', 'rtptool has it bring a file name, but no name follows it in Counterstrike’s patch.'],
                    [7, 1, 'Has a disk', 'bit 7', 'For a patch on several.'],
                    [8, 1, 'Has attributes', 'bit 8', 'They come in place of the header’s.'],
                    [9, 1, 'Has paths', 'bit 9', 'The old file’s and the new one’s.'],
                ],
                'What the record does, and what it has besides.',
                () => KINDS[type]
            );
            const children = q.fields;
            /** A number of any size, as a field. */
            const number = (name: string, term: string, note: string): number => {
                const v = vli(p);
                children.push(field(name, p, v.next - p, n(v.value), `${note} A small number takes one byte, a bigger one more.`, term, v.value));
                p = v.next;
                return v.value;
            };
            p += 2;
            // As rtptool reads them; none of them are in Counterstrike's patch. Its bit 2 brings no name, whatever rtptool says.
            let recordOptions = options;
            if (word & 0x0002) {
                recordOptions = b.u16(p);
                q.at = p;
                q.bits('Options', 'option_flags', 2, OPTIONS, 'In place of the header’s.');
                p += 2;
            }
            if (recordOptions & 0x00c0) number('Seek', 'seek', 'Not yet understood.');
            if (word & 0x0080) number('Disk', 'disk-set', 'Which of the patch’s disks.');
            if (word & 0x0100) {
                q.at = p;
                q.bits('Attributes', 'attribute override', 2, FILE_ATTRIBUTES, 'What the file gets.');
                p += 2;
            }
            if (word & 0x0200) {
                for (const [which, term] of [
                    ['Old path', 'source-path'],
                    ['New path', 'dest-path'],
                ]) {
                    const s = string(p);
                    if (!s) break;
                    children.push(field(which, p, s.next - p, s.text || '(empty)', 'Its size in the first byte, its text, and a zero.', term, s.text));
                    p = s.next;
                }
            }
            children.push(field('Not known', p, 10, [...data.subarray(p, p + 10)].every((v) => !v) ? 'Zeros' : 'Not zeros', 'Zeros in every patch seen.', 'fixed metadata block'));
            p += 10;

            const record: FileRecord = { kind: type === 2 ? 'add' : type === 3 ? 'delete' : 'change', name: '', old: [], new: [] };
            if (type === 4) {
                q.at = p;
                q.u16('Change’s flags', 'file_mod_flags', { hex: true, note: 'Not yet understood: 9 or 0xD in Counterstrike’s patch (0xD where the old file is read-only).' });
                p += 2;
            }
            const counts: [number, number] = [0, 0];
            for (const [i, what, term, note] of [
                [0, 'Old versions', 'src_count', 'How many versions of the old file it knows.'],
                [1, 'New versions', 'dst_count', 'How many versions of the new file it makes.'],
            ] as const) {
                if ((type === 2 && i === 0) || (type === 3 && i === 1)) continue;
                counts[i] = number(what, term, note);
            }
            if (type !== 3) {
                record.payload = { at: 0, unpacked: b.u32(p), stored: b.u32(p + 4) };
                q.at = p;
                q.u32(type === 2 ? 'File’s size' : 'Steps’ size', 'reserved', { note: 'How big what it holds is, once unpacked. rtptool’s specification calls it reserved.', show: bytesLabel });
                q.u32('Stored size', 'payload_len', { note: 'How many bytes that takes here: fewer when it’s compressed.', show: bytesLabel });
                p += 8;
            }
            if (counts.some((c) => c < 0 || c * 34 > data.length - p)) {
                warnings.push(`A record at ${n(at)} says it has ${n(Math.max(...counts))} versions of its file, more than fit in what’s left: what’s after it isn’t read.`);
                break;
            }
            const versions = new Listed('More versions', 'Entry descriptor', left);
            for (const [i, what] of [
                [0, 'old'],
                [1, 'new'],
            ] as const)
                for (let k = 0; k < counts[i]; k++) {
                    const e = entryAt(p, what);
                    (i ? record.new : record.old).push(e.v);
                    versions.add(e.whole, e.parts);
                    p += 34;
                }
            left = versions.spare;
            children.push(...versions.fields);
            record.name = (record.new[0] ?? record.old[0])?.name ?? '';
            if (record.payload) {
                const { stored, unpacked } = record.payload;
                if (stored > data.length - p) {
                    warnings.push(`What it holds for ${record.name || 'a file'} (${bytesLabel(stored)}) runs past the end of the patch: it’s been cut short.`);
                    children.push(field('Cut short', p, data.length - p, bytesLabel(data.length - p), 'What’s there of it.'));
                    p = data.length;
                    recordField(type, record.name, at, children);
                    records.push(record);
                    break;
                }
                record.payload.at = p;
                const packed = stored !== unpacked;
                children.push(
                    field(
                        type === 2 ? 'The file' : 'The steps',
                        p,
                        stored,
                        packed ? `compressed, ${bytesLabel(unpacked)} unpacked: not unpacked here` : 'stored as it is',
                        type === 2 ? 'The new file.' : 'A small program: which runs of the old file to copy, what to put between them, and which numbers to change.',
                        type === 2 ? undefined : 'opcode stream'
                    )
                );
                if (type === 4 && !packed) children.at(-1)!.children = stepFields(data, p, p + stored, Infinity, steps, (s) => programSteps(s, record.new[0]?.size ?? 0, record.old.length));
                p += stored;
            }
            recordField(type, record.name, at, children);
            records.push(record);
            check(record);
        }
        if (end < 0 && !warnings.some((w) => w.includes('isn’t read') || w.includes('cut short'))) warnings.push('It has no end record: it’s been cut short.');

        fields.push(...recordFields.fields, ...(ended ? [ended] : []));

        // What it does, file by file.
        const rows: TableRow[] = records.map((r) => {
            const o = r.old[0];
            const w = r.new[0];
            let holds = '';
            if (r.kind === 'delete') holds = 'nothing: the file goes';
            else if (r.payload && r.payload.stored !== r.payload.unpacked) holds = `${r.kind === 'add' ? 'the file' : 'its program'}, compressed: not unpacked here`;
            else if (r.kind === 'add') holds = 'the whole file';
            else if (r.run && !r.run.problem)
                holds = `keeps ${bytesLabel(r.run.kept)} of the old file, adds ${bytesLabel(r.run.added)}${r.run.filled ? `, fills ${bytesLabel(r.run.filled)}` : ''}${r.run.pokes ? `, changes ${n(r.run.pokes)} numbers in place` : ''}`;
            else holds = 'a program that can’t be followed';
            return {
                group: r.kind === 'add' ? 'Added' : r.kind === 'delete' ? 'Deleted' : 'Changed',
                cells: {
                    file: r.name,
                    old: o ? `${bytesLabel(o.size)}, ${o.date}` : '',
                    new: w ? `${bytesLabel(w.size)}, ${w.date}` : '',
                    holds: r.note ? `${holds} (${r.note})` : holds,
                },
            };
        });

        const entries: Entry[] = records.flatMap((r) =>
            r.made
                ? [
                      {
                          name: r.name,
                          label: r.name,
                          offset: r.kind === 'add' ? r.payload!.at : 0,
                          size: r.made.length,
                          data: r.made,
                          meta: { Type: r.kind === 'add' ? 'Added by the patch' : `Changed by the patch, ${r.note}` },
                      },
                  ]
                : []
        );
        const count = (kind: FileRecord['kind']) => records.filter((r) => r.kind === kind).length;
        const packed = records.filter((r) => r.payload && r.payload.stored !== r.payload.unpacked).length;
        const dates = records.flatMap((r) => r.new.map((v) => v.date)).sort();
        const changed = records.filter((r) => r.kind === 'change');
        const made = changed.filter((r) => r.made).length;
        return {
            title: 'RTPatch patch',
            summary: [
                ['Version', `0x${version.toString(16).toUpperCase()}`],
                ['Files', `${n(records.length)}: ${n(count('add'))} added, ${n(count('change'))} changed, ${n(count('delete'))} deleted`],
                ...(dates.length ? [['Newest file', dates[dates.length - 1]] as [string, string]] : []),
                ['Largest file', bytesLabel(largest)],
                ['Stored', packed ? `${n(packed)} of its files and programs compressed: not unpacked here` : 'as it is, nothing compressed'],
                ...(changed.length
                    ? [
                          [
                              'Changed files made',
                              made
                                  ? `${n(made)} of ${n(changed.length)}, from the old ones that are open`
                                  : `none: open the old ${changed.length === 1 ? 'file' : 'files'} beside it to make ${changed.length === 1 ? 'it' : 'them'}`,
                          ] as [string, string],
                      ]
                    : []),
            ],
            fields: fillGaps(data, fields, 0, end < 0 ? p : end, 'Not read'),
            preview: {
                kind: 'table',
                columns: [
                    { key: 'file', label: 'File' },
                    { key: 'old', label: 'Before' },
                    { key: 'new', label: 'After' },
                    { key: 'holds', label: 'What the patch holds' },
                ],
                groups: [...new Set(rows.map((r) => r.group))],
                rows,
            },
            entries,
            end: end < 0 ? undefined : end,
            warnings,
        };
    },
};

export default parser;
