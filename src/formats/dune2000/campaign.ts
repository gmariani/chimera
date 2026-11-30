import { field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';
import { CAMPAIGN_RECORD, paddedName } from './tables-sniff';

/**
 * Dune 2000's campaign table (CAMPAIGN.UIB, in its UI_DATA): for each house the player can choose (Atreides,
 * Harkonnen, Ordos), 10 records of 260 bytes: the first the territories each house holds at the start, then one for
 * each of the 9 missions: its two territories and missions to choose from (a1v1, a1v2), where the pointer to each goes
 * on the map, the territories that change hands after it, a score multiplier, the speech as new territories appear,
 * the music, and the house whose bars the score screen shows. The development build made it from a Campaign.txt.
 *
 * As OpenD2K reads it (src/game/campaign.hpp, from the game's CUIManager__LoadCampaignInformation; GPL 3, facts only).
 * Checked against the game's.
 */

const HOUSES = ['Atreides', 'Harkonnen', 'Ordos'];
const ANY_HOUSE = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworm'];

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 30 * CAMPAIGN_RECORD)
            throw new Error(`This isn’t Dune 2000’s CAMPAIGN.UIB: it’s ${data.length.toLocaleString('en-US')} bytes, not ${(30 * CAMPAIGN_RECORD).toLocaleString('en-US')}.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const i32 = (at: number) => view.getInt32(at, true);
        const text = (at: number, width: number) => paddedName(data, at, width) ?? '(not text)';
        const fields: Field[] = [];
        const rows: TableRow[] = [];
        for (let h = 0; h < 3; h++) {
            const records: Field[] = [];
            for (let r = 0; r < 10; r++) {
                const p = (h * 10 + r) * CAMPAIGN_RECORD;
                const missions = [text(p + 2, 5), text(p + 7, 5)];
                const changes = [0, 1, 2].map((k) => Array.from(data.subarray(p + 0x24 + k * 3, p + 0x27 + k * 3)).filter(Boolean));
                const enemy = i32(p + 0x100);
                const music = text(p + 0xf4, 12);
                records.push({
                    name: r ? `Mission ${r}` : 'At the start',
                    offset: p,
                    length: CAMPAIGN_RECORD,
                    value: missions.filter(Boolean).join(' or ') || 'territories only',
                    children: [
                        field('Territories', p, 2, `${data[p]}, ${data[p + 1]}`, 'The two to choose between (1 to 27; 0 none).'),
                        field('Missions', p + 2, 10, missions.map((m) => m || 'none').join(', ')),
                        field('Arrows', p + 0x0c, 8, `${i32(p + 0x0c)}, ${i32(p + 0x10)}`, 'Which way each pointer points, north to northwest (0 to 7); the game doesn’t use them.'),
                        field(
                            'Pointers',
                            p + 0x14,
                            16,
                            `(${i32(p + 0x14)}, ${i32(p + 0x18)}), (${i32(p + 0x1c)}, ${i32(p + 0x20)})`,
                            'Where each pointer goes on the map; (0, 0) is the territory’s middle.'
                        ),
                        field('Territories that change hands', p + 0x24, 9, HOUSES.map((name, k) => `to the ${name}: ${changes[k].join(', ') || 'none'}`).join('; ')),
                        field('Padding', p + 0x2d, 3),
                        field('Score multiplier', p + 0x30, 4, Math.round(view.getFloat32(p + 0x30, true) * 100) / 100),
                        field('Order new territories appear', p + 0x34, 12, `${i32(p + 0x34)}, ${i32(p + 0x38)}, ${i32(p + 0x3c)}`),
                        field('Speech as they appear', p + 0x40, 0xb4, [text(p + 0x40, 0x3c), text(p + 0x7c, 0x3c), text(p + 0xb8, 0x3c)].join(', ')),
                        field('Music', p + 0xf4, 12, music || 'none'),
                        field('Enemy house', p + 0x100, 4, ANY_HOUSE[enemy] ?? enemy, 'Whose bars the score screen shows.'),
                    ],
                });
                rows.push({
                    group: HOUSES[h],
                    cells: {
                        record: r ? String(r) : 'start',
                        territories: `${data[p]}, ${data[p + 1]}`,
                        missions: missions.filter(Boolean).join(', '),
                        music,
                        enemy: String(ANY_HOUSE[enemy] ?? enemy),
                    },
                });
            }
            fields.push({ name: HOUSES[h], offset: h * 10 * CAMPAIGN_RECORD, length: 10 * CAMPAIGN_RECORD, children: records });
        }
        return {
            title: 'Campaign (Dune 2000 CAMPAIGN.UIB)',
            summary: [['Houses', '3, with 9 missions each']],
            fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'record', label: 'Mission' },
                    { key: 'territories', label: 'Territories' },
                    { key: 'missions', label: 'Missions' },
                    { key: 'music', label: 'Music' },
                    { key: 'enemy', label: 'Enemy' },
                ],
                groups: HOUSES,
                rows,
            },
            warnings: [],
        };
    },
};

export default parser;
