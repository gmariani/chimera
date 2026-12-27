import { field } from '../../core/bytes';
import type { Field, FormatParser, IndexedImage } from '../../core/types';

/**
 * Color remap tables (.mrf) from TD's theater archives, which the game builds
 * from the theater's palette (DISPLAY.CPP, Init_Theater). The name is the
 * theater's first letter and what the table is for: TGREEN.MRF.
 *
 * A fading table is 256 bytes: the color to draw in place of each color. A
 * translucency table is 256 bytes saying which of the tables after it each
 * color uses (0xFF: none, it's drawn as it is), then one 256-byte table per
 * translucent color: what each color behind it turns into.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_Fading_Table.
 */

const PURPOSES: Record<string, string> = {
    GREEN: 'Every color faded toward green',
    YELLOW: 'Every color faded toward yellow',
    RED: 'Every color faded toward red',
    SHADE: 'Every color darkened',
    LIGHT: 'Every color lightened',
    MOUSE: 'Translucent colors for the mouse cursor',
    TRANS: 'Translucent colors for effects',
    WHITE: 'Translucent white',
    SHADOW: 'Shadows',
    UNITS: 'Unit shadows',
    CLOCK: "The sidebar's build clock",
};
const THEATERS: Record<string, string> = { T: 'Temperate', D: 'Desert', W: 'Winter', J: 'Jungle' };

const SWATCH = 8;

/** A table as a 16 × 16 grid of swatches: for each color, the one it becomes. */
export function swatches(table: ArrayLike<number>): IndexedImage {
    const size = 16 * SWATCH;
    const pixels = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) pixels[y * size + x] = table[Math.floor(y / SWATCH) * 16 + Math.floor(x / SWATCH)];
    return { width: size, height: size, pixels };
}

const identity = Array.from({ length: 256 }, (_, i) => i);

const parser: FormatParser = {
    parse(data, context) {
        const count = Math.floor(data.length / 256);
        if (count === 0) throw new Error('A remap table is 256 bytes; this is shorter.');
        const warnings = data.length % 256 ? [`${data.length % 256} bytes after the last whole table.`] : [];
        const stem = context.name?.replace(/\.[^.]+$/, '').toUpperCase() ?? '';
        const purpose = PURPOSES[stem.slice(1)];
        const theater = purpose ? THEATERS[stem[0]] : undefined;
        const tables = Array.from({ length: count }, (_, i) => data.subarray(i * 256, (i + 1) * 256));
        const summary: [string, string][] = [];
        if (purpose) summary.push(['For', purpose]);
        if (theater) summary.push(['Theater', theater]);

        let fields: Field[];
        let frames: IndexedImage[];
        if (count === 1) {
            summary.push(['Kind', 'Fading: each color is replaced by another']);
            fields = [
                {
                    ...field('Remap', 0, 256, '256 colors', 'For each color of the palette, the one drawn in its place.'),
                    children: identity.map((i) => field(`Color ${i}`, i, 1, data[i] === i ? `${i}: kept` : data[i], `What’s drawn where the screen has color ${i}.`, undefined, data[i])),
                },
            ];
            frames = [swatches(identity), swatches(data)];
        } else {
            const [selector, ...blends] = tables;
            const users = blends.map((_, t) => identity.filter((c) => selector[c] === t));
            summary.push(['Kind', 'Translucency: colors that let the one behind show through'], ['Translucent colors', String(identity.filter((c) => selector[c] !== 0xff).length)]);
            fields = [
                {
                    name: 'Which table each color uses',
                    offset: 0,
                    length: 256,
                    value: '256 colors',
                    note: 'For each color of a picture, which of the tables after this one it’s drawn with. Most have none, and are drawn as they are.',
                    children: identity.map((i) =>
                        field(
                            `Color ${i}`,
                            i,
                            1,
                            selector[i] === 0xff ? 'None' : `Table ${selector[i] + 1}`,
                            selector[i] === 0xff ? 'Drawn as it is.' : 'Not drawn itself: it changes the color already on the screen, through this table.',
                            undefined,
                            selector[i]
                        )
                    ),
                },
                ...blends.map((t, i) => ({
                    name: `Table ${i + 1}`,
                    offset: (i + 1) * 256,
                    length: 256,
                    value: users[i].length ? `for color ${users[i].join(', ')}` : 'unused',
                    note: 'For each color already on the screen, what it turns into.',
                    children: identity.map((c) => field(`Color ${c} behind`, (i + 1) * 256 + c, 1, t[c] === c ? `${c}: kept` : t[c], `What color ${c} on the screen turns into.`, undefined, t[c])),
                })),
            ];
            frames = [swatches(identity), ...blends.map((t) => swatches(t))];
        }

        if (data.length % 256) fields.push(field('Left over', count * 256, data.length % 256, `${data.length % 256} bytes`, 'Less than a whole table.'));

        return {
            title: 'Color remap tables (MRF)',
            summary: [...summary, ['Tables', String(count)], ['Preview', "The palette, then each table applied to it; pick the theater's palette"]],
            fields,
            preview: { kind: 'images', frames },
            warnings,
        };
    },
};

export default parser;
