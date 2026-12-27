/**
 * The named fields of a Dune 2000 mission's AI block (7,608 bytes for each side), as D2kEditor's config/game_structs.ini
 * names them (https://github.com/jkoncick/D2kEditor): single values by offset, then the arrays of a value for each
 * building, unit or side; and what they do, as its config/ai_help.ini explains them. Its fields 4235, 6645 and 6646 are
 * the community patch's. Changed from the original: the INIs made TypeScript tables, each value given a plain name
 * beside the INI's, the help shortened and reworded, and the values the INIs say nothing about said to be unknown. Its
 * notice:
 *
 *   The MIT License (MIT)
 *
 *   Copyright (c) 2016
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 *
 */

/** b a byte, d a 32-bit number, f a 32-bit float. */
export type AiType = 'b' | 'd' | 'f';
/** What a value is counted in, for showing it: ticks, credits, percents, a share of the whole (1 all of it), yes or no. */
export type AiUnit = 'ticks' | 'credits' | 'percent' | 'share' | 'yes';
/** A value: where it is, its type, the INI's name for it, its plain name, what it does and what it's counted in. */
export type AiValue = [offset: number, type: AiType, term: string | undefined, name: string, note: string, unit?: AiUnit];
export interface AiGroup {
    name: string;
    note: string;
    values: AiValue[];
    /** Which of the areas to defend it is, counted from 0. */
    area?: number;
}

export const AI_SIZE = 7608;

const UNKNOWN = 'What it does, if anything, isn’t known.';
const STRENGTH = 'Strength is counted in hit points.';

/** What a unit of the AI's can be busy with, in the order the weights have them; the last three aren't named. */
const JOBS: [term: string | undefined, name: string][] = [
    ['NoPurpose', 'Nothing'],
    ['Base', 'In the base'],
    ['Guarding', 'Guarding'],
    ['Protect', 'Protecting a unit'],
    ['Defend', 'Defending a building'],
    ['AttackBuilding', 'Attacking a building'],
    ['AttackUnit', 'Attacking a unit'],
    ['GuardBuilding', 'Guarding a building'],
    ['Harvesters', 'Harvesting'],
    ['Carryalls', 'Carrying'],
    ['Returning', 'Returning'],
    ['Repair', 'Being repaired'],
    ['TempGuard', 'Guarding for a while'],
    ['Deploying', 'Deploying'],
    ['Rampaging', 'Rampaging'],
    ['DefendArea', 'Defending an area'],
    [undefined, 'Unknown job 1'],
    [undefined, 'Unknown job 2'],
    [undefined, 'Unknown job 3'],
];
const ATTACK_MORALE = 'The lower this is, the fewer units have to be lost before the AI breaks off an attack for a while. At 100 it keeps attacking.';
const byJob = (at: number, type: AiType, term: string, name: string, note: string, each: string): AiGroup => ({
    name,
    note,
    values: JOBS.map(([job, plain], i) => [at + i * (type === 'b' ? 1 : 4), type, job && `${term} ${job}`, plain, job === 'AttackBuilding' && type === 'b' ? ATTACK_MORALE : each]),
});
const weights = (at: number, term: string, name: string, what: string) =>
    byJob(
        at,
        'f',
        term,
        name,
        `The weight given to ${what} when the AI picks units, for each thing it may want them for. It isn’t known to change anything.`,
        'The weight for units doing this. 1 is the usual.'
    );

const stash = (at: number, job: string, name: string, note: string): AiValue => [at, 'd', `CashStash ${job}`, name, note, 'credits'];

const area = (i: number): AiGroup => {
    const at = 7508 + i * 20;
    const v = (offset: number, type: AiType, term: string, name: string, note: string, unit?: AiUnit): AiValue => [at + offset, type, `DefendArea ${i + 1} ${term}`, name, note, unit];
    return {
        name: `Area to defend ${i + 1}`,
        note: 'A part of the map the AI keeps units in, and defends. The count before the areas says how many are used.',
        area: i,
        values: [
            v(0, 'b', 'MinX', 'Left', 'Its leftmost cell, counted from 0.'),
            v(1, 'b', 'MaxX', 'Right', 'Its rightmost cell.'),
            v(2, 'b', 'MinY', 'Top', 'Its topmost cell, counted from 0.'),
            v(3, 'b', 'MaxY', 'Bottom', 'Its bottommost cell.'),
            v(4, 'd', 'Unknown', 'Unknown', UNKNOWN),
            v(8, 'd', 'Strength', 'Strength', `How strong a group is kept there. ${STRENGTH}`),
            v(12, 'd', 'StartDelay', 'Wait before the first', 'How long after the mission starts units are sent there.', 'ticks'),
            v(16, 'd', 'Unknown', 'Unknown', UNKNOWN),
        ],
    };
};

/** The block's values in order, those that belong together in a group; what's between them is unknown. */
export const AI_VALUES: (AiValue | AiGroup)[] = [
    [0, 'b', 'Player number', 'Side', 'Which side this block is for, counted from 0.'],
    [1, 'b', 'AI enabled', 'On', 'Whether the computer plays this side. If not, its units still move and shoot at enemies that come near.', 'yes'],
    [
        3,
        'b',
        'EnablePractice',
        'Plays as in a skirmish',
        'Whether it builds up a base as in a game against the computer, and sells it when it runs out of money. In a campaign’s missions it doesn’t.',
        'yes',
    ],
    [4, 'b', 'BuyUnits', 'Orders from the Starport', 'Whether it buys units from the Starport.', 'yes'],
    [5, 'b', 'UpgradeBuildings', 'Upgrades its buildings', 'Whether it upgrades its buildings, which it does before anything else.', 'yes'],
    [7, 'b', 'DontSell', 'Never sells', 'Whether it keeps its buildings when it runs short of power. If not, it may sell some.', 'yes'],
    [10, 'b', undefined, 'Unknown', UNKNOWN],
    [20, 'd', 'SquishRange', 'Crushing distance', UNKNOWN],
    [24, 'b', undefined, 'Unknown', UNKNOWN],
    [28, 'b', 'SquishInfantry', 'Crushes infantry', 'Whether its heavy vehicles try to run infantry over. Its Harvesters always do.', 'yes'],
    [29, 'b', 'GuardBase', 'Guards its base', 'Whether it keeps units in its base. It takes this and “Guards its buildings” for it to defend itself.', 'yes'],
    [3853, 'b', 'FreePercentage', 'Units free to attack', `How much of the strength of the units it starts with may attack. ${STRENGTH}`, 'percent'],
    [3856, 'd', 'FirstAttackBuildingDelay', 'First attack', 'How long it waits before its first attack.', 'ticks'],
    [3860, 'd', 'TimeBetweenBuildingAttacks', 'Between attacks', 'How long it waits after an attack before the next.', 'ticks'],
    [3868, 'd', 'FirstAttackUnitDelay', 'First attack on units', 'Not used: the game has no code for it.', 'ticks'],
    [3872, 'd', 'TimeBetweenUnitAttacks', 'Between attacks on units', 'Not used: the game has no code for it.', 'ticks'],
    [3880, 'd', 'EmergencyBuildRate', 'Between units, under attack', 'How long it waits between building one unit and the next while it’s attacked, whatever money it means to keep.', 'ticks'],
    [3900, 'b', 'AttackUnitStrength', 'Strength against units', 'Not used: the game has no code for it.', 'percent'],
    [3901, 'b', 'AttackBuildingStrength', 'Strength of an attack', `How much of the strength it has ready is sent in an attack. ${STRENGTH}`, 'percent'],
    [3902, 'b', 'ProtectStrength', 'Strength to protect units', 'How much of its strength is sent to protect a unit that’s attacked.', 'percent'],
    [3903, 'b', 'DefendStrength', 'Strength to defend buildings', 'How much of its strength is sent to defend a building that’s attacked.', 'percent'],
    [3904, 'b', undefined, 'Unknown', 'Probably another strength. What it’s for isn’t known.'],
    [3905, 'b', 'MaxAttackUnitGroups', 'Most groups attacking units', UNKNOWN],
    [3906, 'b', 'MaxAttackBuildingGroups', 'Most groups attacking buildings', UNKNOWN],
    [3907, 'b', 'MaxProtectGroups', 'Most groups protecting', UNKNOWN],
    [3908, 'b', 'MaxDefendGroups', 'Most groups defending', UNKNOWN],
    [3909, 'b', 'MaxGuardGroups', 'Most groups guarding', UNKNOWN],
    [3910, 'b', undefined, 'Unknown', 'Probably another number of groups. What it’s for isn’t known.'],
    [3911, 'b', undefined, 'Unknown', 'Probably another number of groups. What it’s for isn’t known.'],
    [3912, 'd', 'MinBaseStrength', 'Least strength in the base', UNKNOWN],
    [3916, 'd', 'MaxBaseStrength', 'Most strength in the base', UNKNOWN],
    [3920, 'd', 'BaseDefenceRadius', 'Distance it defends', UNKNOWN],
    [3926, 'b', 'GuardBuildings', 'Guards its buildings', 'Whether it keeps units by its buildings. It takes this and “Guards its base” for it to defend itself.', 'yes'],
    [3932, 'd', 'GuardGroupSize', 'Strength guarding buildings', `How strong a group walks around its buildings. ${STRENGTH}`],
    [3936, 'f', undefined, 'Unknown', UNKNOWN],
    [3940, 'f', undefined, 'Unknown', UNKNOWN],
    [3948, 'b', 'AttackBuildingRandomPercentage', 'Chance in what it attacks', UNKNOWN, 'percent'],
    [3949, 'b', 'BuildUnitRandomPercentage', 'Chance in what it builds', UNKNOWN, 'percent'],
    [3950, 'b', 'TimingRandomPercentage', 'Chance in its timing', 'By how much, at most, chance moves its first attack earlier or later.', 'percent'],
    [3951, 'b', 'GroupSizeRandomPercentage', 'Chance in its strength', 'By how much, at most, chance changes the strength of an attack.', 'percent'],
    weights(3952, 'SpeedWeight', 'Speed’s weight', 'a unit’s speed'),
    weights(4028, 'HPWeight', 'Hit points’ weight', 'a unit’s hit points'),
    weights(4104, 'FirePowerWeight', 'Firepower’s weight', 'a unit’s firepower'),
    {
        name: 'Money it keeps',
        note: 'With less than this, the AI stops spending on each thing, so that what matters most gets paid for.',
        values: [
            stash(4180, 'NoJob', 'For nothing', UNKNOWN),
            stash(4184, 'RepairBuildings', 'Repairing buildings', 'With less, it probably doesn’t repair its buildings.'),
            stash(4188, 'RepairUnits', 'Repairing units', 'With less, it probably doesn’t repair its units.'),
            stash(4192, 'BuildHarvesters', 'Building Harvesters', 'With less, it probably doesn’t build Harvesters.'),
            stash(4196, 'BuildCarryalls', 'Building Carryalls', 'With less, it probably doesn’t build Carryalls.'),
            stash(4200, 'BuildBuildings', 'Building buildings', 'With less, it doesn’t build any building but a Refinery.'),
            stash(4204, 'BuildUnits', 'Building units', 'With less, it doesn’t build units, unless it’s under attack or has no Refinery left.'),
            stash(4208, 'Unknown', 'Unknown', UNKNOWN),
            stash(4212, 'BuyUnits', 'Ordering from the Starport', 'With less, it doesn’t order from the Starport.'),
        ],
    },
    byJob(
        4216,
        'b',
        'Morale',
        'Morale',
        'How ready units are to go on, for each thing they may be doing. Only the one for attacking a building is known to matter.',
        'The morale of units doing this, out of 100.'
    ),
    [
        4235,
        'b',
        'DontFaceUnitsAwayFromConYard',
        'Units keep their direction',
        'Whether units stay as the map has them, rather than being turned away from the Construction Yard at the start. The community patch’s.',
        'yes',
    ],
    [6636, 'b', undefined, 'Unknown', UNKNOWN],
    [
        6645,
        'b',
        'AutoBerserkMode',
        'Goes berserk',
        'Whether it throws everything at the enemy once it can’t build any more: 0 only when it plays as in a skirmish, 1 never, 2 always. The community patch’s.',
    ],
    [6646, 'b', 'DontPreferTargetingHumanPlayers', 'Treats all sides alike', 'Whether its special weapons don’t favor sides that people play. The community patch’s.', 'yes'],
    [7428, 'b', 'HarvestersPerRefinery', 'Harvesters per Refinery', 'How many Harvesters it wants for each Refinery. They come before other units.'],
    [7429, 'b', 'CarryallsPerRefinery', 'Carryalls per Refinery', 'How many Carryalls it wants for each Refinery.'],
    [7430, 'b', 'RecogniseThreat', 'Sees threats', UNKNOWN],
    [7432, 'b', undefined, 'Unknown', UNKNOWN],
    [7436, 'd', 'BuildingRepairTicks', 'Wait to repair a building', 'How long it waits before repairing a building.', 'ticks'],
    [7440, 'd', 'UnitRepairTicks', 'Wait to repair a unit', 'How long it waits before sending a unit to be repaired.', 'ticks'],
    [7444, 'b', 'RepairUnits', 'Repairs units', 'Whether damaged units go to the Repair Pad. It takes this and the next.', 'yes'],
    [7445, 'b', 'RepairGuardingUnits', 'Repairs guarding units', 'Whether units on guard go too. If either is off, none do.', 'yes'],
    [7448, 'd', 'SpecialWeaponDelay', 'First special weapon', 'How long into the mission it waits before using its Palace’s weapon.', 'ticks'],
    [7452, 'b', 'MoraleModifier', 'Morale’s change', UNKNOWN],
    [7454, 'b', 'MinMorale', 'Lowest morale', 'An AI with low morale doesn’t attack. How the game counts it isn’t known, but a high number here, such as 80, keeps attacks coming.'],
    [7455, 'b', 'AirliftPercentage', 'Units carried by air', UNKNOWN, 'percent'],
    [7468, 'd', 'UnitBuildRate', 'Between units', 'How long it waits between building one unit and the next.', 'ticks'],
    [7476, 'd', 'ProtectTicks', 'Wait to protect a unit', 'How long it waits before it answers an attack on one of its units.', 'ticks'],
    [7480, 'd', 'DefendTicks', 'Wait to defend a building', 'How long it waits before it answers an attack on one of its buildings.', 'ticks'],
    [7492, 'b', 'AirliftAndAttack', 'Attacks with reinforcements', 'Whether an attack waits for reinforcements that come at about the same time.', 'yes'],
    [7493, 'b', 'RebuildBuildings', 'Rebuilds', 'Whether it builds again what it lost.', 'yes'],
    [7505, 'b', 'DefenceAreas', 'Areas to defend', 'How many of the areas below are used. More than 2 for one side may crash the game.'],
    ...[0, 1, 2, 3, 4].map(area),
];

export interface AiArray {
    term: string;
    name: string;
    type: AiType;
    per: 'building' | 'unit' | 'side';
    at: number;
    count: number;
    step: number;
    note: string;
    each: string;
    unit?: AiUnit;
}

/** Arrays: a value for each building (100), unit (60) or side (8), from `at`, `step` bytes apart. */
const array = (term: string, name: string, type: AiType, per: AiArray['per'], at: number, note: string, each: string, unit?: AiUnit): AiArray => ({
    term,
    name,
    type,
    per,
    at,
    count: per === 'building' ? 100 : per === 'unit' ? 60 : 8,
    step: type === 'b' ? 1 : 4,
    note,
    each,
    unit,
});
export const AI_ARRAYS: AiArray[] = [
    array(
        'DefendBuildingPriority',
        'Buildings to defend first',
        'f',
        'building',
        4236,
        'How much each building is worth defending. It isn’t known to change anything.',
        'How much this building is worth defending.'
    ),
    array(
        'AttackBuildingPriority',
        'Buildings to attack first',
        'f',
        'building',
        4636,
        'How much the AI wants to attack each building. With all of them 0, it attacks whatever is nearest.',
        'How likely it is to attack this building: the higher, the likelier.'
    ),
    array(
        'BuildingRepairValue',
        'When to repair buildings',
        'f',
        'building',
        5036,
        'How damaged each building must be before the AI repairs it.',
        'It’s repaired once it has less than this share of its hit points. 0 is never.',
        'share'
    ),
    array(
        'TimeBeforeRebuilding',
        'When to rebuild',
        'd',
        'building',
        5436,
        'How soon the AI builds each building again when it’s lost.',
        'Counted as a build speed is: about 922 divided by this is how many seconds it waits.'
    ),
    array(
        'BuildRatio',
        'What to build first',
        'f',
        'building',
        5836,
        'The order the AI builds in: the highest number first, divided by how many it already has.',
        'How early it builds this building: the higher, the earlier.'
    ),
    array(
        'MaxBuildings',
        'Most of each building',
        'd',
        'building',
        6236,
        'How many of each building the AI has at most. Only for an AI that plays as in a skirmish.',
        'The most of this building it has at once.'
    ),
    array('AttackSidePriority', 'Sides to attack first', 'b', 'side', 6637, 'How much the AI wants to attack each side.', 'How likely it is to attack this side: the higher, the likelier.'),
    array(
        'UnitBuildPriority',
        'Units to build',
        'f',
        'unit',
        6648,
        'The mix of units the AI builds, in proportion: with 5 for infantry and 1 for Trikes, it trains five for every Trike.',
        'This unit’s share of the mix.'
    ),
    array(
        'UnitRepairValue',
        'When to repair units',
        'f',
        'unit',
        6888,
        'How damaged each unit must be before it’s sent to the Repair Pad.',
        'It’s sent once it has less than this share of its hit points. 0 is never.',
        'share'
    ),
    array('ProtectUnit', 'Units to protect', 'b', 'unit', 7368, 'Which units the AI sends help to when they’re attacked.', 'Whether it sends other units to protect this one.', 'yes'),
];
