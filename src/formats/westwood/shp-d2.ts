import { laidOut, sharers, someOf } from '../../core/blocks';
import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget as FieldBudget, FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser, IndexedImage } from '../../core/types';
import { lcw } from './compression';
import { stepBudget, stepFields } from '../../core/steps';
import { lcwSteps, zeroRunSteps } from './steps';
import { shpD2Offsets } from './sniff';
import { Budget, pixelBuffer } from '../../core/limits';

/**
 * Dune II-style sprites, which TD and RA still use for their mouse cursors.
 * Unlike TD sprites, every frame has its own size. Frame data is LCW-compressed
 * (unless flag bit 1 says not), and the result has runs of transparent pixels
 * squeezed out: a 0 byte followed by how many zeros.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_SHP_Format_(Dune_II),
 * whose names the fields' terms are.
 */

const FLAG_REMAP = 1;
const FLAG_NOT_LCW = 2;
const FLAG_VARIABLE_REMAP = 4;

function unzero(src: Uint8Array, dest: Uint8Array): void {
    let d = 0;
    for (let s = 0; s < src.length && d < dest.length;) {
        const value = src[s++];
        if (value === 0) d += src[s++];
        else dest[d++] = value;
    }
}

/** What's in a frame. */
function frameParts(data: Uint8Array, at: number, length: number, steps: FieldBudget) {
    const r = new FieldReader(data, at);
    const flags = r.bits(
        'Options',
        'Flags',
        2,
        [
            [0, 1, 'Has a table of colors', 'HasRemapTable', 'The pixels are numbers into the frame’s own short table of colors, so the game can swap in a house’s colors.'],
            [1, 1, 'Not packed with LCW', 'NoLCW', 'Only the runs of see-through pixels are packed.'],
            [2, 1, 'The table says how long it is', 'CustomSizeRemap', 'A byte before the table gives its length, for a frame of more than 16 colors.'],
        ],
        'How the picture is stored.'
    );
    r.u8('Rows', 'Slices', { note: 'How many rows were packed: the height again.' });
    const width = r.u16('Width', 'Width', { note: 'In pixels.' });
    const height = r.u8('Height', 'Height', { note: 'In pixels.' });
    r.u16('Size', 'Filesize', { show: bytesLabel, note: 'How long the frame is in the file, this header included.' });
    const unpackedSize = r.u16('Unpacked size', 'ZeroCompressedSize', { show: bytesLabel, note: 'How long the pixels are once LCW is undone, with the runs of see-through pixels still packed.' });
    if (flags & FLAG_REMAP) {
        const colors = flags & FLAG_VARIABLE_REMAP ? r.u8('Colors in the table', 'RemapSize', { note: 'How many colors the table after this has.' }) : 16;
        const list = Array.from(data.subarray(r.at, r.at + colors));
        r.push(
            field(
                'Table of colors',
                r.at,
                colors,
                someOf(list, 16),
                'The palette color each pixel value stands for, one byte each. Zeros at the end are entries not used.',
                'RemapTable',
                list.join(' ')
            )
        );
        r.at += colors;
    }
    if (at + length > r.at) {
        const packed = !(flags & FLAG_NOT_LCW);
        r.push({
            ...field(
                'Pixels',
                r.at,
                at + length - r.at,
                bytesLabel(at + length - r.at),
                `The picture, ${packed ? 'packed with LCW, and before that its runs of see-through pixels packed' : 'with only its runs of see-through pixels packed'}: a 0 and how many.`
            ),
            children: stepFields(data, r.at, at + length, packed ? unpackedSize : width * height, steps, (s) => (packed ? lcwSteps(s) : zeroRunSteps(s))),
        });
    }
    return r.fields;
}

const parser: FormatParser = {
    parse(data) {
        const offsets = shpD2Offsets(data);
        if (!offsets) throw new Error("The frame offsets don't line up with the file.");
        const b = new Bytes(data);
        const count = offsets.length - 1;
        const wide = b.u16(4) === 0;
        const size = wide ? 4 : 2;
        const frames: IndexedImage[] = [];
        const steps = stepBudget();
        const blocks = new Listed(null, undefined, { fields: 20_000, files: Infinity, steps });
        const users = sharers(offsets.slice(0, count));
        const warnings: string[] = [];
        const budget = new Budget('The frames');

        for (let i = 0; i < count; i++) {
            const at = offsets[i];
            const flags = b.u16(at);
            const width = b.u16(at + 3);
            const height = b.u8(at + 5);
            const frameSize = b.u16(at + 6);
            const decodedSize = b.u16(at + 8);
            let start = at + 10;
            let remap: Uint8Array | null = null;
            if (flags & FLAG_REMAP) {
                const length = flags & FLAG_VARIABLE_REMAP ? b.u8(start++) : 16;
                remap = data.slice(start, start + length);
                start += length;
            }
            const compressed = data.subarray(start, at + frameSize);

            budget.take(width * height + decodedSize);
            const pixels = pixelBuffer(width, height);
            if (flags & FLAG_NOT_LCW) {
                unzero(compressed, pixels);
            } else {
                const unpacked = new Uint8Array(decodedSize);
                const written = lcw(compressed, unpacked);
                if (written < decodedSize) warnings.push(`Frame ${i + 1} decoded to ${written} of ${decodedSize} bytes.`);
                unzero(unpacked, pixels);
            }
            if (remap) for (let p = 0; p < pixels.length; p++) pixels[p] = remap[pixels[p]] ?? pixels[p];

            frames.push({ width, height, pixels });
            const same = users.get(at)!;
            if (same[0] !== i) continue;
            blocks.add(
                field(
                    `Frame ${i + 1}`,
                    at,
                    frameSize,
                    `${width} × ${height}`,
                    `One picture: its size, then its pixels.${same.length > 1 ? ` Frame${same.length > 2 ? 's' : ''} ${someOf(same.slice(1).map((v) => v + 1))} ${same.length > 2 ? 'are' : 'is'} the same picture.` : ''}`
                ),
                () => frameParts(data, at, frameSize, steps)
            );
        }

        const sizes = new Set(frames.map((f) => `${f.width} × ${f.height}`));
        // What the stored offsets count from: the start of the file, or byte 2 (see shpD2Offsets).
        const base = offsets[count] - (wide ? b.u32(2 + count * size) : b.u16(2 + count * size));
        const tableEnd = 2 + (count + 1) * size;
        const where = `Where each frame starts, in ${size}-byte numbers counted from ${base === 0 ? 'the start of the file, as Dune II’s own sprites do' : 'the start of this table, as C&C’s mouse cursors do'}, then where the last one ends.`;
        const places = new Listed('More places');
        offsets.forEach((o, i) =>
            places.add(
                i < count
                    ? field(`Frame ${i + 1}`, 2 + i * size, size, `Byte ${n(o)}`, `Where frame ${i + 1} starts, from the start of the file.`, undefined, o - base)
                    : field('End of the file', 2 + i * size, size, `Byte ${n(o)}`, 'Where the last frame ends.', undefined, o - base),
                () => []
            )
        );
        return {
            title: 'Sprite (Dune II-style SHP)',
            summary: [
                ['Frames', String(count)],
                ['Size', sizes.size === 1 ? [...sizes][0] : `${sizes.size} different sizes`],
                ['Offsets', `${size} bytes each`],
            ],
            fields: [
                field('Frames', 0, 2, n(count), 'How many pictures the sprite has.', 'NrOfFrames', count),
                { ...field('Where the frames are', 2, tableEnd - 2, `${n(count + 1)} places`, where, 'FrameOffsets'), children: places.fields },
                ...laidOut(data, blocks.fields, tableEnd, data.length),
            ],
            preview: { kind: 'images', frames, transparentIndex: 0 },
            warnings,
        };
    },
};

export default parser;
