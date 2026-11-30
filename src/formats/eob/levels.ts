import type { FormatParser, Preview } from '../../core/types';
import { fixedKind, mazeMap } from './maze-map';
import { levelState } from './level-state';
import { emptyPart, LEVELS, PART } from './sniff';

/**
 * Eye of the Beholder's LEVELS.TMP: the 12 levels as the game left them, laid out as the 12 levels in a saved game are,
 * 2,040 bytes each (the walls as they stand, then the monsters). In the copy checked, they're the same bytes as the
 * levels in the EOBDATA.SAV beside it.
 */

const parser: FormatParser = {
    parse(data) {
        if (data.length !== LEVELS * PART)
            throw new Error(`This isn’t Eye of the Beholder’s LEVELS.TMP: that’s 12 levels of 2,040 bytes, 24,480 in all, and this is ${data.length.toLocaleString('en-US')}.`);
        const visited = Array.from({ length: LEVELS }, (_, i) => !emptyPart(data, i * PART));
        const levels = visited.map((v, i) => levelState(data, i * PART, i + 1, v));
        const broken = levels.filter((l, i) => visited[i] && !l.walls);
        if (broken.length === visited.filter(Boolean).length) throw new Error('This isn’t Eye of the Beholder’s LEVELS.TMP: none of its 12 levels’ walls unpack.');
        const warnings = broken.length ? [`${broken.length} level${broken.length === 1 ? '’s walls don’t' : 's’ walls don’t'} unpack to a maze: ${broken.map((l) => l.field.name).join(', ')}.`] : [];
        const preview: Preview = {
            kind: 'stack',
            items: levels.filter((l) => l.walls).map((l) => ({ title: `${l.field.name}, as it stands`, preview: mazeMap(l.walls!, fixedKind) })),
        };
        return {
            title: 'Levels as they stand (Eye of the Beholder LEVELS.TMP)',
            summary: [
                ['Levels', `${visited.filter(Boolean).length} of 12 kept`],
                ['Monsters', levels.reduce((n, l) => n + l.monsters, 0).toLocaleString('en-US')],
            ],
            fields: levels.map((l) => l.field),
            preview,
            end: data.length,
            warnings,
        };
    },
};

export default parser;
