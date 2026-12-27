import { FieldReader, n, plural } from '../../core/field-reader';
import type { FormatParser, Link } from '../../core/types';
import { templateNames, titleCase } from './templates-layout';

/**
 * Dune 2000's building smoke and fire (BUILEXP.BIN, in its DATA\BIN). For each of the 100 building templates of
 * Templates.bin: how many places it smokes and burns from (up to 8) once it's under half its hit points, and for each
 * where it is on the building's picture (x and y), which of Templates.bin's explosions is shown there, and how often.
 * 33 bytes per building.
 *
 * As D2kEditor lays it out (_structures.pas, TBuilExpEntry; MIT). What it's for, and that the last number is how many
 * game ticks apart, from OpenD2K's UpdateBuilding (src/game/buildings.cpp, GPL 3; facts only): despite the file's name,
 * it isn't how a building blows up, which is its template's own DeathExplosion. Checked against the game's.
 */

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== 3300) throw new Error(`This isn’t Dune 2000’s BUILEXP.BIN: it’s ${data.length.toLocaleString('en-US')} bytes, not 3,300.`);
        const links: Link[] = [];
        const templatesFile = context.find?.('TEMPLATES.BIN')[0];
        if (context.find) links.push({ name: 'TEMPLATES.BIN', role: 'The buildings’ and explosions’ names', source: templatesFile?.source });
        const t = templatesFile ? templateNames(templatesFile.data) : null;
        const warnings: string[] = [];
        const r = new FieldReader(data, 0);
        const explosion = (e: number) => t?.explosions[e] ?? `explosion ${e}`;
        const slots = Array.from({ length: 8 }, (_, k) => k);
        let tooMany = 0;
        let used = 0;
        for (let b = 0; b < 100; b++) {
            const at = b * 33;
            const count = data[at];
            if (count > 8) tooMany++;
            if (count) used++;
            const spare = (k: number) => (k < count ? '' : ' Not used: the building has fewer explosions than this.');
            const about = (at: number) => (data[at] << 24) >> 24;
            const entry = r.group(
                `${b}: ${t?.buildings[b] ? titleCase(t.buildings[b]) : `building ${b}`}`,
                `TBuilExpEntry[${b}]`,
                () => {
                    r.u8('Places', 'NumAnimations', { note: 'How many places it smokes or burns from: up to 8.' });
                    r.group(
                        'Places across',
                        'AnimOffsetX',
                        () =>
                            slots.forEach((k) =>
                                r.i8(`Place ${k + 1}`, `AnimOffsetX[${k}]`, { show: (v) => plural(v, 'pixel'), note: `How far right it is from the left edge of the building’s picture.${spare(k)}` })
                            ),
                        'How far across the building’s picture each place is.'
                    );
                    r.group(
                        'Places down',
                        'AnimOffsetY',
                        () =>
                            slots.forEach((k) =>
                                r.i8(`Place ${k + 1}`, `AnimOffsetY[${k}]`, { show: (v) => plural(v, 'pixel'), note: `How far down it is from the top edge of the building’s picture.${spare(k)}` })
                            ),
                        'How far down the building’s picture each place is.'
                    );
                    r.group(
                        'What’s shown',
                        'AnimExplosion',
                        () =>
                            slots.forEach((k) =>
                                r.u8(`Place ${k + 1}`, `AnimExplosion[${k}]`, {
                                    show: (v) => (k < count ? `${explosion(v)} (${v})` : n(v)),
                                    note: `Which of Templates.bin’s explosions it is, counted from 0.${spare(k)}`,
                                })
                            ),
                        'What each place gives off: smoke, or a flame. Both are explosions of Templates.bin.'
                    );
                    r.group(
                        'How often',
                        'AnimNumFrames',
                        () =>
                            slots.forEach((k) =>
                                r.u8(`Place ${k + 1}`, `AnimNumFrames[${k}]`, {
                                    show: (v) => (v ? `Every ${plural(v, 'tick')}` : 'Never'),
                                    note: `How many game ticks pass between one puff or flame here and the next. There are 25 in a second.${spare(k)}`,
                                })
                            ),
                        'How often each place gives off another. The game varies it by a tick at random.'
                    );
                    return count ? plural(count, 'place') : 'None';
                },
                'Where this building smokes and burns once it’s under half its hit points. The order is that of the buildings in Templates.bin.'
            )!;
            if (count)
                entry.facts = slots
                    .slice(0, Math.min(count, 8))
                    .map((k) => [`Place ${k + 1}`, `${explosion(data[at + 17 + k])} at (${about(at + 1 + k)}, ${about(at + 9 + k)}), every ${plural(data[at + 25 + k], 'tick')}`]);
        }
        if (tooMany) warnings.push(`${tooMany} ${tooMany === 1 ? 'building says it has' : 'buildings say they have'} more than the 8 places there’s room for.`);
        return {
            title: 'Building smoke and fire (Dune 2000 BUILEXP.BIN)',
            summary: [['Buildings', `${used} of 100 smoke or burn when damaged`]],
            fields: r.fields,
            links,
            wanted: context.find && !templatesFile ? 'Open Templates.bin (in DATA\\BIN) as well, to name the buildings and explosions.' : undefined,
            warnings,
        };
    },
};

export default parser;
