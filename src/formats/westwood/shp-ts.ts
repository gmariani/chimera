import { laidOut, sharers, someOf } from '../../core/blocks';
import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser, IndexedImage, Preview } from '../../core/types';
import { Links } from '../links';
import { stepBudget, stepFields } from '../../core/steps';
import { rowSteps } from './steps';
import { decodeShpTs, shadowedFrames, type ShpTsFrame } from './shp-ts-frames';
import { spritePalette } from './sprite-palette';
import { TS_REMAP } from './team-colors';

/**
 * Tiberian Sun / Red Alert 2 sprites. Each frame is a rectangle placed on a
 * shared canvas, stored raw, as raw scanlines, or with runs of zeros squeezed out.
 *
 * The layout is as ModdingWiki's page gives it
 * (https://moddingwiki.shikadi.net/wiki/Westwood_SHP_Format_(TS)), with how each
 * frame is stored as OpenRA's loader reads it
 * (OpenRA.Mods.Common/SpriteLoaders/ShpTSLoader.cs, GPL 3:
 * https://github.com/OpenRA/OpenRA): 0 and 1 whole rows, 2 rows each after a
 * 2-byte length, 3 rows with runs of zeros packed (ModdingWiki's Westwood
 * RLE-Zero). ModdingWiki reads that byte as two flags (1: has transparency, 2:
 * compressed, never without 1).
 */

/** How the pixels are stored, by the low two bits of the options. */
const STORED = [
    'Every pixel as it is, row by row.',
    'Every pixel as it is, row by row; 0 is see-through.',
    'Row by row, each row after its own length in bytes.',
    'Row by row, each row after its own length in bytes; a run of see-through pixels is a 0 and how many there are.',
];

/** Each picture with its shadow under it, the shadow's pixels as a value no picture uses; null when there's no such value. */
function withShadows(frames: ShpTsFrame[], half: number, width: number, height: number): { frames: IndexedImage[]; shadowIndex: number } | null {
    const used = new Uint8Array(256);
    for (const f of frames.slice(0, half)) for (const p of f.pixels) used[p] = 1;
    // Not 1: that's the shadows' own color when they're shown by themselves.
    const shadowIndex = used.lastIndexOf(0);
    if (shadowIndex < 2) return null;
    return {
        shadowIndex,
        frames: frames.slice(0, half).map((f, i) => {
            const shadow = frames[half + i].pixels;
            return { width, height, pixels: f.pixels.map((p, at) => p || (shadow[at] ? shadowIndex : 0)) };
        }),
    };
}

const parser: FormatParser = {
    parse(data, context) {
        const { width, height, frames: decoded } = decodeShpTs(data);
        const count = decoded.length;
        const frames: IndexedImage[] = decoded.map(({ pixels }) => ({ width, height, pixels }));
        const half = shadowedFrames(decoded);
        const links = new Links();
        const palette = spritePalette(context.name, context.find, links);

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u16('Zero', 'Empty', { note: 'Always 0, which tells these sprites from Tiberian Dawn’s: those have their frame count here.' });
                r.u16('Width', 'FullWidth', { note: 'The whole picture’s width, in pixels. Each frame stores only the part of it that has something in it.' });
                r.u16('Height', 'FullHeight', { note: 'The whole picture’s height, in pixels.' });
                r.u16('Frames', 'NrOfFrames', { note: 'How many pictures there are. For units and buildings, the second half are the shadows of the first.' });
                return `${n(count)} frame${count === 1 ? '' : 's'} of ${width} × ${height}`;
            },
            'What the sprite is: how many frames, and the size they all share.'
        );

        const rows = new Listed('More frames');
        decoded.forEach((f, i) => {
            const at = 8 + i * 24;
            rows.add(
                field(
                    `Frame ${i + 1}`,
                    at,
                    24,
                    f.offset ? `${f.width} × ${f.height} at ${f.x}, ${f.y}` : 'Empty',
                    `${f.offset ? 'The part of the picture this frame stores, and where its pixels are.' : 'A frame with nothing in it.'}${half && i >= half ? ` It’s the shadow of frame ${n(i - half + 1)}.` : ''}`
                ),
                () => {
                    const e = new FieldReader(data, at);
                    e.u16('Left', 'FrameX', { note: 'How far from the left of the whole picture the stored part goes, in pixels.' });
                    e.u16('Top', 'FrameY', { note: 'How far from its top, in pixels.' });
                    e.u16('Width', 'FrameWidth', { note: 'The stored part’s width, in pixels.' });
                    e.u16('Height', 'FrameHeight', { note: 'The stored part’s height, in pixels.' });
                    e.bits(
                        'Options',
                        'Flags',
                        4,
                        [
                            [0, 1, 'Has see-through pixels', 'HasTransparency', 'The game leaves pixels of value 0 undrawn. Without this, it would paint them.'],
                            [1, 1, 'See-through runs packed', 'UsesRle', 'Runs of see-through pixels are stored as a 0 and a count.'],
                        ],
                        'How the pixels are stored and drawn.'
                    );
                    e.color('Color on the radar', 'FrameColor', 'The color the minimap shows for this, the average of its pixels. The fourth byte isn’t used.');
                    e.u32('Reserved', 'Reserved', { note: 'Always 0.' });
                    e.u32('Pixels', 'DataOffset', { show: (v) => (v ? `Byte ${n(v)}` : 'None'), note: 'Where its pixels start, in bytes from the start of the file. 0 for an empty frame.' });
                    return e.fields;
                }
            );
        });

        const steps = stepBudget();
        const blocks = new Listed(null, undefined, { fields: 20_000, files: Infinity, steps });
        for (const [at, users] of sharers(decoded.map((f) => (f.width && f.height ? f.offset : 0)))) {
            const f = decoded[users[0]];
            if (!at || f.end <= at) continue;
            blocks.add(
                field(
                    `Frame ${users[0] + 1}’s pixels`,
                    at,
                    f.end - at,
                    bytesLabel(f.end - at),
                    `${STORED[f.compression] ?? STORED[1]}${users.length > 1 ? ` Shared by frame${users.length > 2 ? 's' : ''} ${someOf(users.slice(1).map((u) => u + 1))}.` : ''}`
                ),
                () => (f.compression === 2 || f.compression === 3 ? stepFields(data, at, f.end, f.width * f.height, steps, (s) => rowSteps(s, f.width, f.height, f.compression === 3)) : [])
            );
        }

        const images: Extract<Preview, { kind: 'images' }> = { kind: 'images', frames, transparentIndex: 0, remap: TS_REMAP, ...palette.preview };
        const shadowed = half ? withShadows(decoded, half, width, height) : null;
        const preview: Preview = shadowed ? { ...images, ...shadowed, toggle: { label: 'Shadows under the pictures', off: () => frames } } : images;

        return {
            title: 'Sprite (TS/RA2 SHP)',
            summary: [
                ['Frames', String(count)],
                ['Canvas', `${width} × ${height}`],
                ...(half ? [['Shadows', half === 1 ? 'Frame 2 is frame 1’s shadow' : `Frames ${n(half + 1)} to ${n(count)} are the shadows of 1 to ${n(half)}`] as [string, string]] : []),
                ...palette.summary,
            ],
            fields: [
                ...r.fields,
                ...(count
                    ? [
                          {
                              ...field('Table of frames', 8, count * 24, `${n(count)} entries of 24 bytes`, 'An entry for each frame: its place in the picture, how it’s stored, and where.'),
                              children: rows.fields,
                          },
                      ]
                    : []),
                ...laidOut(data, blocks.fields, 8 + count * 24, data.length, { zeros: ['Padding', 'Zeros that bring the next frame to a multiple of 8 bytes, as Westwood’s own tools place them.'] }),
            ],
            preview,
            links: links.list.length ? links.list : undefined,
            warnings: [],
        };
    },
};

export default parser;
