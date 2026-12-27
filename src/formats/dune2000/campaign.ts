import { FieldReader, n } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { HOUSES, PLAYABLE } from './parts';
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

/** Which way an arrow points, by number. */
const WAYS = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 30 * CAMPAIGN_RECORD)
            throw new Error(`This isn’t Dune 2000’s CAMPAIGN.UIB: it’s ${data.length.toLocaleString('en-US')} bytes, not ${(30 * CAMPAIGN_RECORD).toLocaleString('en-US')}.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const i32 = (at: number) => view.getInt32(at, true);
        const text = (at: number, width: number) => paddedName(data, at, width) ?? '(not text)';
        const r = new FieldReader(data, 0);
        const rows: TableRow[] = [];
        const campaign = (h: number) => {
            for (let index = 0; index < 10; index++) {
                const p = (h * 10 + index) * CAMPAIGN_RECORD;
                const missions = [text(p + 2, 5), text(p + 7, 5)];
                const changes = [0, 1, 2].map((k) => Array.from(data.subarray(p + 0x24 + k * 3, p + 0x27 + k * 3)).filter(Boolean));
                const enemy = i32(p + 0x100);
                const music = text(p + 0xf4, 12);
                r.group(
                    index ? `Mission ${index}` : 'At the start',
                    undefined,
                    () => {
                        const two = [0, 1];
                        two.forEach((k) =>
                            r.u8(`Territory, version ${k + 1}`, undefined, {
                                show: (v) => (v ? n(v) : 'None'),
                                note: 'The part of the map of Arrakis the player picks to fight this mission, from 1 to 27. 0 is none.',
                            })
                        );
                        two.forEach((k) =>
                            r.fixed(`Mission, version ${k + 1}`, undefined, 5, 'The mission that picking that territory starts: “a1v2” is A1V2.MAP and _A1V2.MIS. 5 characters, filled out with zeros.')
                        );
                        two.forEach((k) => r.i32(`Arrow ${k + 1}`, undefined, { show: (v) => WAYS[v] ?? n(v), note: 'Which way the pointer to that territory points. The game doesn’t use it.' }));
                        two.forEach((k) => {
                            r.i32(`Pointer ${k + 1}, across`, undefined, {
                                note: 'Where the pointer to that territory goes on the 640 × 400 screen, in pixels from the left. With 0 for both, it’s put at the territory’s middle.',
                            });
                            r.i32(`Pointer ${k + 1}, down`, undefined, { note: 'Where the pointer to that territory goes, in pixels from the top.' });
                        });
                        PLAYABLE.forEach((house, k) =>
                            r.group(
                                `Territories to the ${house}`,
                                undefined,
                                () => {
                                    for (let i = 0; i < 3; i++) r.u8(`Territory ${i + 1}`, undefined, { show: (v) => (v ? n(v) : 'None'), note: 'A territory, from 1 to 27. 0 is none.' });
                                    return changes[k].join(', ') || 'None';
                                },
                                index ? `What the ${house} hold once the mission is over that they didn’t before.` : `What the ${house} hold when the campaign starts.`
                            )
                        );
                        r.bytes('Padding', undefined, 3, 'Fills out to a multiple of 4 bytes.');
                        r.f32('Score multiplier', undefined, {
                            show: (v) => `× ${Math.round(v * 100) / 100}`,
                            note: 'What the player’s score for the mission is multiplied by. Later missions are worth more.',
                        });
                        [1, 2, 3].forEach((k) =>
                            r.i32(`Shown ${k === 1 ? 'first' : k === 2 ? 'second' : 'third'}`, undefined, {
                                show: (v) => PLAYABLE[v] ?? n(v),
                                note: 'The house whose new territories light up then, when the map shows what changed.',
                            })
                        );
                        [1, 2, 3].forEach((k) =>
                            r.fixed(
                                `Speech ${k}`,
                                undefined,
                                0x3c,
                                `What’s said as the ${k === 1 ? 'first' : k === 2 ? 'second' : 'third'} house’s territories light up: a sound of SAMPLES.UIB, or NONE. 60 characters, filled out with zeros.`
                            )
                        );
                        r.fixed('Music', undefined, 12, 'The track played in the mission, an .AUD of the game’s MUSIC folder.');
                        r.i32('Enemy house', undefined, { show: (v) => HOUSES[v] ?? n(v), note: 'Whose bars the score screen shows beside the player’s.' });
                        return missions.filter(Boolean).join(' or ') || 'Territories only';
                    },
                    index
                        ? 'One mission of the campaign: where it’s fought, what it changes on the map of Arrakis, and how it’s presented.'
                        : 'Before the first mission: only the territories each house starts with are used.'
                );
                rows.push({
                    group: PLAYABLE[h],
                    cells: {
                        record: index ? String(index) : 'start',
                        territories: `${data[p]}, ${data[p + 1]}`,
                        missions: missions.filter(Boolean).join(', '),
                        music,
                        enemy: String(HOUSES[enemy] ?? enemy),
                    },
                });
            }
        };
        PLAYABLE.forEach((house, h) =>
            r.group(
                house,
                undefined,
                () => {
                    campaign(h);
                    return '9 missions';
                },
                `The campaign as the ${house} play it: how the map starts, then its 9 missions.`
            )
        );
        return {
            title: 'Campaign (Dune 2000 CAMPAIGN.UIB)',
            summary: [['Houses', '3, with 9 missions each']],
            fields: r.fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'record', label: 'Mission' },
                    { key: 'territories', label: 'Territories' },
                    { key: 'missions', label: 'Missions' },
                    { key: 'music', label: 'Music' },
                    { key: 'enemy', label: 'Enemy' },
                ],
                groups: PLAYABLE,
                rows,
            },
            warnings: [],
        };
    },
};

export default parser;
