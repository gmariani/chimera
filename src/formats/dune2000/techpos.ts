import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, Link } from '../../core/types';
import { PLAYABLE } from './parts';
import { templateNames, titleCase } from './templates-layout';

/**
 * Dune 2000's starting units (TECHPOS.BIN, in its DATA\BIN): for each of 10 tech levels, up to 10 units a player
 * starts a skirmish or multiplayer game with, each the unit group for the Atreides, the Harkonnen and the Ordos (-1:
 * none) and where it stands, as cells across and down from the player's start. 500 bytes.
 *
 * As OpenD2K and D2kEditor read it (src/formats/techpos.hpp, GPL 3, facts only; _structures.pas, MIT). Known by its
 * name: nothing in 500 bytes of small numbers tells it from others. Templates.bin, among the files in use, names the
 * unit groups.
 */

const parser: FormatParser = {
    parse(data, context) {
        if (data.length < 500) throw new Error(`This isn’t Dune 2000’s TECHPOS.BIN: it’s ${data.length} bytes, less than 500.`);
        const signed = (v: number) => (v << 24) >> 24;
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The unit groups’ names', source: templatesFile?.source });
        const groups = templatesFile ? templateNames(templatesFile.data)?.unitGroups : undefined;
        const unit = (g: number) => (g < 0 ? 'none' : groups?.[g] ? titleCase(groups[g]) : `unit group ${g}`);

        const r = new FieldReader(data, 0);
        const text: string[] = [];
        for (let level = 0; level < 10; level++) {
            const lines: string[] = [];
            r.group(
                `Tech level ${level + 1}`,
                `TTechposBinFile[${level}]`,
                () => {
                    for (let slot = 0; slot < 10; slot++) {
                        const at = r.at;
                        const units = [0, 1, 2].map((h) => signed(data[at + h]));
                        const [dx, dy] = [signed(data[at + 3]), signed(data[at + 4])];
                        const used = units[0] >= 0;
                        const said = used ? `${units.map((u, h) => `${PLAYABLE[h]} ${unit(u)}`).join(', ')}, at (${dx}, ${dy})` : 'unused';
                        r.group(
                            `Unit ${slot}`,
                            `TTechposBinFile[${level}][${slot}]`,
                            () => {
                                PLAYABLE.forEach((house, h) =>
                                    r.i8(house, `Units[${h}]`, {
                                        show: (v) => (v < 0 ? 'None' : `${unit(v)} (${v})`),
                                        note: `The unit group a player of the ${house} gets, counted from 0 in Templates.bin. -1 is none.`,
                                    })
                                );
                                r.i8('Across', 'PosX', { show: (v) => plural(v, 'cell'), note: 'How far right of the player’s start it stands. Below 0 is left.' });
                                r.i8('Down', 'PosY', { show: (v) => plural(v, 'cell'), note: 'How far below the player’s start it stands. Below 0 is above.' });
                                return said;
                            },
                            used ? 'A unit each player starts with, by house, and where it stands.' : 'Room for another unit: none here.'
                        );
                        if (used) lines.push(`  ${said}`);
                    }
                    return plural(lines.length, 'unit');
                },
                'What each player starts a skirmish or multiplayer game with at this tech level.'
            );
            text.push(`Tech level ${level + 1}:`, ...(lines.length ? lines : ['  none']));
        }
        r.bytes('More', undefined, data.length - 500, 'Past the 500 bytes the original game reads.');
        return {
            title: 'Starting units (Dune 2000 TECHPOS.BIN)',
            summary: [['Tech levels', '10, up to 10 units each']],
            fields: r.fields,
            preview: { kind: 'text', text: text.join('\n') },
            links,
            wanted: context.find && !templatesFile ? 'Open Templates.bin (in DATA\\BIN) as well, to name the units.' : undefined,
            end: data.length,
            warnings: data.length !== 500 ? [`It’s ${data.length.toLocaleString('en-US')} bytes; the game’s is 500.`] : [],
        };
    },
};

export default parser;
