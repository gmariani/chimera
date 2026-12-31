import { TooBig } from '../../core/limits';
import type { Resolver } from './file';
import { Dict, Stream, type Value } from './syntax';

/**
 * PDF's functions (ISO 32000-1 section 7.10), which turn numbers into numbers: how much ink a tint is, what color a
 * shading has along its way. There are four kinds: a table of samples (0), a curve between two values (2), others
 * joined end to end (3), and a small calculator program in PostScript's words (4).
 */
export type PdfFunction = (inputs: number[]) => number[];

/**
 * How much calculating a page's colors may take, in words of a calculator program or about as much work: a small file can
 * ask for one of thousands of words to be run for every pixel, again and again.
 */
const MOST_WORK = 60_000_000;
const done = new WeakMap<Resolver, { work: number }>();

/** Starts the count again: for another page. */
export const startWork = (r: Resolver) => void done.set(r, { work: 0 });

/** Counts work, for one file at a time. Throws once it's more than any real page takes. */
export function worker(r: Resolver): (work: number) => void {
    if (!done.has(r)) startWork(r);
    return (work) => {
        const count = done.get(r)!;
        count.work += work;
        if (count.work > MOST_WORK) throw new TooBig('Its colors take more calculating than any real document’s.');
    };
}

const clamp = (v: number, lo: number, hi: number) => (v > lo ? (v < hi ? v : hi) : lo);
/** Samples a table may have, at most: each function is read once, into numbers. */
const MOST_SAMPLES = 1 << 22;
/** Words a calculator program may have, and may run through for one value. */
const MOST_WORDS = 20_000;

/** The function a value holds, or null when it isn't one that can be read. An array of functions gives one output each. */
export function readFunction(r: Resolver, value: Value | undefined, depth = 0): PdfFunction | null {
    const v = r.get(value);
    if (Array.isArray(v)) {
        const each = v.slice(0, 64).map((x) => readFunction(r, x, depth + 1));
        return each.length && each.every((f) => f !== null) ? (x) => each.map((f) => f!(x)[0] ?? 0) : null;
    }
    const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
    if (!d || depth > 8) return null;
    const numbers = (key: string) => r.array(d.get(key)).map((x) => r.number(x) ?? 0);
    const domain = numbers('Domain');
    const range = numbers('Range');
    if (domain.length < 2) return null;
    const count = domain.length >> 1;
    const within = (x: number[]) => Array.from({ length: count }, (_, i) => clamp(x[i] ?? 0, domain[2 * i], domain[2 * i + 1]));
    const ranged = (y: number[]) => (range.length >= 2 ? Array.from({ length: range.length >> 1 }, (_, i) => clamp(y[i] ?? 0, range[2 * i], range[2 * i + 1])) : y);
    switch (r.number(d.get('FunctionType'))) {
        case 0:
            return v instanceof Stream ? sampled(r, v, numbers, count, domain, range, within) : null;
        case 2: {
            const c0 = d.has('C0') ? numbers('C0') : [0];
            const c1 = d.has('C1') ? numbers('C1') : [1];
            const power = r.number(d.get('N')) ?? 1;
            return (x) => {
                const t = within(x)[0];
                const p = power === 1 ? t : t ** power;
                return ranged(c0.map((c, i) => c + (Number.isFinite(p) ? p : 0) * ((c1[i] ?? 0) - c)));
            };
        }
        case 3: {
            const parts = r
                .array(d.get('Functions'))
                .slice(0, 4096)
                .map((x) => readFunction(r, x, depth + 1));
            const bounds = numbers('Bounds');
            const encode = numbers('Encode');
            if (!parts.length || parts.some((p) => !p) || bounds.length < parts.length - 1) return null;
            return (x) => {
                const t = within(x)[0];
                let k = 0;
                while (k < parts.length - 1 && t >= bounds[k]) k++;
                const lo = k ? bounds[k - 1] : domain[0];
                const hi = k < parts.length - 1 ? bounds[k] : domain[1];
                const [a, b] = [encode[2 * k] ?? 0, encode[2 * k + 1] ?? 1];
                return ranged(parts[k]!([hi === lo ? a : a + ((t - lo) / (hi - lo)) * (b - a)]));
            };
        }
        case 4: {
            if (!(v instanceof Stream)) return null;
            const program = readProgram(r.decode(v, 1 << 20).data);
            const work = worker(r);
            return (
                program &&
                ((x) => {
                    const stack = within(x);
                    const left = { words: MOST_WORDS };
                    runProgram(program, stack, left);
                    work(MOST_WORDS - left.words);
                    const outputs = range.length >> 1;
                    return ranged(stack.slice(-outputs).map((n) => (Number.isFinite(n) ? n : 0)));
                })
            );
        }
    }
    return null;
}

/** Type 0: a grid of samples, and the values between them worked out in straight lines. */
function sampled(r: Resolver, stream: Stream, numbers: (key: string) => number[], count: number, domain: number[], range: number[], within: (x: number[]) => number[]): PdfFunction | null {
    const size = numbers('Size');
    const bits = r.number(stream.dict.get('BitsPerSample')) ?? 8;
    const outputs = range.length >> 1;
    if (count > 6 || outputs < 1 || size.length < count || ![1, 2, 4, 8, 12, 16, 24, 32].includes(bits)) return null;
    let total = outputs;
    for (let i = 0; i < count; i++) {
        if (!Number.isSafeInteger(size[i]) || size[i] < 1) return null;
        total *= size[i];
        if (total > MOST_SAMPLES) return null;
    }
    const encode = numbers('Encode');
    const decode = numbers('Decode');
    const data = r.decode(stream, 1 << 25).data;
    const most = 2 ** bits - 1;
    const table = new Float64Array(total);
    for (let i = 0; i < total; i++) {
        let s = 0;
        if (bits >= 8 && bits % 8 === 0) for (let k = 0; k < bits / 8; k++) s = s * 256 + (data[(i * bits) / 8 + k] ?? 0);
        else for (let k = 0; k < bits; k++) s = s * 2 + (((data[(i * bits + k) >> 3] ?? 0) >> (7 - ((i * bits + k) & 7))) & 1);
        const o = i % outputs;
        const [lo, hi] = decode.length >= 2 * outputs ? [decode[2 * o], decode[2 * o + 1]] : [range[2 * o], range[2 * o + 1]];
        table[i] = lo + (s / most) * (hi - lo);
    }
    const work = worker(r);
    return (input) => {
        work((outputs + 2) << count);
        const x = within(input);
        const at: { low: number; part: number }[] = x.map((v, i) => {
            const [a, b] = [domain[2 * i], domain[2 * i + 1]];
            const [lo, hi] = encode.length >= 2 * count ? [encode[2 * i], encode[2 * i + 1]] : [0, size[i] - 1];
            const e = clamp(b === a ? lo : lo + ((v - a) / (b - a)) * (hi - lo), 0, size[i] - 1);
            const low = Math.min(Math.floor(e), Math.max(0, size[i] - 2));
            return { low, part: e - low };
        });
        const out = new Array<number>(outputs).fill(0);
        for (let corner = 0; corner < 1 << count; corner++) {
            let weight = 1;
            let index = 0;
            let step = 1;
            for (let i = 0; i < count; i++) {
                const up = (corner >> i) & 1;
                weight *= up ? at[i].part : 1 - at[i].part;
                index += Math.min(at[i].low + up, size[i] - 1) * step;
                step *= size[i];
            }
            if (weight) for (let o = 0; o < outputs; o++) out[o] += weight * table[index * outputs + o];
        }
        return out.map((v, o) => clamp(v, range[2 * o], range[2 * o + 1]));
    };
}

type Program = (number | string | Program)[];

/** Type 4: numbers, words and { procedures }. */
function readProgram(data: Uint8Array): Program | null {
    // Braces are words of their own: spaced out, the document's lexer reads the rest.
    const text = new TextDecoder('latin1').decode(data).replace(/%[^\r\n]*/g, ' ');
    const words = text.replace(/[{}]/g, ' $& ').trim().split(/\s+/);
    if (words[0] !== '{' || words.length > MOST_WORDS) return null;
    const stack: Program[] = [[]];
    for (const w of words) {
        if (w === '{') {
            if (stack.length > 32) return null;
            stack.push([]);
        } else if (w === '}') {
            const done = stack.pop()!;
            if (!stack.length) return null;
            stack.at(-1)!.push(done);
        } else {
            const v = Number(w);
            stack.at(-1)!.push(Number.isFinite(v) ? v : w);
        }
    }
    const main = stack.length === 1 ? stack[0][0] : null;
    return Array.isArray(main) ? main : null;
}

function runProgram(program: Program, s: number[], left: { words: number }): void {
    const pop = () => s.pop() ?? 0;
    const two = (f: (a: number, b: number) => number) => {
        const b = pop();
        s.push(f(pop(), b));
    };
    const degrees = Math.PI / 180;
    for (let i = 0; i < program.length; i++) {
        const w = program[i];
        if (--left.words < 0) return;
        if (typeof w === 'number') {
            if (s.length < 1000) s.push(w);
            continue;
        }
        if (Array.isArray(w)) {
            // One or two procedures, then if or ifelse.
            const next = program[i + 1];
            if (next === 'if') {
                i++;
                if (pop()) runProgram(w, s, left);
            } else if (Array.isArray(next) && program[i + 2] === 'ifelse') {
                i += 2;
                runProgram(pop() ? w : next, s, left);
            }
            continue;
        }
        switch (w) {
            case 'abs':
                s.push(Math.abs(pop()));
                break;
            case 'add':
                two((a, b) => a + b);
                break;
            case 'sub':
                two((a, b) => a - b);
                break;
            case 'mul':
                two((a, b) => a * b);
                break;
            case 'div':
                two((a, b) => (b ? a / b : 0));
                break;
            case 'idiv':
                two((a, b) => (b ? Math.trunc(a / b) : 0));
                break;
            case 'mod':
                two((a, b) => (b ? a % b : 0));
                break;
            case 'neg':
                s.push(-pop());
                break;
            case 'ceiling':
                s.push(Math.ceil(pop()));
                break;
            case 'floor':
                s.push(Math.floor(pop()));
                break;
            case 'round':
                s.push(Math.round(pop()));
                break;
            case 'truncate':
            case 'cvi':
                s.push(Math.trunc(pop()));
                break;
            case 'cvr':
                break;
            case 'sqrt':
                s.push(Math.sqrt(Math.max(0, pop())));
                break;
            case 'sin':
                s.push(Math.sin(pop() * degrees));
                break;
            case 'cos':
                s.push(Math.cos(pop() * degrees));
                break;
            case 'atan':
                two((a, b) => (Math.atan2(a, b) / degrees + 360) % 360);
                break;
            case 'exp':
                two((a, b) => a ** b);
                break;
            case 'ln':
                s.push(Math.log(pop()));
                break;
            case 'log':
                s.push(Math.log10(pop()));
                break;
            case 'eq':
                two((a, b) => +(a === b));
                break;
            case 'ne':
                two((a, b) => +(a !== b));
                break;
            case 'gt':
                two((a, b) => +(a > b));
                break;
            case 'ge':
                two((a, b) => +(a >= b));
                break;
            case 'lt':
                two((a, b) => +(a < b));
                break;
            case 'le':
                two((a, b) => +(a <= b));
                break;
            // On true and false (1 and 0 here) these come to the same as on whole numbers.
            case 'and':
                two((a, b) => a & b);
                break;
            case 'or':
                two((a, b) => a | b);
                break;
            case 'xor':
                two((a, b) => a ^ b);
                break;
            case 'not': {
                const a = pop();
                s.push(a === 0 || a === 1 ? 1 - a : ~a);
                break;
            }
            case 'bitshift':
                two((a, b) => (b >= 0 ? a << b : a >> -b));
                break;
            case 'true':
                s.push(1);
                break;
            case 'false':
                s.push(0);
                break;
            case 'pop':
                pop();
                break;
            case 'exch': {
                const b = pop();
                const a = pop();
                s.push(b, a);
                break;
            }
            case 'dup': {
                const a = pop();
                s.push(a, a);
                break;
            }
            case 'copy': {
                const n = pop();
                if (n > 0 && n <= s.length && s.length + n < 1000) s.push(...s.slice(-n));
                break;
            }
            case 'index': {
                const n = pop();
                s.push(s[s.length - 1 - n] ?? 0);
                break;
            }
            case 'roll': {
                const by = Math.trunc(pop());
                const n = Math.trunc(pop());
                if (n < 1 || n > s.length) break;
                const part = s.splice(-n);
                const k = ((by % n) + n) % n;
                s.push(...part.slice(n - k), ...part.slice(0, n - k));
                break;
            }
        }
    }
}
