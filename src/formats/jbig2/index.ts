import { Budget, glimpse, n, plural } from '../../core/field-reader';
import { MAX_PIXELS, pixelBuffer } from '../../core/limits';
import { append } from '../../core/math';
import type { FormatParser, IndexedImage, Preview } from '../../core/types';
import { Jbig2Decoder, readRegion, type Bitmap } from './decode';
import { headerFields, KINDS, kindOf, readComment, segmentFields } from './fields';
import { readLayout, type Segment } from './segments';

/**
 * JBIG2 pictures (ITU T.88, which is ISO/IEC 14492): black and white pages, as scanners and fax machines make them,
 * in much less space than a fax takes. It does it by finding the letters: each shape is stored once, in a
 * dictionary, and a page is a list of where they go. Most of it's seen inside PDFs, which leave out the file's header;
 * files of their own (.jb2, .jbig2) are rare.
 *
 * It can lose things without a trace: an encoder that takes two shapes for the same letter swaps one for the other,
 * and some scanners were found to have changed numbers on the page that way in 2013. It has also been a way into
 * phones and computers, since its parts make small programs (the FORCEDENTRY exploit, 2021).
 */

/** The most pages and dictionaries shown. */
const MOST_SHOWN = 50;
/** The most symbols shown of a dictionary. */
const MOST_SYMBOLS = 600;
/** White, then black, which is 1. */
const PALETTE = Uint8Array.from({ length: 768 }, (_, i) => (i < 3 ? 255 : 0));

const parser: FormatParser = {
    parse(data) {
        const layout = readLayout(data);
        const { segments } = layout;
        const warnings = [...layout.problems];
        append(warnings, check(segments, layout.pages));

        const decoder = new Jbig2Decoder();
        let failed = 0;
        for (const s of segments) {
            const name = `Segment ${n(s.number)}`;
            try {
                for (const p of decoder.run(s)) warnings.push(`${name} ${p}.`);
            } catch (e) {
                if (failed++ >= 20) continue;
                const why = (e as Error).message.replace(/\.$/, '').replace(/^(The|It|Its|A|All|Page) /, (w) => w.toLowerCase());
                warnings.push(`${name} (${kindOf(s.type).toLowerCase()}) can’t be ${s.type === 0 || s.type === 16 || s.type === 53 ? 'read' : 'drawn'}: ${why}.`);
            }
        }
        if (failed > 20) warnings.push(`${n(failed - 20)} more segments can’t be drawn.`);

        const pictures: { title: string; preview: Preview }[] = [];
        const numbers = [...decoder.pages.keys()];
        let pixels = 0;
        let left = 0;
        for (const number of numbers) {
            const page = decoder.finished(number)!;
            pixels += page.width * page.height;
            if (!page.width || !page.height) continue;
            if (pictures.length >= MOST_SHOWN || pixels > MAX_PIXELS) left++;
            else pictures.push({ title: `Page ${n(number)}`, preview: paint(page) });
        }
        if (left) pictures.push({ title: 'More', preview: { kind: 'text', text: `${plural(left, 'more page')} not shown: all together they’re too large.` } });
        const comments = segments.filter((s) => s.type === 62).flatMap((s) => ((s.source[s.bodyAt] & 0x3f) === 0x20 ? readComment(s) : []));
        for (const [kind, sets] of [
            ['Symbols', decoder.symbols],
            ['Patterns', decoder.patterns],
        ] as const)
            for (const [number, all] of [...sets].slice(0, MOST_SHOWN)) {
                const frames = all
                    .filter((b) => b.width && b.height && b.width * b.height < 1 << 20)
                    .slice(0, MOST_SYMBOLS)
                    .map((b): IndexedImage => ({ width: b.width, height: b.height, pixels: b.bits.slice() }));
                const part = frames.length < all.length ? `, ${n(frames.length)} shown` : '';
                if (frames.length) pictures.push({ title: `${kind} of segment ${n(number)} (${n(all.length)}${part})`, preview: { kind: 'images', frames, palette: PALETTE } });
            }

        const first = segments.find((s) => s.type === 48 && s.bodyLength >= 19);
        const page = first && decoder.finished(first.page);
        const summary: [string, string][] = [['Pages', layout.pages === null ? `${n(numbers.length)} (the header doesn’t say)` : n(layout.pages)]];
        if (page) summary.push([numbers.length > 1 ? 'First page' : 'Size', `${n(page.width)} × ${n(page.height)}, black and white`]);
        if (first) {
            const view = new DataView(first.source.buffer, first.source.byteOffset + first.bodyAt, 19);
            const [x, y] = [view.getUint32(8), view.getUint32(12)];
            if (x && y) summary.push(['Resolution', x === y ? `${n(Math.round(x * 0.0254))} pixels per inch` : `${n(Math.round(x * 0.0254))} × ${n(Math.round(y * 0.0254))} pixels per inch`]);
            summary.push(['Lossless', view.getUint8(16) & 1 ? 'Yes' : 'Not promised: shapes that look alike may have been swapped']);
        }
        const symbols = [...decoder.symbols.values()].reduce((a, s) => a + s.length, 0);
        if (symbols) summary.push(['Symbols', `${n(symbols)}, in ${plural(decoder.symbols.size, 'dictionary')}`]);
        summary.push(['Segments', `${n(segments.length)}, ${layout.sequential ? 'each header with its data' : 'the headers first, then the data'}`]);
        for (const c of comments.slice(0, 20)) summary.push([glimpse(c.name, 40), glimpse(c.value, 200)]);

        return {
            title: 'Picture (JBIG2)',
            summary,
            fields: [...headerFields(data, layout), ...segmentFields(layout, new Budget())],
            preview: pictures.length === 1 ? pictures[0].preview : pictures.length ? { kind: 'stack', items: pictures } : undefined,
            end: layout.end,
            warnings,
        };
    },
};

const paint = ({ width, height, bits }: Bitmap): Preview => {
    const rgba = pixelBuffer(width, height, 4);
    for (let i = 0, to = 0; i < bits.length; i++, to += 4) {
        rgba[to] = rgba[to + 1] = rgba[to + 2] = bits[i] ? 0 : 255;
        rgba[to + 3] = 255;
    }
    return { kind: 'picture', width, height, rgba };
};

/** What's wrong with how the segments hang together, drawn or not. */
function check(segments: Segment[], pages: number | null): string[] {
    const out: string[] = [];
    const seen = new Map<number, Segment>();
    const sizes = new Map<number, { width: number; height: number }>();
    const ended = new Set<number>();
    const say = (list: string[], one: string, many: (count: number) => string) => {
        if (list.length) out.push(list.length === 1 ? `${list[0]} ${one}` : `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${n(list.length - 5)} more` : ''} ${many(list.length)}`);
    };
    const [unknown, twice, lost, off, late, full] = Array.from({ length: 6 }, (): string[] => []);
    for (const [i, s] of segments.entries()) {
        const name = `Segment ${n(s.number)}`;
        if (!KINDS[s.type]) unknown.push(name);
        if (seen.has(s.number)) twice.push(name);
        if (s.refs.some((r) => !seen.has(r))) lost.push(name);
        seen.set(s.number, s);
        if (s.page && ended.has(s.page) && s.type !== 51) late.push(name);
        if ((s.type === 49 || s.type === 51) && s.bodyLength) full.push(name);
        if (s.type === 49) ended.add(s.page);
        if (s.type === 51 && i < segments.length - 1) out.push(`${name} ends the file, but ${plural(segments.length - 1 - i, 'segment')} come after it.`);
        const view = new DataView(s.source.buffer, s.source.byteOffset + s.bodyAt, s.bodyLength);
        if (s.type === 48 && s.bodyLength >= 19) {
            const size = { width: view.getUint32(0), height: view.getUint32(4) };
            if (sizes.has(s.page)) out.push(`${name} is page ${n(s.page)}’s information a second time: the page starts again.`);
            sizes.set(s.page, size);
            if (size.height === 0xffffffff && !(view.getUint8(17) & 128)) out.push(`Page ${n(s.page)} doesn’t say how high it is, and so has to be in stripes, but says it isn’t.`);
        }
        const size = sizes.get(s.page);
        if (size && [6, 7, 22, 23, 38, 39, 42, 43].includes(s.type) && s.bodyLength >= 17) {
            const r = readRegion(s.source, s.bodyAt);
            if (r.x >= size.width || r.y >= size.height || r.x + r.width <= 0 || r.y + r.height <= 0) off.push(name);
        }
    }
    say(unknown, 'is of a kind the standard doesn’t have.', () => 'are of kinds the standard doesn’t have.');
    say(twice, 'has a number that’s already taken.', () => 'have numbers that are already taken.');
    say(lost, 'needs a segment that isn’t there before it.', () => 'need segments that aren’t there before them.');
    say(late, 'is for a page that has already ended.', () => 'are for pages that have already ended.');
    say(full, 'has data, and its kind has none.', () => 'have data, and their kinds have none.');
    say(off, 'is drawn off the page, where it never shows.', () => 'are drawn off the page, where they never show.');
    const open = [...sizes.keys()].filter((p) => !ended.has(p));
    if (open.length)
        out.push(
            open.length === 1 ? `Page ${n(open[0])} has no end of page segment: the file may be cut short.` : `${plural(open.length, 'page')} have no end of page segment: the file may be cut short.`
        );
    if (pages !== null && pages !== sizes.size) out.push(`The header says there ${pages === 1 ? 'is 1 page' : `are ${n(pages)} pages`}, but the file has ${n(sizes.size)}.`);
    return out;
}

export default parser;
