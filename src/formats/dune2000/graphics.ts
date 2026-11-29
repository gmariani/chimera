import { bytesLabel, field } from '../../core/bytes';
import { pixelBuffer } from '../../core/limits';
import { maxOf } from '../../core/math';
import type { Field, FormatParser, IndexedImage, Link, Preview } from '../../core/types';
import { expandPalette } from '../westwood/vga';
import { r8Frames, type R8Frame } from './graphics-sniff';

/**
 * Dune 2000's graphics (.R8 and .R16, made by Intelligent Games): the terrain's tile sets (BLOX*.R8, 800 tiles of
 * 32 × 32), the units', buildings' and effects' sprites (DATA.R8), the cursors (MOUSE.R8); each in 8-bit (.R8) and
 * 16-bit (.R16) versions, for the game's two color modes. Frames back to back, some after a run of zeros, each a
 * 29-byte header: its type (1, or 2: the palette of the frame before), width, height, x and y (where it's drawn, from
 * its middle), handles to its image and palette in the game's memory, bits a pixel (8: palette indexes; 16: 5:5:5 RGB),
 * a byte each for the size of the frame it's placed in, and an alignment byte. A type 1 frame with a palette handle has
 * its palette after its pixels: 8 bytes, then 256 colors of 5:5:5 RGB. The rest use the game's palette (PALETTE.BIN),
 * or the last frame's. Index 0 is drawn see-through and 1 as shadow.
 *
 * As OpenRA reads them (its D2k mod's R8Loader.cs, GPL 3; facts only, no code taken); checked against all 16 such files
 * of Dune 2000, which it reads to their last byte. UIBB.R8 and UI_ENG.R8 aren't laid out this way. The 16-bit tile sets
 * aren't conversions of the 8-bit ones: drawn through PALETTE.BIN, the 8-bit tiles agree with their 16-bit twins on
 * average (to within a level in each channel), but pixel by pixel only as closely as a 256-color copy of the same art can.
 */

/** Frames drawn on a sheet, at most. */
const MOST_ON_SHEET = 1024;
/** How wide the sheet is drawn (unless a frame is wider), and the space between frames on it. */
const SHEET_WIDTH = 1024;
const GAP = 2;
/** Frames listed in the structure, at most. */
const MOST_FIELDS = 5000;

/** A 5:5:5 RGB color (red highest) as 8-bit RGB, into `out` at `at`. */
function rgb555(v: number, out: Uint8Array, at: number) {
    const five = (x: number) => (x << 3) | (x >> 2);
    out[at] = five((v >> 10) & 31);
    out[at + 1] = five((v >> 5) & 31);
    out[at + 2] = five(v & 31);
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

        // The preview: frames in the game's palette as sprites, when that's all they are; otherwise a sheet in color.
        let preview: Preview;
        const plainIndexed = frames.every((f, i) => f.bits === 8 && !palettes[i]);
        if (plainIndexed) {
            const images: IndexedImage[] = frames.map((f) => ({ width: f.width, height: f.height, pixels: data.slice(f.pixelsAt, f.paletteAt) }));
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
            const gray = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3));
            shown.forEach((f, n) => {
                const [ox, oy] = places[n];
                const palette = palettes[f.index] ?? game ?? gray;
                for (let y = 0; y < f.height; y++)
                    for (let x = 0; x < f.width; x++) {
                        const o = ((oy + y) * width + ox + x) * 4;
                        if (f.bits === 16) {
                            rgb555(u16(f.pixelsAt + (y * f.width + x) * 2), rgba, o);
                            rgba[o + 3] = 255;
                        } else {
                            const index = data[f.pixelsAt + y * f.width + x];
                            if (index === 0) continue;
                            rgba.set(index === 1 ? [0, 0, 0] : palette.subarray(index * 3, index * 3 + 3), o);
                            rgba[o + 3] = index === 1 ? 140 : 255;
                        }
                    }
            });
            preview = { kind: 'picture', width, height, rgba };
        }

        const fields: Field[] = frames.slice(0, MOST_FIELDS).flatMap((f: R8Frame, i): Field[] => {
            const h = f.at;
            const out: Field[] = [];
            if (f.at > f.paddingAt) out.push(field('Zeros', f.paddingAt, f.at - f.paddingAt, bytesLabel(f.at - f.paddingAt), 'Between frames: the game skips them.'));
            out.push({
                name: `Frame ${i}`,
                offset: f.at,
                length: f.end - f.at,
                value: `${f.width} × ${f.height}, ${f.bits}-bit${f.paletteAt < f.end ? ', with a palette' : f.type === 2 ? ', the last palette' : ''}`,
                children: [
                    field('Type', h, 1, f.type, '1: its own palette, if it has a handle to one; 2: the palette of the frame before.'),
                    field('Width', h + 1, 4, f.width),
                    field('Height', h + 5, 4, f.height),
                    field('X', h + 9, 4, f.x, 'Where it’s drawn: its middle, less this.'),
                    field('Y', h + 13, 4, f.y),
                    field('Image handle', h + 17, 4, `0x${f.imageHandle.toString(16)}`, 'Where the tool that made it kept it in memory: means nothing here.'),
                    field('Palette handle', h + 21, 4, `0x${(f.paletteHandle >>> 0).toString(16)}`, 'Not 0: a palette follows its pixels (in a type 1 frame).'),
                    field('Bits a pixel', h + 25, 1, f.bits, '8: indexes into a palette; 16: 5:5:5 RGB.'),
                    field('Frame height', h + 26, 1, f.frameHeight, 'The size of the frame it’s placed in.'),
                    field('Frame width', h + 27, 1, f.frameWidth),
                    field('Alignment', h + 28, 1),
                    ...(f.paletteAt > f.pixelsAt ? [field('Pixels', f.pixelsAt, f.paletteAt - f.pixelsAt, bytesLabel(f.paletteAt - f.pixelsAt))] : []),
                    ...(f.paletteAt < f.end
                        ? [{ name: 'Palette', offset: f.paletteAt, length: 520, children: [field('Header', f.paletteAt, 8), field('Colors', f.paletteAt + 8, 512, '256, 5:5:5 RGB')] }]
                        : []),
                ],
            });
            return out;
        });
        if (frames.length > MOST_FIELDS) {
            const from = frames[MOST_FIELDS].paddingAt;
            fields.push(field('More frames', from, data.length - from, `${(frames.length - MOST_FIELDS).toLocaleString('en-US')} more`));
        }

        const sizes = new Set(frames.map((f) => `${f.width} × ${f.height}`));
        const own = frames.filter((f) => f.paletteAt < f.end).length;
        const sixteen = frames.filter((f) => f.bits === 16).length;
        return {
            title: 'Graphics (Dune 2000)',
            summary: [
                ['Frames', frames.length.toLocaleString('en-US')],
                ['Sizes', sizes.size === 1 ? [...sizes][0] : `${sizes.size.toLocaleString('en-US')} different`],
                ['Colors', sixteen === frames.length ? '16-bit (5:5:5 RGB)' : sixteen ? `8-bit, and ${sixteen.toLocaleString('en-US')} ${sixteen === 1 ? 'frame' : 'frames'} 16-bit` : '8-bit'],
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
            fields,
            preview,
            wanted: needsGame && !game && context.find ? 'Open PALETTE.BIN (in the game’s DATA\\BIN) as well, to draw it in the game’s colors.' : undefined,
            links,
            warnings,
            end: frames[frames.length - 1].end,
        };
    },
};

export default parser;
