import { plural } from '../core/field-reader';
import { copied, type Steps } from '../core/steps';

/**
 * RefPack's commands, for the Structure view. The terms are what EA's released decoder calls each form in its comments
 * (REF_decode, see core/refpack.ts): short, int, very int, literal and eof.
 */
export function refPackSteps(s: Steps): void {
    const first = (count: number, where: string): [string, undefined, string, string, number] => [
        'Bytes first',
        undefined,
        count ? plural(count, 'byte') : 'None',
        `How many bytes as they are come after the command, to write before the copy: 0 to 3, in ${where}.`,
        count,
    ];
    const literal = (count: number) => s.literal(count, 'Written as they are, before the copy.', undefined, 'As they are');
    const copy = (form: string, name: string, size: number, note: string, literals: number, where: string, count: number, less: number, back: number) =>
        s.step(name, form, note, () => {
            s.parts(
                size,
                [
                    first(literals, where),
                    ['Count', undefined, plural(count, 'byte'), `How many to copy, stored less ${less}.`, count - less],
                    [
                        'How far back',
                        undefined,
                        plural(back, 'byte'),
                        'Counted from where it writes, stored less 1. Nearer than the count, it copies what it has just written, which repeats it.',
                        back - 1,
                    ],
                ],
                literals > 0
            );
            literal(literals);
            s.copy(s.made - back, count);
            return `${copied(count, back)}${literals ? `, after ${literals} as ${literals === 1 ? 'it is' : 'they are'}` : ''}`;
        });
    while (s.at < s.end) {
        const [a, b, c, d] = [0, 1, 2, 3].map((i) => s.u8At(s.at + i));
        let more: boolean;
        if (!(a & 0x80)) {
            more = copy(
                'short form',
                'Short copy',
                2,
                'Copies 3 to 10 bytes from up to 1,024 back. The top bit is 0.',
                a & 3,
                'the lowest 2 bits',
                ((a & 0x1c) >> 2) + 3,
                3,
                ((a & 0x60) << 3) + b + 1
            );
        } else if (!(a & 0x40)) {
            more = copy(
                'int form',
                'Copy',
                3,
                'Copies 4 to 67 bytes from up to 16,384 back. The top bits are 1 and 0.',
                b >> 6,
                'the second byte’s top 2 bits',
                (a & 0x3f) + 4,
                4,
                ((b & 0x3f) << 8) + c + 1
            );
        } else if (!(a & 0x20)) {
            more = copy(
                'very int form',
                'Long copy',
                4,
                'Copies 5 to 1,028 bytes from up to 131,072 back. The top bits are 1, 1 and 0.',
                a & 3,
                'the first byte’s lowest 2 bits',
                ((a & 0x0c) << 6) + d + 5,
                5,
                ((a & 0x10) << 12) + (b << 8) + c + 1
            );
        } else if (((a & 0x1f) << 2) + 4 <= 112) {
            const count = ((a & 0x1f) << 2) + 4;
            more = s.step('As they are', 'literal', 'Bytes that aren’t compressed.', () => {
                s.parts(1, [
                    ['Count', undefined, plural(count, 'byte'), 'How many follow: 4 to 112, in steps of 4. The top three bits are 1, and the rest is a quarter of the count, less 1.', a & 0x1f],
                ]);
                s.literal(count, 'Written as they are.');
                return plural(count, 'byte');
            });
        } else {
            s.step('End', 'eof (+0..3 literal)', 'The last command: 0 to 3 bytes as they are, then nothing more. Its top six bits are all 1.', () => {
                const count = a & 3;
                s.parts(1, [['Bytes last', undefined, count ? plural(count, 'byte') : 'None', 'How many bytes as they are follow, in the lowest 2 bits.', count]]);
                s.literal(count, 'The last bytes of the file.', undefined, 'As they are');
                return count ? `After ${plural(count, 'byte')} as ${count === 1 ? 'it is' : 'they are'}` : 'Nothing more';
            });
            return;
        }
        if (!more) return;
    }
}
