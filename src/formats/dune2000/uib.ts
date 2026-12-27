import { FieldReader, glimpse, n, plural } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { stringFields } from './string-field';
import { d2kStrings, wellFormed } from './strings-sniff';

/**
 * Dune 2000's string tables (.UIB, made by Intelligent Games): TEXT.UIB holds every text the game shows (messages,
 * mission briefings, the multiplayer maps' names), SAMPLES.UIB the name of each sound effect's file. A 32-bit count of
 * pairs, then each pair's key and its text, each a 16-bit length and that many bytes, ending in a NUL. The game finds a
 * text by its key. COLOURS.UIB, MENUS.UIB and CAMPAIGN.UIB share the extension but are laid out otherwise, and aren't
 * read here.
 *
 * As the files have it: no description has been published. Checked against Dune 2000's TEXT.UIB and SAMPLES.UIB, which
 * read to their last byte.
 */

/** Past this many pairs, the rest are in the preview but not the field tree. */
const MOST_FIELDS = 5000;

const HOUSES: Record<string, string> = { A: 'Atreides', H: 'Harkonnen', O: 'Ordos' };

/** Mission keys start with the mission: a house (A, H or O), its number, V and the version, as in H6V1. */
const MISSION = /^([AHO]\dV\d)/;

/**
 * The group a key goes in, for the table: its mission's house, or what comes before its first underscore when a few keys
 * share it (map_, tooltip_), or the rest.
 */
function grouper(keys: string[]): (key: string) => string {
    const prefix = (key: string) => (key.includes('_') ? key.slice(0, key.indexOf('_') + 1) : '');
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(prefix(k), (counts.get(prefix(k)) ?? 0) + 1);
    return (key) => {
        const mission = MISSION.exec(key);
        if (mission) return `${HOUSES[mission[1][0]]} missions`;
        const p = prefix(key);
        return p && (counts.get(p) ?? 0) >= 5 ? `${p}…` : 'Other';
    };
}

const parser: FormatParser = {
    parse(data) {
        const strings = d2kStrings(data, true);
        if (!strings) throw new Error('This isn’t a Dune 2000 string table: its count and the keys and texts after it don’t end where the file does.');
        const warnings: string[] = [];
        const pairs = strings.length / 2;
        const badly = strings.filter((s) => !wellFormed(s)).length;
        if (badly)
            warnings.push(
                `${badly.toLocaleString('en-US')} of its strings ${badly === 1 ? 'isn’t' : 'aren’t'} as the game writes them (ending in a NUL, with no control characters): what’s after a NUL is never shown.`
            );

        const seen = new Map<string, number>();
        for (let i = 0; i < pairs; i++) seen.set(strings[i * 2].text, (seen.get(strings[i * 2].text) ?? 0) + 1);
        // Keys can repeat: CreditEntry is each line of the credits, read in order, and the shipped files repeat a few
        // others (TEXT.UIB's Wind_Trap, SAMPLES.UIB's S_SONIC with two different sounds). Listed, not warned about.
        const twice = [...seen].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);

        const r = new FieldReader(data, 0);
        r.u32('Count', undefined, { show: (v) => plural(v, 'pair'), note: 'How many texts follow, each with the key that names it.' });
        for (let i = 0; i < Math.min(pairs, MOST_FIELDS); i++) {
            const [key, text] = [strings[i * 2], strings[i * 2 + 1]];
            r.group(
                key.text || `Pair ${i}`,
                undefined,
                () => {
                    stringFields(r, 'Key', 'The name the game finds the text by. It’s the same in every language.');
                    stringFields(r, 'Text', 'What it says. A file for another language has other texts under the same keys.');
                    return glimpse(text.text, 200) || '(empty)';
                },
                `Text ${n(i)}, counted from 0. Missions and layouts name a text by its key or by this number.`
            );
        }
        r.bytes('More pairs', undefined, data.length - r.at, `${n(pairs - MOST_FIELDS)} more pairs, not shown one by one here. They’re all in the preview.`);

        const keys = Array.from({ length: pairs }, (_, i) => strings[i * 2].text);
        const group = grouper(keys);
        const rows: TableRow[] = keys.map((key, i) => ({ group: group(key), cells: { key, text: strings[i * 2 + 1].text } }));
        const groups = [...new Set(rows.map((r) => r.group))].sort((a, b) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b)));
        const language = keys.indexOf('Language');
        const empty = rows.filter((r) => !r.cells.text).length;

        return {
            title: 'String table (Dune 2000)',
            summary: [
                ['Texts', `${pairs.toLocaleString('en-US')}${empty ? `, ${empty.toLocaleString('en-US')} of them empty` : ''}`],
                ...(language >= 0 ? [['Language', strings[language * 2 + 1].text] as [string, string]] : []),
                ...(twice.length
                    ? [
                          [
                              'Keys used more than once',
                              `${twice
                                  .slice(0, 5)
                                  .map(([k, n]) => `${k ? `“${k}”` : 'the empty key'} ${n.toLocaleString('en-US')} times`)
                                  .join(', ')}${twice.length > 5 ? `, and ${(twice.length - 5).toLocaleString('en-US')} more` : ''}`,
                          ] as [string, string],
                      ]
                    : []),
            ],
            fields: r.fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'key', label: 'Key' },
                    { key: 'text', label: 'Text' },
                ],
                groups,
                rows,
            },
            warnings,
        };
    },
};

export default parser;
