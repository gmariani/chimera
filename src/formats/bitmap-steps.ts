import { n, plural } from '../core/field-reader';
import type { Steps } from '../core/steps';

/**
 * The steps of the run-length schemes pictures of several formats share. A Windows bitmap's (RLE8 and RLE4, in .bmp files
 * and AVI frames) are named as Microsoft's "Bitmap Compression" names them
 * (https://learn.microsoft.com/windows/win32/gdi/bitmap-compression); PackBits is as TIFF 6.0's section 9 gives it.
 */
export function bitmapRleSteps(s: Steps, bits: 8 | 4, topDown = false): void {
    let x = 0;
    let y = 0;
    const colors = (v: number) => (bits === 8 ? `color ${v}` : v >> 4 === (v & 15) ? `color ${v & 15}` : `colors ${v >> 4} and ${v & 15} in turn`);
    /** Says where the pixels a step draws go. */
    const drawn = (more: boolean, at: [number, number], count: number) => {
        const f = s.fields.at(-1);
        if (more && f && f.name !== 'Cut short')
            f.facts = [['Draws', `row ${n(at[1] + 1)} from the ${topDown ? 'top' : 'bottom'}, ${count === 1 ? `column ${n(at[0] + 1)}` : `columns ${n(at[0] + 1)} to ${n(at[0] + count)}`}`]];
        x += count;
        return more;
    };
    while (s.at < s.end) {
        const count = s.u8At(s.at);
        const value = s.u8At(s.at + 1);
        let more: boolean;
        if (count) {
            more = drawn(
                s.step('Run', 'Encoded mode', bits === 8 ? 'Pixels of one color.' : 'Pixels of one color, or of two in turn.', () => {
                    s.u8('Count', undefined, { note: 'How many pixels to draw.' });
                    s.u8(bits === 8 ? 'Color' : 'Colors', undefined, {
                        show: () => (bits === 8 ? String(value) : `${value >> 4} and ${value & 15}`),
                        note: bits === 8 ? 'The color’s place in the color table, counting from 0.' : 'Two places in the color table, the first in the high half: the pixels take them in turn.',
                    });
                    return `${plural(count, 'pixel')} of ${colors(value)}`;
                }),
                [x, y],
                count
            );
        } else if (value === 0) {
            more = s.step('End of row', 'End of line', 'The next pixels start the next row. What’s left of this one isn’t drawn.', () => {
                s.at += 2;
                return `Row ${n(y + 1)}`;
            });
            x = 0;
            y++;
        } else if (value === 1) {
            s.step('End', 'End of bitmap', 'The picture ends here.', () => {
                s.at += 2;
                return '0, 1';
            });
            return;
        } else if (value === 2) {
            const [right, up] = [s.u8At(s.at + 2), s.u8At(s.at + 3)];
            more = s.step('Move', 'Delta', 'Goes on from another place. The pixels it passes over aren’t drawn.', () => {
                s.parts(2, [['Command', undefined, '0, 2', 'A 0 and a 2: what to move by comes next.']]);
                s.u8('Right', undefined, { show: (v) => plural(v, 'pixel'), note: 'How far to the right.' });
                s.u8(topDown ? 'Down' : 'Up', undefined, { show: (v) => plural(v, 'row'), note: `How many rows ${topDown ? 'down' : 'up'}.` });
                return `${n(right)} right, ${n(up)} ${topDown ? 'down' : 'up'}`;
            });
            x += right;
            y += up;
        } else {
            const size = bits === 8 ? value : (value + 1) >> 1;
            more = drawn(
                s.step('As they are', 'Absolute mode', 'Pixels each with a color of its own.', () => {
                    s.parts(2, [['Count', undefined, plural(value, 'pixel'), 'How many pixels follow: 3 or more, after a 0.', value]]);
                    s.bytes('Colors', undefined, size, bits === 8 ? 'A place in the color table for each pixel.' : 'Places in the color table, two per byte, the first in the high half.');
                    // Some files leave out the last run's padding, at the end of the data.
                    if (size & 1 && s.at < s.end) s.bytes('Padding', undefined, 1, 'Makes the step an even number of bytes.');
                    return plural(value, 'pixel');
                }),
                [x, y],
                value
            );
        }
        if (!more) return;
    }
}

export function packBitsSteps(s: Steps): void {
    while (s.going) {
        const v = (s.u8At(s.at) << 24) >> 24;
        let more: boolean;
        if (v >= 0) {
            more = s.step('As they are', undefined, 'Bytes that aren’t compressed.', () => {
                s.parts(1, [['Count', 'n', plural(v + 1, 'byte'), 'How many follow, less 1: 0 to 127.', v]]);
                s.literal(v + 1, 'Written as they are.');
                return plural(v + 1, 'byte');
            });
        } else if (v === -128) {
            more = s.step('Nothing', undefined, 'A count of −128, which is skipped.', () => {
                s.at++;
                return '−128';
            });
        } else {
            more = s.step('Repeat', undefined, 'One byte, written several times.', () => {
                s.parts(1, [['Count', 'n', String(1 - v), 'How many times to write it: 1 less the number stored, which is −1 to −127.', v]]);
                const byte = s.u8('Byte', undefined, { hex: true, note: 'The byte to repeat.' });
                s.fill(byte, 1 - v);
                return `${1 - v} × 0x${byte.toString(16).toUpperCase().padStart(2, '0')}`;
            });
        }
        if (!more) return;
    }
}
