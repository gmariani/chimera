import { field } from '../../core/bytes';
import type { Field, FormatParser, Link } from '../../core/types';
import { templateNames, titleCase } from './templates-layout';

/**
 * Dune 2000's building explosions (BUILEXP.BIN, in its DATA\BIN): for each of the 100 building templates of
 * Templates.bin, how it blows up when destroyed: how many of up to 8 explosions, and for each its offset from the
 * building (x and y), which explosion (of Templates.bin's) and how many frames it waits. 33 bytes a building.
 *
 * As D2kEditor lays it out (_structures.pas, TBuilExpEntry; MIT). Checked against the game's.
 */

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== 3300) throw new Error(`This isn’t Dune 2000’s BUILEXP.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, not 3,300.`);
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The buildings’ and explosions’ names', source: templatesFile?.source });
        const t = templatesFile ? templateNames(templatesFile.data) : null;
        const warnings: string[] = [];
        const signed = (v: number) => (v << 24) >> 24;
        const fields: Field[] = [];
        let tooMany = 0;
        let used = 0;
        for (let b = 0; b < 100; b++) {
            const at = b * 33;
            const n = data[at];
            if (n > 8) tooMany++;
            if (n) used++;
            const name = t?.buildings[b] ? titleCase(t.buildings[b]) : `building ${b}`;
            const shown = Math.min(n, 8);
            fields.push({
                name: `${b}: ${name}`,
                offset: at,
                length: 33,
                value: n ? `${n} ${n === 1 ? 'explosion' : 'explosions'}` : 'none',
                children: [
                    field('Explosions', at, 1, n),
                    ...Array.from({ length: shown }, (_, k) => {
                        const e = data[at + 17 + k];
                        return field(
                            `Explosion ${k + 1}`,
                            at + 1 + k,
                            1,
                            `${t?.explosions[e] ?? `explosion ${e}`} at (${signed(data[at + 1 + k])}, ${signed(data[at + 9 + k])}), after ${data[at + 25 + k]} frames`
                        );
                    }),
                    field('Offsets across', at + 1, 8, Array.from(data.subarray(at + 1, at + 9), signed).join(', ')),
                    field('Offsets down', at + 9, 8, Array.from(data.subarray(at + 9, at + 17), signed).join(', ')),
                    field('Which explosions', at + 17, 8, Array.from(data.subarray(at + 17, at + 25)).join(', ')),
                    field('Frames to wait', at + 25, 8, Array.from(data.subarray(at + 25, at + 33)).join(', ')),
                ],
            });
        }
        if (tooMany) warnings.push(`${tooMany} ${tooMany === 1 ? 'building says it has' : 'buildings say they have'} more than the 8 explosions there’s room for.`);
        return {
            title: 'Building explosions (Dune 2000 BUILEXP.BIN)',
            summary: [['Buildings', `${used} of 100 explode`]],
            fields,
            links,
            wanted: context.find && !templatesFile ? 'Open Templates.bin (in DATA\\BIN) as well, to name the buildings and explosions.' : undefined,
            warnings,
        };
    },
};

export default parser;
