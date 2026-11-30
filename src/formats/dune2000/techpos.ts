import { field } from '../../core/bytes';
import type { Field, FormatParser, Link } from '../../core/types';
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

const HOUSES = ['Atreides', 'Harkonnen', 'Ordos'];

const parser: FormatParser = {
    parse(data, context) {
        if (data.length < 500) throw new Error(`This isn’t Dune 2000’s TECHPOS.BIN: it’s ${data.length} bytes, less than 500.`);
        const signed = (v: number) => (v << 24) >> 24;
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The unit groups’ names', source: templatesFile?.source });
        const groups = templatesFile ? templateNames(templatesFile.data)?.unitGroups : undefined;
        const unit = (g: number) => (g < 0 ? 'none' : groups?.[g] ? titleCase(groups[g]) : `unit group ${g}`);

        const fields: Field[] = [];
        const text: string[] = [];
        for (let level = 0; level < 10; level++) {
            const children: Field[] = [];
            const lines: string[] = [];
            for (let slot = 0; slot < 10; slot++) {
                const at = (level * 10 + slot) * 5;
                const units = [0, 1, 2].map((h) => signed(data[at + h]));
                const [dx, dy] = [signed(data[at + 3]), signed(data[at + 4])];
                const used = units[0] >= 0;
                const said = used ? `${units.map((u, h) => `${HOUSES[h]} ${unit(u)}`).join(', ')}, at (${dx}, ${dy})` : 'unused';
                children.push({
                    name: `Unit ${slot}`,
                    offset: at,
                    length: 5,
                    value: said,
                    children: [...HOUSES.map((h, k) => field(h, at + k, 1, unit(units[k]))), field('Across', at + 3, 1, dx), field('Down', at + 4, 1, dy)],
                });
                if (used) lines.push(`  ${said}`);
            }
            fields.push({ name: `Tech level ${level + 1}`, offset: level * 50, length: 50, value: `${lines.length} units`, children });
            text.push(`Tech level ${level + 1}:`, ...(lines.length ? lines : ['  none']));
        }
        if (data.length > 500) fields.push(field('More', 500, data.length - 500, `${data.length - 500} bytes`));
        return {
            title: 'Starting units (Dune 2000 TECHPOS.BIN)',
            summary: [['Tech levels', '10, up to 10 units each']],
            fields,
            preview: { kind: 'text', text: text.join('\n') },
            links,
            wanted: context.find && !templatesFile ? 'Open Templates.bin (in DATA\\BIN) as well, to name the units.' : undefined,
            end: data.length,
            warnings: data.length !== 500 ? [`It’s ${data.length.toLocaleString('en-US')} bytes; the game’s is 500.`] : [],
        };
    },
};

export default parser;
