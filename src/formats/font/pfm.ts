import { bytesLabel, field, fillGaps } from '../../core/bytes';
import { FieldReader, n, plural, quoted, type Shown } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser, Preview, TableRow } from '../../core/types';
import { CHARSET_NAMES, CHARSETS } from '../charsets';
import { pfmLayout, pfmProblem } from './sniff';
import { character } from './table';

/**
 * Printer Font Metrics: what Windows 3.0 on needs to lay out text in a font that's in the printer, or that Adobe Type
 * Manager draws: names, heights, each character's width, and pairs that go closer together. It's the .pfm beside a Type 1
 * font's .pfb, as its .afm is elsewhere. From Microsoft's "Printers and Fonts Kit" for Windows 3.1, "Metrics File
 * Formats" (https://dos-help.soulsphere.org/pfk31qh.hlp/Metrics_File_Formats.html) and its structures, whose names the
 * Structure view has.
 *
 * Worked out from files, 3,251 of them, and the .afm files that 2,010 have beside them, since the kit doesn't say:
 * dfSize takes 4 bytes, where the kit has a WORD; a count comes before the pairs and the tracks; a pair is its two
 * characters, first one first, then how far; and a track's amounts are in hundredths of a point. As real files have it,
 * and quietly accepted: a slant counted the other way, sizes in twips where points should be, all of one width and yet
 * marked as not, pairs given twice, and a spare zero after the widths, which the size may leave out.
 */

const HEADER = 117;
const EXT_METRICS = 52;
/** Rows a table shows, at most. */
const MOST_ROWS = 5_000;

const FAMILIES: Record<number, string> = {
    0: 'Not said',
    1: 'Roman: strokes of two thicknesses, with serifs',
    2: 'Swiss: strokes of two thicknesses, without serifs',
    3: 'Modern: strokes of one thickness',
    4: 'Script: like handwriting',
    5: 'Decorative',
};
const WEIGHTS: Record<number, string> = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' };
const weightOf = (v: number) => (WEIGHTS[v] ? `${v} (${WEIGHTS[v]})` : n(v));

/** A character set's characters by code, when .chimera knows the set. */
function charactersOf(charset: number): ((code: number) => number | null) | null {
    const page = charset <= 1 ? 1252 : (CHARSETS[charset] ?? 0);
    if (page < 1250 || page > 1258) return null;
    const decoder = new TextDecoder(`windows-${page}`);
    return (code) => {
        const c = decoder.decode(Uint8Array.of(code)).codePointAt(0);
        return c === undefined || c < 32 || (c >= 0x7f && c < 0xa0) || c === 0xfffd ? null : c;
    };
}

const closer = (v: number) => (v ? `${n(Math.abs(v))} ${v < 0 ? 'closer' : 'farther apart'}` : 'No change');
const points = (hundredths: number) => (hundredths ? `${n(Math.abs(hundredths) / 100)} points ${hundredths < 0 ? 'closer' : 'farther apart'}` : 'no change');

interface Part {
    from: number;
    to: number;
    field: Field;
}

const parser: FormatParser = {
    parse(data) {
        const problem = pfmProblem(data);
        if (problem) throw new Error(`These aren’t a printer font’s metrics: ${problem}.`);
        const warnings: string[] = [];
        const { extension, widths: hasWidths } = pfmLayout(data)!;
        const peek = new FieldReader(data, 0, 0, true);
        const size = peek.u32At(2);
        const [firstChar, lastChar] = [data[95], data[96]];
        const count = lastChar - firstChar + 1;
        const charset = data[85];
        const toCharacter = charactersOf(charset);
        const parts: Part[] = [];

        const textAt = (at: number) => {
            if (!at || at >= data.length) return '';
            return new FieldReader(data, at, 0, true).string('', undefined, Math.min(data.length, at + 1_000));
        };
        const device = textAt(peek.u32At(101));
        const face = textAt(peek.u32At(105));
        const postscript = /^postscript$/i.test(device);
        const unit = postscript ? 'in the font’s units, 1,000 to its size' : 'in the printer’s dots';

        /** What a code shows, in words: “A”, or its number. */
        const shownCode = (code: number) => {
            const c = toCharacter?.(code) ?? null;
            return c === null ? `code ${code}` : c === 32 ? 'space' : c === 160 ? 'non-breaking space' : `“${String.fromCodePoint(c)}”`;
        };

        /** Reads something at a place the file gives, when it's inside the file and over nothing already read. */
        const section = (name: string, term: string, at: number, least: number, note: string, read: (r: FieldReader) => string | undefined) => {
            if (!at) return;
            if (at + least > data.length) {
                warnings.push(
                    `Its ${name.toLowerCase()} should be at byte ${n(at)}${at < data.length ? `, and take ${bytesLabel(least)}` : ''}, past the end of the file: the file has been cut short, or the place is wrong.`
                );
                return;
            }
            const r = new FieldReader(data, at);
            const value = read(r);
            const over = parts.find((p) => at < p.to && r.at > p.from);
            if (over) {
                warnings.push(`Its ${name.toLowerCase()} and its ${over.field.name.toLowerCase()} overlap: one of their places is wrong.`);
                return;
            }
            parts.push({ from: at, to: r.at, field: { ...field(name, at, r.at - at, value, note, term), children: r.fields } });
        };

        const r = new FieldReader(data, 0);
        r.u16('Version', 'dfVersion', { note: 'The version of the format: 256 is 1.0, the only one.', show: (v) => `${v >> 8}.${v & 255}` });
        r.u32('Size of the file', 'dfSize', { show: bytesLabel });
        const copyright = r.fixed('Copyright', 'dfCopyright', 60, 'Whose font it is, cut to 60 characters.');
        r.bits('Kind of font', 'dfType', 2, [
            [0, 1, 'Drawn from', 'Bit 0', 'Whether its characters are outlines or dots.', { 0: 'Dots', 1: 'Outlines' }],
            [7, 1, 'In the printer', 'Bit 7', 'Whether the printer draws it, and not Windows.'],
        ], undefined, (v) => `${v & 1 ? 'Outlines' : 'Dots'}${v & 128 ? ', in the printer' : ''}`); // prettier-ignore
        r.u16('Size it’s meant for', 'dfPoints', {
            note: 'In points, 72 to an inch. An outline font can be any size: programs that made these wrote one down because there’s a place for it, and some counted in twentieths of a point.',
            show: (v) => `${n(v)} points`,
        });
        r.u16('Dots per inch, down', 'dfVertRes', { note: 'How finely the printer it’s for prints.' });
        r.u16('Dots per inch, across', 'dfHorizRes');
        r.u16('Ascent', 'dfAscent', { note: `From the top of the tallest character to the baseline, ${unit}.` });
        r.u16('Room for accents', 'dfInternalLeading', { note: `How much of its height is for the accents on capitals, past the size it’s called by, ${unit}.` });
        r.u16('Space between lines', 'dfExternalLeading', { note: `What its maker would add between two lines of it, ${unit}.` });
        const italic = r.yes('Italic', 'dfItalic', 1);
        r.yes('Underlined', 'dfUnderline', 1);
        r.yes('Struck out', 'dfStrikeOut', 1);
        const weight = r.u16('Weight', 'dfWeight', { note: 'How heavy its strokes are, from 1 to 1,000: 400 is regular and 700 bold.', show: weightOf });
        r.u8('Character set', 'dfCharSet', { note: 'Which character each code stands for.', show: (v) => CHARSET_NAMES[v] ?? 'Not one of Windows’ own' });
        const fixedWidth = r.u16('Width of every character', 'dfPixWidth', { note: `For a font with all its characters one width, ${unit}; 0 for others.`, show: (v) => (v ? n(v) : 'They differ') });
        r.u16('Height', 'dfPixHeight', { note: `From the top of the tallest character to the bottom of the lowest, ${unit}.` });
        r.bits('Style', 'dfPitchAndFamily', 1, [
            [0, 1, 'Widths differ', 'Bit 0', 'Not set for a font whose characters are all one width, as a typewriter’s are.'],
            [4, 4, 'Family', 'Bits 4–7', 'What kind of letters it has, so that Windows can find another like it.', (v) => FAMILIES[v] ?? `Unknown (${v})`],
        ], 'What the font is like in general: Windows picks another by this when it isn’t there.', (v) => `${(FAMILIES[v >> 4] ?? 'Unknown').split(':')[0]}${v & 1 ? ', widths differ' : ', one width'}`); // prettier-ignore
        r.u16('Average width', 'dfAvgWidth', { note: `Of its characters, or of the x, ${unit}.` });
        r.u16('Greatest width', 'dfMaxWidth', { note: `Of its characters, ${unit}.` });
        r.u8('First character', 'dfFirstChar', { note: 'The lowest code it has.', show: (v) => `${v} (${shownCode(v)})` });
        r.u8('Last character', 'dfLastChar', { note: 'The highest code it has.', show: (v) => `${v} (${shownCode(v)})` });
        const fromFirst = (v: number) => `${v} after the first: ${firstChar + v < 256 ? shownCode(firstChar + v) : 'past 255'}`;
        r.u8('Shown for what it doesn’t have', 'dfDefaultChar', { note: 'The character put in place of one the font doesn’t have. It’s counted from the first character.', show: fromFirst });
        r.u8('Character between words', 'dfBreakChar', { note: 'Where lines can be broken, and what’s widened to fill them. It’s counted from the first character.', show: fromFirst });
        r.u16('Bytes per row of dots', 'dfWidthBytes', { note: 'For fonts of dots: 0 here.' });
        const place = (v: number) => (v ? `Byte ${n(v)}` : 'None');
        r.u32('Where the printer’s name is', 'dfDevice', { show: place });
        r.u32('Where the font’s name is', 'dfFace', { show: place });
        r.u32('Where its dots were loaded', 'dfBitsPointer', { note: 'For fonts of dots, while they’re in memory: 0 here.' });
        r.u32('Where its dots are', 'dfBitsOffset', { note: 'For fonts of dots: 0 here.' });
        parts.push({
            from: 0,
            to: HEADER,
            field: { ...field('Header', 0, HEADER, undefined, 'The same as the start of a Windows font file (.fnt), so programs can read either.', 'PFMHEADER'), children: r.fields },
        });

        /** A table of a number for each character. */
        const perCharacter = (reader: FieldReader, term: string, note: string): number[] => {
            const values: number[] = [];
            for (let i = 0; i < count; i++) values.push(reader.u16(`Width of ${shownCode(firstChar + i)}`, `${term}[${i}]`, { note }));
            return values;
        };
        const spare = (reader: FieldReader) => reader.u16('Spare', undefined, { note: 'One number more than there are characters, always 0.' });
        let dots: number[] = [];
        if (hasWidths) {
            section('Widths in dots', 'WidthTable', HEADER, (count + 1) * 2, 'How far on each character takes the printer, at the size it’s meant for.', (w) => {
                dots = perCharacter(w, 'WidthTable', 'In the printer’s dots.');
                spare(w);
                return plural(count, 'character');
            });
        }

        const e = new FieldReader(data, extension);
        const fieldsSize = e.u16('Size of this part', 'dfSizeFields', { show: bytesLabel });
        const metricsAt = e.u32('Where the finer measurements are', 'dfExtMetricsOffset', { show: place });
        const widthsAt = e.u32('Where the widths are', 'dfExtentTable', { show: place });
        const originsAt = e.u32('Where the starting points are', 'dfOriginTable', { note: 'For fonts on the screen: there should be none in a printer’s.', show: place });
        const pairsAt = e.u32('Where the kerning pairs are', 'dfPairKernTable', { show: place });
        const tracksAt = e.u32('Where the track kerning is', 'dfTrackKernTable', { show: place });
        const driverAt = e.u32('Where the driver’s own part is', 'dfDriverInfo', { note: 'What’s there is up to the printer’s driver. PostScript’s has the font’s PostScript name.', show: place });
        const reserved = e.u32('Reserved', 'dfReserved', { note: 'Must be 0.' });
        parts.push({ from: extension, to: e.at, field: { ...field('Where the rest is', extension, e.at - extension, undefined, 'What printer fonts have that a Windows font file doesn’t, and where each part is, from the start of the file.', 'PFMEXTENSION'), children: e.fields } }); // prettier-ignore
        if (fieldsSize !== 30) warnings.push(`The part that says where the rest is gives its size as ${bytesLabel(fieldsSize)}, but it has 30.`);
        if (reserved) warnings.push('A number that must be 0 isn’t: a program could take this for a later version of the format.');

        const named = new Set<number>();
        const name = (title: string, term: string, at: number, note: string): string => {
            let text = '';
            if (!at) return text;
            if (at >= data.length) {
                warnings.push(`Its ${title.toLowerCase()} should be at byte ${n(at)}, past the end of the file: the file has been cut short, or the place is wrong.`);
                return text;
            }
            // (Real ones share a place when they say the same.)
            if (named.has(at)) return textAt(at);
            named.add(at);
            const s = new FieldReader(data, at);
            text = s.string(title, 'Name', data.length, note);
            const over = parts.find((p) => at < p.to && s.at > p.from);
            if (over) warnings.push(`Its ${title.toLowerCase()} and its ${over.field.name.toLowerCase()} overlap: one of their places is wrong.`);
            else parts.push({ from: at, to: s.at, field: { ...s.fields[0], term } });
            if (data[s.at - 1]) warnings.push(`Its ${title.toLowerCase()} has no 0 to end it: a program would read on past it.`);
            return text;
        };
        name('Printer’s name', 'DeviceName', peek.u32At(101), 'The kind of printer it’s for: “PostScript” for Type 1 fonts.');
        name('Font’s name', 'FaceName', peek.u32At(105), 'What Windows lists the font as.');

        let metrics: Metrics | null = null;
        section('Finer measurements', 'EXTTEXTMETRIC', metricsAt, EXT_METRICS, 'What programs that set type want to know besides. The font’s units are as many to its size as it says here.', (m) => {
            metrics = readMetrics(m, peek.u16At(70));
            return undefined;
        });
        const units = (metrics as Metrics | null)?.units || 1000;

        let widths: number[] = [];
        section('Widths', 'ExtentTable', widthsAt, count * 2, 'How far on each character goes, for every code from the first to the last.', (w) => {
            widths = perCharacter(w, 'ExtentTable', `In the font’s units, ${n(units)} to its size.`);
            // (Some have the spare zero of the other table here too, and their size may not count it.)
            if (w.at + 2 <= data.length && !w.u16At(w.at) && ![pairsAt, tracksAt, driverAt, metricsAt].includes(w.at)) spare(w);
            return plural(count, 'character');
        });
        section('Starting points', 'OriginTable', originsAt, count * 2, 'How far to move before each character is drawn.', (w) => {
            for (let i = 0; i < count; i++) w.i16(`Move before ${shownCode(firstChar + i)}`, `OriginTable[${i}]`);
            return plural(count, 'character');
        });

        const driverName = { text: '' };
        if (postscript) driverName.text = name('PostScript name', 'DriverInfo', driverAt, 'What PostScript programs ask for the font by: the driver writes it into what it prints.');
        else section('Driver’s own part', 'DRIVERINFO', driverAt, 22, 'What the driver for printers that speak HP’s PCL needs to choose the font.', (d) => driverInfo(d));

        const pairs: { first: number; second: number; by: number; at: number }[] = [];
        const countedAs = (what: string, found: number, elsewhere: number | undefined) => {
            if (elsewhere !== undefined && elsewhere !== found)
                warnings.push(`It counts ${plural(found, what)} where they start, but ${n(elsewhere)} among its finer measurements: programs may read too few, or past the last.`);
        };
        const listOf = (title: string, term: string, at: number, each: number, what: string, note: string, read: (r: FieldReader, i: number) => void) => {
            const declared = peek.u16At(at);
            const fits = Math.max(0, Math.min(declared, Math.floor((data.length - at - 2) / each)));
            section(title, term, at, 2, note, (w) => {
                w.u16('How many', undefined, { note: `How many ${what}s follow.` });
                const list = new Listed(`More ${what}s`, term, { fields: 20_000, files: 2_000 });
                for (let i = 0; i < fits; i++) {
                    const one = new FieldReader(data, w.at);
                    read(one, i);
                    const [f] = one.fields;
                    list.add(f, () => f.children ?? []);
                    w.at = one.at;
                }
                w.fields.push(...list.fields);
                return plural(fits, what);
            });
            if (at && at + 2 <= data.length && fits < declared)
                warnings.push(`It says it has ${plural(declared, what)}, but only ${n(fits)} fit in the file: it’s been cut short, or the count is wrong.`);
            return at && at + 2 <= data.length ? declared : 0;
        };
        const declaredPairs = listOf(
            'Kerning pairs',
            'PAIRKERN',
            pairsAt,
            4,
            'kerning pair',
            'Pairs of characters that look too far apart, or too close, at their usual widths: an A and a V.',
            (w) => {
                const [first, second] = [w.u8At(w.at), w.u8At(w.at + 1)];
                const by = w.i16At(w.at + 2);
                pairs.push({ first, second, by, at: w.at });
                w.group(
                    `${shownCode(first)} then ${shownCode(second)}`,
                    'KERNPAIR',
                    () => {
                        w.u8('First character', 'each[0]', { show: shownCode });
                        w.u8('Second character', 'each[1]', { show: shownCode });
                        w.i16('How far', 'nKernAmount', { note: 'Less than nothing is closer together, in the font’s units.', show: closer });
                        return closer(by);
                    },
                    undefined
                );
            }
        );
        countedAs('kerning pair', declaredPairs, (metrics as Metrics | null)?.pairs);

        const tracks: { words: number[]; at: number }[] = [];
        const declaredTracks = listOf('Track kerning', 'KERNTRACK', tracksAt, 10, 'track', 'The same change between all characters, by how big the text is: big text can be set tighter.', (w) => {
            const words = [0, 1, 2, 3, 4].map((i) => w.i16At(w.at + i * 2));
            tracks.push({ words, at: w.at });
            w.group(`Track ${n(words[0])}`, 'KERNTRACK', () => {
                w.i16('Track', 'nDegree', { note: 'Negative for tighter, positive for looser.' });
                w.i16('Small size', 'nMinSize', { note: 'Text this size or smaller gets the next amount.', show: (v) => `${n(v)} points` });
                w.i16('Added there', 'nMinAmount', { note: 'In hundredths of a point.', show: points });
                w.i16('Big size', 'nMaxSize', { note: 'Text this size or bigger gets the next amount. Sizes in between are in proportion.', show: (v) => `${n(v)} points` });
                w.i16('Added there', 'nMaxAmount', { note: 'In hundredths of a point.', show: points });
                return `At ${n(words[1])} points, ${points(words[2])}; at ${n(words[3])} points, ${points(words[4])}`;
            });
        });
        countedAs('track', declaredTracks, (metrics as Metrics | null)?.tracks);

        // What the file says of itself, against what's in it.
        parts.sort((a, b) => a.from - b.from);
        const used = parts.reduce((m, p) => Math.max(m, p.to), 0);
        const end = Math.min(data.length, Math.max(size, used));
        if (size > data.length) warnings.push(`It says it’s ${bytesLabel(size)}, but the file has ${bytesLabel(data.length)}: its end is missing, or the size is wrong.`);
        else if (used > size + 2) warnings.push(`It says it’s ${bytesLabel(size)}, but what it holds goes on to byte ${n(used)}.`);
        if (!face) warnings.push('It doesn’t name the font, which every such file must.');
        if (!widths.length && !dots.length && !fixedWidth) warnings.push('It has no widths for its characters, which is what such a file is for.');

        const fields = fillGaps(data, parts.map((p) => p.field), 0, end, 'Between the parts'); // prettier-ignore
        const items: { title: string; preview: Preview }[] = [];
        const show = widths.length ? widths : dots;
        const widthsFrom = widths.length ? widthsAt : HEADER;
        const cell = (code: number) => {
            const c = toCharacter?.(code) ?? null;
            return c === null ? '' : character(c);
        };
        if (show.length) {
            const both = widths.length > 0 && dots.length > 0;
            items.push({
                title: 'Characters',
                preview: {
                    kind: 'table',
                    note: widths.length
                        ? `Widths are in the font’s units, ${n(units)} to its size${units === 1000 ? ': at 10 points, 500 is 5 points' : ''}. A character the font doesn’t have gets the width of what’s shown in its place${charset <= 1 ? ': often €, Ž and ž, which came to Windows after 3.1' : ''}.`
                        : 'Widths are in the printer’s dots, at the size the font is meant for.',
                    columns: [
                        { key: 'code', label: 'Code', numeric: true },
                        { key: 'character', label: 'Character' },
                        { key: 'width', label: 'Width', numeric: true },
                        ...(both ? [{ key: 'dots', label: 'In dots', numeric: true }] : []),
                    ],
                    groups: [''],
                    rows: show.map((v, i): TableRow => ({
                        group: '',
                        cells: { code: String(firstChar + i), character: cell(firstChar + i), width: n(v), ...(both ? { dots: n(dots[i]) } : {}) },
                        places: { code: { offset: widthsFrom + i * 2, length: 2 } },
                    })),
                },
            });
        }
        if (pairs.length) {
            const glyph = (code: number) => {
                const c = toCharacter?.(code) ?? null;
                return c === null || c === 32 || c === 160 ? '' : String.fromCodePoint(c);
            };
            items.push({
                title: `Kerning pairs${pairs.length > MOST_ROWS ? ` (the first ${n(MOST_ROWS)} of ${n(pairs.length)})` : ''}`,
                preview: {
                    kind: 'table',
                    note: 'How much farther apart than usual the two go, in the font’s units: less than nothing is closer together.',
                    columns: [
                        { key: 'first', label: 'First' },
                        { key: 'second', label: 'Second' },
                        { key: 'pair', label: 'Pair' },
                        { key: 'by', label: 'Across', numeric: true },
                    ],
                    groups: [''],
                    rows: pairs.slice(0, MOST_ROWS).map((p) => ({
                        group: '',
                        cells: {
                            first: cell(p.first) || `Code ${p.first}`,
                            second: cell(p.second) || `Code ${p.second}`,
                            pair: glyph(p.first) && glyph(p.second) ? glyph(p.first) + glyph(p.second) : '',
                            by: n(p.by),
                        },
                        places: { first: { offset: p.at, length: 4 } },
                    })),
                },
            });
        }
        if (tracks.length) {
            items.push({
                title: 'Track kerning',
                preview: {
                    kind: 'table',
                    note: 'What to add between all characters, in points, by the size of the text. Sizes in between are in proportion.',
                    columns: [
                        { key: 'track', label: 'Track', numeric: true },
                        { key: 'small', label: 'Small size', numeric: true },
                        { key: 'smallBy', label: 'Added there', numeric: true },
                        { key: 'big', label: 'Big size', numeric: true },
                        { key: 'bigBy', label: 'Added there', numeric: true },
                    ],
                    groups: [''],
                    rows: tracks.slice(0, MOST_ROWS).map(({ words: v, at }) => ({
                        group: '',
                        cells: { track: n(v[0]), small: n(v[1]), smallBy: n(v[2] / 100), big: n(v[3]), bigBy: n(v[4] / 100) },
                        places: { track: { offset: at, length: 10 } },
                    })),
                },
            });
        }

        return {
            title: 'Font metrics (PFM)',
            summary: (
                [
                    ['Font', face],
                    ['PostScript name', driverName.text],
                    ['Printer', device],
                    ['Weight', `${weightOf(weight)}${italic ? ', italic' : ''}`],
                    ['Character set', CHARSET_NAMES[charset] ?? `Number ${charset}, not one of Windows’ own`],
                    ['Characters', `${n(count)}, codes ${firstChar} to ${lastChar}`],
                    ['Kerning pairs', pairs.length ? n(pairs.length) : ''],
                    ['Copyright', copyright],
                    ['Size', bytesLabel(data.length)],
                ] as [string, string][]
            ).filter(([, v]) => v),
            fields,
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            end,
            warnings: [...new Set(warnings)],
        };
    },
};

interface Metrics {
    units: number;
    pairs: number;
    tracks: number;
}

/** EXTTEXTMETRIC: 26 numbers. `resolution` is the printer's dots per inch. */
function readMetrics(m: FieldReader, resolution: number): Metrics {
    const inPoints = (v: number) => (resolution ? `${n(v)} dots, ${n(Math.round(((v * 72) / resolution) * 100) / 100)} points` : n(v));
    const i16 = (name: string, term: string, note?: string, show?: Shown['show']) => m.i16(name, term, { note, show });
    // (88 of URW's have 0 here, and the rest as it should be.)
    i16('Size of this part', 'etmSize', undefined, (v) => (v ? bytesLabel(v) : 'Not said'));
    i16('Size it’s called', 'etmPointSize', 'In twentieths of a point.', (v) => `${n(v / 20)} points`);
    m.pick('Way up', 'etmOrientation', 2, { 0: 'Either way', 1: 'Upright pages', 2: 'Pages on their side' }, 'Which pages it can be printed on.');
    i16('Size the widths are for', 'etmMasterHeight', 'In the printer’s dots: at this size, and no other, the widths need no rounding.', inPoints);
    i16('Smallest size', 'etmMinScale', 'In the printer’s dots.', inPoints);
    i16('Biggest size', 'etmMaxScale', 'In the printer’s dots.', inPoints);
    const units = i16('Units per em', 'etmMasterUnits', 'How many of the font’s units its size is: 1,000 for Type 1 fonts.');
    i16('Capital height', 'etmCapHeight', 'How tall the capitals are: the top of an H, in the font’s units.');
    i16('Small letters’ height', 'etmXHeight', 'The top of an x, in the font’s units.');
    i16('Small letters’ ascent', 'etmLowerCaseAscent', 'How far small letters reach up: the top of a d, in the font’s units.');
    i16('Small letters’ descent', 'etmLowerCaseDescent', 'How far small letters hang down below the baseline: the bottom of a p, in the font’s units.');
    i16('Slant', 'etmSlant', 'In tenths of a degree. It should count to the right, but most real files count to the left, as PostScript does: then an italic’s is negative.', (v) => `${n(v / 10)}°`);
    const offset = (v: number) => (v ? `${n(Math.abs(v))} ${v < 0 ? 'up' : 'down'}` : 'None');
    i16('Superscript’s place', 'etmSuperScript', 'How far to move small raised characters, such as the 2 of x², from the baseline.', offset);
    i16('Subscript’s place', 'etmSubScript', 'How far to move small lowered characters, such as the 2 of H₂O, from the baseline.', offset);
    i16('Superscript’s size', 'etmSuperScriptSize', 'In the font’s units.');
    i16('Subscript’s size', 'etmSubScriptSize', 'In the font’s units.');
    i16('Underline’s place', 'etmUnderlineOffset', 'How far below the baseline an underline goes, in the font’s units.');
    i16('Underline’s thickness', 'etmUnderlineWidth', 'In the font’s units.');
    i16('Double underline’s upper line', 'etmDoubleUpperUnderlineOffset', 'How far below the baseline it goes, in the font’s units.');
    i16('Double underline’s lower line', 'etmDoubleLowerUnderlineOffset', 'How far below the baseline it goes, in the font’s units.');
    i16('Upper line’s thickness', 'etmDoubleUpperUnderlineWidth', 'In the font’s units.');
    i16('Lower line’s thickness', 'etmDoubleLowerUnderlineWidth', 'In the font’s units.');
    i16('Strikeout’s place', 'etmStrikeOutOffset', 'How far above the baseline the line through struck-out text goes, in the font’s units.');
    i16('Strikeout’s thickness', 'etmStrikeOutWidth', 'In the font’s units.');
    const pairs = m.u16('Kerning pairs', 'etmKernPairs', { note: 'How many there are.' });
    const tracks = m.u16('Kerning tracks', 'etmKernTracks', { note: 'How many there are.' });
    return { units, pairs, tracks };
}

/** DRIVERINFO and its TRANSTABLE, as the driver for HP's PCL printers has them. */
function driverInfo(d: FieldReader): string | undefined {
    const place = (v: number) => (v ? `Byte ${n(v)}` : 'None');
    d.u16('Size of this part', 'epSize', { show: bytesLabel });
    d.u16('Version', 'epVersion');
    d.u32('Memory it takes', 'epMemUsage', { note: 'In the printer, once it’s sent there.', show: bytesLabel });
    const escape = d.u32('Where the printer’s command is', 'epEscape', { note: 'The command that chooses the font, in the printer’s own language.', show: place });
    d.u16('Printer’s character set', 'symbolSet', { note: 'Which of the driver’s tables turns Windows’ characters into the printer’s.' });
    d.u32('Where its own table is', 'offset', { show: place });
    d.u16('Size of its own table', 'len', { show: bytesLabel });
    d.u8('First character in it', 'firstchar');
    d.u8('Last character in it', 'lastchar');
    const text = escape && escape < d.data.length ? new FieldReader(d.data, escape, 0, true).string('', undefined, Math.min(d.data.length, escape + 100)) : '';
    return text ? `Chosen with ${quoted(text.replaceAll('\x1b', 'Esc '))}` : undefined;
}

export default parser;
