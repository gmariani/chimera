import type { Matrix } from '../../core/types';
import { child, elements, type XmlNode } from '../../core/xml';
import { Path } from '../metafile/drawing';
import { PRESET_SHAPES } from './preset-shapes';

/**
 * A shape's outline in DrawingML: named values ("guides") worked out from the shape's width and height by formulas, and
 * paths whose points are guides. The ready-made shapes are written the same way (preset-shapes.ts) as the ones a file
 * draws for itself (a:custGeom), so both go through here.
 *
 * ECMA-376 part 1, 20.1.9, "Shape Definitions and Attributes".
 */

/** Guides and commands read from one shape: past any drawn by hand, and a file can name thousands of shapes. */
const MOST_GUIDES = 5_000;
const MOST_COMMANDS = 50_000;
/** Angles are in 60,000ths of a degree. */
const RADIANS = Math.PI / (180 * 60_000);

export interface ShapePath {
    path: Path;
    /** How it's filled: as the shape is, lighter or darker than that, or not at all. */
    fill: 'norm' | 'none' | 'lighten' | 'lightenLess' | 'darken' | 'darkenLess';
    stroke: boolean;
    /** Its ends, for arrowheads: each the point, and one on the line just before it; none when it's closed. */
    ends?: [start: End, end: End];
}
type End = { at: [number, number]; from: [number, number] };

export interface Outline {
    paths: ShapePath[];
    /** Where its text goes: left, top, right, bottom, in the shape's own units. */
    text: [number, number, number, number];
}

type Command = { kind: string; args: string[] };
interface PathSource {
    w?: number;
    h?: number;
    fill: string;
    stroke: boolean;
    commands: Command[];
}
interface Source {
    guides: [name: string, formula: string[]][];
    text: string[];
    paths: PathSource[];
}

const ARGS: Record<string, number> = { M: 2, L: 2, C: 6, Q: 4, A: 4, Z: 0 };
const kept = new Map<string, Source>();

function preset(name: string): Source | null {
    if (!Object.hasOwn(PRESET_SHAPES, name)) return null;
    let source = kept.get(name);
    if (source) return source;
    const [adjustments, guides, text, ...paths] = PRESET_SHAPES[name].split('|');
    const list = (s: string) => (s ? s.split(';').map((g) => g.split(' ')) : []);
    source = {
        guides: [...list(adjustments).map(([n, v]): [string, string[]] => [n, ['val', v]]), ...list(guides).map(([n, ...f]): [string, string[]] => [n, f])],
        text: text.split(' '),
        paths: paths.map((p) => {
            const colon = p.indexOf(':');
            const attributes = Object.fromEntries(
                p
                    .slice(0, colon)
                    .split(',')
                    .map((a) => a.split('='))
            );
            const words = p.slice(colon + 1).split(' ');
            const commands: Command[] = [];
            for (let i = 0; i < words.length;) {
                const kind = words[i++];
                commands.push({ kind, args: words.slice(i, i + ARGS[kind]) });
                i += ARGS[kind];
            }
            return { w: Number(attributes.w) || undefined, h: Number(attributes.h) || undefined, fill: attributes.fill ?? 'norm', stroke: attributes.stroke !== 'false', commands };
        }),
    };
    kept.set(name, source);
    return source;
}

const KINDS: Record<string, string> = { 'a:moveTo': 'M', 'a:lnTo': 'L', 'a:cubicBezTo': 'C', 'a:quadBezTo': 'Q', 'a:arcTo': 'A', 'a:close': 'Z' };

function guidesIn(node: XmlNode | undefined): Source['guides'] {
    return elements(node)
        .filter((g) => g.name === 'a:gd')
        .slice(0, MOST_GUIDES)
        .map((g) => [g.attributes.name ?? '', (g.attributes.fmla ?? '').trim().split(/\s+/, 4)]);
}

function custom(node: XmlNode): Source {
    const rect = child(node, 'a:rect')?.attributes;
    let left = MOST_COMMANDS;
    return {
        guides: [...guidesIn(child(node, 'a:avLst')), ...guidesIn(child(node, 'a:gdLst'))],
        text: ['l', 't', 'r', 'b'].map((side) => rect?.[side] ?? side),
        paths: elements(child(node, 'a:pathLst'))
            .slice(0, MOST_GUIDES)
            .map((p) => ({
                w: Number(p.attributes.w) || undefined,
                h: Number(p.attributes.h) || undefined,
                fill: p.attributes.fill ?? 'norm',
                stroke: !/^(0|false)$/.test(p.attributes.stroke ?? ''),
                commands: elements(p)
                    .slice(0, Math.max(0, left))
                    .flatMap((c) => {
                        left--;
                        const kind = KINDS[c.name];
                        if (!kind) return [];
                        const a = c.attributes;
                        const args =
                            kind === 'A'
                                ? [a.wR, a.hR, a.stAng, a.swAng].map((x) => x ?? '0')
                                : elements(c)
                                      .slice(0, 3)
                                      .flatMap((pt) => [pt.attributes.x ?? '0', pt.attributes.y ?? '0']);
                        return args.length === ARGS[kind] ? [{ kind, args }] : [];
                    }),
            })),
    };
}

const cd = 5_400_000;

/** Works out a shape's guides for its size; anything can then be asked by name, or as a number. */
function solve(guides: Source['guides'], w: number, h: number): (word: string | undefined) => number {
    const ss = Math.min(w, h);
    const values = new Map<string, number>(
        Object.entries({
            l: 0,
            t: 0,
            r: w,
            b: h,
            w,
            h,
            hc: w / 2,
            vc: h / 2,
            ss,
            ls: Math.max(w, h),
            cd2: cd * 2,
            cd4: cd,
            cd8: cd / 2,
            '3cd4': cd * 3,
            '3cd8': cd * 1.5,
            '5cd8': cd * 2.5,
            '7cd8': cd * 3.5,
        })
    );
    for (const by of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) {
        values.set(`wd${by}`, w / by);
        values.set(`hd${by}`, h / by);
        values.set(`ssd${by}`, ss / by);
    }
    const value = (word: string | undefined): number => {
        if (word === undefined) return 0;
        const v = values.get(word) ?? Number(word);
        return Number.isFinite(v) ? v : 0;
    };
    for (const [name, [op, ...args]] of guides) {
        const [x, y, z] = [value(args[0]), value(args[1]), value(args[2])];
        let v = 0;
        switch (op) {
            case 'val':
                v = x;
                break;
            case '*/':
                v = z ? (x * y) / z : 0;
                break;
            case '+-':
                v = x + y - z;
                break;
            case '+/':
                v = z ? (x + y) / z : 0;
                break;
            case '?:':
                v = x > 0 ? y : z;
                break;
            case 'abs':
                v = Math.abs(x);
                break;
            case 'at2':
                v = Math.atan2(y, x) / RADIANS;
                break;
            case 'cat2':
                v = x * Math.cos(Math.atan2(z, y));
                break;
            case 'sat2':
                v = x * Math.sin(Math.atan2(z, y));
                break;
            case 'cos':
                v = x * Math.cos(y * RADIANS);
                break;
            case 'sin':
                v = x * Math.sin(y * RADIANS);
                break;
            case 'tan':
                v = x * Math.tan(y * RADIANS);
                break;
            case 'max':
                v = Math.max(x, y);
                break;
            case 'min':
                v = Math.min(x, y);
                break;
            case 'mod':
                v = Math.hypot(x, y, z);
                break;
            case 'pin':
                v = y < x ? x : y > z ? z : y;
                break;
            case 'sqrt':
                v = Math.sqrt(Math.max(0, x));
                break;
        }
        values.set(name, v);
    }
    return value;
}

/** An angle as it's seen, on an ellipse, as the ellipse's own parameter. */
function onEllipse(angle: number, rx: number, ry: number): number {
    const turns = Math.round(angle / (Math.PI * 2));
    const a = angle - turns * Math.PI * 2;
    return turns * Math.PI * 2 + Math.atan2(Math.sin(a) * rx, Math.cos(a) * ry);
}

function draw(source: PathSource, value: (word: string) => number, w: number, h: number, m: Matrix): ShapePath {
    // A path can have a size of its own, stretched to the shape's.
    const [sx, sy] = [source.w ? w / source.w : 1, source.h ? h / source.h : 1];
    const own: Matrix = [m[0] * sx, m[1] * sx, m[2] * sy, m[3] * sy, m[4], m[5]];
    const path = new Path();
    let started: [number, number] = [0, 0];
    let closed = false;
    let first: End | undefined;
    let last: End | undefined;
    const step = (from: [number, number], at: [number, number], leaving: [number, number]) => {
        first ??= { at: from, from: leaving };
        last = { at, from };
    };
    for (const { kind, args } of source.commands) {
        const v = args.map(value);
        const at: [number, number] = path.at ? [path.at[0], path.at[1]] : [0, 0];
        if (kind === 'M') {
            path.move(own, v[0], v[1]);
            started = [v[0], v[1]];
        } else if (kind === 'Z') {
            path.close();
            path.at = started;
            closed = true;
        } else if (!path.at) continue;
        else if (kind === 'L') {
            path.line(own, v[0], v[1]);
            if (at[0] !== v[0] || at[1] !== v[1]) step(at, [v[0], v[1]], [v[0], v[1]]);
        } else if (kind === 'C') {
            path.curve(own, v[0], v[1], v[2], v[3], v[4], v[5]);
            step(at, [v[4], v[5]], [v[0], v[1]]);
            if (v[2] !== v[4] || v[3] !== v[5]) last!.from = [v[2], v[3]];
        } else if (kind === 'Q') {
            const [x, y] = at;
            path.curve(own, x + ((v[0] - x) * 2) / 3, y + ((v[1] - y) * 2) / 3, v[2] + ((v[0] - v[2]) * 2) / 3, v[3] + ((v[1] - v[3]) * 2) / 3, v[2], v[3]);
            step(at, [v[2], v[3]], [v[0], v[1]]);
            last!.from = [v[0], v[1]];
        } else if (kind === 'A') {
            const [rx, ry] = [Math.abs(v[0]), Math.abs(v[1])];
            const from = onEllipse(v[2] * RADIANS, rx, ry);
            // Once around at most.
            const sweep = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, v[3] * RADIANS));
            const to = Math.abs(sweep) >= Math.PI * 2 - 1e-6 ? from + sweep : onEllipse(v[2] * RADIANS + sweep, rx, ry);
            const cx = at[0] - rx * Math.cos(from);
            const cy = at[1] - ry * Math.sin(from);
            path.arc(own, cx, cy, rx, ry, from, to - from, true);
            const near = (a: number): [number, number] => [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
            step(at, near(to), near(from + (to - from) / 50));
            last!.from = near(to - (to - from) / 50);
        }
    }
    const placed = ({ at, from }: End): End => ({
        at: [own[0] * at[0] + own[2] * at[1] + own[4], own[1] * at[0] + own[3] * at[1] + own[5]],
        from: [own[0] * from[0] + own[2] * from[1] + own[4], own[1] * from[0] + own[3] * from[1] + own[5]],
    });
    return {
        path,
        fill: source.fill as ShapePath['fill'],
        stroke: source.stroke,
        ...(!closed && first && last ? { ends: [placed(first), placed(last)] } : {}),
    };
}

/**
 * The outline of a shape `w` by `h`, in EMU, placed by `m`. `node` is its a:prstGeom or a:custGeom; null when it has
 * none, or it names a shape there isn't. `room` is how many formulas and lines there may still be on the slide.
 */
export function outline(node: XmlNode | undefined, w: number, h: number, m: Matrix, room = { steps: Infinity }): Outline | null {
    if (!node) return null;
    if (node.name === 'a:custGeom' && room.steps <= 0) return null;
    const own = node.name === 'a:custGeom' ? custom(node) : preset(node.attributes.prst ?? '');
    if (!own) return null;
    if (node.name === 'a:custGeom') room.steps -= own.guides.length + own.paths.reduce((sum, p) => sum + p.commands.length, 0);
    // The file's adjustments take the place of the shape's own.
    const adjusted = node.name === 'a:custGeom' ? new Map<string, string[]>() : new Map(guidesIn(child(node, 'a:avLst')));
    const value = solve(adjusted.size ? own.guides.map(([name, f]) => [name, (f[0] === 'val' && adjusted.get(name)) || f]) : own.guides, w, h);
    return { paths: own.paths.map((p) => draw(p, value, w, h, m)), text: own.text.map(value) as Outline['text'] };
}

/** Whether there's a ready-made shape by this name. */
export const isPreset = (name: string) => Object.hasOwn(PRESET_SHAPES, name);
