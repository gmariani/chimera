import { bytesLabel } from '../../core/bytes';
import { h, n, notBrokenDown, plural } from '../../core/field-reader';
import type { Steps } from '../../core/steps';

/**
 * The operations of RTPatch's program for a changed file, for the Structure view, after section 9 of rtptool's SPEC.md
 * (https://github.com/kr4uzi/rtptool, MIT), whose names the terms are. program.ts runs the program, and checks it.
 */

/** At most this many of one operation's places are shown one by one. */
const PLACES = 300;
const signed = (v: number) => (v < 0 ? `−${n(-v)}` : `+${n(v)}`);

export function programSteps(s: Steps, newSize: number, sources: number): void {
    let at = 0;
    let poke = 0;
    let gaps: [number, number][] = [];
    const templates: [number, number][] = [];

    /** A number of 1 to 5 bytes: a sign, a 1 for each byte after the first, then its highest bits; the rest of it, lowest byte first. */
    const vli = (name: string, term: string, note: string, show: (v: number) => string = n): number => {
        const lead = s.u8At(s.at);
        let more = 0;
        for (let mask = 0x40; mask && lead & mask; mask >>= 1) more++;
        let low = 0;
        for (let i = 0, scale = 1; i < more; i++, scale *= 256) low += s.u8At(s.at + 1 + i) * scale;
        let v = (lead & ((0x40 >> more) - 1)) * 256 ** more + low;
        if (lead & 0x80) v = -v;
        s.parts(1 + more, [[name, term, show(v), note, v]]);
        return v;
    };
    const source = () => {
        if (sources > 1) vli('Old file', 'src', 'Which of the old files to copy from, counting from 0.');
    };
    const gap = (has: boolean, term = 'adv') => {
        if (!has) return '';
        const size = vli('Gap first', term, 'Room to leave before it, for new bytes that come later.', bytesLabel);
        if (size > 0) gaps.push([at, size]);
        at += size;
        return size > 0 ? `, after a gap of ${n(size)}` : '';
    };
    const wrote = (from: number, count: number) => (count > 0 ? s.span(from, count) : 'nothing');
    /** Notes, for the last step, where in the new file it writes. */
    let facts: [string, string][] = [];
    const op = (name: string, term: string, note: string, read: () => string): boolean => {
        facts = [];
        const more = s.step(name, term, note, () => {
            const code = s.u8At(s.at);
            s.parts(1, [['Operation', 'opcode', h(code, 2), 'Which operation it is.', code]]);
            return read();
        });
        const f = s.fields.at(-1);
        if (facts.length && f?.children && f.name === name) f.facts = facts;
        return more;
    };
    const copy = (from: number, count: number) => {
        facts.push(['Writes', `${wrote(at, count)} of the new file`]);
        at += count;
        return `${bytesLabel(count)} from byte ${n(from)}`;
    };
    /** The places one operation changes, each counted from the one before. */
    const places = (count: number, each: () => void) => {
        let i = 0;
        for (; i < count && i < PLACES && s.at < s.end; i++) each();
        if (i >= count || s.at >= s.end) return;
        const from = s.at;
        const kept = s.fields.length;
        for (; i < count && s.at < s.end; i++) {
            each();
            s.fields.length = kept;
        }
        s.push(notBrokenDown(from, s.at - from, plural(count - PLACES, 'more place')));
    };
    const place = () => {
        vli('Next place', 'seek', 'How far on from the last place changed, in bytes.', (v) => {
            poke += v;
            return `${signed(v)}, to byte ${n(poke)}`;
        });
    };
    const pokes = (width: 1 | 2 | 4, term: string) =>
        op(
            `Add to ${width === 1 ? 'bytes' : `${width}-byte numbers`}`,
            term,
            'Adds the same amount to numbers in many places of what’s been written: usually addresses that all moved by as much.',
            () => {
                const delta =
                    width === 1
                        ? s.i8('Amount', 'delta', { show: signed, note: 'What to add to each.' })
                        : width === 2
                          ? s.i16('Amount', 'delta', { show: signed, note: 'What to add to each.' })
                          : s.i32('Amount', 'delta', { show: signed, note: 'What to add to each.' });
                const count = vli('Count', 'count', 'How many places.');
                poke = 0;
                places(count, place);
                return `${signed(delta)} in ${plural(count, 'place')}`;
            }
        );

    while (s.at < s.end) {
        const code = s.u8At(s.at);
        let more: boolean;
        switch (code) {
            case 0x01:
                op('End', 'END', 'The program ends here.', () => 'Nothing more');
                return;
            case 0x02:
                more = op('Start over with an old file', 'SET_SOURCE', 'Goes back to the start of the new file, with another old file to copy from.', () => {
                    const i = vli('Old file', 'src', 'Which one, counting from 0.');
                    at = 0;
                    poke = 0;
                    return `Old file ${n(i)}`;
                });
                break;
            case 0x03:
            case 0x04:
                more = op('Copy from the old file', code === 4 ? 'COPY+gap' : 'COPY', 'A run of the old file that’s still in the new one.', () => {
                    const after = gap(code === 4);
                    source();
                    const from = vli('From', 'off', 'Where in the old file, in bytes from its start.');
                    const count = vli('Size', 'cnt', 'How much of it.', bytesLabel);
                    return copy(from, count) + after;
                });
                break;
            case 0x05:
                more = op('Fill the gaps', 'FLUSH', 'The bytes that are new, poured into every gap left so far, in order. What’s left of the new file is the last gap.', () => {
                    if (newSize > at) gaps.push([at, newSize - at]);
                    const total = gaps.reduce((sum, g) => sum + g[1], 0);
                    let i = 0;
                    for (; i < gaps.length && i < PLACES && s.at < s.end; i++) s.bytes('New bytes', undefined, gaps[i][1], `For ${wrote(...gaps[i])} of the new file.`);
                    const rest = gaps.slice(i).reduce((sum, g) => sum + g[1], 0);
                    if (rest && s.at < s.end) {
                        s.push(notBrokenDown(s.at, rest, plural(gaps.length - i, 'more gap')));
                        s.at += rest;
                    }
                    const value = `${bytesLabel(total)} in ${plural(gaps.length, 'gap')}`;
                    gaps = [];
                    return value;
                });
                break;
            case 0x06:
                more = op('Add to a byte', 'POKE1', 'Adds to one byte of what’s been written.', () => {
                    place();
                    return signed(s.i8('Amount', 'delta', { show: signed, note: 'What to add to it.' }));
                });
                break;
            case 0x07:
            case 0x0e:
                more = pokes(1, 'POKE1×N');
                break;
            case 0x08:
                more = op('Store a copy', 'STORE', 'Remembers a run of the old file, to copy by its number later. It writes nothing itself.', () => {
                    source();
                    const from = vli('From', 'off', 'Where in the old file, in bytes from its start.');
                    const count = vli('Size', 'cnt', 'How much of it.', bytesLabel);
                    templates.push([from, count]);
                    return `Number ${n(templates.length - 1)}: ${bytesLabel(count)} from byte ${n(from)}`;
                });
                break;
            case 0x09:
            case 0x0a:
                more = op('Copy a stored run', code === 0x0a ? 'TCOPY+gap' : 'TCOPY', 'A run of the old file that was stored before, by its number.', () => {
                    const after = gap(code === 0x0a);
                    const i = vli('Number', 'idx', 'Which stored run, counting from 0.');
                    const t = templates[i];
                    return t ? copy(...t) + after : `Number ${n(i)}, which isn’t stored`;
                });
                break;
            case 0x0b:
            case 0x0c:
                more = op('Zeros', code === 0x0c ? 'ZFILL+gap' : 'ZFILL', 'Writes zeros.', () => {
                    const after = gap(code === 0x0c, 'seek');
                    const count = vli('Size', 'count', 'How many.', bytesLabel);
                    facts.push(['Writes', `${wrote(at, count)} of the new file`]);
                    at += count;
                    return bytesLabel(count) + after;
                });
                break;
            case 0x0d:
                more = op('Add to bytes, each its own amount', 'POKE1×N var', 'Adds to bytes in many places of what’s been written.', () => {
                    const count = vli('Count', 'count', 'How many places.');
                    poke = 0;
                    places(count, () => {
                        place();
                        s.i8('Amount', 'delta', { show: signed, note: 'What to add there.' });
                    });
                    return plural(count, 'place');
                });
                break;
            case 0x0f:
                more = pokes(2, 'POKE16×N');
                break;
            case 0x10:
                more = pokes(4, 'POKE32×N');
                break;
            case 0x11:
            case 0x12:
            case 0x13:
            case 0x14:
            case 0x15:
            case 0x16: {
                const width = [1, 2, 4][(code - 0x11) % 3];
                more = op('Fill', `FILL${width}${code >= 0x14 ? '+gap' : ''}`, 'Writes the same few bytes over and over.', () => {
                    const after = gap(code >= 0x14, 'seek');
                    const pattern = s.glimpseAt(s.at, width);
                    s.bytes('Pattern', 'pattern', width, 'The bytes to repeat.');
                    const count = vli('Size', 'count', 'How many bytes to write, in all.', bytesLabel);
                    facts.push(['Writes', `${wrote(at, count)} of the new file`]);
                    at += count;
                    return `${bytesLabel(count)} of ${pattern}${after}`;
                });
                break;
            }
            default:
                return;
        }
        if (!more) return;
    }
}
