import { laidOut } from '../../core/blocks';
import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import type { Field, FormatParser, IndexedImage } from '../../core/types';
import { tmpLayout } from './sniff';
import { Links } from '../links';
import { spritePalette } from './sprite-palette';
import { unpackDiamond } from './tmp-diamond';
import { pixelBuffer } from '../../core/limits';
import { minOf, maxOf } from '../../core/math';

export { unpackDiamond };

/**
 * TS and RA2 isometric terrain tiles. A file is one tile set piece: a block of
 * cells, each a diamond 48 × 24 pixels (TS) or 60 × 30 (RA2). Each cell has a
 * 52-byte header (where it goes, how high it sits, its terrain type), then the
 * diamond's pixels row by row (4 wide at the top, widening by 4 to the middle
 * and narrowing again), then a depth image of the same shape, then optionally
 * an "extra" rectangle drawn over it: a cliff face, a tree stump.
 *
 * The file and cell headers are as ModEnc's page gives them
 * (https://modenc.renegadeprojects.com/TMP); the diamond, depth and extra
 * images as OpenRA's loader reads them
 * (OpenRA.Mods.Cnc/SpriteLoaders/TmpTSLoader.cs, GPL 3:
 * https://github.com/OpenRA/OpenRA). Checked against TS's and RA2's tiles.
 */

const HEADER = 52;
const FLAG_EXTRA = 1;

/** The kinds of ground, as ModEnc's page lists them; the games' own tiles agree (water01.tem's cells are 9, its shores' 10). */
const LAND = ['Clear', 'Clear, or ice', 'Ice', 'Ice', 'Ice', 'Tunnel', 'Railroad', 'Rock', 'Rock', 'Water', 'Beach', 'Road', 'Road', 'Clear', 'Rough', 'Cliff'];

/** The header, which every tile file has, even an empty one. */
function headerField(data: Uint8Array): Field {
    const r = new FieldReader(data, 0);
    return r.group(
        'Header',
        'FileHeader',
        () => {
            r.u32('Width in cells', 'BlockWidth', { note: 'How many cells across the piece of terrain is.' });
            r.u32('Height in cells', 'BlockHeight', { note: 'How many cells down it is.' });
            r.u32('Cell width', 'BlockImageWidth', { note: 'In pixels: 48 in Tiberian Sun, 60 in Red Alert 2.' });
            r.u32('Cell height', 'BlockImageHeight', { note: 'In pixels: 24 in Tiberian Sun, 30 in Red Alert 2.' });
        },
        'How big the piece of terrain is.'
    )!;
}

interface Cell {
    index: number;
    offset: number;
    x: number;
    y: number;
    flags: number;
    height: number;
    terrain: number;
    ramp: number;
    diamond: Uint8Array;
    extra?: { x: number; y: number; width: number; height: number; pixels: Uint8Array };
}

const parser: FormatParser = {
    parse(data, context) {
        const layout = tmpLayout(data, true);
        if (!layout) throw new Error("This isn't an isometric tile file the app understands.");
        const b = new Bytes(data);
        const { across, down, width, height, offsets } = layout;
        const warnings: string[] = [];
        const size = (width * height) / 2;

        const cells: Cell[] = [];
        offsets.forEach((offset, index) => {
            if (!offset) return;
            const flags = b.u8(offset + 36);
            const cell: Cell = {
                index,
                offset,
                x: b.i32(offset),
                y: b.i32(offset + 4),
                flags,
                height: b.u8(offset + 40),
                terrain: b.u8(offset + 41),
                ramp: b.u8(offset + 42),
                diamond: unpackDiamond(data.subarray(offset + HEADER, offset + HEADER + size), width, height),
            };
            if (flags & FLAG_EXTRA) {
                const [ex, ey, ew, eh, at] = [b.i32(offset + 20), b.i32(offset + 24), b.u32(offset + 28), b.u32(offset + 32), offset + b.u32(offset + 8)];
                if (ew > 0 && eh > 0 && ew * eh <= 1 << 20 && at + ew * eh <= data.length) cell.extra = { x: ex, y: ey, width: ew, height: eh, pixels: data.subarray(at, at + ew * eh) };
                else warnings.push(`Cell ${index}'s extra image doesn't fit in the file.`);
            }
            cells.push(cell);
        });

        if (!cells.length) {
            return {
                title: `Isometric tiles (${width === 60 ? 'RA2' : 'TS'})`,
                summary: [['Cells', `None of ${across} × ${down}: an empty template`]],
                fields: [headerField(data), field('Where the cells are', 16, offsets.length * 4, 'All 0: no cells', 'A place for each cell, 0 for one that isn’t there.')],
                warnings,
            };
        }

        // Put each cell where it goes, raised by its height (half a cell per level); extras on top.
        const lift = height / 2;
        const boxes = cells.flatMap((c) => [
            { x: c.x, y: c.y - c.height * lift, w: width, h: height },
            ...(c.extra ? [{ x: c.extra.x, y: c.extra.y - c.height * lift, w: c.extra.width, h: c.extra.height }] : []),
        ]);
        const left = minOf(boxes.map((r) => r.x));
        const top = minOf(boxes.map((r) => r.y));
        const w = maxOf(boxes.map((r) => r.x + r.w)) - left;
        const h = maxOf(boxes.map((r) => r.y + r.h)) - top;
        const pixels = pixelBuffer(w, h);
        const draw = (src: ArrayLike<number>, sw: number, sh: number, x: number, y: number) => {
            for (let sy = 0; sy < sh; sy++) for (let sx = 0; sx < sw; sx++) if (src[sy * sw + sx]) pixels[(y - top + sy) * w + (x - left + sx)] = src[sy * sw + sx];
        };
        for (const c of cells) draw(c.diamond, width, height, c.x, c.y - c.height * lift);
        for (const c of cells) if (c.extra) draw(c.extra.pixels, c.extra.width, c.extra.height, c.extra.x, c.extra.y - c.height * lift);
        const links = new Links();
        const palette = spritePalette(context.name, context.find, links);
        const assembled: IndexedImage = { width: w, height: h, pixels };

        const cellFields: Field[] = cells.map((c) => {
            // The depth image (one value per diamond pixel), then the extra image and its depth, each where the header says.
            const parts: Field[] = [];
            const depthAt = c.offset + b.u32(c.offset + 12);
            if (b.u32(c.offset + 12) && depthAt + size <= data.length)
                parts.push(field('Depth', depthAt, size, `${width} × ${height} diamond`, 'How far back each pixel is, a byte per pixel, so that units behind a cliff are hidden by it.'));
            if (c.extra) {
                const extraSize = c.extra.width * c.extra.height;
                const box = `${c.extra.width} × ${c.extra.height}`;
                parts.push(
                    field('Extra picture', c.offset + b.u32(c.offset + 8), extraSize, box, 'Drawn over the cell: a cliff’s face or a tree. Row by row, a byte per pixel, and 0 is see-through.')
                );
                const extraDepthAt = c.offset + b.u32(c.offset + 16);
                if (b.u32(c.offset + 16) && extraDepthAt + extraSize <= data.length)
                    parts.push(field('Extra picture’s depth', extraDepthAt, extraSize, box, 'How far back each pixel of the extra picture is.'));
            }
            const end = Math.max(c.offset + HEADER + size, ...parts.map((f) => f.offset + f.length));
            const r = new FieldReader(data, c.offset);
            const extra = !!(c.flags & FLAG_EXTRA);
            const unused = extra ? '' : ' Leftover memory here, as this cell has no extra picture.';
            const place = (used: boolean) => (v: number) => (used && v ? `Byte ${n(c.offset + v)}` : 'Not used');
            const pixels = (v: number) => (extra ? n(v) : 'Not used');
            r.group(
                'Cell header',
                'TileCellHeader',
                () => {
                    r.i32('Left', 'X', { note: 'Where the diamond goes in the whole piece, in pixels.' });
                    r.i32('Top', 'Y', { note: 'How far down it goes, in pixels.' });
                    r.u32('Where the extra picture is', 'ExtraDataOffset', { show: place(extra), note: `Stored as a count from the start of this header.${unused}` });
                    r.u32('Where the depth is', 'ZDataoffset', { show: place(true), note: 'Stored as a count from the start of this header.' });
                    r.u32('Where the extra picture’s depth is', 'ExtraZDataoffset', { show: place(extra), note: `Stored as a count from the start of this header.${unused}` });
                    r.i32('Extra picture’s left', 'ExtraX', { show: pixels, note: `Where it goes in the whole piece, in pixels.${unused}` });
                    r.i32('Extra picture’s top', 'ExtraY', { show: pixels, note: `How far down it goes, in pixels.${unused}` });
                    r.u32('Extra picture’s width', 'ExtraWidth', { show: pixels, note: `In pixels.${unused}` });
                    r.u32('Extra picture’s height', 'ExtraHeight', { show: pixels, note: `In pixels.${unused}` });
                    r.bits(
                        'What the cell has',
                        'Bitfield',
                        1,
                        [
                            [0, 1, 'An extra picture', 'HasExtraData', 'Something to draw over the cell.'],
                            [1, 1, 'Depth', 'HasZData', 'How far back each pixel is.'],
                            [
                                2,
                                1,
                                'A damaged version',
                                'HasDamagedData',
                                'For a bridge: the files named a to g after this one are it damaged. For other ground, they’re versions to choose from at random.',
                            ],
                            [3, 5, 'Not used', 'Bitfield', 'Leftover memory: the game reads only the three bits before.'],
                        ],
                        'Which parts are there.'
                    );
                    r.bytes('Padding', 'padding', 3, 'Not used. Westwood’s tool left whatever was in memory.');
                    r.u8('Height', 'Height', { show: (v) => `${v} level${v === 1 ? '' : 's'}`, note: `How high the ground is. Each level lifts the cell ${lift} pixels.` });
                    r.pick('Kind of ground', 'LandType', 1, Object.fromEntries(LAND.map((name, i) => [i, name])), 'What can cross it and whether it can be built on.');
                    r.u8('Slope', 'SlopeType', { show: (v) => (v ? `Slope ${v}` : 'Flat'), note: 'Which of its corners are raised, by the number of the shape.' });
                    r.color('Radar color, left', 'TopLeftRadarColor', 'What the minimap shows for the cell’s left half.', 3);
                    r.color('Radar color, right', 'BottomRightRadarColor', 'What the minimap shows for its right half.', 3);
                    r.bytes('Padding', 'padding2', 3, 'Not used.');
                },
                'Where the cell goes, what the ground is, and where its pictures are.'
            );
            parts.push(
                field(
                    'Ground',
                    c.offset + HEADER,
                    size,
                    `${width} × ${height} diamond`,
                    `The ground itself, a byte per pixel: rows of 4 pixels, then 8, up to ${width} in the middle, and back. The corners outside the diamond aren’t stored.`
                )
            );
            return {
                ...field(
                    `Cell ${c.index % across}, ${Math.floor(c.index / across)}`,
                    c.offset,
                    end - c.offset,
                    bytesLabel(end - c.offset),
                    'One cell of the piece: its header, then its pictures. The name is its place, across and down.'
                ),
                children: [...r.fields, ...laidOut(data, parts, c.offset + HEADER, end)],
            };
        });

        return {
            title: `Isometric tiles (${width === 60 ? 'RA2' : 'TS'})`,
            summary: [
                ['Cells', `${cells.length} of ${across} × ${down}`],
                ['Cell size', `${width} × ${height}`],
                ['Highest', `${maxOf(cells.map((c) => c.height))} levels`],
                ['Extra images', String(cells.filter((c) => c.extra).length)],
                ...palette.summary,
            ],
            fields: [
                headerField(data),
                {
                    ...field('Where the cells are', 16, offsets.length * 4, `${n(offsets.length)} places`, 'A place for each cell of the rectangle, row by row. Pieces needn’t fill it.'),
                    children: offsets.map((o, i) =>
                        field(
                            `Cell ${i % across}, ${Math.floor(i / across)}`,
                            16 + i * 4,
                            4,
                            o ? `Byte ${n(o)}` : 'Not there',
                            'Where its header is, from the start of the file. 0 for a cell the piece doesn’t have.',
                            undefined,
                            o
                        )
                    ),
                },
                ...laidOut(data, cellFields, 16 + offsets.length * 4, data.length),
            ],
            preview: {
                kind: 'stack',
                items: [
                    { title: 'Assembled', preview: { kind: 'images', frames: [assembled], transparentIndex: 0, ...palette.preview } },
                    { title: 'Each cell', preview: { kind: 'images', frames: cells.map((c) => ({ width, height, pixels: c.diamond })), transparentIndex: 0, ...palette.preview } },
                ],
            },
            links: links.list.length ? links.list : undefined,
            warnings,
        };
    },
};

export default parser;
