import { field } from '../../core/bytes';
import type { Field, FormatParser, Link } from '../../core/types';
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

        const fields: Field[] = [field('Count', 0, 4, `${lines.length.toLocaleString('en-US')} lines`)];
        for (const [i, l] of lines.slice(0, MOST_FIELDS).entries()) fields.push(field(`Line ${i}`, l.at, 2 + l.length, l.text, i ? undefined : 'Each line: a 16-bit length, then its text and a NUL.'));
        if (lines.length > MOST_FIELDS) {
            const from = lines[MOST_FIELDS].at;
            fields.push(field('More lines', from, data.length - from, `${(lines.length - MOST_FIELDS).toLocaleString('en-US')} more, in the preview`));
        }

        const controls = [...counts].sort((a, b) => b[1] - a[1]);
        const total = controls.reduce((sum, [, n]) => sum + n, 0);
        return {
            title: 'Screen layout (Dune 2000)',
            summary: [
                ['Lines', lines.length.toLocaleString('en-US')],
                ['Controls', total ? `${total.toLocaleString('en-US')}: ${controls.map(([k, n]) => kindLabel(k, n)).join(', ')}` : 'none'],
                ...(pairs ? [['Texts', `${named.toLocaleString('en-US')} ${named === 1 ? 'line names' : 'lines name'} a text in TEXT.UIB`] as [string, string]] : []),
            ],
            fields,
            preview: { kind: 'text', text: shown.join('\n').trimEnd() },
            links,
            wanted: context.find && !pairs ? 'Open TEXT.UIB (in the game’s DATA\\UI_DATA) as well, to show what each text key says.' : undefined,
            warnings,
        };
    },
};

export default parser;
