import { field } from '../../core/bytes';
import { FieldReader, n, plural } from '../../core/field-reader';
import { pixelBuffer } from '../../core/limits';
import { maxOf } from '../../core/math';
import type { FormatParser, IndexedImage, Link, Preview } from '../../core/types';
import { expandPalette } from '../westwood/vga';
import { r8Frames, SCREEN, type R8Frame } from './graphics-sniff';
import { colorField } from './parts';
import { rgb555, screenRgba } from './screen';

/**
 * Dune 2000's graphics (.R8 and .R16, made by Intelligent Games): the terrain's tile sets (BLOX*.R8, 800 tiles of
 * 32 × 32), the units', buildings' and effects' sprites (DATA.R8), the cursors (MOUSE.R8), the sidebar's labeled parts
 * (UI_ENG.R8); each in 8-bit (.R8) and 16-bit (.R16) versions, for the game's two color modes. Entries back to back,
 * each a frame or a single zero byte: an empty entry, which still takes a frame number (Templates.bin's art tables
 * count them). A frame is a 29-byte header: its type (1, or 2: the palette of the frame before), width, height, x and y
 * (where it's drawn, from its middle), handles to its image and palette in the game's memory, bits per pixel (8: palette
 * indexes; 16: 5:5:5 RGB), a byte each for the size of the frame it's placed in, and an alignment byte. An 8-bit type 1
 * frame with a palette handle has its palette after its pixels: 8 bytes, then 256 colors of 5:5:5 RGB. The rest use the
 * game's palette (PALETTE.BIN), or the last frame's. Index 0 is drawn see-through and 1 as shadow. In UI_ENG, every
 * third entry of the first 45 has a position on the screen before it: the 15 buttons of the sidebar, each three frames
 * (shown, pressed, and what's behind it), drawn there over the screen's backdrop (UIBB.R8, read by screen.ts).
 *
 * The frames as OpenRA reads them (its D2k mod's R8Loader.cs, GPL 3; facts only, no code taken); empty entries, the
 * palette only after 8-bit frames, and the positions as D2kEditor reads them (_resourcefile.pas, MIT) and OpenD2K
 * documents them (docs/formats.md, GPL 3; facts only). Checked against all 18 such files of Dune 2000, which it reads to
 * their last byte. The 16-bit tile sets aren't conversions of the 8-bit ones: drawn through PALETTE.BIN, the 8-bit tiles
 * agree with their 16-bit twins on average (to within a level in each channel), but pixel by pixel only as closely as a
 * 256-color copy of the same art can.
 */

/** Frames drawn on a sheet, at most. */
const MOST_ON_SHEET = 1024;
/** How wide the sheet is drawn (unless a frame is wider), and the space between frames on it. */
const SHEET_WIDTH = 1024;
const GAP = 2;
/** Frames listed in the structure, at most. */
const MOST_FIELDS = 5000;

/** Palettes shown color by color, at most: DATA.R8 has hundreds, and each is 256 fields. */
const MOST_PALETTES = 16;

/** Where the tool that made the file had a part in memory. */
const HANDLE = { hex: true };

/** A frame's header, pixels and palette, as fields; `colors` when its palette's are listed one by one. */
function frameField(r: FieldReader, f: R8Frame, i: number, colors: boolean): void {
    r.at = f.at;
    r.group(
        `Frame ${n(i)}`,
        undefined,
        () => {
            r.group(
                'Header',
                'TR16EntryHeader',
                () => {
                    r.pick(
                        'Type',
                        'EntryType',
                        1,
                        { 1: 'Its own palette, or the game’s', 2: 'The palette of the frame before' },
                        'Which palette its pixels use. A frame of the first type has one of its own when its palette handle isn’t 0.'
                    );
                    r.i32('Width', 'ImageWidth', { show: (v) => plural(v, 'pixel'), note: 'How wide the picture is.' });
                    r.i32('Height', 'ImageHeight', { show: (v) => plural(v, 'pixel'), note: 'How tall the picture is.' });
                    r.i32('Middle, across', 'ImageOffsetX', {
                        show: (v) => plural(v, 'pixel'),
                        note: 'Which point of the picture is put on the thing’s place in the game: how far right of its left edge.',
                    });
                    r.i32('Middle, down', 'ImageOffsetY', { show: (v) => plural(v, 'pixel'), note: 'The same point’s distance down from the picture’s top edge.' });
                    r.u32('Image handle', 'ImageHandle', { ...HANDLE, note: 'Where the tool that made the file had the picture in memory. It means nothing here.' });
                    r.u32('Palette handle', 'PaletteHandle', {
                        ...HANDLE,
                        note:
                            f.bits === 8
                                ? 'Where that tool had the palette in memory. All that matters is whether it’s 0: when it isn’t, a frame of type 1 has its palette after its pixels.'
                                : 'Where that tool had a palette in memory. A 16-bit frame has none in the file, whatever this says.',
                    });
                    r.pick('Bits per pixel', 'BitsPerPixel', 1, { 8: '8: each pixel is a color of the palette', 16: '16: each pixel is a color itself' }, 'How many bits each pixel takes.');
                    r.u8('Frame height', 'FrameHeight', { show: (v) => plural(v, 'pixel'), note: 'How tall the whole frame is that the picture was cut from.' });
                    r.u8('Frame width', 'FrameWidth', { show: (v) => plural(v, 'pixel'), note: 'How wide that whole frame is.' });
                    r.u8('Alignment', 'Alignment', { note: 'How the tool that made the file lined up its rows in memory. The rows in the file have nothing between them.' });
                    return `${f.width} × ${f.height}`;
                },
                'What the picture is like, and how to draw it. 29 bytes.'
            );
            r.bytes(
                'Pixels',
                undefined,
                f.paletteAt - r.at,
                f.bits === 8
                    ? 'The picture, row by row from the top, a byte per pixel: a color of the palette. 0 is see-through and 1 is a shadow.'
                    : 'The picture, row by row from the top, two bytes per pixel: 5 bits each of red (highest), green and blue.'
            );
            if (f.paletteAt < f.end)
                r.group(
                    'Palette',
                    'TR16Palette',
                    () => {
                        r.u32('Memory', 'Memory', { ...HANDLE, note: 'Left over from the tool that made the file. It means nothing here.' });
                        r.u32('Handle', 'PaletteHandle2', { ...HANDLE, note: 'Left over in the same way.' });
                        if (colors)
                            r.group(
                                'Colors',
                                'Colors',
                                () => {
                                    for (let k = 0; k < 256; k++)
                                        colorField(
                                            r,
                                            `Color ${k}`,
                                            undefined,
                                            k === 0
                                                ? 'Never seen: pixels of 0 are see-through.'
                                                : k === 1
                                                  ? 'Never seen: pixels of 1 are drawn as a shadow.'
                                                  : 'A color of 16 bits: 5 each of red, green and blue, and one that isn’t used.'
                                        );
                                    return '256 colors';
                                },
                                'The colors the picture’s pixels name, by number.'
                            );
                        else
                            r.push(
                                field('Colors', r.at, 512, '256 colors', 'Two bytes each: 5 bits of red (highest), green and blue. Only the first palettes are listed color by color here.', 'Colors')
                            );
                        r.at = f.end;
                        return '256 colors';
                    },
                    'The frame’s own colors. The frames after it can use them too, by their type.'
                );
            return `${f.width} × ${f.height}, ${f.bits}-bit${f.paletteAt < f.end ? ', with a palette' : f.type === 2 ? ', the last palette' : ''}`;
        },
        'One picture: a header, then its pixels, and its palette if it has one.'
    );
}

const parser: FormatParser = {
    parse(data, context) {
        const frames = r8Frames(data);
        if (!frames) throw new Error('This isn’t Dune 2000 graphics: its frames’ headers aren’t, or they don’t take the whole file.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const u16 = (at: number) => view.getUint16(at, true);

        // Each frame's palette: its own, the last one's (type 2), or none (the game's).
        const palettes: (Uint8Array | null)[] = [];
        let last: Uint8Array | null = null;
        let orphans = 0;
        for (const f of frames) {
            if (f.paletteAt < f.end) {
                last = new Uint8Array(768);
                for (let i = 0; i < 256; i++) rgb555(u16(f.paletteAt + 8 + i * 2), last, i * 3);
                palettes.push(last);
            } else if (f.type === 2) {
                if (!last) orphans++;
                palettes.push(last);
            } else palettes.push(null);
        }
        if (orphans)
            warnings.push(
                `${orphans.toLocaleString('en-US')} ${orphans === 1 ? 'frame takes' : 'frames take'} the palette of a frame before, but none before ${orphans === 1 ? 'it has' : 'them has'} one.`
            );

        // The game's palette, for frames with none of their own.
        const links: Link[] = [];
        const needsGame = frames.some((f, i) => f.bits === 8 && !palettes[i]);
        const gameFile = needsGame ? context.find?.('PALETTE.BIN').find((c) => c.data.length === 768) : undefined;
        if (needsGame && context.find) links.push({ name: 'PALETTE.BIN', role: 'The game’s palette', source: gameFile?.source });
        const game = gameFile ? expandPalette(gameFile.data) : null;

        // A frame into an RGBA picture at (ox, oy): index 0 see-through, 1 shadow, 16-bit as it is.
        const gray = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3));
        const drawFrame = (f: R8Frame, index: number, rgba: Uint8Array, width: number, height: number, ox: number, oy: number) => {
            const palette = palettes[index] ?? game ?? gray;
            for (let y = 0; y < f.height; y++)
                for (let x = 0; x < f.width; x++) {
                    if (ox + x < 0 || oy + y < 0 || ox + x >= width || oy + y >= height) continue;
                    const o = ((oy + y) * width + ox + x) * 4;
                    if (f.bits === 16) {
                        rgb555(u16(f.pixelsAt + (y * f.width + x) * 2), rgba, o);
                        rgba[o + 3] = 255;
                    } else {
                        const i = data[f.pixelsAt + y * f.width + x];
                        if (i === 0) continue;
                        if (i === 1) {
                            // Shadow: darkened over what's there, or black at 140 over nothing.
                            if (rgba[o + 3]) for (let k = 0; k < 3; k++) rgba[o + k] = Math.round((rgba[o + k] * 115) / 255);
                            else rgba.set([0, 0, 0, 140], o);
                            continue;
                        }
                        rgba.set(palette.subarray(i * 3, i * 3 + 3), o);
                        rgba[o + 3] = 255;
                    }
                }
        };

        // The preview: frames in the game's palette as sprites, when that's all they are; otherwise a sheet in color.
        let preview: Preview;
        const plainIndexed = frames.every((f, i) => f.bits === 8 && !palettes[i]);
        if (plainIndexed) {
            // An empty entry as a see-through pixel, so each frame keeps its number.
            const images: IndexedImage[] = frames.map((f) =>
                f.type ? { width: f.width, height: f.height, pixels: data.slice(f.pixelsAt, f.paletteAt) } : { width: 1, height: 1, pixels: new Uint8Array(1) }
            );
            preview = { kind: 'images', frames: images, ...(game ? { palette: game } : {}), transparentIndex: 0, shadowIndex: 1 };
        } else {
            const shown = frames
                .slice(0, MOST_ON_SHEET)
                .map((f, index) => ({ ...f, index }))
                .filter((f) => f.width && f.height);
            // In rows, left to right, each row as tall as its tallest frame: sizes vary from a cursor to a building.
            const widths = shown.map((f) => f.width);
            const width = Math.max(
                1,
                maxOf(widths),
                Math.min(
                    SHEET_WIDTH,
                    widths.reduce((sum, w) => sum + w + GAP, -GAP)
                )
            );
            const places: [number, number][] = [];
            let [left, top, rowHeight] = [0, 0, 0];
            for (const f of shown) {
                if (left && left + f.width > width) [left, top, rowHeight] = [0, top + rowHeight + GAP, 0];
                places.push([left, top]);
                left += f.width + GAP;
                rowHeight = Math.max(rowHeight, f.height);
            }
            const height = Math.max(1, top + rowHeight);
            const rgba = pixelBuffer(width, height, 4, 'The sheet');
            shown.forEach((f, k) => drawFrame(f, f.index, rgba, width, height, places[k][0], places[k][1]));
            preview = { kind: 'picture', width, height, rgba };
        }

        // The sidebar's labeled parts (UI_ENG) are placed on the screen: the first frame after each position drawn there,
        // over the screen's backdrop (UIBB, of as many bits) when it's among the files in use.
        const placed = frames.map((f, index) => ({ f, index })).filter(({ f }) => f.position);
        let backdrop: Uint8Array | null = null;
        if (placed.length) {
            const name = /\.r16$/i.test(context.name ?? '') ? 'UIBB.R16' : 'UIBB.R8';
            const file = context.find?.(name)[0];
            if (context.find) links.push({ name, role: 'The screen it’s drawn over', source: file?.source });
            backdrop = file ? screenRgba(file.data, game) : null;
            const screen = backdrop ?? new Uint8Array(SCREEN.width * SCREEN.height * 4);
            for (const { f, index } of placed) drawFrame(f, index, screen, SCREEN.width, SCREEN.height, f.position!.x, f.position!.y);
            preview = {
                kind: 'stack',
                items: [
                    { title: 'On the screen', preview: { kind: 'picture', width: SCREEN.width, height: SCREEN.height, rgba: screen } },
                    { title: 'Every frame', preview },
                ],
            };
        }

        // Each entry; runs of empty ones together.
        const r = new FieldReader(data, 0);
        const shownFields = Math.min(frames.length, MOST_FIELDS);
        let palettesShown = 0;
        for (let i = 0; i < shownFields; i++) {
            const f = frames[i];
            if (f.position) {
                r.at = f.position.at;
                r.group(
                    'Position',
                    undefined,
                    () => {
                        r.u32('Across', undefined, { show: (v) => plural(v, 'pixel'), note: 'From the left edge of the screen.' });
                        r.u32('Down', undefined, { show: (v) => plural(v, 'pixel'), note: 'From the top of the screen.' });
                        return `${f.position!.x}, ${f.position!.y}`;
                    },
                    'Where on the 640 × 400 screen one of the sidebar’s buttons goes. The three frames after it (shown, pressed, and what’s behind it) are drawn there.'
                );
            }
            if (!f.type) {
                let j = i;
                while (j + 1 < shownFields && !frames[j + 1].type && !frames[j + 1].position) j++;
                const count = j - i + 1;
                r.push(
                    field(
                        count === 1 ? `Frame ${n(i)}` : `Frames ${n(i)}–${n(j)}`,
                        f.at,
                        count,
                        count === 1 ? 'Empty' : `${n(count)} empty`,
                        `${count === 1 ? 'A single zero byte, with no picture. It' : 'A zero byte each, with no picture. Each'} draws nothing, but takes a frame number, which Templates.bin counts.`
                    )
                );
                i = j;
                continue;
            }
            frameField(r, f, i, f.paletteAt < f.end && palettesShown++ < MOST_PALETTES);
        }
        if (frames.length > MOST_FIELDS) {
            const from = frames[MOST_FIELDS].position?.at ?? frames[MOST_FIELDS].at;
            r.push(
                field(
                    'More frames',
                    from,
                    data.length - from,
                    `${n(frames.length - MOST_FIELDS)} more`,
                    `Only the first ${n(MOST_FIELDS)} are listed one by one here. The rest are laid out the same way.`
                )
            );
        }

        const drawn = frames.filter((f) => f.type);
        const emptyCount = frames.length - drawn.length;
        const sizes = new Set(drawn.map((f) => `${f.width} × ${f.height}`));
        const own = frames.filter((f) => f.paletteAt < f.end).length;
        const sixteen = frames.filter((f) => f.bits === 16).length;
        return {
            title: 'Graphics (Dune 2000)',
            summary: [
                ['Frames', `${frames.length.toLocaleString('en-US')}${emptyCount ? `, ${emptyCount.toLocaleString('en-US')} of them empty` : ''}`],
                ...(placed.length
                    ? [
                          ['Placed', `${placed.length.toLocaleString('en-US')} ${placed.length === 1 ? 'position' : 'positions'} on the screen${backdrop ? ', drawn over its backdrop' : ''}`] as [
                              string,
                              string,
                          ],
                      ]
                    : []),
                ['Sizes', sizes.size === 1 ? [...sizes][0] : `${sizes.size.toLocaleString('en-US')} different`],
                ['Colors', sixteen === drawn.length ? '16-bit (5:5:5 RGB)' : sixteen ? `8-bit, and ${sixteen.toLocaleString('en-US')} ${sixteen === 1 ? 'frame' : 'frames'} 16-bit` : '8-bit'],
                [
                    'Palettes',
                    own
                        ? `${own.toLocaleString('en-US')} ${own === 1 ? 'frame brings its' : 'frames bring their'} own`
                        : !needsGame
                          ? 'none needed: its colors are in its pixels'
                          : 'none of their own: the game’s',
                ],
                ...(!plainIndexed && frames.length > MOST_ON_SHEET ? [['On the sheet', `the first ${MOST_ON_SHEET.toLocaleString('en-US')} frames`] as [string, string]] : []),
            ],
            fields: r.fields,
            preview,
            wanted: needsGame && !game && context.find ? 'Open PALETTE.BIN (in the game’s DATA\\BIN) as well, to draw it in the game’s colors.' : undefined,
            links,
            warnings,
            end: frames[frames.length - 1].end,
        };
    },
};

export default parser;
