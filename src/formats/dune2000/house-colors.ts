import { FieldReader } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { colorField, HOUSES, rgb555Hex } from './parts';
import { rgb555 } from './screen';

/**
 * Dune 2000's house colors (COLOURS.BIN, in its DATA\BIN): for each of the 8 houses (Atreides, Harkonnen, Ordos,
 * Emperor, Fremen, Smugglers, Mercenaries, Sandworm), 16 shades of 5:5:5 RGB that take the place of the palette's
 * colors 240 to 255 in what that house owns. 256 bytes.
 *
 * As OpenD2K reads it (src/formats/bintables.cpp, GPL 3; facts only) and D2kEditor (_colours.pas, MIT). Known by its
 * name: nothing in 256 bytes of colors tells it from others.
 */

const SWATCH = 16;

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 256) throw new Error(`This isn’t Dune 2000’s COLOURS.BIN: it’s ${data.length} bytes, not 256.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const high = [...Array(128).keys()].filter((i) => view.getUint16(i * 2, true) & 0x8000).length;
        if (high) warnings.push(`${high} of its colors have the top bit set, which 5:5:5 RGB doesn’t use.`);
        // A row of 16 swatches for each house.
        const [width, height] = [16 * SWATCH, 8 * SWATCH];
        const rgba = new Uint8Array(width * height * 4);
        const color = new Uint8Array(3);
        for (let h = 0; h < 8; h++)
            for (let s = 0; s < 16; s++) {
                rgb555(view.getUint16((h * 16 + s) * 2, true), color, 0);
                for (let y = 0; y < SWATCH; y++)
                    for (let x = 0; x < SWATCH; x++) {
                        const o = ((h * SWATCH + y) * width + s * SWATCH + x) * 4;
                        rgba.set(color, o);
                        rgba[o + 3] = 255;
                    }
            }
        const r = new FieldReader(data, 0);
        HOUSES.forEach((house, h) =>
            r.group(
                house,
                undefined,
                () => {
                    for (let s = 0; s < 16; s++) colorField(r, `Color ${240 + s}`, undefined, `Drawn in place of the palette’s color ${240 + s} on what this house owns.`);
                    return `${rgb555Hex(view.getUint16(h * 32, true))} to ${rgb555Hex(view.getUint16(h * 32 + 30, true))}`;
                },
                'Units and buildings are drawn once for everyone, with 16 colors kept for their owner’s. These are the shades this house gets there.'
            )
        );
        return {
            title: 'House colors (Dune 2000 COLOURS.BIN)',
            summary: [['Houses', '8, 16 shades each, for the palette’s colors 240 to 255']],
            fields: r.fields,
            preview: { kind: 'picture', width, height, rgba },
            warnings,
        };
    },
};

export default parser;
