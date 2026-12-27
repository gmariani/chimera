import { field } from '../../core/bytes';
import type { FormatParser, Link, Preview } from '../../core/types';
import { expandPalette } from '../westwood/vga';
import { SCREEN } from './graphics-sniff';

/**
 * Dune 2000's screen backdrop (UIBB.R8 and UIBB.R16, made by Intelligent Games): the whole 640 × 400 screen, sidebar
 * and all, as a bare picture with no header. UIBB.R8 is a byte per pixel, indexes into the game's palette (PALETTE.BIN);
 * UIBB.R16 two, 5:5:5 RGB with red highest. The labeled parts of the sidebar (UI_ENG.R8, and the other languages')
 * are drawn over it. A file named .R8 or .R16 is taken for one only when it's exactly that long.
 *
 * As the files have it: drawn through PALETTE.BIN, UIBB.R8 is the same picture as UIBB.R16.
 */

const PIXELS = SCREEN.width * SCREEN.height;

/** A 5:5:5 RGB color (red highest) as 8-bit RGB, into `out` at `at`. */
export function rgb555(v: number, out: Uint8Array, at: number) {
    const five = (x: number) => (x << 3) | (x >> 2);
    out[at] = five((v >> 10) & 31);
    out[at + 1] = five((v >> 5) & 31);
    out[at + 2] = five(v & 31);
}

/** The screen as RGBA: 8-bit through `palette` (none drawn without one), or 16-bit; null when it isn't one. */
export function screenRgba(data: Uint8Array, palette: Uint8Array | null): Uint8Array | null {
    const rgba = new Uint8Array(PIXELS * 4);
    if (data.length === PIXELS * 2) {
        for (let i = 0; i < PIXELS; i++) {
            rgb555(data[i * 2] | (data[i * 2 + 1] << 8), rgba, i * 4);
            rgba[i * 4 + 3] = 255;
        }
        return rgba;
    }
    if (data.length !== PIXELS || !palette) return null;
    for (let i = 0; i < PIXELS; i++) {
        rgba.set(palette.subarray(data[i] * 3, data[i] * 3 + 3), i * 4);
        rgba[i * 4 + 3] = 255;
    }
    return rgba;
}

const ROW_NOTE: Record<number, string> = {
    8: 'A byte per pixel: a color of the game’s palette, counted from 0.',
    16: 'Two bytes per pixel: 5 bits each of red (highest), green and blue. The top bit isn’t used.',
};

const parser: FormatParser = {
    parse(data, context) {
        const bits = data.length === PIXELS ? 8 : data.length === PIXELS * 2 ? 16 : 0;
        if (!bits)
            throw new Error(
                `This isn’t Dune 2000 graphics or its screen backdrop: it’s ${data.length.toLocaleString('en-US')} bytes, not a 640 × 400 picture (${PIXELS.toLocaleString('en-US')} or ${(PIXELS * 2).toLocaleString('en-US')} bytes).`
            );
        const row = data.length / SCREEN.height;
        const links: Link[] = [];
        let preview: Preview;
        let wanted: string | undefined;
        if (bits === 8) {
            const paletteFile = context.find?.('PALETTE.BIN').find((c) => c.data.length === 768);
            if (context.find) links.push({ name: 'PALETTE.BIN', role: 'The game’s palette', source: paletteFile?.source });
            if (context.find && !paletteFile) wanted = 'Open PALETTE.BIN (in the game’s DATA\\BIN) as well, to draw it in the game’s colors.';
            preview = { kind: 'images', frames: [{ width: SCREEN.width, height: SCREEN.height, pixels: data.slice() }], ...(paletteFile ? { palette: expandPalette(paletteFile.data) } : {}) };
        } else preview = { kind: 'picture', width: SCREEN.width, height: SCREEN.height, rgba: screenRgba(data, null)! };
        return {
            title: 'Screen backdrop (Dune 2000)',
            summary: [
                ['Size', `${SCREEN.width} × ${SCREEN.height}`],
                ['Colors', bits === 8 ? '8-bit, in the game’s palette' : '16-bit (5:5:5 RGB)'],
            ],
            fields: [
                {
                    ...field(
                        'Pixels',
                        0,
                        data.length,
                        `${SCREEN.width} × ${SCREEN.height} pixels`,
                        `The whole picture, with no header before it: ${SCREEN.height} rows from the top, each ${SCREEN.width} pixels from the left.`
                    ),
                    children: Array.from({ length: SCREEN.height }, (_, y) => field(`Row ${y}`, y * row, row, `${SCREEN.width} pixels`, ROW_NOTE[bits])),
                },
            ],
            preview,
            links,
            wanted,
            warnings: [],
        };
    },
};

export default parser;
