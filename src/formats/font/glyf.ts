import { bytesLabel } from '../../core/bytes';
import type { Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { glyphLabel, type Font, type TableReader } from './context';
import type { PathCommand } from './raster';
import { character, h, n, notBrokenDown, plural, units, type Table } from './table';

/**
 * TrueType outlines (the glyf table, found through loca). A simple glyph is
 * contours of points, each on or off the curve; two off-curve points in a row
 * have an on-curve point implied halfway between them. A composite glyph is
 * other glyphs, each moved (and maybe scaled).
 */
/** Path commands one glyph may make, at most: real glyphs have hundreds, but a composite glyph that uses itself, several times at every level, multiplies to billions. */
export const MOST_COMMANDS = 20_000;

export function trueTypeGlyph(data: Uint8Array, glyf: number, loca: number[], index: number, depth = 0, left = { commands: MOST_COMMANDS }): PathCommand[] {
    const start = loca[index];
    const end = loca[index + 1];
    if (start === undefined || end === undefined || end <= start || depth > 8) return [];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let at = glyf + start;
    const contours = view.getInt16(at);
    at += 10;

    if (contours < 0) {
        // Composite: each part's flags, glyph, offset (or point numbers to match), and scale.
        const path: PathCommand[] = [];
        for (let more = true; more;) {
            const flags = view.getUint16(at);
            const part = view.getUint16(at + 2);
            at += 4;
            const words = flags & 1;
            const [dx, dy] = words ? [view.getInt16(at), view.getInt16(at + 2)] : [view.getInt8(at), view.getInt8(at + 1)];
            at += words ? 4 : 2;
            let [a, b, c, d] = [1, 0, 0, 1];
            const f2dot14 = (o: number) => view.getInt16(o) / 16384;
            if (flags & 0x08) {
                a = d = f2dot14(at);
                at += 2;
            } else if (flags & 0x40) {
                a = f2dot14(at);
                d = f2dot14(at + 2);
                at += 4;
            } else if (flags & 0x80) {
                a = f2dot14(at);
                b = f2dot14(at + 2);
                c = f2dot14(at + 4);
                d = f2dot14(at + 6);
                at += 8;
            }
            // Offsets as point numbers (bit 1 clear) are rare; they're taken as no offset.
            const [ox, oy] = flags & 0x02 ? [dx, dy] : [0, 0];
            const map = (x: number, y: number): [number, number] => [x * a + y * c + ox, x * b + y * d + oy];
            const commands = trueTypeGlyph(data, glyf, loca, part, depth + 1, left);
            left.commands -= commands.length;
            if (left.commands < 0) throw new Error(`Its parts make more than ${MOST_COMMANDS.toLocaleString('en-US')} lines and curves, more than any real glyph.`);
            for (const cmd of commands) {
                if (cmd[0] === 'Z') path.push(cmd);
                else if (cmd[0] === 'Q') path.push(['Q', ...map(cmd[1], cmd[2]), ...map(cmd[3], cmd[4])]);
                else if (cmd[0] === 'M' || cmd[0] === 'L') path.push([cmd[0], ...map(cmd[1], cmd[2])]);
            }
            more = (flags & 0x20) !== 0;
        }
        return path;
    }

    const ends = Array.from({ length: contours }, (_, i) => view.getUint16(at + i * 2));
    // Each contour ends after the one before: ends that go back would have contours share points, over and over.
    if (ends.some((e, i) => i && e <= ends[i - 1])) throw new Error('Its contour ends don’t increase.');
    at += contours * 2;
    at += 2 + view.getUint16(at); // the instructions
    const count = contours ? ends[contours - 1] + 1 : 0;
    if (count > MOST_COMMANDS) throw new Error(`It has ${count.toLocaleString('en-US')} points, more than any real glyph.`);
    const flags = new Uint8Array(count);
    for (let i = 0; i < count;) {
        const f = data[at++];
        flags[i++] = f;
        if (f & 0x08) for (let r = data[at++]; r > 0 && i < count; r--) flags[i++] = f;
    }
    /** Coordinates: a byte (with its sign in the flags), the same as the last, or a 16-bit delta. */
    const coords = (short: number, same: number) => {
        const out = new Array<number>(count);
        let v = 0;
        for (let i = 0; i < count; i++) {
            const f = flags[i];
            if (f & short) v += f & same ? data[at++] : -data[at++];
            else if (!(f & same)) {
                v += view.getInt16(at);
                at += 2;
            }
            out[i] = v;
        }
        return out;
    };
    const xs = coords(0x02, 0x10);
    const ys = coords(0x04, 0x20);

    const path: PathCommand[] = [];
    let first = 0;
    for (const last of ends) {
        const points = Array.from({ length: last - first + 1 }, (_, k) => ({ x: xs[first + k], y: ys[first + k], on: (flags[first + k] & 1) === 1 }));
        first = last + 1;
        if (!points.length) continue;
        // Start on an on-curve point (or halfway between the first two off-curve ones).
        const startAt = points.findIndex((p) => p.on);
        const begin = startAt >= 0 ? points[startAt] : { x: (points[0].x + points[points.length - 1].x) / 2, y: (points[0].y + points[points.length - 1].y) / 2, on: true };
        const ordered = startAt >= 0 ? [...points.slice(startAt + 1), ...points.slice(0, startAt)] : points;
        path.push(['M', begin.x, begin.y]);
        let control: { x: number; y: number } | null = null;
        for (const p of [...ordered, begin]) {
            if (p.on) {
                path.push(control ? ['Q', control.x, control.y, p.x, p.y] : ['L', p.x, p.y]);
                control = null;
            } else if (control) {
                const mid = { x: (control.x + p.x) / 2, y: (control.y + p.y) / 2 };
                path.push(['Q', control.x, control.y, mid.x, mid.y]);
                control = p;
            } else {
                control = p;
            }
        }
        path.push(['Z']);
    }
    return path;
}

const COMPONENT_FLAGS: Flag[] = [
    [0x0001, 'Offsets are words', 'ARG_1_AND_2_ARE_WORDS', 'Its two arguments are 16-bit; otherwise 8-bit.'],
    [0x0002, 'Offsets are x and y', 'ARGS_ARE_XY_VALUES', 'Its arguments are how far to move the part; otherwise they’re point numbers to line up, one of this glyph and one of the part.'],
    [0x0004, 'Round to the grid', 'ROUND_XY_TO_GRID', 'Its offset is rounded to whole pixels when hinting.'],
    [0x0008, 'One scale', 'WE_HAVE_A_SCALE', 'The part is scaled the same both ways, by one number that follows.'],
    [0x0020, 'More parts', 'MORE_COMPONENTS', 'Another part follows this one.'],
    [0x0040, 'Scale across and up', 'WE_HAVE_AN_X_AND_Y_SCALE', 'The part is scaled across and up by two numbers that follow.'],
    [0x0080, 'Two-by-two matrix', 'WE_HAVE_A_TWO_BY_TWO', 'The part is transformed by four numbers that follow: it can be rotated or slanted too.'],
    [0x0100, 'Instructions follow', 'WE_HAVE_INSTRUCTIONS', 'Hinting instructions for the whole glyph follow its last part.'],
    [0x0200, 'Use its metrics', 'USE_MY_METRICS', 'The glyph takes this part’s advance width and side bearing.'],
    [0x0400, 'Overlapping', 'OVERLAP_COMPOUND', 'The parts overlap (only a hint, for some rasterizers).'],
    [0x0800, 'Offset is scaled', 'SCALED_COMPONENT_OFFSET', 'The offset is scaled with the part (Apple’s way).'],
    [0x1000, 'Offset isn’t scaled', 'UNSCALED_COMPONENT_OFFSET', 'The offset isn’t scaled with the part (Microsoft’s way).'],
];

/** The fields of one glyph's data, `size` bytes at `o` of the glyf table. */
function glyphFields(t: Table, o: number, size: number, font: Font, problems: { past: number; parts: number; order: number }): Field[] {
    const contours = t.i16(o);
    const fields: Field[] = [
        t.f(
            'Contours',
            o,
            2,
            contours < 0 ? 'composite (made of other glyphs)' : n(contours),
            'How many closed outlines the glyph has; −1 for a glyph made of other glyphs.',
            'numberOfContours',
            contours
        ),
        t.f('Left edge', o + 2, 2, units(t.i16(o + 2)), 'The smallest x of its outline: with the next three, the box it fits in.', 'xMin'),
        t.f('Bottom edge', o + 4, 2, units(t.i16(o + 4)), 'The smallest y of its outline.', 'yMin'),
        t.f('Right edge', o + 6, 2, units(t.i16(o + 6)), 'The largest x of its outline.', 'xMax'),
        t.f('Top edge', o + 8, 2, units(t.i16(o + 8)), 'The largest y of its outline.', 'yMax'),
    ];
    let at = o + 10;
    const instructions = (term: string) => {
        const len = t.u16(at);
        fields.push(t.f('Instructions length', at, 2, bytesLabel(len), 'How many bytes of hinting instructions follow.', term));
        if (len)
            fields.push(t.blob('Instructions', at + 2, len, 'TrueType hinting: a program the rasterizer runs to fit the outline to the pixel grid at small sizes (not listed here).', 'instructions'));
        at += 2 + len;
    };
    if (contours < 0) {
        for (let k = 0, more = true; more; k++) {
            const start = at;
            const flags = t.u16(at);
            const part = t.u16(at + 2);
            if (part >= font.glyphCount) problems.parts++;
            const words = flags & 1;
            const children: Field[] = [
                flagsField('Flags', t.at + at, 2, flags, COMPONENT_FLAGS, 'How the part is placed, and what follows it.', 'flags', false),
                t.f('Glyph', at + 2, 2, glyphLabel(font, part), 'The glyph used as this part.', 'glyphIndex', part),
            ];
            at += 4;
            const arg = (name: string, term: string) => {
                const v = words ? (flags & 2 ? t.i16(at) : t.u16(at)) : flags & 2 ? t.i8(at) : t.u8(at);
                children.push(t.f(name, at, words ? 2 : 1, flags & 2 ? units(v) : `point ${v}`, undefined, term, v));
                at += words ? 2 : 1;
            };
            arg(flags & 2 ? 'Offset across' : 'Point in this glyph', 'argument1');
            arg(flags & 2 ? 'Offset up' : 'Point in the part', 'argument2');
            const scale = (name: string, term: string) => {
                children.push(t.f(name, at, 2, t.f2dot14(at), 'A 2.14 fixed-point number: 1 is no change.', term, h(t.u16(at), 4)));
                at += 2;
            };
            if (flags & 0x08) scale('Scale', 'scale');
            else if (flags & 0x40) {
                scale('Scale across', 'xscale');
                scale('Scale up', 'yscale');
            } else if (flags & 0x80) {
                scale('Scale across', 'xscale');
                scale('Across, from y', 'scale01');
                scale('Up, from x', 'scale10');
                scale('Scale up', 'yscale');
            }
            fields.push({ ...t.f(`Part ${k + 1}`, start, at - start, glyphLabel(font, part), undefined, `component[${k}]`), children });
            more = (flags & 0x20) !== 0;
            if (!more && flags & 0x100) instructions('numInstr');
        }
    } else if (contours > 0) {
        t.need(at, contours * 2, 'contour ends');
        const ends: number[] = [];
        for (let k = 0; k < contours; k++) ends.push(t.u16(at + k * 2));
        if (ends.some((e, k) => k && e <= ends[k - 1])) problems.order++;
        fields.push(t.f('Contour ends', at, contours * 2, ends.map(n).join(', '), 'The number of the last point of each contour, counting points from 0.', 'endPtsOfContours'));
        at += contours * 2;
        instructions('instructionLength');
        const count = ends[contours - 1] + 1;
        // The flags, with repeats: each says how its point's x and y are stored.
        const flags = new Uint8Array(count);
        const flagsAt = at;
        let on = 0;
        for (let i = 0; i < count;) {
            const f = t.u8(at++);
            flags[i++] = f;
            if (f & 0x08) for (let r = t.u8(at++); r > 0 && i < count; r--) flags[i++] = f;
        }
        for (const f of flags) if (f & 1) on++;
        fields.push({
            ...t.f(
                'Flags',
                flagsAt,
                at - flagsAt,
                plural(count, 'point'),
                'A byte for each point (or one with a repeat count after it, for a run of the same): whether the point is on the curve, and how its x and y are stored.',
                'flags'
            ),
            facts: [
                ['On the curve', n(on)],
                ['Off the curve (control points)', n(count - on)],
            ],
        });
        const coords = (short: number, same: number, name: string, term: string) => {
            const start = at;
            for (let i = 0; i < count; i++) at += flags[i] & short ? 1 : flags[i] & same ? 0 : 2;
            t.need(start, at - start, name.toLowerCase());
            fields.push(
                t.f(
                    name,
                    start,
                    at - start,
                    plural(count, 'point'),
                    'Each point’s distance from the one before (the first, from 0): a byte with its sign in the flags, nothing when it’s the same, or 2 bytes.',
                    term
                )
            );
        };
        coords(0x02, 0x10, 'x coordinates', 'xCoordinates');
        coords(0x04, 0x20, 'y coordinates', 'yCoordinates');
    }
    if (at - o > size) problems.past++;
    else if (at - o < size)
        fields.push(
            t.f(t.bytes(at, o + size - at).every((b) => b === 0) ? 'Padding' : 'Not used', at, o + size - at, bytesLabel(o + size - at), 'After the glyph’s data, before the next glyph starts.')
        );
    return fields;
}

export const glyfTable: TableReader = (t, font) => {
    const loca = font.loca;
    if (!loca) {
        font.warnings.push('It has a glyf table but no loca table to say where each glyph is in it.');
        return { fields: [t.blob('Glyph data', 0, t.size, 'Its glyphs, which can’t be told apart without loca.')] };
    }
    const glyphs = Math.min(font.glyphCount, loca.length - 1);
    const problems = { past: 0, parts: 0, order: 0 };
    const fields: Field[] = [];
    let unreadable = 0;
    let outside = 0;
    for (let g = 0; g < glyphs; g++) {
        const [start, end] = [loca[g], loca[g + 1]];
        if (end <= start) continue;
        if (end > t.size) {
            outside++;
            continue;
        }
        if (font.budget.left < 40) {
            fields.push(notBrokenDown(t.at + start, t.size - start, `the glyphs from ${n(g)} on`));
            break;
        }
        try {
            const children = glyphFields(t, start, end - start, font, problems);
            font.budget.take(children.length + 6);
            const c = font.characters.get(g);
            fields.push({
                ...t.f(
                    glyphLabel(font, g),
                    start,
                    end - start,
                    t.i16(start) < 0 ? `composite, ${plural(children.filter((f) => f.name.startsWith('Part')).length, 'part')}` : `${plural(t.i16(start), 'contour')}`,
                    undefined,
                    `glyph ${g}`
                ),
                children,
                facts: c === undefined ? undefined : [['Character', character(c)]],
            });
        } catch (e) {
            unreadable++;
            fields.push(t.f(glyphLabel(font, g), start, end - start, 'not readable', (e as Error).message));
        }
    }
    if (outside) font.warnings.push(`${plural(outside, 'glyph')} in loca ${outside === 1 ? 'runs' : 'run'} past the end of the glyf table.`);
    if (unreadable) font.warnings.push(`${plural(unreadable, 'glyph')} in the glyf table couldn’t be read: ${unreadable === 1 ? 'its data is' : 'their data is'} cut short or damaged.`);
    if (problems.past) font.warnings.push(`${plural(problems.past, 'glyph')}’ data in the glyf table ${problems.past === 1 ? 'runs' : 'run'} past where loca says the next glyph starts.`);
    if (problems.parts) font.warnings.push(`${plural(problems.parts, 'part')} of composite glyphs ${problems.parts === 1 ? 'is a glyph' : 'are glyphs'} the font doesn’t have.`);
    if (problems.order)
        font.warnings.push(
            `${plural(problems.order, 'glyph')} ${problems.order === 1 ? 'has' : 'have'} contour ends that don’t increase, so ${problems.order === 1 ? 'its' : 'their'} contours can’t be told apart.`
        );
    if (loca.length && loca[loca.length - 1] < t.size - 3) font.warnings.push(`Its glyf table has ${bytesLabel(t.size - loca[loca.length - 1])} after the last glyph loca points to.`);
    return { value: plural(glyphs, 'glyph'), fields };
};
