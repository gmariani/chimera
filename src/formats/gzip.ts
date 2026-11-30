import { bytesLabel, field } from '../core/bytes';
import { crc32 } from '../core/crc32';
import { inflate } from '../core/inflate';
import type { Entry, Field, FormatParser } from '../core/types';

/**
 * gzip (RFC 1952, https://www.rfc-editor.org/rfc/rfc1952): one or more members back to back, each a 10-byte header
 * (1F 8B, the method, 8 for Deflate, flags, a modification time, extra flags and the system it was made on), then as
 * its flags say an extra field, the original file name and a comment (each ending in a NUL) and a CRC-16 of the header;
 * then the Deflate data (RFC 1951) and the CRC-32 and size (modulo 2³²) of what it holds. Decompressing the members in
 * turn gives the file. Dune 2000's CD has hundreds, in its bundled internet software.
 */

const SYSTEMS: Record<number, string> = {
    0: 'FAT (MS-DOS, Windows)',
    1: 'Amiga',
    2: 'VMS',
    3: 'Unix',
    4: 'VM/CMS',
    5: 'Atari TOS',
    6: 'HPFS (OS/2)',
    7: 'Macintosh',
    8: 'Z-System',
    9: 'CP/M',
    10: 'TOPS-20',
    11: 'NTFS',
    12: 'QDOS',
    13: 'Acorn RISC OS',
    255: 'unknown',
};
const FLAGS = { text: 1, headerCrc: 2, extra: 4, name: 8, comment: 16 };

const latin1 = new TextDecoder('latin1');

const parser: FormatParser = {
    parse(data, context) {
        if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b) throw new Error('This isn’t gzip: it doesn’t start with 1F 8B.');
        if (data[2] !== 8) throw new Error(`This isn’t gzip as anything reads it: its method is ${data[2]}, not 8 (Deflate).`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const fields: Field[] = [];
        const parts: Uint8Array[] = [];
        let firstName: string | null = null;
        let at = 0;
        let member = 0;
        let total = 0;
        while (at + 18 <= data.length && data[at] === 0x1f && data[at + 1] === 0x8b) {
            const start = at;
            const children: Field[] = [];
            const [method, flags] = [data[at + 2], data[at + 3]];
            if (method !== 8) {
                warnings.push(`Member ${member + 1}’s method is ${method}, not 8 (Deflate): it and what follows aren’t read.`);
                break;
            }
            const time = view.getUint32(at + 4, true);
            children.push(
                field('Signature', at, 2, '1F 8B'),
                field('Method', at + 2, 1, '8: Deflate'),
                field(
                    'Flags',
                    at + 3,
                    1,
                    `0x${flags.toString(16).padStart(2, '0')}`,
                    Object.entries(FLAGS)
                        .filter(([, b]) => flags & b)
                        .map(([k]) => k)
                        .join(', ') || 'none'
                ),
                field('Modified', at + 4, 4, time ? new Date(time * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'not given'),
                field('Extra flags', at + 8, 1, data[at + 8] === 2 ? '2: smallest' : data[at + 8] === 4 ? '4: fastest' : data[at + 8]),
                field('Made on', at + 9, 1, SYSTEMS[data[at + 9]] ?? `system ${data[at + 9]}`)
            );
            if (flags & 0xe0) warnings.push(`Member ${member + 1} has flags set that RFC 1952 reserves (0x${(flags & 0xe0).toString(16)}): readers are to refuse it.`);
            at += 10;
            const text = (what: string) => {
                const end = data.indexOf(0, at);
                if (end < 0) throw new Error(`Member ${member + 1}’s ${what} never ends: it runs to the end of the file.`);
                const s = latin1.decode(data.subarray(at, end));
                children.push(field(what[0].toUpperCase() + what.slice(1), at, end + 1 - at, s, 'Ending in a NUL.'));
                at = end + 1;
                return s;
            };
            if (flags & FLAGS.extra) {
                const length = view.getUint16(at, true);
                if (at + 2 + length > data.length) throw new Error(`Member ${member + 1}’s extra field runs past the end of the file.`);
                children.push(field('Extra field', at, 2 + length, bytesLabel(length)));
                at += 2 + length;
            }
            const name = flags & FLAGS.name ? text('name') : null;
            firstName ??= name;
            if (flags & FLAGS.comment) text('comment');
            if (flags & FLAGS.headerCrc) {
                const stored = view.getUint16(at, true);
                const actual = crc32(data.subarray(start, at)) & 0xffff;
                if (stored !== actual) warnings.push(`Member ${member + 1}’s header CRC is 0x${stored.toString(16)}, but its header’s is 0x${actual.toString(16)}.`);
                children.push(field('Header CRC', at, 2, `0x${stored.toString(16)}`));
                at += 2;
            }
            const ends: { at?: number } = {};
            const partial: { problem?: string } = {};
            const out = inflate(data.subarray(at), 0, undefined, { raw: true, ends, partial });
            if (partial.problem || ends.at === undefined) {
                warnings.push(`Member ${member + 1}’s compressed data is damaged: ${partial.problem ?? 'it never ends'} What came before is shown.`);
                children.push(field('Compressed data', at, data.length - at, bytesLabel(data.length - at)));
                parts.push(out);
                total += out.length;
                fields.push({ name: `Member ${member + 1}`, offset: start, length: data.length - start, children });
                at = data.length;
                member++;
                break;
            }
            children.push(field('Compressed data', at, ends.at, `${bytesLabel(ends.at)}, ${bytesLabel(out.length)} once uncompressed`));
            at += ends.at;
            if (at + 8 > data.length) {
                warnings.push(`Member ${member + 1} ends without its CRC and size: the file has been cut short.`);
                parts.push(out);
                total += out.length;
                fields.push({ name: `Member ${member + 1}`, offset: start, length: data.length - start, children });
                at = data.length;
                member++;
                break;
            }
            const [crc, size] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
            const actual = crc32(out);
            if (crc !== actual) warnings.push(`Member ${member + 1}’s CRC-32 is 0x${crc.toString(16)}, but what it holds has 0x${actual.toString(16)}: it’s damaged, or was changed.`);
            if (size !== out.length % 2 ** 32) warnings.push(`Member ${member + 1} says it holds ${size.toLocaleString('en-US')} bytes, but it holds ${out.length.toLocaleString('en-US')}.`);
            children.push(field('CRC-32', at, 4, `0x${crc.toString(16).padStart(8, '0')}`), field('Size', at + 4, 4, bytesLabel(size)));
            at += 8;
            parts.push(out);
            total += out.length;
            fields.push({ name: `Member ${member + 1}`, offset: start, length: at - start, value: name ?? bytesLabel(out.length), children });
            member++;
        }
        if (!member) throw new Error('This isn’t gzip: no member could be read.');

        // The members, one after another, make the file.
        const whole = new Uint8Array(total);
        let o = 0;
        for (const p of parts) {
            whole.set(p, o);
            o += p.length;
        }
        const ownName = (context.name ?? '').replace(/^.*[\\/]/, '');
        const name = firstName ?? (ownName.replace(/\.(gz|gzip)$/i, '').replace(/\.tgz$/i, '.tar') || 'contents');
        const entries: Entry[] = [{ name, label: name, offset: 0, size: whole.length, data: whole }];
        return {
            title: 'gzip-compressed file',
            summary: [
                ['Holds', `${name}, ${bytesLabel(whole.length)}`],
                ['Compressed', `${bytesLabel(data.length)}${whole.length ? `, ${Math.round((100 * data.length) / whole.length)}% of its size` : ''}`],
                ...(member > 1 ? [['Members', String(member)] as [string, string]] : []),
            ],
            fields,
            entries,
            end: at,
            warnings,
        };
    },
};

export default parser;
