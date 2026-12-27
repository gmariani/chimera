import { n, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { ilog, listText, PackedBits, Stop } from './bits';

/**
 * Theora's setup header, bit by bit: how much to smooth the edges between blocks, how coarsely detail is stored at each
 * of the 64 qualities, and the 80 tables of codes the picture is packed with. The Theora specification's section 6.4, whose
 * names the fields' terms are (https://www.theora.org/doc/Theora.pdf).
 */

const PLANES = ['brightness', 'blueness', 'redness'];
/** Which of a block's 64 numbers each group of 16 tables is for (table 7.42). */
const GROUPS = ['a block’s average color', 'a block’s numbers 1 to 5', 'a block’s numbers 6 to 14', 'a block’s numbers 15 to 27', 'a block’s numbers 28 to 63'];
/** What each token stands for (tables 7.33 and 7.38). */
const TOKENS = [
    ...['End of block', 'End of 2 blocks', 'End of 3 blocks', 'End of 4 to 7 blocks', 'End of 8 to 15 blocks', 'End of 16 to 31 blocks', 'End of up to 4,095 blocks, or all'],
    ...['1 to 8 zeros', '1 to 64 zeros', '1', '−1', '2', '−2', '±3', '±4', '±5', '±6', '±7 to 8', '±9 to 12', '±13 to 20', '±21 to 36', '±37 to 68', '±69 to 580'],
    ...[
        'A zero, then ±1',
        '2 zeros, then ±1',
        '3 zeros, then ±1',
        '4 zeros, then ±1',
        '5 zeros, then ±1',
        '6 to 9 zeros, then ±1',
        '10 to 17 zeros, then ±1',
        'A zero, then ±2 to 3',
        '2 to 3 zeros, then ±2 to 3',
    ],
];

export function theoraSetup(data: Uint8Array, from: number, warn: (message: string) => void, quiet: boolean): Field[] {
    const b = new PackedBits(data, from, false, quiet);
    /** 64 numbers, one for each quality, each of as many bits as the number before them says. */
    const perQuality = (name: string, term: string, bits: number, less: number, note: string) =>
        b.group(name, undefined, note, () => {
            const width = b.number('Bits per value', 'NBITS', bits, `How many bits each value takes.${less ? ' It’s stored less 1.' : ''}`, (v) => n(v + less)) + less;
            const start = b.at;
            const values = Array.from({ length: 64 }, () => b.read(width));
            b.note('Values', term, start, listText(values), 'One for each quality, from 0, the coarsest, to 63, the finest.').facts = [0, 16, 32, 48].map((q): [string, string] => [
                `Quality ${q} to ${q + 15}`,
                values.slice(q, q + 16).join(', '),
            ]);
            return `${n(values[0])} at the lowest quality, ${n(values[63])} at the highest`;
        });
    try {
        perQuality('Smoothing limits', 'LFLIMS', 3, 0, 'How big a jump between two blocks may be and still be smoothed over. Lower qualities need more.');
        perQuality('Detail scale', 'ACSCALE', 4, 1, 'How coarsely detail is stored: the matrices below are multiplied by this, in hundredths.');
        perQuality('Average scale', 'DCSCALE', 4, 1, 'The same, for each block’s average color.');
        let matrices = 0;
        b.group('Matrices', undefined, 'How coarsely each kind of detail in a block of 8 × 8 pixels is stored: bigger numbers lose more.', () => {
            matrices = b.number('How many', 'NBMS', 9, 'It’s stored less 1, so there’s always one.', (v) => n(v + 1)) + 1;
            if (matrices > 384) warn(`The setup header has ${n(matrices)} matrices, more than the 384 Theora allows: a player that doesn’t check would write past its table.`);
            b.need(matrices * 512);
            for (let k = 0; k < matrices; k++) {
                const start = b.at;
                const values = Array.from({ length: 64 }, () => b.read(8));
                b.note(`Matrix ${k}`, 'BMS', start, listText(values, 8), 'From broad shapes, first, to the finest detail, last.').facts = Array.from({ length: 8 }, (_, y): [string, string] => [
                    `Row ${y + 1}`,
                    values.slice(y * 8, y * 8 + 8).join(', '),
                ]);
            }
            return plural(matrices, 'matrix', 'matrices');
        });
        b.group('Which matrix when', undefined, 'For key frames and for changes, and for each part of the color, which matrices are used at which quality.', () => {
            for (let k = 0; k < 6; k++)
                b.group(`${k < 3 ? 'Key frames' : 'Changes'}, ${PLANES[k % 3]}`, undefined, 'Between two matrices, a quality takes a mix of both.', () => {
                    if (k && !b.yes('Its own', 'NEWQR', 'Whether it has a list of its own, or uses one from above.')) {
                        const over = k > 2 && b.yes('As for key frames', 'RPQR', 'Whether it uses the list key frames have for the same part of the color, or the last list.');
                        return over ? `As for key frames, ${PLANES[k % 3]}` : 'As the one before';
                    }
                    const width = ilog(matrices - 1);
                    const matrix = (quality: number) => {
                        // With one matrix there's nothing to say, so it takes no bits.
                        const v = width ? b.number(`Matrix at quality ${quality}`, 'QRBMIS', width, 'Which of the matrices above, by its number.') : 0;
                        if (v >= matrices) throw new Stop(`The setup header uses matrix ${v}, but there are only ${matrices}: a player that doesn’t check would read past its table.`);
                        return v;
                    };
                    let said = `Matrix ${matrix(0)}`;
                    for (let quality = 0; quality < 63;) {
                        const size = ilog(62 - quality);
                        quality += size ? b.number('Qualities to the next', 'QRSIZES', size, 'How far on the next matrix is. It’s stored less 1.', (v) => n(v + 1)) + 1 : 1;
                        if (quality > 63) throw new Stop('The setup header lists matrices past quality 63, the last: a player that doesn’t check would write past its table.');
                        said += `, ${matrix(quality)} at quality ${quality}`;
                    }
                    return said;
                });
            return '6 lists';
        });
        GROUPS.forEach((what, g) =>
            b.group(`Codes for ${what}`, undefined, 'Sixteen tables, and each frame picks which it uses. The numbers that come up most have the shortest codes.', () => {
                for (let k = 0; k < 16; k++) {
                    const start = b.at;
                    const codes: [string, string][] = [];
                    // A tree: at each step, a bit says whether this is a leaf, which has a token, or splits in two.
                    const walk = (code: string) => {
                        if (code.length > 32) throw new Stop(`Table ${g * 16 + k} of the setup header has a code longer than 32 bits: a player that doesn’t check would run out of memory.`);
                        if (b.read(1)) {
                            if (codes.length === 32) throw new Stop(`Table ${g * 16 + k} of the setup header has more than 32 codes: a player that doesn’t check would write past it.`);
                            codes.push([code || 'No bits', TOKENS[b.read(5)]]);
                            return;
                        }
                        walk(`${code}0`);
                        walk(`${code}1`);
                    };
                    walk('');
                    const sizes = codes.map(([code]) => (code === 'No bits' ? 0 : code.length));
                    const [least, most] = [Math.min(...sizes), Math.max(...sizes)];
                    b.note(
                        `Table ${g * 16 + k}`,
                        'HTS',
                        start,
                        `${plural(codes.length, 'code')} of ${least === most ? '' : `${least} to `}${plural(most, 'bit')}`,
                        'A code of bits for each thing that can come next: the end of a block, some zeros, or a number.'
                    ).facts = codes;
                }
                return '16 tables';
            })
        );
        b.rest('Left over', 'Data after the tables, which players pass over.');
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        warn(e.message);
        b.rest('Not read', 'What comes after the damage can’t be made out.');
    }
    return b.fields;
}
