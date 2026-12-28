import { bytesLabel, hex } from '../../core/bytes';
import { n, plural } from '../../core/field-reader';
import { addCode, codeAt } from '../../core/lzw-steps';
import { copied, type Steps } from '../../core/steps';

/**
 * The steps of Westwood's compression schemes, for the Structure view: each walks its data as the decoder of the same
 * name does (compression.ts, adpcm.ts, vqa.ts). The terms are ModdingWiki's names for the commands and their parts
 * (https://moddingwiki.shikadi.net/wiki/Westwood_LCW, Westwood_XOR_Delta, Westwood_RLE, Westwood_RLE-Zero and
 * Westwood_LZW-12). Which bits tell a command, and what its count leaves out, are in the notes.
 */

const byteText = (v: number) => `0x${hex(v, 2)}`;
const word = (s: Steps, at: number) => s.u8At(at) | (s.u8At(at + 1) << 8);

export function lcwSteps(s: Steps): void {
    const relative = s.at < s.end && s.u8At(s.at) === 0;
    if (
        relative &&
        !s.step('Places count back', undefined, 'A 0 first says that every copy counts back from where it writes. Without it, longer copies count from the start of the unpacked data.', () => {
            s.at++;
            return 'Yes (0)';
        })
    )
        return;
    const end = () =>
        s.step('End', 'Command 1: Short copy', 'A command to copy no bytes, which ends the data.', () => {
            s.at++;
            return '0x80';
        });
    const from = (at: number, count: number) => {
        const back = relative ? at : s.made - at;
        const text = relative ? copied(count, at) : `${plural(count, 'byte')} from byte ${n(at)}${back > 0 && back < count ? ', repeating' : ''}`;
        s.copy(relative ? s.made - at : at, count);
        return text;
    };
    const place = relative ? 'How far back to copy from, counted from where it writes.' : 'Which byte of the unpacked data to copy from, counting from 0.';
    while (s.going) {
        const command = s.u8At(s.at);
        let more: boolean;
        if (!(command & 0x80)) {
            more = s.step(
                'Copy',
                'Command 2: Existing block relative copy',
                'Copies bytes unpacked a little before. The top bit is 0; the next three are the count, and the last twelve how far back.',
                () => {
                    const count = (command >> 4) + 3;
                    const back = ((command & 15) << 8) | s.u8At(s.at + 1);
                    s.parts(2, [
                        ['Count', 'Count-3', plural(count, 'byte'), 'How many to copy, stored less 3.', count - 3],
                        ['How far back', 'Pos', plural(back, 'byte'), 'Counted from where it writes. Nearer than the count, it copies what it has just written, which repeats it.', back],
                    ]);
                    s.copy(s.made - back, count);
                    return copied(count, back);
                }
            );
        } else if (command === 0x80) {
            end();
            return;
        } else if (!(command & 0x40)) {
            const count = command & 0x3f;
            more = s.step('As they are', 'Command 1: Short copy', 'Bytes that aren’t compressed.', () => {
                s.parts(1, [['Count', 'Count', plural(count, 'byte'), 'How many follow, in the low 6 bits. The top two are 1 and 0.', count]]);
                s.literal(count, 'Written as they are.');
                return plural(count, 'byte');
            });
        } else if (command === 0xfe) {
            more = s.step('Repeat', 'Command 4: Repeat value', 'One byte, written many times. The byte 0xFE starts it.', () => {
                const count = word(s, s.at + 1);
                const v = s.u8At(s.at + 3);
                s.lead();
                s.u16('Count', 'Count', { note: 'How many times to write it.' });
                s.u8('Byte', 'Value', { hex: true, note: 'The byte to repeat.' });
                s.fill(v, count);
                return `${n(count)} × ${byteText(v)}`;
            });
        } else if (command === 0xff) {
            more = s.step('Copy', 'Command 5: Existing block long copy', 'Copies bytes unpacked before, up to 65,535 of them. The byte 0xFF starts it.', () => {
                s.lead();
                const count = s.u16('Count', 'Count', { note: 'How many to copy.' });
                const at = s.u16(relative ? 'How far back' : 'Where from', 'Pos', { note: place });
                return from(at, count);
            });
        } else {
            more = s.step('Copy', 'Command 3: Existing block medium-length copy', 'Copies bytes unpacked before, from further away than the short copy reaches.', () => {
                const count = (command & 0x3f) + 3;
                s.parts(1, [['Count', 'Count-3', plural(count, 'byte'), 'How many to copy, stored less 3 in the low 6 bits. The top two are both 1.', count - 3]]);
                const at = s.u16(relative ? 'How far back' : 'Where from', 'Pos', { note: place });
                return from(at, count);
            });
        }
        if (!more) return;
    }
    if (s.at < s.end && s.u8At(s.at) === 0x80) end();
}

/** Format 40: changes to a picture that's already there. */
export function xorSteps(s: Steps): void {
    s.verb = 'Changes';
    const skip = (count: number) => {
        const from = s.made;
        s.skip(count);
        return `${plural(count, 'byte')}, to byte ${n(from + count)}`;
    };
    const kept = 'Leaves bytes as they are in the picture before.';
    const each = 'Each is XORed with the byte already there: a bit that’s 1 is flipped, and a 0 changes nothing.';
    while (s.at < s.end) {
        const command = s.u8At(s.at);
        const next = word(s, s.at + 1);
        let more: boolean;
        if (command === 0) {
            more = s.step('Change with one value', 'Command 4: XOR with Value', 'Changes bytes, all with the same value. A 0 starts it.', () => {
                s.lead();
                const count = s.u8('Count', 'Count', { note: 'How many bytes to change.' });
                const v = s.u8('Value', 'Value', { hex: true, note: each });
                s.xor(v, count);
                return `${n(count)} × ${byteText(v)}`;
            });
        } else if (command < 0x80) {
            more = s.step('Change', 'Command 5: Short XOR', 'Changes bytes, each with a value of its own.', () => {
                s.parts(1, [['Count', 'Count', plural(command, 'byte'), 'How many to change, up to 127. The top bit is 0.', command]]);
                change(s, command, each);
                return plural(command, 'byte');
            });
        } else if (command > 0x80) {
            more = s.step('Skip', 'Command 1: Short Skip', kept, () => {
                s.parts(1, [['Count', 'Count', plural(command & 0x7f, 'byte'), 'How many to leave, in the low 7 bits. The top one is 1.', command & 0x7f]]);
                return skip(command & 0x7f);
            });
        } else if (next === 0) {
            s.step('End', 'Command 2: Long Skip', 'A command to skip no bytes, which ends the data: 80 00 00.', () => {
                s.at += 3;
                return '0x80, 0';
            });
            return;
        } else if (!(next & 0x8000)) {
            more = s.step('Skip', 'Command 2: Long Skip', kept, () => {
                s.lead();
                s.u16('Count', 'Count', { note: 'How many to leave, up to 32,767. The byte 0x80 before it says it’s a long command.' });
                return skip(next);
            });
        } else if (!(next & 0x4000)) {
            more = s.step('Change', 'Command 3: Long XOR', 'Changes bytes, each with a value of its own. The byte 0x80 starts it.', () => {
                s.lead();
                const count = next & 0x3fff;
                s.parts(2, [['Count', 'Count', plural(count, 'byte'), 'How many to change, in the low 14 bits. The top two are 1 and 0.', count]]);
                change(s, count, each);
                return plural(count, 'byte');
            });
        } else {
            more = s.step('Change with one value', 'Command 6: Long XOR With Value', 'Changes bytes, all with the same value. The byte 0x80 starts it.', () => {
                s.lead();
                const count = next & 0x3fff;
                s.parts(2, [['Count', 'Count', plural(count, 'byte'), 'How many to change, in the low 14 bits. The top two are both 1.', count]]);
                const v = s.u8('Value', 'Value', { hex: true, note: each });
                s.xor(v, count);
                return `${n(count)} × ${byteText(v)}`;
            });
        }
        if (!more) return;
    }
}

function change(s: Steps, count: number, note: string): void {
    const at = s.at;
    s.bytes('Values', undefined, count, note);
    for (let i = 0; i < count && at + i < s.end; i++) s.xor(s.u8At(at + i), 1);
}

/** Format 3: runs, and bytes as they are. */
export function rleSteps(s: Steps, littleEndian: boolean): void {
    while (s.going) {
        const command = s.u8At(s.at);
        let more: boolean;
        if (command & 0x80) {
            more = s.step('Repeat', 'Repeat', 'One byte, written several times.', () => {
                const count = 0x100 - command;
                s.parts(1, [['Count', 'Code', String(count), 'How many times to write it, stored as 256 less that many: 128 and up are repeats.', command]]);
                const v = s.u8('Byte', undefined, { hex: true, note: 'The byte to repeat.' });
                s.fill(v, count);
                return `${n(count)} × ${byteText(v)}`;
            });
        } else if (command) {
            more = s.step('As they are', 'Copy', 'Bytes that aren’t compressed.', () => {
                s.parts(1, [['Count', 'Code', plural(command, 'byte'), 'How many follow, up to 127.', command]]);
                s.literal(command, 'Written as they are.');
                return plural(command, 'byte');
            });
        } else {
            more = s.step('Repeat', 'Repeat', 'One byte, written many times. A 0 starts it, where a count of no bytes to copy would be.', () => {
                s.lead();
                const note = `How many times to write it. The ${littleEndian ? 'low' : 'high'} byte is first, as ${littleEndian ? 'on the Amiga' : 'the PC games have it'}.`;
                const count = littleEndian ? s.u16('Count', undefined, { note }) : s.big('Count', undefined, 2, { note });
                const v = s.u8('Byte', undefined, { hex: true, note: 'The byte to repeat.' });
                s.fill(v, count);
                return `${n(count)} × ${byteText(v)}`;
            });
        }
        if (!more) return;
    }
}

/** RLE-Zero: pixels as they are, and runs of see-through ones. To `to`, or until `count` pixels are there. */
export function zeroRunSteps(s: Steps, to = s.end, count = Infinity): void {
    const stop = s.made + count;
    while (s.at < to && s.going && s.made < stop) {
        const from = s.at;
        let more: boolean;
        if (s.u8At(from) === 0) {
            more = s.step('See-through run', undefined, 'Pixels where the picture has nothing: a 0, then how many there are.', () => {
                const run = s.u8At(from + 1);
                s.u8('Zero', undefined, { note: 'The number of a see-through pixel, which says a count comes next.' });
                s.u8('Count', undefined, { note: 'How many pixels to leave see-through.' });
                // The last run of a row in Westwood's own sprites goes a pixel past it: what's past the row isn't counted.
                s.fill(0, Math.min(run, stop - s.made));
                return plural(run, 'pixel');
            });
        } else {
            more = s.step('Pixels', undefined, 'Pixels as they are, a byte each: the number of a color.', () => {
                let p = from;
                while (p < to && s.u8At(p) && p - from < stop - s.made) p++;
                for (let i = from; i < p; i++) s.write(s.u8At(i));
                s.at = p;
                return plural(p - from, 'pixel');
            });
        }
        if (!more) return;
    }
}

/** A Tiberian Sun frame's rows, each after its length: with see-through runs packed, or not. */
export function rowSteps(s: Steps, width: number, rows: number, runs: boolean): void {
    for (let y = 0; y < rows && s.at < s.end; y++) {
        const at = s.at;
        const stop = Math.min(s.end, Math.max(at + 2, at + word(s, at)));
        const inside = (count: number) => `${plural(count, 'pixel')} of row ${n(y + 1)}`;
        const more = s.step(`Row ${n(y + 1)}: length`, undefined, 'How long this row is in the file, these 2 bytes included.', () => {
            const size = word(s, at);
            s.at += 2;
            return bytesLabel(size);
        });
        if (!more) return;
        const row = s.made;
        if (runs) zeroRunSteps(s, stop, width);
        else if (
            stop > s.at &&
            !s.step('Pixels', undefined, 'Pixels as they are, a byte each: the number of a color.', () => {
                const count = stop - s.at;
                for (let i = s.at; i < stop && s.made < row + width; i++) s.write(s.u8At(i));
                s.at = stop;
                return inside(count);
            })
        )
            return;
        if (!s.room.open) return s.rest();
        // A row that stops short leaves the rest of it see-through; one that goes on past its width is cut there.
        if (s.at < stop) s.bytes('Past the row', undefined, stop - s.at, 'More than the row has room for: it isn’t drawn.');
        s.at = stop;
        if (s.made < row + width) s.fill(0, row + width - s.made);
    }
}

/** LZW of 12- or 14-bit codes, each a byte or a string another made. */
export function westwoodLzwSteps(s: Steps, bits: 12 | 14): void {
    const from = s.at;
    const last = (1 << bits) - 1;
    const total = (s.end - from) * 8;
    /** Where what each code made starts. */
    const starts: number[] = [];
    for (let bit = 0; bit + bits <= total; bit += bits) {
        const code = codeAt(s, from, bit, bits, true);
        const made = s.made;
        if (code === last) {
            addCode(s, from, bit, bits, code, made, 'End', `Code ${n(code)}`, `A code with all ${bits} bits set ends the data.`);
            return;
        }
        if (s.made >= s.size) return;
        let more: boolean;
        starts.push(made);
        if (code < 256) {
            s.write(code);
            more = addCode(s, from, bit, bits, code, made, 'Byte', byteText(code), `One byte as it is: a code below 256. It’s code ${n(starts.length - 1)}, counting from 0.`, 'Byte group');
        } else {
            const k = code - 256;
            if (k >= starts.length - 1) return;
            s.copy(starts[k], starts[k + 1] - starts[k] + 1);
            more = addCode(
                s,
                from,
                bit,
                bits,
                code,
                made,
                'String',
                `What code ${n(k)} made, and a byte more: ${plural(s.made - made, 'byte')}`,
                `Repeats what an earlier code made, and the first byte of what came after it. It’s stored with 256 added. This is code ${n(starts.length - 1)}, counting from 0.`,
                'Index group'
            );
        }
        if (!more) return s.rest();
    }
}

/** Westwood's 8-bit ADPCM: how much each sample differs from the one before. */
export function adpcmSteps(s: Steps): void {
    s.unit = 'sample';
    let sample = 0x80;
    const put = (change: number) => {
        sample = Math.max(0, Math.min(255, sample + change));
        s.write(sample);
    };
    const steps2 = [-2, -1, 0, 1];
    const steps4 = [-9, -8, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 8];
    while (s.going) {
        const command = s.u8At(s.at);
        const kind = command >> 6;
        const low = command & 0x3f;
        const count = low + 1;
        const how = 'The top two bits say what kind of step it is.';
        let more: boolean;
        if (kind === 2 && low & 0x20) {
            const change = (low << 27) >> 27;
            more = s.step('One change', undefined, `One sample, by how much it differs from the one before: from −16 to 15, in the low 5 bits. ${how}`, () => {
                s.at++;
                put(change);
                return change > 0 ? `+${change}` : String(change).replace('-', '−');
            });
        } else if (kind === 3) {
            more = s.step('Hold', undefined, `The last sample again, several times: silence, usually. How many is in the low 6 bits, less 1. ${how}`, () => {
                s.at++;
                for (let i = 0; i < count; i++) put(0);
                return plural(count, 'sample');
            });
        } else {
            const [name, note, per, steps] = (
                [
                    ['Small changes', 'Samples of 2 bits, four per byte, the lowest bits first: each says to go 2 or 1 down, stay, or go 1 up.', 4, steps2],
                    ['Changes', 'Samples of 4 bits, two per byte, the low half first: each is a place in a table of 16 changes, from 9 down to 8 up.', 2, steps4],
                    ['As they are', 'Samples of 8 bits, whole.', 1, null],
                ] as const
            )[kind as 0 | 1 | 2];
            more = s.step(name, undefined, note, () => {
                const size = kind === 2 ? (low & 0x1f) + 1 : count;
                s.parts(1, [['Count', undefined, plural(size, 'byte'), `How many bytes of samples follow, less 1. ${how}`, size - 1]]);
                const at = s.at;
                s.bytes('Samples', undefined, size, 'The sound itself.');
                for (let i = 0; i < size && at + i < s.end && s.made < s.size; i++) {
                    const v = s.u8At(at + i);
                    if (!steps) put(v - sample);
                    else for (let k = 0; k < per; k++) put(steps[(v >> ((k * 8) / per)) & (per === 4 ? 3 : 15)]);
                }
                return plural(size * per, 'sample');
            });
        }
        if (!more) return;
    }
}

/** A high-color movie's commands, which put the codebook's blocks in the picture. As the Multimedia Wiki's VQA page has them. */
export function blockSteps(s: Steps): void {
    s.unit = 'block';
    while (s.going && s.at + 2 <= s.end) {
        const command = word(s, s.at);
        const kind = command >> 13;
        const index = command & 0x1fff;
        const run = 2 * (((command >> 8) & 0x1f) + 1);
        const block = 'Which block of the codebook, counting from 0.';
        const how = 'The top 3 bits say what kind of command it is.';
        let more: boolean;
        if (kind === 0) {
            more = s.step('Skip', undefined, `Leaves blocks as the frame before had them. How many is in the low 13 bits. ${how}`, () => {
                s.at += 2;
                s.skip(index);
                return plural(index, 'block');
            });
        } else if (kind === 1 || kind === 2) {
            more = s.step(
                kind === 1 ? 'One block, repeated' : 'Several blocks',
                undefined,
                kind === 1 ? `Puts one block in several places, one after another. ${how}` : `Puts a block, then others listed after it, a byte each. ${how}`,
                () => {
                    s.parts(
                        2,
                        [
                            ['Block', undefined, command & 0xff, `${block} In the low 8 bits.`],
                            [
                                'Count',
                                undefined,
                                plural(run, 'block'),
                                `${kind === 1 ? 'How many times.' : 'How many more follow.'} Stored halved, less 1, in the 5 bits above.`,
                                (command >> 8) & 0x1f,
                            ],
                        ],
                        kind === 2
                    );
                    if (kind === 2) s.bytes('More blocks', undefined, run, 'A byte for each: which block of the codebook.');
                    s.count(kind === 2 ? run + 1 : run);
                    return kind === 1 ? `Block ${n(command & 0xff)}, ${n(run)} times` : plural(run + 1, 'block');
                }
            );
        } else if (kind === 3 || kind === 4) {
            more = s.step('One block', undefined, `Puts one block, from the low 13 bits: which of the codebook’s, counting from 0. ${how}`, () => {
                s.at += 2;
                s.count(1);
                return `Block ${n(index)}`;
            });
        } else if (kind === 5 || kind === 6) {
            more = s.step('One block, repeated', undefined, `Puts one block in several places, one after another. ${how}`, () => {
                s.parts(2, [['Block', undefined, index, `${block} In the low 13 bits.`]]);
                const count = s.u8('Count', undefined, { note: 'How many times.' });
                s.count(count);
                return `Block ${n(index)}, ${n(count)} times`;
            });
        } else return;
        if (!more) return;
    }
}
