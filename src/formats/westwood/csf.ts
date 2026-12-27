import { Bytes, field } from '../../core/bytes';
import { FieldReader, glimpse, n, plural } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';

/**
 * RA2's string tables (.csf): the game's text by label ("THEME:Intro"). A
 * header, then for each label " LBL", how many strings it has (always one in
 * practice), its name, and its strings: " RTS" (or "WRTS" with an extra ASCII
 * value after), the length in characters, and UTF-16 text with every bit
 * flipped. The four-letter marks are words read as one number, so they're
 * backwards: " LBL" for "LBL ", label.
 *
 * The layout is as ModEnc's page gives it
 * (https://modenc.renegadeprojects.com/CSF_File_Format), checked against RA2's
 * ra2.csf.
 */

const LANGUAGES = ['US English', 'UK English', 'German', 'French', 'Spanish', 'Italian', 'Japanese', 'Jabberwockie', 'Korean', 'Chinese'];

const textOfRange = (data: Uint8Array, at: number, size: number) => new Bytes(data).ascii(at, size);

/** What a label is made of: its name, then its strings. */
function labelParts(data: Uint8Array, from: number, to: number) {
    const r = new FieldReader(data, from);
    r.fixed('Mark', 'LBL', 4, '“Label” backwards: a new label starts here.');
    const pairs = r.u32('Strings', 'Number of string pairs', { note: 'How many texts the label has. The game uses only the first.' });
    const nameLength = r.u32('Length of the name', 'LabelNameLength', { note: 'In characters.' });
    const size = Math.min(nameLength, to - r.at);
    r.push(field('Name', r.at, size, textOfRange(data, r.at, size) || '(empty)', 'What the game asks for the text by. Capitals don’t matter.', 'LabelName'));
    r.at += size;
    for (let p = 0; p < pairs && r.at + 8 <= to; p++) {
        const wide = r.fixed('Mark', 'RTS', 4, '“String” backwards. With a W, there’s a second, plain text after it.') === 'WRTS';
        const length = r.u32('Length of the text', 'ValueLength', { note: 'In characters of 2 bytes.' });
        const bytes = Math.min(length * 2, to - r.at);
        const text = new TextDecoder('utf-16le').decode(data.subarray(r.at, r.at + (bytes & ~1)).map((v) => ~v & 0xff));
        if (bytes) r.push(field('Text', r.at, bytes, glimpse(text, 200), 'What the game shows, in UTF-16 with every bit flipped.', 'Value'));
        r.at += bytes;
        if (wide && r.at + 4 <= to) {
            const extra = Math.min(r.u32('Length of the second text', 'ExtraValueLength', { note: 'In characters.' }), to - r.at);
            if (extra) r.push(field('Second text', r.at, extra, textOfRange(data, r.at, extra), 'A plain text the game doesn’t use.', 'ExtraValue'));
            r.at += extra;
        }
    }
    return r.fields;
}

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        if (b.ascii(0, 4) !== ' FSC') throw new Error('No " FSC" header.');
        const [labelCount, stringCount, language] = [b.u32(8), b.u32(12), b.u32(20)];
        const warnings: string[] = [];
        const labels = new Listed('More labels', undefined, { fields: 40_000, files: 10_000 });
        let found = 0;
        const lines: string[] = [];
        let at = 24;
        for (let i = 0; i < labelCount && at + 12 <= data.length; i++) {
            if (b.ascii(at, 4) !== ' LBL') {
                warnings.push(`Label ${i} at ${at} doesn't start with " LBL"; stopped there.`);
                break;
            }
            const start = at;
            const pairs = b.u32(at + 4);
            const name = b.ascii(at + 12, b.u32(at + 8));
            at += 12 + name.length;
            const values: string[] = [];
            for (let p = 0; p < pairs && at + 8 <= data.length; p++) {
                const wide = b.ascii(at, 4) === 'WRTS';
                const said = b.u32(at + 4);
                // A length past the end of the file is a claim to check, not to loop to.
                const length = Math.min(said, Math.floor((data.length - at - 8) / 2));
                if (length < said) warnings.push(`A string of ${glimpse(name)} says it's ${n(said)} characters, but only ${n(length)} are left in the file.`);
                let text = '';
                for (let c = 0; c < length; c++) text += String.fromCharCode(~b.u16(at + 8 + c * 2) & 0xffff);
                at += 8 + length * 2;
                if (wide) {
                    const extra = b.ascii(at + 4, b.u32(at));
                    at += 4 + extra.length;
                    text += ` [${extra}]`;
                }
                values.push(text);
            }
            const shown = values.join(' | ');
            found++;
            labels.add(field(name || '(no name)', start, at - start, glimpse(shown) || '(empty)', 'A text in the game, and the name the game asks for it by.'), () => labelParts(data, start, at));
            lines.push(`${name}\t${shown.replace(/\n/g, '\\n')}`);
        }

        if (found < labelCount && !warnings.some((w) => /stopped there/.test(w))) warnings.push(`The header says there are ${plural(labelCount, 'label')}, but the file has ${n(found)}.`);

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.fixed('Signature', 'FSC', 4, 'CSF backwards, with a space before it.');
                r.u32('Version', 'CSF Version', { note: 'The format’s version: 3 in Red Alert 2 and Generals, 2 in Nox.' });
                r.u32('Labels', 'NumLabels', { note: 'How many names there are.' });
                r.u32('Strings', 'NumStrings', { note: 'How many texts there are: one for each name, in the games’ own files.' });
                r.u32('Not used', '(unused)', { hex: true, note: 'The game doesn’t read it.' });
                r.pick('Language', 'Language', 4, Object.fromEntries(LANGUAGES.map((name, i) => [i, name])), 'The language the texts are in.');
            },
            'How many texts there are, and their language.'
        );
        return {
            title: 'String table (CSF)',
            summary: [
                ['Labels', String(labelCount)],
                ['Strings', String(stringCount)],
                ['Language', LANGUAGES[language] ?? String(language)],
            ],
            fields: [...r.fields, ...(at > 24 ? [{ ...field('Labels', 24, at - 24, plural(found, 'label'), 'The texts, each under its name.'), children: labels.fields }] : [])],
            preview: { kind: 'text', text: lines.join('\n') },
            warnings,
        };
    },
};

export default parser;
