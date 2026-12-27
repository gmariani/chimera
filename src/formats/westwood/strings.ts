import { laidOut, sharers, someOf } from '../../core/blocks';
import { bytesLabel, field } from '../../core/bytes';
import { glimpse, n, quoted } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { dosText, dune2Text, looksCompressed } from './dune2-text';
import { stringOffsets } from './sniff';

/**
 * Westwood string tables (.eng, .ger, .fre): the game's text by number. A
 * 2-byte offset per string, then the strings, each ending in a NUL. The first
 * offset is also the size of the offset table, which gives the count.
 *
 * The text is DOS's: bytes from 0x80 up are the PC's own characters (code page
 * 437), as the games' fonts are. Some of Dune II's (TEXTA.ENG, PROTECT.ENG and
 * the rest) are compressed, a byte for each common pair of letters, which
 * nothing in the file says: they're known by how many of their bytes are high,
 * and how varied (see dune2-text.ts).
 */

const parser: FormatParser = {
    parse(data) {
        const offsets = stringOffsets(data);
        if (!offsets) throw new Error("The offsets at the start don't point at a list of strings.");
        const compressed = looksCompressed(data.subarray(offsets[0]));
        let pairs = 0;
        const strings = offsets.map((offset) => {
            const end = data.indexOf(0, offset);
            const stop = end < 0 ? data.length : end;
            const bytes = data.subarray(offset, stop);
            let text: string;
            if (compressed) {
                const d = dune2Text(bytes);
                pairs += d.pairs;
                text = d.text;
            } else text = dosText(bytes);
            return { offset, length: stop - offset + (end < 0 ? 0 : 1), text };
        });
        const end = strings.at(-1)!.offset + strings.at(-1)!.length;
        const width = String(strings.length - 1).length;

        const places = new Listed('More offsets', undefined, { fields: 10_000, files: 10_000 });
        offsets.forEach((o, i) => places.add(field(`String ${i}`, i * 2, 2, `Byte ${n(o)}`, 'Where this string starts in the file.', undefined, o), () => []));
        // Several numbers can share a string: Westwood's tools stored each empty one once.
        const texts = new Listed('More strings', undefined, { fields: 10_000, files: 10_000 });
        const whole = [...sharers(offsets)].map(([at, which]) => {
            const s = strings[which[0]];
            const shared = which.length > 1;
            return field(
                shared ? `Strings ${someOf(which)}` : `String ${which[0]}`,
                at,
                s.length,
                s.text ? quoted(glimpse(s.text)) : '(empty)',
                `${shared ? 'One text that all these numbers share' : 'What the game shows for this number'}. It ends with a 0.`
            );
        });
        for (const f of laidOut(data, whole, offsets[0], end, {
            zeros: ['Padding', 'Zeros between one string and the next.'],
            other: ['Not pointed to', 'No offset points here, so the game never shows it.'],
        }))
            texts.add(f, () => []);

        return {
            title: 'String table',
            summary: [
                ['Strings', String(strings.length)],
                ['Empty', String(strings.filter((s) => !s.text).length)],
                ['Text', compressed ? `Compressed: a byte for each common pair of letters, as Dune II does (${pairs.toLocaleString('en-US')} pairs)` : 'Plain, in DOS’s characters'],
            ],
            fields: [
                {
                    ...field(
                        `Offsets (${offsets.length})`,
                        0,
                        offsets.length * 2,
                        bytesLabel(offsets.length * 2),
                        'Where each string starts. The first one is also the size of this table, which is how many there are.'
                    ),
                    children: places.fields,
                },
                {
                    ...field(
                        'Strings',
                        offsets[0],
                        end - offsets[0],
                        bytesLabel(end - offsets[0]),
                        compressed ? 'The text itself. It’s packed: each byte from 0x80 up is two letters.' : 'The text itself, in DOS’s characters.'
                    ),
                    children: texts.fields,
                },
                ...(end < data.length ? [field('After the last string', end, data.length - end, bytesLabel(data.length - end), 'Nothing points here, so the game never shows it.')] : []),
            ],
            preview: {
                kind: 'text',
                text: strings.length === 1 ? strings[0].text : strings.map((s, i) => `${String(i).padStart(width)}  ${s.text.replace(/\r\n|\r|\n/g, '\\n')}`).join('\n'),
            },
            end,
            warnings: [],
        };
    },
};

export default parser;
