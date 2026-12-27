import { bytesLabel, field } from '../core/bytes';
import { FieldReader, n, numberText, plural, type BitPart } from '../core/field-reader';
import { Listed } from '../core/listed';
import { pixelBuffer } from '../core/limits';
import { maxOf } from '../core/math';
import type { Entry, Field, FormatParser, Parsed, Preview } from '../core/types';
import { sniffAni } from './ani-sniff';
import ico from './ico';
import { infoList, junk, listType, moved, riffChunks, riffHeader, type ChunkWalk } from './riff-fields';

/**
 * Animated cursors (.ani), from Windows NT 3.5 and Windows 95 on: the spinning hourglasses and cursor themes. A RIFF
 * file of the form ACON, its chunks in any order:
 *
 * - "anih", the header: nine u32s, its own size (36), how many frames, how many steps the animation takes, four left
 *   at 0 (a width, a height, bits per pixel and planes, which the frames say for themselves), the default time for a
 *   step in jiffies (1/60 s), and flags (1: the frames are icons; 2: the steps follow "seq ").
 * - "rate", optional: each step's own time, in jiffies.
 * - "seq ", optional: which frame each step shows, so frames can repeat or play back and forth.
 * - "LIST" of the form "INFO", optional: "INAM", its title, and "IART", its author.
 * - "LIST" of the form "fram": an "icon" chunk for each frame, each a whole .ico or .cur file.
 *
 * Each chunk is a 4-letter ID, a u32 size, and its data, padded to an even length. See the description that came
 * with the Windows 95 SDK's animated cursors (mirrored at https://www.moon-soft.com/program/FORMAT/windows/ani.htm)
 * and Wikipedia's "ANI (file format)" (https://en.wikipedia.org/wiki/ANI_(file_format)), whose names for the header's
 * fields (ANIHEADER) are the terms; facts only.
 */

const HEADER = 36;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const FLAGS: BitPart[] = [
    [0, 1, 'Frames are icons', 'AF_ICON', 'Each frame is a whole icon or cursor file. Windows needs this set.'],
    [1, 1, 'Has a sequence', undefined, 'The “seq ” chunk says which frame each step shows. Without it, the steps are the frames in order.'],
];
const jiffies = (v: number) => `${numberText(Number((v / 60).toPrecision(3)))} s`;

interface Frame {
    at: number;
    size: number;
    /** The largest picture in it, when it could be drawn. */
    picture?: { width: number; height: number; rgba: Uint8Array };
    cursor: boolean;
}

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffAni(data)) throw new Error('This isn’t an animated cursor: it doesn’t start with RIFF and the form ACON.');
        const look = new FieldReader(data, 0, 0, true);
        const warnings: string[] = [];
        const walk: ChunkWalk = { data, warn: (text) => warnings.push(text), unknown: 'Not one an animated cursor has, so Windows skips it.' };

        // The RIFF size is of what follows it. Westwood's cursors (Red Alert's themes) and Generals' count the 8 bytes
        // of the RIFF header too, giving the whole file's length; Windows loads them, so that's taken quietly.
        const said = look.u32At(4);
        let end = 8 + said;
        if (said === data.length) end = data.length;
        else if (end > data.length) {
            warnings.push(`It says it runs to ${bytesLabel(end)}, but the file ends at ${bytesLabel(data.length)}: it’s been cut short.`);
            end = data.length;
        }

        let header = null as { frames: number; steps: number; jiffies: number; flags: number } | null;
        let rates = null as number[] | null;
        let sequence = null as number[] | null;
        const info: Record<string, string> = {};
        const frames: Frame[] = [];
        let framesSeen = false as boolean;

        const top = riffChunks(walk, 12, end, '', (c, r) => {
            if (c.id === 'anih') {
                if (header) warnings.push('It has a second header ("anih"): Windows reads the first.');
                if (c.size < HEADER) {
                    warnings.push(`Its header ("anih") is ${bytesLabel(c.size)}, too short for the 36 it needs.`);
                    return { name: 'Header (too short)', value: bytesLabel(c.size), note: 'What the animation is made of, but cut short.' };
                }
                const own = r.u32('Header size', 'cbSizeof', { show: bytesLabel, note: 'How big this header is: always 36.' });
                const count = r.u32('Frames', 'cFrames', { note: 'How many different pictures the animation has.' });
                const steps = r.u32('Steps', 'cSteps', { note: 'How many pictures it shows, one after another, before it starts over. A frame can come more than once.' });
                r.u32('Width', 'cx', { note: 'Not used, so left at 0: each frame says its own.' });
                r.u32('Height', 'cy', { note: 'Not used, so left at 0: each frame says its own.' });
                r.u32('Bits per pixel', 'cBitCount', { note: 'Not used, so left at 0: each frame says its own.' });
                r.u32('Planes', 'cPlanes', { note: 'Not used, so left at 0: each frame says its own.' });
                const time = r.u32('Time per step', 'jifRate', {
                    show: (v) => `${plural(v, 'jiffy', 'jiffies')} (${jiffies(v)})`,
                    note: 'How long each step shows, when the “rate” chunk doesn’t say. A jiffy is a 60th of a second.',
                });
                const flags = r.bits('Flags', 'fl', 4, FLAGS, 'What the frames are, and what order they show in.');
                header ??= { frames: count, steps, jiffies: time, flags };
                if (own !== HEADER) warnings.push(`Its header says it’s ${bytesLabel(own)}, not 36.`);
                return {
                    name: 'Header',
                    value: `${plural(count, 'frame')}, ${plural(steps, 'step')}`,
                    note: 'What the animation is made of.',
                    rest: ['After the header', 'More than the header has, so nothing reads it.'],
                };
            }
            if (c.id === 'rate' || c.id === 'seq ') {
                const rate = c.id === 'rate';
                const count = Math.floor(c.size / 4);
                const values = Array.from({ length: count }, (_, i) => look.u32At(c.start + i * 4));
                if (rate) rates ??= values;
                else sequence ??= values;
                const steps = new Listed('More steps', undefined, { fields: 2_000, files: 2_000 });
                values.forEach((v, i) =>
                    steps.add(
                        field(
                            `Step ${n(i + 1)}`,
                            c.start + i * 4,
                            4,
                            rate ? `${plural(v, 'jiffy', 'jiffies')} (${jiffies(v)})` : `frame ${n(v + 1)}`,
                            rate ? 'How long this step shows, in 60ths of a second.' : 'Which frame this step shows, counted from 0 in the file.',
                            undefined,
                            v
                        ),
                        () => []
                    )
                );
                r.fields.push(...steps.fields);
                r.at += count * 4;
                return {
                    name: rate ? 'Times' : 'Sequence',
                    value: `${plural(count, 'step')}: ${values
                        .slice(0, 16)
                        .map((v) => (rate ? v : v + 1))
                        .join(', ')}${count > 16 ? ', …' : ''}`,
                    note: rate ? 'How long each step shows, in jiffies (60ths of a second).' : 'Which frame each step shows, so frames can repeat or play back and forth.',
                    rest: ['Left over', 'Too short for another step.'],
                };
            }
            if (c.id !== 'LIST' || c.size < 4) return junk(c);
            const form = listType(r, c);
            if (form === 'INFO')
                return infoList(walk, c, r, (id, text) => {
                    info[id] = text;
                });
            if (form !== 'fram') return { name: `List ${JSON.stringify(form)}`, value: bytesLabel(c.size), note: walk.unknown, term: `LIST ${form}` };
            framesSeen = true;
            const inside = riffChunks(
                walk,
                r.at,
                c.end,
                'in the frames ',
                (f, fr) => {
                    if (f.id !== 'icon') return null;
                    const index = frames.length + 1;
                    const frame: Frame = { at: f.start, size: f.size, cursor: data[f.start + 2] === 2 };
                    frames.push(frame);
                    const note = 'One picture of the animation, as a whole icon or cursor file.';
                    let read: Parsed | null = null;
                    try {
                        read = ico.parse(data.subarray(f.start, f.end), { name: null, names: [] }) as Parsed;
                    } catch (e) {
                        warnings.push(`Frame ${index} isn’t an icon or cursor: ${e instanceof Error ? e.message : e}`);
                        return { name: `Frame ${index}`, value: bytesLabel(f.size), note };
                    }
                    for (const w of read.warnings) warnings.push(`Frame ${index}: ${w}`);
                    const pictures = read.preview?.kind === 'stack' ? read.preview.items.map((i) => i.preview) : read.preview ? [read.preview] : [];
                    for (const p of pictures) if (p.kind === 'picture' && (!frame.picture || p.width * p.height > frame.picture.width * frame.picture.height)) frame.picture = p;
                    const used = read.end ?? f.size;
                    if (used < f.size && data.subarray(f.start + used, f.end).some((v) => v)) warnings.push(`Frame ${index} has ${bytesLabel(f.size - used)} after its pictures that nothing reads.`);
                    fr.fields.push(...moved(read.fields, f.start));
                    fr.at = f.start + used;
                    return {
                        name: `Frame ${index}`,
                        value: frame.picture ? `${frame.cursor ? 'cursor' : 'icon'}, ${frame.picture.width} × ${frame.picture.height}` : bytesLabel(f.size),
                        note,
                        rest: ['After the pictures', 'More than the pictures need, so nothing reads it.'],
                    };
                },
                new Listed('More frames', 'icon', { fields: 40_000, files: 2_000 })
            );
            r.fields.push(...inside);
            r.at = c.end;
            return { name: 'Frames', value: plural(frames.length, 'frame'), note: 'The pictures the animation is made of.', term: 'LIST fram' };
        });
        const fields: Field[] = [riffHeader(data, 0, 'An animated cursor.', said === data.length), ...top];

        if (!header && !frames.length) throw new Error('This isn’t an animated cursor: it has neither a header ("anih") nor frames.');
        // What Windows needs to play it, and what doesn't agree.
        const h = header ?? { frames: frames.length, steps: frames.length, jiffies: 10, flags: 1 };
        if (!header) warnings.push('It has no header ("anih"): Windows won’t load it. It’s played here one frame per step, 10 jiffies each.');
        if (!framesSeen) warnings.push('It has no list of frames ("LIST" of the form "fram"): there’s nothing to show.');
        else if (h.frames !== frames.length)
            warnings.push(`Its header says it has ${plural(h.frames, 'frame')}, but ${frames.length.toLocaleString('en-US')} ${frames.length === 1 ? 'is' : 'are'} there.`);
        if (!(h.flags & 1) && frames.length) warnings.push('Its header says the frames are bare bitmaps, not icons: Windows reads them as bitmaps with no hot spot.');
        if (h.flags & 2 && !sequence) warnings.push('Its header says the steps follow a sequence, but it has none ("seq "): Windows won’t load it.');
        if (!(h.flags & 2) && sequence) warnings.push('It has a sequence ("seq "), but its header doesn’t say to follow it: Windows ignores it.');
        const order: number[] = h.flags & 2 && sequence ? sequence : Array.from({ length: Math.min(h.steps, frames.length) }, (_, i) => i);
        if (h.flags & 2 && sequence) {
            if (sequence.length !== h.steps) warnings.push(`Its sequence has ${plural(sequence.length, 'step')}, but its header says ${h.steps.toLocaleString('en-US')}.`);
            const past = sequence.findIndex((f) => f >= frames.length);
            if (past >= 0) warnings.push(`Step ${past + 1} of its sequence shows frame ${sequence[past]}, but the frames are numbered 0 to ${frames.length - 1}: Windows won’t load it.`);
        } else if (h.steps > h.frames)
            warnings.push(`Its header says it takes ${plural(h.steps, 'step')}, but without a sequence it can only take one per frame (${h.frames.toLocaleString('en-US')}).`);
        if (rates && rates.length !== h.steps) warnings.push(`It gives times for ${plural(rates.length, 'step')}, but its header says ${h.steps.toLocaleString('en-US')}.`);

        // The animation: each step's frame, for its time.
        const steps = order.map((f, i) => ({ frame: frames[f]?.picture ? f : -1, jiffies: Math.max(1, rates?.[i] ?? h.jiffies) })).filter((s) => s.frame >= 0);
        const drawn = frames.filter((f) => f.picture);
        const width = drawn.length ? maxOf(drawn.map((f) => f.picture!.width)) : 0;
        const height = drawn.length ? maxOf(drawn.map((f) => f.picture!.height)) : 0;
        const seconds = steps.reduce((sum, s) => sum + s.jiffies, 0) / 60;
        let preview: Preview | undefined;
        if (steps.length === 1 || (drawn.length && !steps.length)) {
            const p = (steps.length ? frames[steps[0].frame] : drawn[0]).picture!;
            preview = { kind: 'picture', ...p };
        } else if (steps.length > 1) {
            // Frames of another size are drawn in the top left: every step the same size, as a video needs.
            const made = new Map<number, Uint8Array>();
            const canvas = (f: number) => {
                const p = frames[f].picture!;
                if (p.width === width && p.height === height) return p.rgba;
                let c = made.get(f);
                if (!c) {
                    c = pixelBuffer(width, height, 4, `Frame ${f + 1}`);
                    for (let y = 0; y < p.height; y++) c.set(p.rgba.subarray(y * p.width * 4, (y + 1) * p.width * 4), y * width * 4);
                    made.set(f, c);
                }
                return c;
            };
            // A video has one rate: tick at the times' common divisor, and show each step for as many ticks as its time.
            const tick = steps.map((s) => s.jiffies).reduce(gcd);
            const ends: number[] = [];
            let total = 0;
            for (const s of steps) ends.push((total += s.jiffies / tick));
            preview = {
                kind: 'video',
                width,
                height,
                frameCount: total,
                fps: 60 / tick,
                transparent: true,
                frame(index) {
                    let lo = 0;
                    let hi = ends.length - 1;
                    while (lo < hi) {
                        const mid = (lo + hi) >> 1;
                        if (ends[mid] > index) hi = mid;
                        else lo = mid + 1;
                    }
                    // A copy each time: what goes to the page is handed over, and gone from here after.
                    return { rgba: canvas(steps[lo].frame).slice() };
                },
            };
        }

        const stem = (context.name ?? context.label ?? 'cursor').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
        const entries: Entry[] = frames.map((f, i) => {
            const ext = f.cursor ? 'cur' : 'ico';
            return { name: null, label: `${stem}-frame-${i + 1}.${ext}`, offset: f.at, size: f.size, data: data.subarray(f.at, f.at + f.size), format: 'ico' };
        });
        const summary: [string, string][] = [];
        if (info.INAM) summary.push(['Title', info.INAM]);
        if (info.IART) summary.push(['Author', info.IART]);
        summary.push(['Frames', `${frames.length.toLocaleString('en-US')}${width ? `, ${width} × ${height}` : ''}`]);
        if (steps.length > 1) summary.push(['Plays', `${plural(steps.length, 'step')} in ${seconds.toFixed(2)} s${sequence && h.flags & 2 ? ', in its own order' : ''}, then again`]);

        return {
            title: 'Animated cursor (ANI)',
            summary,
            fields,
            preview,
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
