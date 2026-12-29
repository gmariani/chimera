import { bytesLabel } from '../../core/bytes';
import type { Field } from '../../core/types';
import { decoder } from '../cfb/properties';
import type { Font } from './document';
import { symbolText } from '../metafile/symbols';
import { describeWord, htmlTagParameter, WORDS } from './words';

/**
 * RTF's structure, token by token, for the Structure view: each group as a field named by what it is (the font table,
 * a font, a color, a field, a picture, a piece of Outlook's HTML), holding its control words (each named, with what
 * its number means), its text, and its groups. A second pass over the file, after the reader's first has found the
 * fonts and colors the control words refer to.
 *
 * Outlook's HTML in RTF ([MS-OXRTFEX]) is rebuilt on the way: the \htmltag groups' HTML, and the text outside
 * \htmlrtf … \htmlrtf0, in order.
 */

/** Fields past this many aren't made: a long document has hundreds of thousands of tokens. */
const MOST_FIELDS = 50_000;
/** Groups deeper than this aren't fields of their own: their tokens go in the deepest group that is. */
const MOST_DEPTH = 64;
/** How much of a group's text its value shows. */
const SHOWN = 160;
/** How much of a piece of HTML, or a run of text, its value holds: the details box scrolls through it. */
const KEPT = 20_000;
/** Cut to `most` characters, saying so. */
const cut = (s: string, most: number) => (s.length > most ? `${s.slice(0, most)}…` : s);

interface Group {
    at: number;
    field: Field | null;
    /** The destination it is, by its first control word, or null. */
    dest: string | null;
    param: number | null;
    /** Whether a control word has been seen in it yet: the first can make it a destination. */
    started: boolean;
    star: boolean;
    depth: number;
    /** Its text, as it reads (for its value). */
    text: string;
    /** Where the first token it couldn't list is, once fields have run out. */
    unlisted: number | null;
    font: number;
    /** A font's number, in the font table; a style's, in the style sheet. */
    entry: number | null;
    htmlrtf: boolean;
    /** Inside a destination whose text isn't the document's (the font table, a header), counting the group itself. */
    aside: boolean;
}

export interface Outline {
    root: Field;
    /** Outlook's HTML, rebuilt, when the RTF was made from HTML. */
    html: string | null;
}

const ascii = (data: Uint8Array, from: number, to: number) => String.fromCharCode(...data.subarray(from, Math.min(to, from + 4096)));

const SYMBOL_WORDS: Record<number, [string, string]> = {
    0x7b: ['A brace “{”, as text', '{'],
    0x7d: ['A brace “}”, as text', '}'],
    0x5c: ['A backslash, as text', '\\'],
    0x7e: ['Non-breaking space', ' '],
    0x2d: ['Optional hyphen (shown only at a line break)', ''],
    0x5f: ['Non-breaking hyphen', '‑'],
    0x3a: ['Index subentry', ''],
    0x7c: ['Formula character (Mac)', ''],
    0x0d: ['End of paragraph (as \\par)', '\n'],
    0x0a: ['End of paragraph (as \\par)', '\n'],
    0x09: ['Tab', '\t'],
};

/** Words that are text, for a group's value and the HTML. */
const WORD_TEXT: Record<string, string> = {
    par: '\n',
    line: '\n',
    tab: '\t',
    cell: '\t',
    row: '\n',
    emdash: '—',
    endash: '–',
    bullet: '•',
    lquote: '‘',
    rquote: '’',
    ldblquote: '“',
    rdblquote: '”',
    emspace: ' ',
    enspace: ' ',
};

export function outline(
    data: Uint8Array,
    end: number,
    context: { fonts: Map<number, Font>; colors: string[]; codePage: number; isDestination: (name: string) => boolean; groupName: (name: string) => string }
): Outline {
    const { fonts, colors } = context;
    let codePage = context.codePage;
    const names = {
        font: (n: number) => fonts.get(n)?.name || undefined,
        color: (n: number) => colors[n] || undefined,
    };
    const root: Field = { name: 'Document', offset: 0, length: end, value: '', children: [] };
    let count = 0;
    const stack: Group[] = [];
    let fromHtml = false;
    const html: string[] = [];
    let colorIndex = 0;
    let skip = 0;
    let uc = 1;

    const top = () => stack[stack.length - 1];
    const target = (): Field => {
        for (let i = stack.length - 1; i >= 0; i--) if (stack[i].field) return stack[i].field!;
        return root;
    };
    /** Adds a field to the group it's in; once fields run out, says where listing stopped. */
    const add = (f: Field): Field | null => {
        if (count >= MOST_FIELDS) {
            const g = top();
            if (g) g.unlisted ??= f.offset;
            return null;
        }
        count++;
        target().children!.push(f);
        return f;
    };
    /** Text of the group (its value), of the HTML when it's Outlook's, both as it reads. */
    const text = (s: string) => {
        const g = top();
        if (!g) return;
        if (g.text.length < KEPT) g.text += s;
        if (fromHtml && (g.dest === 'htmltag' || (!g.htmlrtf && !g.aside))) html.push(s);
    };
    const insideOf = (dest: string) => stack.some((s) => s.dest === dest);
    /** The name of the nearest destination the text is in, in words. */
    const groupLabel = () => {
        for (let i = stack.length - 1; i >= 0; i--) if (stack[i].dest) return context.groupName(stack[i].dest!);
        return 'destination';
    };

    let p = 0;
    const n = Math.min(end, data.length);
    while (p < n) {
        const c = data[p];
        if (c === 0x7b) {
            const parent = top();
            const g: Group = {
                at: p,
                field: null,
                dest: null,
                param: null,
                started: false,
                star: false,
                depth: parent ? parent.depth + 1 : 0,
                text: '',
                unlisted: null,
                font: parent?.font ?? 0,
                entry: null,
                htmlrtf: parent?.htmlrtf ?? false,
                aside: parent?.aside ?? false,
            };
            if (!parent) g.field = root;
            else if (g.depth <= MOST_DEPTH) g.field = add({ name: 'Group', offset: p, length: 0, value: '', children: [] });
            stack.push(g);
            p++;
            continue;
        }
        if (c === 0x7d) {
            const g = stack.pop();
            if (g) close(g, p);
            skip = 0;
            p++;
            continue;
        }
        const g = top();
        if (!g) {
            p++;
            continue;
        }
        if (c === 0x5c) {
            const next = data[p + 1];
            if (next === undefined) break;
            const letter = (b: number) => (b >= 0x61 && b <= 0x7a) || (b >= 0x41 && b <= 0x5a);
            if (letter(next)) {
                let q = p + 1;
                while (q < n && q - p <= 32 && letter(data[q])) q++;
                const name = ascii(data, p + 1, q);
                let param: number | null = null;
                let r = q;
                if (data[r] === 0x2d || (data[r] >= 0x30 && data[r] <= 0x39)) {
                    const neg = data[r] === 0x2d;
                    if (neg) r++;
                    let v = 0;
                    const digits = r;
                    while (r < n && data[r] >= 0x30 && data[r] <= 0x39 && r - digits < 10) v = v * 10 + (data[r++] - 0x30);
                    param = neg ? -v : v;
                }
                if (data[r] === 0x20) r++;
                const raw = `\\${name}${param ?? ''}`;
                if (name === 'bin') {
                    const length = Math.max(0, Math.min(param ?? 0, n - r));
                    add({ name: 'Raw data', offset: p, length: r + length - p, value: `${bytesLabel(length)}, as they are`, note: WORDS.bin.note, term: '\\bin', raw: String(length) });
                    p = r + length;
                    continue;
                }
                word(g, name, param, raw, p, r);
                p = r;
                continue;
            }
            if (next === 0x27) {
                const h = ascii(data, p + 2, p + 4);
                const v = /^[0-9a-f]{2}$/i.test(h) ? parseInt(h, 16) : -1;
                g.started = true;
                let value: string;
                let label = 'Character';
                let raw = h;
                if (g.dest === 'objdata') value = 'Not hex data: Word skips it';
                else if (skip > 0) {
                    skip--;
                    label = 'Stand-in, skipped';
                    value = 'For readers without Unicode, after the \\u before it';
                } else if (v < 0) value = 'Not two hex digits';
                else {
                    const page = fonts.get(g.font)?.codePage ?? codePage;
                    // In the Symbol font, a byte is the character the font draws for it, as the document shows it.
                    const face = fonts.get(g.font);
                    const symbol = face?.symbol === true;
                    const ch = symbol ? symbolText(String.fromCharCode(v), face.name) : decoder(page).decode(Uint8Array.of(v));
                    value = `${ch === '�' ? 'part of a two-byte character' : `“${ch}”`} (byte 0x${h.toUpperCase()} ${symbol ? `in the ${face.name} font` : `in code page ${page}`})`;
                    if (ch !== '�') {
                        text(ch);
                        raw = ch;
                    }
                }
                add({
                    name: label,
                    offset: p,
                    length: 4,
                    value,
                    note: 'A character written as its byte in hex. It’s read in its font’s code page, or in the document’s if the font doesn’t set one.',
                    term: `\\'${h}`,
                    raw,
                });
                p += 4;
                continue;
            }
            if (next === 0x2a) {
                g.star = true;
                add({
                    name: 'Skippable destination',
                    offset: p,
                    length: 2,
                    value: 'Skip this group if the word after it isn’t known',
                    note: 'Marks a destination added to RTF after its first version, so older readers that don’t know it skip the whole group.',
                    term: '\\*',
                    raw: '',
                });
                p += 2;
                continue;
            }
            g.started = true;
            const [label, shown] = SYMBOL_WORDS[next] ?? [`Control symbol “${String.fromCharCode(next)}”`, ''];
            if (skip > 0) skip--;
            else if (shown) text(shown);
            add({
                name: g.dest === 'objdata' ? 'Not hex data' : label,
                offset: p,
                length: 2,
                value: g.dest === 'objdata' ? 'Word skips it' : '',
                term: `\\${next === 0x0d ? '↵' : next === 0x0a ? '↵' : next === 0x09 ? '⇥' : String.fromCharCode(next)}`,
                raw: '',
            });
            p += 2;
            continue;
        }
        // Text, to the next brace or backslash.
        let q = p;
        while (q < n && data[q] !== 0x7b && data[q] !== 0x7d && data[q] !== 0x5c) q++;
        g.started = true;
        const run = data.subarray(p, q);
        let lineEnds = true;
        for (let i = p; i < q && lineEnds; i++) lineEnds = data[i] === 0x0d || data[i] === 0x0a;
        if (lineEnds) add({ name: 'Line end', offset: p, length: q - p, value: '', note: 'RTF ignores line ends. Programs that write RTF add them to keep lines short.', term: 'CR LF', raw: '' });
        else if (g.dest === 'objdata' || g.dest === 'pict' || insideOf('pict') || g.dest === 'themedata' || g.dest === 'datastore' || g.dest === 'colorschememapping') {
            let digits = 0;
            for (let i = p; i < q; i++) {
                const b = data[i];
                if ((b >= 0x30 && b <= 0x39) || ((b | 0x20) >= 0x61 && (b | 0x20) <= 0x66)) digits++;
            }
            add({
                name: 'Hex data',
                offset: p,
                length: q - p,
                value: bytesLabel(digits >> 1),
                note: 'Data written as hex digits, two to a byte. Line ends between them are ignored.',
                term: 'hex',
                raw: `${digits.toLocaleString('en-US')} digits`,
            });
        } else if (insideOf('colortbl')) {
            const ends = run.filter((b) => b === 0x3b).length;
            const first = colorIndex;
            colorIndex += ends;
            const list = Array.from({ length: ends }, (_, i) => colors[first + i] || 'auto');
            add({
                name: ends === 1 ? `End of color ${first}` : ends ? `End of colors ${first} to ${colorIndex - 1}` : 'Text',
                offset: p,
                length: q - p,
                value: list.join(', '),
                note: 'A “;” ends a color, made of the red, green and blue before it. A color with none is “auto”: the color Word picks.',
                term: ';',
            });
        } else {
            // Bytes over 0x7F aren't RTF's: a writer would use \'hh. Read in the code page, as Word does.
            let s = '';
            for (const b of run) {
                if (b === 0x0d || b === 0x0a) continue;
                if (skip > 0) {
                    skip--;
                    continue;
                }
                s += b < 0x80 ? String.fromCharCode(b) : decoder(fonts.get(g.font)?.codePage ?? codePage).decode(Uint8Array.of(b));
            }
            text(s);
            const kind = g.dest === 'htmltag' ? 'HTML' : insideOf('fonttbl') ? 'Font name' : insideOf('stylesheet') ? 'Style name' : 'Text';
            add({
                name: kind,
                offset: p,
                length: q - p,
                value: cut(s, KEPT),
                ...(g.aside && kind === 'Text' ? { note: `Not part of the document’s text: it’s what the ${groupLabel()} group holds.` } : {}),
                term: 'text',
            });
        }
        p = q;
    }
    while (stack.length) close(stack.pop()!, n - 1);
    return { root, html: fromHtml ? html.join('') : null };

    function word(g: Group, name: string, param: number | null, raw: string, at: number, to: number) {
        const first = !g.started;
        g.started = true;
        if (first && (g.star || context.isDestination(name))) {
            g.dest = name;
            g.param = param;
            if (name !== 'fldrslt' && name !== 'field' && name !== 'result' && name !== 'shptxt') g.aside = true;
            if (g.field) {
                g.field.name = context.groupName(name);
                const note = WORDS[name]?.note;
                if (note) g.field.note = note;
            }
        }
        let { label, value, note } = describeWord(name, param, names);
        if (name === 'htmltag' || name === 'mhtmltag') value = param === null ? 'no number' : htmlTagParameter(param);
        if (name === 'u' && param !== null) {
            const code = param < 0 ? param + 65536 : param;
            value = `“${String.fromCharCode(code)}” (U+${code.toString(16).toUpperCase().padStart(4, '0')})`;
            text(String.fromCharCode(code));
            skip = uc;
        }
        if (name === 'uc') uc = param ?? 1;
        if (name === 'ansicpg' && param) codePage = param;
        if (name === 'fromhtml' && param === 1) fromHtml = true;
        if (name === 'htmlrtf') g.htmlrtf = param !== 0;
        if (name === 'f') {
            if (insideOf('fonttbl')) g.entry = param ?? 0;
            else g.font = param ?? 0;
        }
        if ((name === 's' || name === 'cs' || name === 'ts' || name === 'ds') && insideOf('stylesheet')) g.entry = param ?? 0;
        if (name === 'plain') g.font = 0;
        if (WORD_TEXT[name] && (!g.htmlrtf || g.dest === 'htmltag')) text(name === 'par' || name === 'line' ? (g.dest === 'htmltag' || fromHtml ? '\r\n' : '\n') : WORD_TEXT[name]);
        if (name === 'htmlrtf' && param === 0) note = 'Ends the part that’s only for RTF readers: what follows is part of the original HTML again.';
        // In Outlook's HTML, \par and \tab are the HTML's line breaks and tabs.
        if (g.dest === 'htmltag' && (name === 'par' || name === 'line' || name === 'tab')) {
            label = name === 'tab' ? 'Tab, in the HTML' : 'Line break, in the HTML';
            value = '';
            note = undefined;
        }
        if (g.dest === 'objdata' && name !== 'objdata') {
            value = 'Not hex data: Word skips it';
            note = 'A control word mixed into an object’s hex. Word skips it, so it can hide the object from tools that scan for one.';
        }
        // In words: what it is, and what its number means; as the format names it: the word, and its number.
        add({ name: label, offset: at, length: to - at, value, ...(note ? { note } : {}), term: `\\${name}`, raw: param === null ? '' : String(param) });
        void raw;
    }

    function close(g: Group, at: number) {
        const f = g.field;
        if (!f) return;
        if (g.unlisted !== null)
            f.children!.push({
                name: 'Not listed one by one',
                offset: g.unlisted,
                length: at + 1 - g.unlisted,
                value: 'Too much to list',
                note: 'The file has more parts than are listed here; this one’s are its bytes from here.',
            });
        if (f !== root) f.length = at + 1 - g.at;
        // As the format names it: the group, by its first word.
        const lead = f.children?.find((c) => c.term?.startsWith('\\') && c.term !== '\\*');
        // A destination by its word; any other group by its first word, and what follows it.
        f.term = f === root ? '{\\rtf …}' : g.dest ? `{${g.star ? '\\*' : ''}\\${g.dest}${g.param ?? ''}}` : lead ? `{${lead.term}${lead.raw ?? ''} …}` : '{…}';
        const shown = g.text.replace(/\s+/g, ' ').trim();
        const short = shown.length > SHOWN ? `${shown.slice(0, SHOWN)}…` : shown;
        const parent = stack[stack.length - 1];
        if (parent && !g.aside) parent.text += g.text.slice(0, SHOWN * 4);
        if (f === root) {
            f.value = 'RTF';
            return;
        }
        if (g.entry !== null && insideOf('fonttbl')) {
            const font = fonts.get(g.entry);
            f.name = `Font ${g.entry}`;
            f.value = font ? `${font.name}${font.family ? `, ${font.family}` : ''}${font.codePage !== codePage ? `, code page ${font.codePage}` : ''}` : short.replace(/;$/, '');
            f.note = 'A font: its number (\\f), family, character set and pitch, then its name, ending in “;”.';
        } else if (g.entry !== null && insideOf('stylesheet')) {
            f.name = `Style ${g.entry}`;
            f.value = short.replace(/;$/, '');
            f.note = 'A style: its number, its formatting, then its name, ending in “;”.';
        } else if (g.dest === 'fonttbl') f.value = `${fonts.size.toLocaleString('en-US')} fonts`;
        else if (g.dest === 'colortbl') f.value = `${colors.length.toLocaleString('en-US')} colors`;
        else if (g.dest === 'htmltag' || g.dest === 'mhtmltag') {
            // As it's kept, line breaks and all (the tree shows it on one line; the details box, as written). A piece can
            // be no more than a line break: that's said.
            const kept = g.text.replace(/\r\n/g, '\n');
            f.value = kept.trim() ? cut(kept, KEPT) : kept.includes('\n') ? '(a line break)' : '';
            f.note = `Outlook’s HTML, kept to rebuild the original email ([MS-OXRTFEX]): ${g.param === null ? 'text' : htmlTagParameter(g.param)}.`;
        } else if (g.dest === 'pict') {
            const kind = f.children?.find((c) => /^\\(png|jpeg|emf)blip|^\\wmetafile|^\\dibitmap|^\\wbitmap|^\\macpict/.test(c.name))?.value ?? 'Format not said';
            const bytes = f.children?.filter((c) => c.name === 'Hex data' || c.name.startsWith('\\bin')).reduce((s, c) => s + (parseInt(c.value!.replace(/,/g, ''), 10) || 0), 0) ?? 0;
            f.value = `${kind.replace(/^Format: /, '')}, ${bytesLabel(bytes)}`;
        } else if (g.dest === 'objdata') {
            const bytes = f.children?.filter((c) => c.name === 'Hex data').reduce((s, c) => s + (parseInt(c.value!.replace(/,/g, ''), 10) || 0), 0) ?? 0;
            f.value = bytesLabel(bytes);
        } else if (g.dest && ['creatim', 'revtim', 'printim', 'buptim'].includes(g.dest)) {
            // A date: its parts are control words in the group.
            const part = (w: string) => Number(f.children?.find((c) => c.term === `\\${w}`)?.raw ?? 0);
            const two = (n: number) => String(n).padStart(2, '0');
            f.value = part('yr') ? `${part('yr')}-${two(part('mo'))}-${two(part('dy'))} ${two(part('hr'))}:${two(part('min'))}${part('sec') ? `:${two(part('sec'))}` : ''}` : 'never';
        } else if (g.dest) f.value = short;
        else {
            // A group of one control word ({\version2}) is that word, kept in a group of its own.
            const words = f.children?.filter((c) => c.name !== 'Line end') ?? [];
            const only = words.length === 1 && words[0].term?.startsWith('\\') && !words[0].children ? words[0] : null;
            if (only) {
                f.name = only.name;
                f.value = only.value;
                f.term = `{${only.term}}`;
                f.raw = only.raw;
                f.note = `${only.note ? `${only.note} ` : ''}It’s in a group of its own.`;
            } else {
                f.value = short || 'formatting only';
                f.note = 'A group. Formatting set inside it lasts only until the group ends.';
            }
        }
        if (f.children && !f.children.length) delete f.children;
    }
}
