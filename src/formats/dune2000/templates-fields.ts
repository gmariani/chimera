import { FieldReader, n, plural, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { HOUSE_BITS, housesOf, named, perTick, pixels, ticks } from './parts';
import {
    AT,
    BUILDING_ART_SLOTS,
    BUILDING_SIZE,
    BUILDING_SLOTS,
    EXPLOSION_SIZE,
    EXPLOSION_SLOTS,
    TEMPLATES_SIZE,
    titleCase,
    UNIT_ART_SLOTS,
    UNIT_SIZE,
    UNIT_SLOTS,
    WEAPON_SIZE,
    WEAPON_SLOTS,
    type TemplateNames,
} from './templates-layout';
import { BUILDING_BEHAVIORS, BUILDING_FLAGS, EXPLOSION_FLAGS, GROUP_IDS, UNIT_BEHAVIORS, UNIT_FLAGS, WEAPON_BEHAVIORS, WEAPON_FLAGS, type GroupIdKind } from './templates-lists';

/** The names of what the templates point at in other files, when those are among the files in use. */
export interface OtherNames {
    /** SAMPLES.UIB's keys. */
    sounds: string[] | null;
    /** ARMOUR.BIN's, for each type it says is used. */
    armors: string[] | null;
    warheads: string[] | null;
}

const NONE = 'Below 0 is none.';
/** A 4 × 4 grid's rows, as D2kEditor's TilesOccupied have them: bit y × 4 + x. */
const GRID: BitPart[] = [0, 1, 2, 3].map((y) => [
    y * 4,
    4,
    `Row ${y + 1}`,
    undefined,
    'Four cells from left to right: # is one it takes.',
    (v) => [0, 1, 2, 3].map((x) => (v & (1 << x) ? '#' : '.')).join(''),
]);
/** A 4 × 4 footprint, as rows of # and . . */
function footprint(v: number): string {
    const rows = [0, 1, 2, 3].map((y) => [0, 1, 2, 3].map((x) => (v & (1 << (y * 4 + x)) ? '#' : '.')).join(''));
    while (rows.length && rows[rows.length - 1] === '....') rows.pop();
    return rows.join(' ') || 'None';
}
const buildSpeed = (v: number) => (v ? `${n(v)} (about ${plural(Math.max(1, Math.round(23040 / v / 25)), 'second')})` : '0');
const BUILD_SPEED = 'How much is built in each game tick, of 23,040 in all: higher is faster. The time is with full power, and nothing else to speed it up.';
const FACINGS = 32;
/** The behavior of a building whose second exit point is where its missile is launched. */
const HARKONNEN_PALACE = 17;

/** Every part of Templates.bin, as fields. */
export function templateFields(data: Uint8Array, t: TemplateNames, other: OtherNames): Field[] {
    const r = new FieldReader(data, 0);
    const list = (names: string[]) => (i: number) => (names[i] === undefined ? undefined : titleCase(names[i]) || undefined);
    const [unit, building, weapon, unitGroup, buildingGroup] = [t.units, t.buildings, t.weapons, t.unitGroups, t.buildingGroups].map(list);
    const explosion = (i: number) => t.explosions[i];
    type Name = (i: number) => string | undefined;

    // The kinds of value that recur.
    const ref = (name: string, term: string, of: Name, what: string, note: string) => r.i8(name, term, { show: (v) => named(v, of(v), what), note });
    const group32 = (name: string, term: string, note: string) => r.i32(name, term, { show: (v) => named(v, buildingGroup(v), 'Building group'), note });
    const houses = (name: string, term: string, note: string) => r.bits(name, term, 1, HOUSE_BITS, note, housesOf);
    const level = (name: string, term: string, what: string) =>
        r.i8(name, term, { show: (v) => (v < 0 ? 'Never' : n(v)), note: `The tech level a side needs before ${what}. Missions set each side’s. -1 is never.` });
    const sound = (name: string, term: string, note: string) => r.i32(name, term, { show: (v) => named(v, other.sounds?.[v], 'Sound'), note });
    const weaponField = (name: string, term: string, note: string) => ref(name, term, weapon, 'Weapon', `${note} One of the weapons below. ${NONE}`);
    const boom = (name: string, term: string, note: string) => ref(name, term, explosion, 'Explosion', `${note} One of the explosions below. ${NONE}`);
    const armor = () =>
        r.u8('Armor', 'ArmorType', {
            show: (v) => (other.armors?.[v] ? `${other.armors[v]} (${v})` : `Type ${v}`),
            note: 'What it’s made of: a type of armor of ARMOUR.BIN, which says how much of each weapon’s damage it lets through.',
        });
    const zero = (name: string, term: string) => r.u8(name, term, { note: 'Always 0 in the game’s own file.' });
    const facings = (art: string) =>
        r.group(
            'Frames by direction',
            'DirectionFrames',
            () => {
                for (let i = 0; i < FACINGS; i++)
                    r.u8(`Direction ${i}`, `DirectionFrames[${i}]`, { show: (v) => `Frame ${v}`, note: `Which frame of its art is drawn when ${art} faces this way, counted from its art’s first.` });
                return new Set(data.subarray(r.at - FACINGS, r.at)).size === 1 ? 'The same for all 32' : `${new Set(data.subarray(r.at - FACINGS, r.at)).size} frames`;
            },
            `There are 32 directions to face, and often fewer pictures: this says which one ${art} shows for each.`
        );
    const byte = (name: string, term: string, note: string) => r.u8(name, term, { note });
    const byteTicks = (name: string, term: string, note: string) => r.u8(name, term, { show: ticks, note });

    /** What the community patch keeps in the room after a template: its parts when there's anything there. */
    const patch = (size: number, end: number, parts: () => void) => {
        const length = end - r.at;
        if (!data.subarray(r.at, end).some((b) => b)) {
            r.bytes('Room for more', undefined, length, 'All zeros in the game’s own file. The community patch keeps settings of its own here.');
            return;
        }
        r.group(
            'The community patch’s settings',
            undefined,
            () => {
                parts();
                r.bytes('Unused', '_ZeroBytes', end - r.at, 'Room neither the game nor the community patch uses.');
                return plural(size, 'setting');
            },
            'Settings the community patch’s game reads. The original game ignores them.'
        );
    };
    /** How the patch has a weapon fire: the same for the first and the second. */
    const firing = (which: 'Primary' | 'Secondary', plain: string, unitToo: boolean) => {
        byte(`${plain}: shots in a row`, `${which}WeaponBulkShots`, 'How many shots it fires before the long wait.');
        byteTicks(`${plain}: short wait`, `${which}WeaponShortDelay`, 'How long it waits between the shots in a row.');
        if (which === 'Secondary') byteTicks(`${plain}: long wait`, 'SecondaryWeaponLongDelay', 'How long it takes to reload after them.');
        r.yes(`${plain}: two at once`, `${which}WeaponDoubleShot`, 1, 'Whether it fires two shots at a time.');
        if (unitToo) r.yes(`${plain}: only when told`, `${which}WeaponNoAutoAttack`, 1, 'Whether it doesn’t fire at enemies by itself.');
    };

    const readUnit = (at: number) => {
        r.at = at;
        houses('For the houses', 'OwnerHouse', 'Which houses have this version of the unit. Others may have another version, of the same group.');
        ref('Unit group', 'UnitGroup', unitGroup, 'Unit group', 'What kind of unit it is, whichever house’s. Maps say which units to place by this.');
        armor();
        r.u8('Turning speed', 'UnitRotationSpeed', { show: ticks, note: 'How long it takes to turn by one of the 32 directions: lower is faster.' });
        r.u32('Hit points', 'HitPoints', { note: 'How much damage it takes to destroy it.' });
        r.u32('Speed', 'Speed', { show: perTick, note: 'How fast it moves, in 65,536ths of a pixel in each game tick. SPEED.BIN slows it on rough ground.' });
        weaponField('First weapon', 'PrimaryWeapon', 'What it fires.');
        weaponField('Second weapon', 'SecondaryWeapon', 'What it fires as well, at what the first can’t hit or is too far for.');
        byteTicks('Reload time', 'PrimaryWeaponLongDelay', 'How long it waits after firing before it can fire again.');
        byteTicks('Barrel’s turning speed', 'BarrelRotationSpeed', 'How long its barrel takes to turn by one of the 32 directions: lower is faster.');
        r.u8('Sight', 'SightRadius', { show: (v) => plural(v, 'cell'), note: 'How far around itself it uncovers the map. CIRCLES.BIN says which cells that is.' });
        r.yes('Infantry', 'IsInfantry', 1, 'Whether it’s people on foot: up to 5 of them share a cell, and vehicles can crush them.');
        r.yes('Uses its name', 'UseName', 1, 'As D2kEditor names it. 0 throughout the game’s own file, so what it changes isn’t seen.');
        zero('Padding', '_ZeroPadding19');
        r.i32('Art', 'UnitArt', { show: (v) => named(v, undefined, 'Entry'), note: `What it looks like: an entry of the unit art tables below. ${NONE}` });
        r.i32('Barrel’s art', 'BarrelArt', { show: (v) => named(v, undefined, 'Entry'), note: `What its turret or barrel looks like, drawn over it: another entry of the same tables. ${NONE}` });
        r.u32('Cost', 'Cost', { show: (v) => plural(v, 'credit'), note: 'What it costs to build.' });
        r.u32('Build speed', 'BuildSpeed', { show: buildSpeed, note: BUILD_SPEED });
        level('Tech level', 'TechLevel', 'it can build this');
        r.yes('Sold at the Starport', 'AvailableInStarport', 1, 'Whether it can be ordered from the Starport.');
        r.yes('Fires from its barrel', 'PrimaryWeaponUseBarrel', 1, 'Whether the barrel turns to aim. Otherwise the whole unit does.');
        r.u8('Upgrades needed', 'Prereq1UpgradesNeeded', { note: 'How many times the building that makes it must have been upgraded.' });
        group32('Building needed', 'Prereq1BuildingGroup', `The kind of building that makes it. ${NONE}`);
        houses('Building’s houses', 'Prereq1OwnerHouse', 'Whose version of that building it takes.');
        r.pick('Behavior', 'SpecialBehavior', 1, UNIT_BEHAVIORS, 'What it can do that other units can’t: the game has code of its own for each of these.');
        byte('Unknown', '_ProbablyUnused46', 'Probably not used. In the game’s own file it’s 1 for infantry and 0 for the rest.');
        boom('Explosion when destroyed', 'DeathExplosion', 'What’s seen and heard when it’s destroyed.');
        group32('Second building needed', 'Prereq2BuildingGroup', `Another kind of building the side must have. ${NONE}`);
        byte('Unknown', '_ProbablyUnused52', 'Probably not used. In the game’s own file it’s 1 for most vehicles and aircraft, and 0 for infantry.');
        r.yes('Crushes infantry', 'CanCrushInfantry', 1, 'Whether it can drive over infantry.');
        byte('Health bar’s size', 'HealthBarSize', 'Which size of health bar is shown over it.');
        r.i8('Muzzle’s distance', 'PrimaryWeaponShootOffset', { show: (v) => plural(v, 'pixel'), note: 'How far along the barrel from its middle its shots start.' });
        r.bits('Flags', 'Flags', 4, UNIT_FLAGS, 'What it starts with, a bit each.');
        facings('it');
        r.group(
            'Voices',
            'Voices',
            () => {
                ['When it’s picked', 'When it’s given an order'].forEach((when, w) =>
                    ['Atreides', 'Harkonnen', 'Ordos'].forEach((house, k) => {
                        for (let i = 0; i < 3; i++)
                            r.u32(`${when}, ${house} ${i + 1}`, `Voices[${w * 9 + k * 3 + i}]`, {
                                show: (v) => (other.sounds?.[v] ? `${other.sounds[v]} (${v})` : `Sound ${v}`),
                                note: 'What it answers: an entry of SAMPLES.UIB. The game plays one of the three.',
                            });
                    })
                );
                return '18 sounds';
            },
            'What it says: three answers each for being picked and being given an order, in each of the three houses’ voices.'
        );
        r.u32('Voice priority', 'VoicePriority', { note: 'Which unit answers when several are picked together: the one with the highest.' });
        boom('Muzzle flash', 'MuzzleFlashExplosion', 'What’s shown at the barrel’s end when it fires.');
        r.pick('Moves by', 'SpeedType', 1, { 0: 'Infantry', 1: 'Tracks', 2: 'Wheels', 3: 'Flying' }, 'A column of SPEED.BIN: how fast it goes on each kind of ground.');
        r.yes('Multiplayer only', 'MultiplayerOnly', 1, 'Whether it can’t be built in the campaign.');
        patch(27, at + UNIT_SIZE, () => {
            r.yes('Gets better', 'UpgradeAllowed', 1, 'Whether it can be upgraded to another unit.');
            byte('Becomes', 'UpgradeTargetType', 'The unit it’s upgraded to: one of the units here.');
            byte('Where it can go', 'MovementRestriction', 'A limit on the ground it can move over.');
            firing('Primary', 'First weapon', true);
            byte('First weapon: angle', 'PrimaryWeaponShootAngle', 'Which way it fires from, compared to where the barrel points.');
            firing('Secondary', 'Second weapon', true);
            byte('Second weapon: muzzle’s distance', 'SecondaryWeaponShootOffset', 'How far from the unit’s middle its shots start, in pixels.');
            byte('Second weapon: angle', 'SecondaryWeaponShootAngle', 'Which way it fires from, compared to where the barrel points.');
            byte('Ground it can go on', 'MovementRestrictionTerrain', 'The kinds of ground the limit above is about.');
            byte('Its own death sounds', 'CustomDeathSoundNumber', 'How many sounds of its own there are for its death.');
            r.u32('First death sound', 'CustomDeathSound', { note: 'The first of them: an entry of SAMPLES.UIB.' });
            r.yes('Not eaten', 'NotEdible', 1, 'Whether sandworms leave it alone.');
            byte('Storage', 'StorageCapacity', 'How much spice it carries.');
            r.i8('First weapon: height', 'PrimaryWeaponShootYOffset', { note: 'How far up or down its shots start, in pixels.' });
            r.i8('Second weapon: height', 'SecondaryWeaponShootYOffset', { note: 'The same, for the second weapon.' });
            r.yes('Second weapon: from the barrel', 'SecondaryWeaponUseBarrel', 1, 'Whether the second weapon fires from the barrel too.');
            byte('Which weapon first', 'WeaponPriority', 'Which of its weapons it would rather fire.');
        });
        return housesOf(data[at]);
    };

    const readBuilding = (at: number) => {
        r.at = at;
        const isTurret = data[at + 15] !== 0;
        r.u32('Hit points', 'HitPoints', { note: 'How much damage it takes to destroy it.' });
        houses('For the houses', 'OwnerHouse', 'Which houses have this version of the building. Others may have another version, of the same group.');
        armor();
        byteTicks('Barrel’s turning speed', 'BarrelRotationSpeed', 'How long a turret takes to turn by one of the 32 directions: lower is faster.');
        byteTicks('Reload time', 'PrimaryWeaponLongDelay', 'How long a turret waits after firing before it can fire again.');
        r.yes('Shakes the screen', 'ScreenShake', 4, 'Whether the screen shakes when it’s destroyed.');
        weaponField('First weapon', 'PrimaryWeapon', 'What it fires.');
        weaponField('Second weapon', 'SecondaryWeapon', 'What it fires as well.');
        r.u8('Sight', 'SightRadius', { show: (v) => plural(v, 'cell'), note: 'How far around itself it uncovers the map. CIRCLES.BIN says which cells that is.' });
        r.yes('Acts as a turret', 'ActLikeTurret', 1, 'Whether it aims and fires.');
        level('Tech level', 'TechLevelBuild', 'it can build this');
        [1, 2, 3].forEach((k) => level(`Tech level, upgrade ${k}`, `TechLevelUpgrade${k}`, `it can upgrade this ${k === 1 ? 'once' : k === 2 ? 'a second time' : 'a third time'}`));
        r.i32('Art', 'BuildingArt', { show: (v) => named(v, undefined, 'Entry'), note: `What it looks like: an entry of the building art table below. ${NONE}` });
        r.i32('Barrel’s art', 'BarrelArt', { show: (v) => named(v, undefined, 'Entry'), note: `What a turret’s barrel looks like: another entry of the same table. ${NONE}` });
        r.u32('Cost', 'CostBuild', { show: (v) => plural(v, 'credit'), note: 'What it costs to build.' });
        [1, 2, 3].forEach((k) => r.u32(`Cost, upgrade ${k}`, `CostUpgrade${k}`, { show: (v) => plural(v, 'credit'), note: 'What that upgrade costs.' }));
        r.u32('Build speed', 'BuildSpeedBuild', { show: buildSpeed, note: BUILD_SPEED });
        [1, 2, 3].forEach((k) => r.u32(`Build speed, upgrade ${k}`, `BuildSpeedUpgrade${k}`, { show: buildSpeed, note: `How fast that upgrade goes, counted the same way.` }));
        r.i32('Power', 'PowerConsumption', { show: (v) => (v < 0 ? `Makes ${n(-v)}` : v ? `Uses ${n(v)}` : 'None'), note: 'Above 0, how much power it uses; below 0, how much it makes.' });
        group32('Building needed', 'Prereq1BuildingGroup', `The kind of building the side must have to build it. ${NONE}`);
        houses('That building’s houses', 'Prereq1OwnerHouse', 'Whose version of that building it takes.');
        r.u8('Upgrades needed', 'Prereq1UpgradesNeeded', { note: 'How many times that building must have been upgraded.' });
        r.yes('Uses its name', 'UseName', 1, 'As D2kEditor names it. 0 throughout the game’s own file, so what it changes isn’t seen.');
        zero('Padding', '_ZeroPadding71');
        group32('Second building needed', 'Prereq2BuildingGroup', `Another kind of building the side must have. ${NONE}`);
        houses('Second building’s houses', 'Prereq2OwnerHouse', 'Whose version of that second building it takes.');
        r.u8('Second building’s upgrades', 'Prereq2UpgradesNeeded', { note: 'How many times the second building must have been upgraded.' });
        r.yes('Needs enough power', 'RequireEnoughPower', 1, 'Whether it stops working when the side uses more power than it makes.');
        boom('Explosion when destroyed', 'DeathExplosion', 'What’s seen and heard when it’s destroyed.');
        r.bits('Cells it takes', 'TilesOccupiedAll', 4, GRID, 'Which cells it covers, of 4 × 4 from its top left. Each row here is one of the grid’s, # for a cell it covers.', footprint);
        r.bits('Cells it blocks', 'TilesOccupiedSolid', 4, GRID, 'Which of those cells nothing can drive over. The rest, such as a Refinery’s dock, are open.', footprint);
        r.bits('Flags', 'Flags', 4, BUILDING_FLAGS, 'What it’s like, a bit each.');
        r.pick('Behavior', 'SpecialBehavior', 1, BUILDING_BEHAVIORS, 'What it’s for: the game has code of its own for each of these.');
        byte('Selling order', 'SellPriority', 'Which building the computer’s sides sell first when they need to: the one with the highest.');
        zero('Unused', '_ProbablyUnused94');
        byte('Health bar’s size', 'HealthBarSize', 'Which size of health bar is shown over it.');
        const offset = (name: string, term: string, note: string, unit: string) => r.i8(name, term, { show: (v) => plural(v, unit), note });
        if (isTurret) {
            offset('Muzzle flash, across', 'ExitPoint1X', 'How far right the flash is drawn when it fires. In other buildings, this is where units come out.', 'pixel');
            offset('Muzzle flash, down', 'ExitPoint1Y', 'How far down the flash is drawn.', 'pixel');
        } else {
            offset('Way out, across', 'ExitPoint1X', 'Where units come out, or go in to a Refinery or Repair Pad: how many cells right of its top left one.', 'cell');
            offset('Way out, down', 'ExitPoint1Y', 'The same, down.', 'cell');
        }
        if (data[at + 92] === HARKONNEN_PALACE) {
            offset('Launch, across', 'ExitPoint2X', 'Where its Death Hand missile takes off, from its picture’s left. In other buildings, this is where units go once they’re out.', 'pixel');
            offset('Launch, down', 'ExitPoint2Y', 'The same, down.', 'pixel');
        } else {
            offset('Then to, across', 'ExitPoint2X', 'Where a unit goes once it’s out: how many cells right of its top left one.', 'cell');
            offset('Then to, down', 'ExitPoint2Y', 'The same, down.', 'cell');
        }
        facings('a turret');
        zero('Unused', '_ProbablyUnused132');
        byteTicks('Animation’s speed', 'AnimationSpeed', 'How long each frame of its animation is shown.');
        r.u8('Art’s height', 'ArtHeight', { show: pixels, note: 'How tall the building is on the ground.' });
        r.u8('Art’s width', 'ArtWidth', { show: pixels, note: 'How wide the building is on the ground.' });
        r.u8('Building group', 'BuildingGroup', {
            show: (v) => named(v, buildingGroup(v), 'Building group'),
            note: 'What kind of building it is, whichever house’s. Maps say which buildings to place by this.',
        });
        r.u8('Building’s first frame', 'BuildupFramesToShow', { show: (v) => plural(v, 'frame'), note: 'How many frames of its going up are shown before the building itself is drawn under them.' });
        byte('Art while going up', 'BuildupArt', 'How it looks as it’s put up: an entry of the build-up table below.');
        byte('Animation', 'BuildingAnimation', 'Its animation: an entry of the building animation table below.');
        boom('Muzzle flash', 'MuzzleFlashExplosion', 'What’s shown when it fires.');
        patch(15, at + BUILDING_SIZE, () => {
            byte('Where it can go', 'BuildRestriction', 'A limit on the ground it can be built on.');
            byte('Farthest from a building', 'BuildMaxDistance', 'How many cells from the side’s other buildings it can be put.');
            firing('Primary', 'First weapon', false);
            byte('First weapon: muzzle’s distance', 'PrimaryWeaponShootOffset', 'How far from its middle its shots start, in pixels.');
            byte('First weapon: angle', 'PrimaryWeaponShootAngle', 'Which way it fires from, compared to where the barrel points.');
            firing('Secondary', 'Second weapon', false);
            byte('Second weapon: muzzle’s distance', 'SecondaryWeaponShootOffset', 'How far from its middle its shots start, in pixels.');
            byte('Second weapon: angle', 'SecondaryWeaponShootAngle', 'Which way it fires from, compared to where the barrel points.');
            byte('Ground it can go on', 'BuildRestrictionTerrain', 'The kinds of ground the limit above is about.');
            byte('Padding', '_Padding', 'Fills out to a multiple of 4 bytes.');
            r.u32('Storage', 'StorageCapacity', { show: (v) => plural(v, 'credit'), note: 'How much spice it holds.' });
        });
        return housesOf(data[at + 4]);
    };

    const readWeapon = (at: number) => {
        r.at = at;
        r.u32('Speed', 'ProjectileSpeed', { show: perTick, note: 'How fast its shot flies, in 65,536ths of a pixel in each game tick.' });
        r.u32('Damage', 'Damage', { note: 'How many hit points a hit takes, before the target’s armor lessens it.' });
        r.bits('Flags', 'Flags', 4, WEAPON_FLAGS, 'How its shot behaves, a bit each.');
        sound('Firing sound', 'FiringSound', `What’s heard when it fires: an entry of SAMPLES.UIB. ${NONE}`);
        byte('Shot’s art', 'ProjectileArt', 'What the shot looks like: an entry of the projectile art table below.');
        boom('Explosion when it hits', 'HitExplosion', 'What’s seen and heard where it hits.');
        boom('Trail', 'TrailExplosion', 'What it leaves behind it as it flies, when its flags say it does.');
        byte('Unknown', '_Unknown19', 'What it’s for isn’t known.');
        r.yes('Hits aircraft', 'AntiAircraft', 1, 'Whether it can be fired at what’s flying.');
        r.u8('Warhead', 'Warhead', {
            show: (v) => (other.warheads?.[v] ? `${other.warheads[v]} (${v})` : `Warhead ${v}`),
            note: 'What it hits with: a warhead of ARMOUR.BIN, which says how much each type of armor lets through and how wide the blast is.',
        });
        byte('Inaccuracy', 'Inaccuracy', 'How far its shots stray from what they’re fired at. 0 in every weapon of the game’s own file.');
        r.pick('Behavior', 'Behavior', 1, WEAPON_BEHAVIORS, 'How its shot is drawn. Only the community patch has any but the first.');
        r.u32('Range', 'Range', { show: pixels, note: 'How far it reaches. A cell of the map is 32 pixels.' });
        return `Damage ${n(r.u32At(at + 4))}, range ${pixels(r.u32At(at + 24))}`;
    };

    const readExplosion = (at: number) => {
        r.at = at;
        byte('Its own number', 'MyIndex', 'Where it is in this table, counted from 0.');
        r.u8('Blinking', 'MuzzleFlashPattern', {
            show: (v) => (v ? Array.from({ length: 8 }, (_, i) => (v & (1 << i) ? 'on' : 'off')).join(' ') : 'None'),
            note: 'For the flash of a gun: whether it’s seen in each of the 8 game ticks it lasts, a bit each.',
        });
        byte('Repeats', 'RepeatCount', 'How many more times its animation is played.');
        byteTicks('Animation’s delay', 'AnimationDelay', 'How much longer each frame is shown.');
        sound('Sound', 'Sound', `What’s heard with it: an entry of SAMPLES.UIB. ${NONE}`);
        const heard = r.i32At(at + 4);
        return heard < 0 ? 'No sound' : named(heard, other.sounds?.[heard], 'Sound');
    };

    // A table: the templates its count says are used, then the room after them as one.
    const table = (title: string, term: string, slots: number, size: number, count: number, one: string, name: Name, read: (at: number) => string, itemNote: string, note: string) =>
        r.group(
            title,
            term,
            () => {
                const start = r.at;
                for (let i = 0; i < count; i++) {
                    r.group(`${one} ${i}${name(i) ? ` “${name(i)}”` : ''}`, `${term}[${i}]`, () => read(start + i * size), itemNote);
                }
                rest(count, slots, size);
                return `${count} of ${slots} used`;
            },
            note
        );
    const rest = (count: number, slots: number, size: number) => {
        if (count >= slots) return;
        const end = r.at + (slots - count) * size;
        const used = data.subarray(r.at, end).some((b) => b);
        r.bytes(
            count === slots - 1 ? `Unused ${count}` : `Unused ${count}–${slots - 1}`,
            undefined,
            end - r.at,
            used ? 'Past the ones that are used. The game never reads them, though they aren’t empty.' : 'Room for more, all zeros.'
        );
    };
    // A table of numbers, one for each of something: those in use one by one.
    const numbers = (title: string, term: string, slots: number, count: number, size: 1 | 4, label: (i: number) => string, note: string, each: string, show?: (v: number) => string) =>
        r.group(
            title,
            term,
            () => {
                const inUse = Math.max(0, Math.min(count, slots));
                for (let i = 0; i < inUse; i++) (size === 1 ? r.u8 : r.i32).call(r, label(i), `${term}[${i}]`, { show, note: each });
                rest(inUse, slots, size);
                return `${inUse} of ${slots} used`;
            },
            note
        );
    const nameTable = (title: string, term: string, slots: number, width: number, names: string[], one: string, note: string) =>
        r.group(
            title,
            term,
            () => {
                names.forEach((_, i) => r.fixed(`${one} ${i}`, `${term}[${i}]`, width, `Its name. ${width} characters, filled out with zeros.`));
                rest(names.length, slots, width);
                return `${names.length} of ${slots} used`;
            },
            note
        );
    const countByte = (name: string, term: string, note: string) => r.u8(name, term, { note });
    const count32 = (name: string, term: string, note: string) => r.i32(name, term, { note });

    // What the art tables' entries are used by, to name them.
    const i32 = (at: number) => r.i32At(at);
    const usedBy = (count: number, base: number, size: number, at: number[], name: Name, wide = true) => {
        const by = new Map<number, string>();
        for (let i = 0; i < count; i++)
            for (const k of at) {
                const v = wide ? i32(base + i * size + k) : data[base + i * size + k];
                if (v >= 0 && !by.has(v)) by.set(v, name(i) ?? `${i}`);
            }
        return (i: number) => (by.has(i) ? `Entry ${i} (${by.get(i)})` : `Entry ${i}`);
    };
    const unitArt = usedBy(t.counts.units, AT.units, UNIT_SIZE, [20, 24], unit);
    const buildingArt = usedBy(t.counts.buildings, AT.buildings, BUILDING_SIZE, [20, 24], building);
    const shotArt = usedBy(t.counts.weapons, AT.weapons, WEAPON_SIZE, [16], weapon, false);
    const buildupArt = usedBy(t.counts.buildings, AT.buildings, BUILDING_SIZE, [138], building, false);
    const animationArt = usedBy(t.counts.buildings, AT.buildings, BUILDING_SIZE, [139], building, false);
    const frames = (v: number) => plural(v, 'frame');

    table(
        'Units',
        'UnitDefinitions',
        UNIT_SLOTS,
        UNIT_SIZE,
        t.counts.units,
        'Unit',
        unit,
        readUnit,
        'Everything the game knows about one unit: what it costs, how it moves and fights, and how it looks and sounds.',
        'The game’s units. A unit that differs from house to house has a version for each, and all of them are in one group.'
    );
    table(
        'Buildings',
        'BuildingDefinitions',
        BUILDING_SLOTS,
        BUILDING_SIZE,
        t.counts.buildings,
        'Building',
        building,
        readBuilding,
        'Everything the game knows about one building: what it costs, what it needs, what it does and how it looks.',
        'The game’s buildings, a version for each house that has its own.'
    );
    table(
        'Weapons',
        'WeaponDefinitions',
        WEAPON_SLOTS,
        WEAPON_SIZE,
        t.counts.weapons,
        'Weapon',
        weapon,
        readWeapon,
        'One weapon: what it fires, how far, and what happens when it hits.',
        'What the units and buildings above fire. Several can share one.'
    );
    table(
        'Explosions',
        'ExplosionDefinitions',
        EXPLOSION_SLOTS,
        EXPLOSION_SIZE,
        t.counts.explosions,
        'Explosion',
        explosion,
        readExplosion,
        'One effect: how it’s played, and its sound.',
        'Every effect that’s shown for a moment: explosions, smoke, dust, the flash of a gun. The rest about them is in tables of their own below.'
    );
    const unitArtCount = i32(AT.unitArtCount);
    numbers(
        'Unit art: frames',
        'UnitArtAnimationFrames',
        UNIT_ART_SLOTS,
        unitArtCount,
        4,
        unitArt,
        'How many frames of moving each unit’s art has. The frames themselves are in DATA.R8, one entry’s after another’s.',
        'How many frames it has for each direction.',
        frames
    );
    numbers(
        'Unit art: directions',
        'UnitArtDirectionFrames',
        UNIT_ART_SLOTS,
        unitArtCount,
        4,
        unitArt,
        'How many directions each unit’s art is drawn in.',
        'How many directions there are pictures of.',
        (v) => plural(v, 'direction')
    );
    count32('Unit art used', 'UnitArtCount', 'How many entries of the two unit art tables are used.');
    countByte('Units used', 'UnitCount', 'How many units there are in the first table.');
    count32('Explosion art used', 'AnimationArtCount', 'How many entries of the next table are used.');
    numbers(
        'Explosion art: frames',
        'AnimationArtFrames',
        EXPLOSION_SLOTS,
        i32(AT.animationArtCount),
        4,
        (i) => `${explosion(i) ?? `Explosion ${i}`}`,
        'How many frames each explosion’s animation has, in the order of the explosions.',
        'How many frames of DATA.R8 it takes.',
        frames
    );
    countByte('Explosions used', 'ExplosionCount', 'How many explosions there are.');
    count32('Weapons used', 'WeaponCount', 'How many weapons there are.');
    numbers(
        'Projectile art: directions',
        'ProjectileArtDirections',
        WEAPON_SLOTS,
        data[AT.projectileArtCount],
        4,
        shotArt,
        'How many frames each kind of shot has: one for each direction it can fly in, or for its animation.',
        'How many frames of DATA.R8 it takes.',
        frames
    );
    countByte('Projectile art used', 'ProjectileArtCount', 'How many entries of the table before it are used.');
    const buildingArtCount = i32(AT.buildingArtCount);
    count32('Building art used', 'BuildingArtCount', 'How many entries of the next table are used.');
    numbers(
        'Building art: directions',
        'BuildingArtDirections',
        BUILDING_ART_SLOTS,
        buildingArtCount,
        4,
        buildingArt,
        'How many directions each building’s art is drawn in: 1, except for turrets, and walls, whose pictures are for the ways they join.',
        'How many pictures it has, for each direction or joint.',
        (v) => plural(v, 'picture')
    );
    countByte('Buildings used', 'BuildingCount', 'How many buildings there are in the second table.');
    nameTable(
        'Building names',
        'BuildingNameStrings',
        BUILDING_SLOTS,
        450,
        t.buildings,
        'Building',
        'What the buildings are called, in the order of their table. The names players see are in TEXT.UIB.'
    );
    nameTable('Weapon names', 'WeaponStrings', WEAPON_SLOTS, 50, t.weapons, 'Weapon', 'What the game’s makers called each weapon.');
    nameTable('Explosion names', 'ExplosionStrings', EXPLOSION_SLOTS, 50, t.explosions, 'Explosion', 'What the game’s makers called each explosion.');
    nameTable('Unit names', 'UnitNameStrings', UNIT_SLOTS, 450, t.units, 'Unit', 'What the units are called, in the order of their table. The names players see are in TEXT.UIB.');
    nameTable('Unit group names', 'UnitGroupStrings', UNIT_SLOTS, 50, t.unitGroups, 'Unit group', 'The kinds of unit. A group’s units are one kind’s versions for different houses.');
    nameTable(
        'Building group names',
        'BuildingGroupStrings',
        BUILDING_SLOTS,
        50,
        t.buildingGroups,
        'Building group',
        'The kinds of building. A group’s buildings are one kind’s versions for different houses.'
    );
    const kinds: Partial<Record<GroupIdKind, [Name, string]>> = {
        'unit group': [unitGroup, 'Unit group'],
        'building group': [buildingGroup, 'Building group'],
        unit: [unit, 'Unit'],
        weapon: [weapon, 'Weapon'],
        explosion: [explosion, 'Explosion'],
    };
    r.group(
        'Special uses',
        'GroupIDs',
        () => {
            GROUP_IDS.forEach(({ kind, name }, i) => {
                const of = kinds[kind];
                r.i8(name, `GroupIDs[${i}]`, {
                    show: (v) => (of ? named(v, of[0](v), of[1]) : n(v)),
                    note: kind === 'count' ? 'How many of the debris weapons above are used.' : of ? `Which ${kind} the game uses for this. ${NONE}` : 'The game doesn’t use it.',
                });
            });
            return `${GROUP_IDS.length} of them`;
        },
        'What the game itself needs to find: which unit is the MCV, which building the Refinery, which explosion a sandworm’s sign, and so on.'
    );
    r.group(
        'Explosion art: drawing',
        'AnimationArtFlags',
        () => {
            const inUse = Math.max(0, Math.min(i32(AT.animationArtCount), EXPLOSION_SLOTS));
            for (let i = 0; i < inUse; i++) r.bits(explosion(i) ?? `Explosion ${i}`, `AnimationArtFlags[${i}]`, 4, EXPLOSION_FLAGS, 'How it’s drawn over what’s behind it, a bit each.');
            rest(inUse, EXPLOSION_SLOTS, 4);
            return `${inUse} of ${EXPLOSION_SLOTS} used`;
        },
        'How each explosion is drawn, in the order of the explosions.'
    );
    numbers(
        'Building animation: frames',
        'BuildingAnimationFrames',
        BUILDING_SLOTS,
        BUILDING_SLOTS,
        1,
        animationArt,
        'How many frames each building’s animation has. Buildings name an entry of it.',
        'How many frames of DATA.R8 it takes.',
        frames
    );
    numbers(
        'Going up: frames',
        'BuildupArtFrames',
        BUILDING_SLOTS,
        BUILDING_SLOTS,
        1,
        buildupArt,
        'How many frames each building’s going up has. Buildings name an entry of it.',
        'How many frames of DATA.R8 it takes.',
        frames
    );
    countByte('Building groups used', 'BuildingGroupCount', 'How many kinds of building there are.');
    countByte('Unit groups used', 'UnitGroupCount', 'How many kinds of unit there are.');
    r.bytes('More explosions', undefined, data.length - TEMPLATES_SIZE, 'Past the original layout. Files made for the community patch have room for more explosions here, which aren’t read.');
    return r.fields;
}
