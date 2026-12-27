import { field } from '../../core/bytes';
import { FieldReader, glimpse, textOf } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { SHIFT, wordFilterLines } from './word-filter-sniff';

/**
 * Dune 2000's chat word filter (NL.CFG, made by Intelligent Games for Westwood Online's chat): the words and phrases
 * the language filter hides, a line each, some spelled with symbols (@ for a). Each byte but the line ends is raised by
 * 10, so the list doesn't read as it is in the file. Shown here shifted back.
 *
 * As the file has it: no description has been published; the shift was found by trying it, and every line of the
 * shipped file comes back as letters, spaces and those symbols.
 */

const parser: FormatParser = {
    parse(data) {
        const lines = wordFilterLines(data);
        if (!lines) throw new Error('This isn’t Dune 2000’s word filter: shifted back by 10, its bytes aren’t lines of letters, spaces and symbols.');
        const r = new FieldReader(data, 0);
        // Each line, and the line end after it, as it is in the file.
        lines.forEach((line, i) => {
            const end = r.at + line.length;
            const lineEnd = data[end] === 13 && data[end + 1] === 10 ? 2 : data[end] === 10 ? 1 : 0;
            if (!line.length && !lineEnd) return;
            r.group(
                `Line ${i + 1}`,
                undefined,
                () => {
                    if (line.length)
                        r.push(
                            field(
                                'Text',
                                r.at,
                                line.length,
                                line,
                                `Each byte is the letter’s plus ${SHIFT}, so the word can’t be read in the file as it is.`,
                                undefined,
                                glimpse(textOf(data.subarray(r.at, end)))
                            )
                        );
                    r.at = end;
                    r.bytes('Line end', undefined, lineEnd, `Ends the line. It’s stored as it is, without the ${SHIFT} added.`);
                    return line || '(empty)';
                },
                'A word or phrase the filter hides in the chat.'
            );
        });
        const entries = lines.filter((l) => l.trim());
        return {
            title: 'Word filter (Dune 2000)',
            summary: [
                ['Entries', entries.length.toLocaleString('en-US')],
                ['Hidden by', `each byte raised by ${SHIFT}`],
            ],
            fields: r.fields,
            preview: { kind: 'text', text: entries.join('\n') },
            warnings: [],
        };
    },
};

export default parser;
