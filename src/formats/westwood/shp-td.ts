import { laidOut, sharers, someOf } from '../../core/blocks';
import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { stepBudget, stepFields } from '../../core/steps';
import { lcwSteps, xorSteps } from './steps';
import { decodeShp } from './shp-frames';
import { guessRemap } from './team-colors';
import { SHP_FORMAT_LCW, SHP_FORMAT_XOR_LCW, SHP_FORMAT_XOR_PREV } from './sniff';
import { expandPalette, paletteField } from './vga';

/**
 * Tiberian Dawn / Red Alert sprites. Every frame is the same size; each is
 * either LCW-compressed whole, or a format 40 delta against an earlier frame.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_SHP_Format_(TD), whose
 * names the fields' terms are.
 *
 * The header's X and Y are scratch space for the game (Build_Frame in TD's
 * KEYFRAME.CPP): the Windows version writes 56789 into X once it starts keeping
 * a sprite's frames unpacked, and the sprite's slot in that cache into Y. A
 * file has 0 there; one with 56789 in X is taken as already cached, and Y as a
 * slot, unchecked.
 */

/** What TD95 writes into X once it caches a sprite's frames (UNCOMPRESS_MAGIC_NUMBER in KEYFRAME.CPP). */
const CACHED = 56789;

/** The reference format of a frame that changes the one before it: the reference is then a frame's number. */
const REF_CHAIN = 0x48;

const FORMATS: Record<number, string> = {
    [SHP_FORMAT_LCW]: 'Whole frame, LCW',
    [SHP_FORMAT_XOR_LCW]: 'Changes to a whole frame, XOR',
    [SHP_FORMAT_XOR_PREV]: 'Changes to the frame before, XOR',
};
const REFERENCES: Record<number, string> = { 0: 'None', [SHP_FORMAT_LCW]: 'A whole frame’s place', [REF_CHAIN]: 'A frame’s number' };

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const count = b.u16(0);
        const width = b.u16(6);
        const height = b.u16(8);

        const { headers, palette: embedded, frames, warnings } = decodeShp(data);
        if (b.u16(2) === CACHED)
            warnings.push(
                `X is ${CACHED}, the number the Windows version of the game writes there once it has cached a sprite's frames. It would take this sprite as cached already, and use Y (${b.u16(4)}) as its slot in the cache without checking it: the game would read through whatever that slot holds.`
            );
        const table = 14 + (count + 2) * 8;
        const atOffset = sharers(headers.slice(0, count).map((h) => h.offset));

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u16('Frames', 'Frames', { note: 'How many pictures the sprite has: a unit’s directions, or the steps of an animation.' });
                r.u16('Left', 'XPos', { note: `Not used to draw the sprite. The Windows version of the game writes ${CACHED} here in memory once it caches the frames.` });
                r.u16('Top', 'YPos', { note: 'Not used to draw the sprite. The Windows version of the game keeps the sprite’s slot in its cache here.' });
                r.u16('Width', 'Width', { note: 'Every frame’s width, in pixels.' });
                r.u16('Height', 'Height', { note: 'Every frame’s height, in pixels.' });
                r.u16('Largest frame', 'DeltaSize', { show: bytesLabel, note: 'The most room the game needs to unpack a frame’s data into.' });
                r.bits(
                    'Options',
                    'Flags',
                    2,
                    [[0, 1, 'Has its own palette', 'Flags', 'A palette of 256 colors comes after the table of frames. The games’ own sprites use the palette of the map instead.']],
                    'What else the file has.'
                );
                return `${n(count)} frame${count === 1 ? '' : 's'} of ${width} × ${height}`;
            },
            'What the sprite is: how many frames, and the size they all share.'
        );

        const rows = new Listed('More frames');
        headers.forEach((h, i) => {
            const chained = h.refFormat === REF_CHAIN;
            const last = i === count ? (h.offset === data.length || !h.offset ? 'end' : 'loop') : i > count ? (h.offset ? 'end' : 'nothing') : null;
            const [name, value, note] =
                last === 'end'
                    ? ['End of the data', h.offset === data.length ? 'The end of the file' : `Byte ${n(h.offset)}`, 'One entry more than there are frames: where the last frame’s data ends.']
                    : last === 'loop'
                      ? ['Loop frame', `Byte ${n(h.offset)}`, 'A step from the last frame back to the first, as the WSA animations have. The games don’t show it in a sprite.']
                      : last === 'nothing'
                        ? ['Closing entry', 'Zeros', 'The table always ends in an entry of zeros.']
                        : [
                              `Frame ${i + 1}`,
                              FORMATS[h.format] ?? 'Unknown',
                              h.keyframe >= 0 ? `Where the frame’s data is, and that it’s drawn over frame ${h.keyframe + 1}.` : 'Where the frame’s data is, and how it’s stored.',
                          ];
            rows.add(field(name, h.at, 8, value, note), () => {
                const e = new FieldReader(data, h.at);
                e.push(field('Data', e.at, 3, h.offset ? `Byte ${n(h.offset)}` : 'None', 'Where its data starts, in bytes from the start of the file.', 'DataOffset', h.offset));
                e.at += 3;
                e.pick('Stored as', 'DataFormat', 1, last ? { 0: 'Nothing', ...FORMATS } : FORMATS, 'How its data is packed: the whole picture, or only what changes from another frame.');
                e.push(
                    field(
                        'Drawn over',
                        e.at,
                        3,
                        !h.ref && !h.refFormat
                            ? 'Nothing'
                            : chained
                              ? `Frame ${n(h.ref + 1)}`
                              : `Byte ${n(h.ref)}${h.keyframe >= 0 && h.format === SHP_FORMAT_XOR_LCW ? ` (frame ${h.keyframe + 1})` : ''}`,
                        chained
                            ? 'The frame the run of changes started from, counting from 0 as stored. The changes themselves are made to the frame just before this one.'
                            : 'Where the data of the whole frame it changes starts. Nothing for a frame stored whole.',
                        'ReferenceOffset',
                        h.ref
                    )
                );
                e.at += 3;
                e.pick(
                    'What that is',
                    'ReferenceFormat',
                    1,
                    REFERENCES,
                    'Whether the number before it is a place in the file or a frame’s number. The game goes by how the frame is stored and doesn’t check this.'
                );
                return e.fields;
            });
        });

        const steps = stepBudget();
        const blocks = new Listed(null, undefined, { fields: 20_000, files: Infinity, steps });
        for (const [at, users] of atOffset) {
            const h = headers[users[0]];
            if (at < table || h.end <= at) continue;
            const whole = h.format === SHP_FORMAT_LCW;
            blocks.add(
                field(
                    `Frame ${users[0] + 1}’s data`,
                    at,
                    h.end - at,
                    bytesLabel(h.end - at),
                    `${whole ? 'The whole picture, packed with LCW: runs of one color, and copies of what came before.' : `The pixels that differ from frame ${h.keyframe + 1}, as an XOR of the two.`}${users.length > 1 ? ` Shared by frame${users.length > 2 ? 's' : ''} ${someOf(users.slice(1).map((u) => u + 1))}.` : ''}`
                ),
                () => stepFields(data, at, h.end, width * height, steps, whole ? lcwSteps : xorSteps)
            );
        }
        const loop = headers[count];
        if (loop.offset >= table && loop.end > loop.offset && !atOffset.has(loop.offset))
            blocks.add(
                field('Loop frame’s data', loop.offset, loop.end - loop.offset, bytesLabel(loop.end - loop.offset), 'What changes from the last frame back to the first. The games don’t use it.'),
                () => stepFields(data, loop.offset, loop.end, width * height, steps, xorSteps)
            );

        return {
            title: 'Sprite (TD/RA SHP)',
            summary: [
                ['Frames', String(count)],
                ['Size', `${width} × ${height}`],
                ['Largest frame', bytesLabel(b.u16(10))],
                ['Palette', embedded ? 'Included' : 'Uses the game palette'],
            ],
            fields: [
                ...r.fields,
                {
                    ...field(
                        'Table of frames',
                        14,
                        (count + 2) * 8,
                        `${n(count + 2)} entries of 8 bytes`,
                        'An entry for each frame, saying where its data is and how it’s stored, then two more that close the table.'
                    ),
                    children: rows.fields,
                },
                ...(embedded ? [paletteField(data, table, 256, 'Palette', undefined, 'The sprite’s own colors, in place of the map’s. The games never use one.')] : []),
                ...laidOut(data, blocks.fields, table + (embedded ? 768 : 0), data.length),
            ],
            preview: { kind: 'images', frames, palette: embedded && expandPalette(embedded), transparentIndex: 0, shadowIndex: 4, remap: guessRemap(frames) },
            warnings,
        };
    },
};

export default parser;
