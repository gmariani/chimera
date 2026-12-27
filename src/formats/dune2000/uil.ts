import { FieldReader, glimpse, n, plural } from '../../core/field-reader';
import type { FormatParser, Link } from '../../core/types';
import { stringFields } from './string-field';
import { d2kStrings, wellFormed } from './strings-sniff';

/**
 * Dune 2000's screen layouts (.UIL, made by Intelligent Games): one for each of the game's menus and dialogs, the lines
 * of a script stored as strings. A 32-bit count of lines, then each a 16-bit length and that many bytes, ending in a
 * NUL. Each control closes with END_ and its kind (END_BUTTON, END_TEXTBOX) and is every line since the last one: some
 * open with their kind and name (TEXTBOX_UL abortTitle), but most plain text boxes keep no such line. The lines give
 * its place, size, colors and the keys of its texts in TEXT.UIB. Comments follow //, as in C.
 *
 * As the files have it: no description has been published. Checked against all 302 of Dune 2000's, which read to their
 * last byte. TEXT.UIB, among the files in use, names the texts.
 */

/** Past this many lines, the rest are in the preview but not the field tree. */
const MOST_FIELDS = 5000;

/** The kinds of control in the game's layouts, in words: one and more. */
const KINDS: Record<string, [string, string]> = {
    BUTTON: ['button', 'buttons'],
    TEXTBOX: ['text box', 'text boxes'],
    GROUPBOX: ['group box', 'group boxes'],
    BACKGROUND: ['background', 'backgrounds'],
    CHECKBOX: ['check box', 'check boxes'],
    LISTBOX: ['list box', 'list boxes'],
    EDITBOX: ['box to type in', 'boxes to type in'],
    VALUEBAR: ['value bar', 'value bars'],
    MULTISTATEBOX: ['multi-state box', 'multi-state boxes'],
    MOVIE: ['movie', 'movies'],
    ANIMATION: ['animation', 'animations'],
};

const kindLabel = (kind: string, n: number) => `${n.toLocaleString('en-US')} ${KINDS[kind]?.[n === 1 ? 0 : 1] ?? kind}`;

/** The line without its comment, trimmed. */
const code = (line: string) => line.replace(/\/\/.*$/, '').trim();

const END = /^END_\w+$/;
/** A control's kind in words, as its field is named. */
const controlName = (kind: string) => {
    const word = KINDS[kind]?.[0] ?? kind;
    return word[0].toUpperCase() + word.slice(1);
};

/** What a line of a layout is, as far as the line itself says. */
function lineNote(line: string, first: boolean, text: boolean): string {
    if (!line) return 'A blank line, or only a comment: the game skips it.';
    if (END.test(line)) return 'Ends the control. The next line starts another.';
    const word = /^([A-Z]+)(_[A-Z_]+)?\s+\S/.exec(line)?.[1];
    if (first && word && KINDS[word]) return 'Starts the control: what kind it is, then its name (or, for a background, its picture).';
    if (/^-?\d+\s*,\s*-?\d+$/.test(line)) return 'Two numbers: where the control is, or how big it is, in pixels across and down.';
    if (text) return 'The key of a text in TEXT.UIB, which is what’s shown.';
    if (/^JumpToMenu\b/i.test(line)) return 'What the control does when it’s used: goes to the screen named, one of MENUS.UIB’s.';
    if (/^BackMenu\b/i.test(line)) return 'What the control does when it’s used: goes back to the screen before.';
    return 'A setting of the control. What it sets depends on the control and on which of its lines it is.';
}

const parser: FormatParser = {
    parse(data, context) {
        const lines = d2kStrings(data, false);
        if (!lines) throw new Error('This isn’t a Dune 2000 screen layout: its count and the lines after it don’t end where the file does.');
        const warnings: string[] = [];
        const badly = lines.filter((s) => !wellFormed(s)).length;
        if (badly)
            warnings.push(
                `${badly.toLocaleString('en-US')} of its lines ${badly === 1 ? 'isn’t' : 'aren’t'} as the game writes them (ending in a NUL, with no control characters): what’s after a NUL is never read.`
            );

        // TEXT.UIB's keys and texts, when it's among the files in use, to show what each key says.
        const links: Link[] = [];
        const texts = new Map<string, string>();
        const table = context.find?.('TEXT.UIB')[0];
        if (context.find) links.push({ name: 'TEXT.UIB', role: 'The texts its keys name', source: table?.source });
        const pairs = table ? d2kStrings(table.data, true) : null;
        if (pairs) for (let i = 0; i < pairs.length; i += 2) texts.set(pairs[i].text, pairs[i + 1].text);

        // Each control ends with END_ and its kind, and is every line since the last one ended: many (plain text boxes)
        // keep no opening line of their own. Shown a control a paragraph, each text key followed by what it says.
        const counts = new Map<string, number>();
        let named = 0;
        let pending = 0;
        const shown: string[] = [];
        for (const l of lines) {
            const c = code(l.text);
            // TEXT.UIB has texts under the empty key: a blank line names none of them.
            const said = c ? texts.get(c) : undefined;
            if (said !== undefined) named++;
            // An empty text (NoText's) says nothing worth showing.
            shown.push(`${l.text}${said ? `    → “${said}”` : ''}`);
            if (/^END_\w+$/.test(c)) {
                counts.set(c.slice(4), (counts.get(c.slice(4)) ?? 0) + 1);
                shown.push('');
                pending = 0;
            } else if (c) pending++;
        }
        if (pending)
            warnings.push(
                `Its last ${pending === 1 ? 'line isn’t part of a control: no END_ line closes it' : `${pending.toLocaleString('en-US')} lines aren’t part of a control: no END_ line closes them`}.`
            );

        const r = new FieldReader(data, 0);
        r.u32('Count', undefined, { show: (v) => plural(v, 'line'), note: 'How many lines follow.' });
        // Each control and its lines, which end with its END_ line; what's after the last control on its own.
        const line = (i: number, from: number) => {
            const c = code(lines[i].text);
            const said = c ? texts.get(c) : undefined;
            const f = r.group(
                `Line ${i}`,
                undefined,
                () => void stringFields(r, 'Text', 'The line itself. What’s after // is a comment, which the game skips.'),
                lineNote(c, i === from, said !== undefined)
            )!;
            f.value = glimpse(lines[i].text, 200) || '(blank)';
            if (said) f.facts = [['Says', glimpse(said, 300)]];
        };
        for (let i = 0; i < lines.length && r.fields.length < MOST_FIELDS && i < MOST_FIELDS;) {
            let end = i;
            while (end < lines.length && end < MOST_FIELDS && !END.test(code(lines[end].text))) end++;
            const closed = end < lines.length && end < MOST_FIELDS;
            const [from, to] = [i, closed ? end + 1 : end];
            if (closed) {
                const kind = code(lines[end].text).slice(4);
                r.group(
                    controlName(kind),
                    undefined,
                    () => {
                        for (let k = from; k < to; k++) line(k, from);
                        const opening = lines
                            .slice(from, to)
                            .map((l) => code(l.text))
                            .find((c) => c.startsWith(kind));
                        return opening?.split(/\s+/)[1] ?? plural(to - from, 'line');
                    },
                    'One thing on the screen: every line since the last one ended, up to the END_ line that closes it.'
                );
            } else for (let k = from; k < to; k++) line(k, -1);
            i = to;
        }
        r.bytes('More lines', undefined, data.length - r.at, `${n(lines.length - MOST_FIELDS)} more lines, not shown one by one here. They’re all in the preview.`);

        const controls = [...counts].sort((a, b) => b[1] - a[1]);
        const total = controls.reduce((sum, [, n]) => sum + n, 0);
        return {
            title: 'Screen layout (Dune 2000)',
            summary: [
                ['Lines', lines.length.toLocaleString('en-US')],
                ['Controls', total ? `${total.toLocaleString('en-US')}: ${controls.map(([k, n]) => kindLabel(k, n)).join(', ')}` : 'none'],
                ...(pairs ? [['Texts', `${named.toLocaleString('en-US')} ${named === 1 ? 'line names' : 'lines name'} a text in TEXT.UIB`] as [string, string]] : []),
            ],
            fields: r.fields,
            preview: { kind: 'text', text: shown.join('\n').trimEnd() },
            links,
            wanted: context.find && !pairs ? 'Open TEXT.UIB (in the game’s DATA\\UI_DATA) as well, to show what each text key says.' : undefined,
            warnings,
        };
    },
};

export default parser;
