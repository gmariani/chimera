import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser, IndexedImage } from '../../core/types';
import { stepBudget, stepFields } from '../../core/steps';
import { lcwSteps } from './steps';
import { format40, lcw } from './compression';
import { WSA_HEADERS, wsaLayout } from './sniff';
import { expandPalette, paletteField } from './vga';

/**
 * WSA animations (Dune II's mentat screens and cutscenes, C&C's map screens,
 * menus and briefings). Each frame is a format 40 (XOR) delta against the one
 * before, LCW-compressed. A missing first frame means the animation carries on
 * from the last frame of the one before it (Dune II's INTRO8A, B and C); an
 * extra frame at the end takes the last one back to the first, for looping.
 * Flag 2 (WSA_FRAME_0_IS_DELTA in Westwood's WSA.CPP) says the first frame is a
 * delta over a picture of its own, which Westwood's ANIMATE tool made from an
 * .LBM and an .ANM; the game draws it over what's on screen.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_WSA_Format.
 */

/** The game allocates the header's delta size plus this (the format's own quirk). */
const SLACK = 37;

const parser: FormatParser = {
    parse(data) {
        const layout = wsaLayout(data);
        if (!layout) throw new Error("This isn't a WSA: its frame offsets don't run from the end of the header to the end of the file.");
        const { version, frames: count, width, height, x, y, largest, palette: hasPalette, table, tableEnd, offsets, loops } = layout;
        const h = WSA_HEADERS[version];
        const b = new Bytes(data);
        const warnings: string[] = [];
        const paletteAt = tableEnd;
        const flags = h.flags >= 0 ? b.u16(h.flags) : 0;
        // Flag 2: the first frame is a delta over a picture from elsewhere, not over a blank screen.
        const overPicture = (flags & 2) !== 0;

        const screen = new Uint8Array(width * height);
        // What the game has room for, and a byte over so a delta that wants more shows.
        const room = largest + SLACK;
        const delta = new Uint8Array(Math.max(room, width * height * 2) + 1);
        const frames: IndexedImage[] = [];
        const steps = stepBudget();
        const dataFields = new Listed('More frames', undefined, { fields: 20_000, files: 3_000, steps });
        const tooBig: string[] = [];
        const overrun: string[] = [];
        let biggest = 0;
        const apply = (i: number, start: number, end: number) => {
            const name = i < count ? `frame ${i + 1}` : 'the loop frame';
            const size = lcw(data.subarray(start, end), delta);
            biggest = Math.max(biggest, size);
            if (size > room) tooBig.push(name);
            if (format40(delta.subarray(0, size), screen) > screen.length) overrun.push(name);
            return size;
        };
        for (let i = 0; i < count; i++) {
            const start = offsets[i];
            const end = offsets[i + 1];
            if (start === 0) {
                frames.push({ width, height, pixels: screen.slice() });
                continue;
            }
            const size = apply(i, start, end);
            frames.push({ width, height, pixels: screen.slice() });
            dataFields.add(
                field(
                    `Frame ${i + 1}`,
                    start,
                    end - start,
                    bytesLabel(end - start),
                    `The pixels that change from ${i ? `frame ${i}` : overPicture ? 'the picture it was made over' : 'a black screen'}, as an XOR of the two, packed with LCW. Unpacked, it’s ${bytesLabel(size)}.`
                ),
                () => stepFields(data, start, end, delta.length, steps, lcwSteps)
            );
        }
        if (loops) {
            const size = apply(count, offsets[count], offsets[count + 1]);
            dataFields.add(
                field(
                    'Loop frame',
                    offsets[count],
                    offsets[count + 1] - offsets[count],
                    bytesLabel(offsets[count + 1] - offsets[count]),
                    `What changes from the last frame back to the first, so the animation can go round again. Unpacked, it’s ${bytesLabel(size)}.`
                ),
                () => stepFields(data, offsets[count], offsets[count + 1], delta.length, steps, lcwSteps)
            );
            if (offsets[0] !== 0 && !screen.every((v, i) => v === frames[0].pixels[i])) {
                const loopData = data.subarray(offsets[count], offsets[count + 1]);
                const copy = loopData.length === offsets[1] - offsets[0] && loopData.every((v, i) => v === data[offsets[0] + i]);
                warnings.push(
                    `The loop frame doesn't lead back to the first frame${copy ? ": it's a copy of the first frame's data, not a delta from the last, so looping XORs the picture a second time" : ''}.`
                );
            }
        }

        // "Frame 1", "Frames 1, 2 and the loop frame", "Frames 1, 2, 3, 4, 5 and 9 more".
        const list = (names: string[]) => {
            const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
            const text = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
            const plural = names.length > 1 && names.filter((n) => n.startsWith('frame')).length > 1;
            return (plural ? text.replace(/frame (\d)/g, '$1').replace(/^/, 'frames ') : text).replace(/^./, (c) => c.toUpperCase());
        };
        const one = (names: string[]) => names.length === 1;
        if (tooBig.length)
            warnings.push(
                `${list(tooBig)} decompress${one(tooBig) ? 'es' : ''} to more than the ${bytesLabel(room)} the header has the game set aside (${bytesLabel(largest)} + ${SLACK}): the game would write past its buffer.`
            );
        if (overrun.length) warnings.push(`${list(overrun)} reach${one(overrun) ? 'es' : ''} past the ${width} × ${height} frame: the game would draw outside it.`);

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u16('Frames', 'NrOfFrames', { note: 'How many frames there are, not counting a loop frame.' });
                if (h.x >= 0) {
                    r.u16('Left', 'XPos', { note: 'Where on the screen it plays: how far from the left, in pixels.' });
                    r.u16('Top', 'YPos', { note: 'How far from the top, in pixels.' });
                }
                r.u16('Width', 'Width', { note: 'Every frame’s width, in pixels.' });
                r.u16('Height', 'Height', { note: 'Every frame’s height, in pixels.' });
                r.u16('Largest frame', 'DeltaBufferSize', {
                    show: bytesLabel,
                    note: `How much room the game needs to unpack a frame, less ${SLACK} bytes that it adds itself. The largest here is ${bytesLabel(biggest)}.`,
                });
                if (h.flags >= 0)
                    r.bits(
                        'Options',
                        'Flags',
                        2,
                        [
                            [0, 1, 'Has a palette', 'HasPalette', 'A palette of 256 colors comes after the table of frames.'],
                            [
                                1,
                                1,
                                'The first frame goes over a picture',
                                'WSA_FRAME_0_IS_DELTA',
                                'The first frame holds only what changes from a picture kept elsewhere, not from a black screen. The name is from Westwood’s WSA.CPP.',
                            ],
                        ],
                        'What else the file has, and what it starts from.'
                    );
                return `${n(count)} frame${count === 1 ? '' : 's'} of ${width} × ${height}`;
            },
            `What the animation is, laid out as in ${h.name}.`
        );
        const places = new Listed('More places');
        for (let i = 0; i < count + 2; i++) {
            const stored = b.u32(table + i * 4);
            const end = i === count + (loops ? 1 : 0);
            const [name, note] =
                i < count
                    ? [`Frame ${i + 1}`, stored ? `Where frame ${i + 1} starts.` : 'There is no first frame: the animation goes on from the last frame of the one before it.']
                    : end
                      ? ['End of the file', 'Where the last frame ends.']
                      : loops
                        ? ['Loop frame', 'Where the step back to the first frame starts.']
                        : ['No loop frame', '0 when the animation doesn’t loop. One that does has the end of the file here.'];
            places.add(field(name, table + i * 4, 4, stored ? `Byte ${n(offsets[i])}` : 'None', note, undefined, stored), () => []);
        }

        return {
            title: 'Animation (WSA)',
            summary: [
                ['Version', h.name],
                ['Frames', `${count}${loops ? ', loops' : ''}`],
                ['Size', `${width} × ${height}${x || y ? ` at ${x}, ${y}` : ''}`],
                ['Palette', hasPalette ? 'Included' : 'Uses the game palette'],
                ...(offsets[0] === 0 ? [['First frame', 'Missing: it carries on from the animation before (shown here over a blank screen)'] as [string, string]] : []),
                ...(offsets[0] !== 0 && overPicture
                    ? [['First frame', 'A delta over a picture from elsewhere, which the game has on screen (shown here over a blank screen)'] as [string, string]]
                    : []),
            ],
            fields: [
                ...r.fields,
                {
                    ...field(
                        'Where the frames are',
                        table,
                        tableEnd - table,
                        `${n(count + 2)} places`,
                        `Where each frame starts, from the start of the file.${hasPalette ? ' The stored numbers leave out the 768 bytes of the palette, which are added here.' : ''}`,
                        'FrameOffsets'
                    ),
                    children: places.fields,
                },
                ...(hasPalette ? [paletteField(data, paletteAt, 256, 'Palette', 'Palette', 'The colors the animation is shown in.')] : []),
                ...dataFields.fields,
            ],
            preview: { kind: 'images', frames, palette: hasPalette ? expandPalette(data.subarray(paletteAt, paletteAt + 768)) : undefined },
            warnings,
        };
    },
};

export default parser;
