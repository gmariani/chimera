import { child, elements, type XmlNode } from '../../core/xml';

/**
 * Word's lists. A paragraph says which list (w:num) and how deep it is; the list's definition (w:abstractNum) has a
 * format for each of its nine levels, and the pattern its label is made by: "%1.%2)" is this level's number after the
 * one above. The numbers themselves aren't in the file: they're counted as the document is laid out, as here.
 *
 * ECMA-376, part 1, 17.9. Formats of other scripts than Latin are shown as plain numbers, and numbers in words in English.
 */

export interface ListLevel {
    format: string;
    /** "%1.%2": the numbers of the levels it names, in its text. */
    pattern: string;
    start: number;
    /** The level whose next number starts this one over; 0 for never. */
    restart: number | null;
    /** All its numbers plain, whatever their levels' formats. */
    legal: boolean;
    after: 'tab' | 'space' | 'nothing';
    /** The paragraph style that goes with the level. */
    style?: string;
    pPr?: XmlNode;
    rPr?: XmlNode;
}

interface List {
    /** Lists made from one definition count together. */
    definition: string;
    levels: (ListLevel | undefined)[];
    startOver: (number | undefined)[];
}

const LEVELS = 9;
const number = (s: string | undefined, or: number) => (s !== undefined && /^-?\d{1,9}$/.test(s) ? Number(s) : or);

function readLevel(e: XmlNode): ListLevel {
    const value = (name: string) => child(e, name)?.attributes['w:val'];
    const legal = child(e, 'w:isLgl');
    return {
        format: value('w:numFmt') ?? 'decimal',
        pattern: (value('w:lvlText') ?? '').slice(0, 200),
        start: number(value('w:start'), 0),
        restart: value('w:lvlRestart') === undefined ? null : number(value('w:lvlRestart'), 0),
        legal: !!legal && !/^(0|false|off)$/.test(legal.attributes['w:val'] ?? ''),
        after: value('w:suff') === 'space' ? 'space' : value('w:suff') === 'nothing' ? 'nothing' : 'tab',
        style: value('w:pStyle'),
        pPr: child(e, 'w:pPr'),
        rPr: child(e, 'w:rPr'),
    };
}

const depth = (e: XmlNode) => number(e.attributes['w:ilvl'], -1);

export class Lists {
    private readonly lists = new Map<string, List>();

    /** `styleList` says which list a list style names: a definition can leave its levels to one. */
    constructor(root: XmlNode | null, styleList: (style: string) => string | undefined) {
        const definitions = new Map<string, XmlNode>();
        const numbered = new Map<string, XmlNode>();
        for (const e of elements(root)) {
            if (e.name === 'w:abstractNum') definitions.set(e.attributes['w:abstractNumId'] ?? '', e);
            else if (e.name === 'w:num') numbered.set(e.attributes['w:numId'] ?? '', e);
        }
        const definitionOf = (num: XmlNode | undefined) => child(num, 'w:abstractNumId')?.attributes['w:val'] ?? '';
        for (const [id, num] of numbered) {
            let definition = definitionOf(num);
            const link = child(definitions.get(definition), 'w:numStyleLink')?.attributes['w:val'];
            const linked = link === undefined ? undefined : numbered.get(styleList(link) ?? '');
            if (linked) definition = definitionOf(linked);
            const list: List = { definition, levels: new Array(LEVELS), startOver: new Array(LEVELS) };
            for (const e of elements(definitions.get(definition))) if (e.name === 'w:lvl' && depth(e) >= 0 && depth(e) < LEVELS) list.levels[depth(e)] = readLevel(e);
            for (const e of elements(num)) {
                const at = depth(e);
                if (e.name !== 'w:lvlOverride' || at < 0 || at >= LEVELS) continue;
                const own = child(e, 'w:lvl');
                if (own) list.levels[at] = readLevel(own);
                const start = child(e, 'w:startOverride')?.attributes['w:val'];
                if (start !== undefined) list.startOver[at] = number(start, 1);
            }
            this.lists.set(id, list);
        }
    }

    get(id: string): List | undefined {
        return this.lists.get(id);
    }

    /** How deep in the list a paragraph of this style is, when one of its levels goes with the style; -1 when none does. */
    levelOfStyle(id: string, style: string): number {
        return this.lists.get(id)?.levels.findIndex((l) => l?.style === style) ?? -1;
    }
}

/** Counts lists' numbers through one run of text: the body's, or a header's. */
export class Counter {
    private readonly counts = new Map<string, (number | undefined)[]>();
    private readonly started = new Set<string>();

    constructor(private readonly lists: Lists) {}

    /** The next label of the list at that depth. */
    next(id: string, at: number): { level: ListLevel; label: string } | null {
        const list = this.lists.get(id);
        const level = list?.levels[at];
        if (!list || !level) return null;
        let counts = this.counts.get(list.definition);
        if (!counts) this.counts.set(list.definition, (counts = new Array(LEVELS)));
        // The first time a list starts a level over, it does so whatever its definition had come to.
        if (list.startOver[at] !== undefined && !this.started.has(`${id}/${at}`)) {
            this.started.add(`${id}/${at}`);
            counts[at] = undefined;
        }
        const current = counts[at];
        counts[at] = current === undefined ? (list.startOver[at] ?? level.start) : current + 1;
        // Levels passed over on the way down count as used: 1.1.1 with no 1.1 before it is followed by 1.2, not 1.1.
        for (let i = 0; i < at; i++) counts[i] ??= list.levels[i]?.start ?? 1;
        for (let i = at + 1; i < LEVELS; i++) {
            const restart = list.levels[i]?.restart;
            // A level starts over after any above it, or only after the one it names (counted from 1) and those above that.
            if (restart === null || restart === undefined || (restart > 0 && at < restart)) counts[i] = undefined;
        }
        if (level.format === 'bullet') return { level, label: level.pattern };
        if (level.format === 'none') return { level, label: level.pattern.replace(/%\d/g, '') };
        const label = level.pattern.replace(/%([1-9])/g, (_, d: string) => {
            const i = Number(d) - 1;
            const named = list.levels[i];
            if (!named || i > at) return '';
            return numberText(counts[i] ?? named.start, level.legal && i !== at ? 'decimal' : named.format);
        });
        return { level, label };
    }
}

const ROMAN: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
];
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINALS: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
/** A number in words, up to 999. */
function words(v: number, ordinal: boolean): string {
    if (v < 0 || v > 999) return String(v);
    const rest = v % 100;
    const small = rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10) - 2]}${rest % 10 ? `-${ONES[rest % 10]}` : ''}`;
    const all = v < 100 ? small : `${ONES[Math.floor(v / 100)]} hundred${rest ? ` ${small}` : ''}`;
    return ordinal ? all.replace(/[a-z]+$/, (last) => ORDINALS[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`)) : all;
}

/** A number as a list or a note shows it. */
export function numberText(v: number, format: string): string {
    switch (format) {
        case 'upperRoman':
        case 'lowerRoman': {
            if (v < 1 || v > 32_767) return String(v);
            let out = '';
            let left = v;
            for (const [worth, letters] of ROMAN)
                while (left >= worth) {
                    out += letters;
                    left -= worth;
                }
            return format === 'lowerRoman' ? out.toLowerCase() : out;
        }
        case 'upperLetter':
        case 'lowerLetter': {
            // After Z come AA, BB, and so on.
            if (v < 1 || v > 780) return String(v);
            const letter = String.fromCharCode(65 + ((v - 1) % 26)).repeat(Math.ceil(v / 26));
            return format === 'lowerLetter' ? letter.toLowerCase() : letter;
        }
        case 'ordinal':
            return `${v}${v % 100 > 10 && v % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][v % 10] ?? 'th')}`;
        case 'decimalZero':
            return v >= 0 && v < 10 ? `0${v}` : String(v);
        case 'hex':
            return v >= 0 ? v.toString(16).toUpperCase() : String(v);
        case 'numberInDash':
            return `- ${v} -`;
        case 'chicago':
            return v > 0 && v <= 40 ? '*†‡§'[(v - 1) % 4].repeat(Math.ceil(v / 4)) : String(v);
        case 'cardinalText':
        case 'ordinalText': {
            const s = words(v, format === 'ordinalText');
            return s.charAt(0).toUpperCase() + s.slice(1);
        }
        case 'none':
            return '';
        default:
            return String(v);
    }
}
