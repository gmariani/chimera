import { bytesLabel } from '../core/bytes';
import { Budget, FieldReader, h, numberText, plural } from '../core/field-reader';
import type { Field, FormatParser } from '../core/types';

/**
 * Pixel Bender kernels (PBJ), the compiled filters Flash Player 10 runs on
 * pictures. Records, each starting with a byte: the version (A5), the name
 * (A4), metadata (A0), parameters (A1) and their metadata (A2), input
 * textures (A3); then instructions of 8 bytes: an opcode, a destination
 * register and write mask, and a source register and swizzle. Integers are
 * little-endian; float constants are big-endian.
 *
 * Started from the kernel header reader in Flashbug (Gabriel Mariani, GPL 3:
 * https://github.com/gmariani/flashbug), which read the records but not the
 * code; the instructions were worked out from a real kernel's bytes. Checked
 * against the Haxe format library's PBJ reader (Nicolas Cannasse, BSD 2-Clause:
 * https://github.com/HaxeFoundation/format, format/pbj), which agrees on every
 * record, type and opcode.
 */

/** What each type is called, how many numbers it takes, and what it is. */
const TYPES: Record<number, [string, number, string]> = {
    0x01: ['float', 1, 'a number'],
    0x02: ['float2', 2, 'two numbers'],
    0x03: ['float3', 3, 'three numbers'],
    0x04: ['float4', 4, 'four numbers, such as a color and how see-through it is'],
    0x05: ['float2x2', 4, 'a matrix of 2 by 2'],
    0x06: ['float3x3', 9, 'a matrix of 3 by 3'],
    0x07: ['float4x4', 16, 'a matrix of 4 by 4'],
    0x08: ['int', 1, 'a whole number'],
    0x09: ['int2', 2, 'two whole numbers'],
    0x0a: ['int3', 3, 'three whole numbers'],
    0x0b: ['int4', 4, 'four whole numbers'],
    0x0c: ['string', 0, 'text'],
};

/** Each instruction, by its number: its name, and what it does. It's done with the destination and the source, and kept in the destination. */
const OPS: [name: string, does: string][] = [
    ['nop', 'Does nothing.'],
    ['add', 'Adds the source to the destination.'],
    ['sub', 'Takes the source from the destination.'],
    ['mul', 'Multiplies the destination by the source.'],
    ['rcp', 'Divides 1 by the source.'],
    ['div', 'Divides the destination by the source.'],
    ['atan2', 'The angle whose tangent is the destination over the source.'],
    ['pow', 'Raises the destination to the power of the source.'],
    ['mod', 'What’s left after dividing the destination by the source.'],
    ['min', 'The smaller of the two.'],
    ['max', 'The larger of the two.'],
    ['step', 'Compares the two: 0 below the threshold, 1 from it up.'],
    ['sin', 'The sine of the source.'],
    ['cos', 'The cosine of the source.'],
    ['tan', 'The tangent of the source.'],
    ['asin', 'The angle whose sine is the source.'],
    ['acos', 'The angle whose cosine is the source.'],
    ['atan', 'The angle whose tangent is the source.'],
    ['exp', 'e to the power of the source.'],
    ['exp2', '2 to the power of the source.'],
    ['log', 'The natural logarithm of the source.'],
    ['log2', 'The logarithm of the source, base 2.'],
    ['sqrt', 'The square root of the source.'],
    ['rsqrt', '1 over the square root of the source.'],
    ['abs', 'The source without its sign.'],
    ['sign', '−1, 0 or 1: the source’s sign.'],
    ['floor', 'The source rounded down.'],
    ['ceil', 'The source rounded up.'],
    ['fract', 'What’s after the source’s decimal point.'],
    ['mov', 'Copies the source.'],
    ['ftoi', 'Makes the source a whole number.'],
    ['itof', 'Makes a whole number one with a decimal point.'],
    ['matmatmul', 'Multiplies two matrices.'],
    ['vecmatmul', 'Multiplies the destination, a row of numbers, by a matrix.'],
    ['matvecmul', 'Multiplies a matrix by a column of numbers.'],
    ['normalize', 'The source as a direction, made 1 long.'],
    ['length', 'How long the source is, as a direction.'],
    ['distance', 'How far apart the two are, as points.'],
    ['dot', 'The dot product of the two.'],
    ['cross', 'The cross product of the two.'],
    ['equal', 'Whether the two are the same.'],
    ['notEqual', 'Whether the two differ.'],
    ['lessThan', 'Whether the destination is less than the source.'],
    ['lessThanEqual', 'Whether the destination is the source or less.'],
    ['logicalNot', 'Yes when the source is no.'],
    ['logicalAnd', 'Yes when both are.'],
    ['logicalOr', 'Yes when either is.'],
    ['logicalXor', 'Yes when only one is.'],
    ['sampleNearest', 'Reads the picture’s pixel nearest to the place in the source.'],
    ['sampleLinear', 'Reads the picture at the place in the source, blending the pixels around it.'],
    ['load', 'Puts a number given here into the destination.'],
    ['loop', 'Repeats what follows. Flash Player doesn’t allow it.'],
    ['if', 'What follows is only done if the source isn’t 0.'],
    ['else', 'What follows is only done if the source of the if was 0.'],
    ['endif', 'Ends the if.'],
    ['ftob', 'Makes a number yes or no.'],
    ['btof', 'Makes yes or no a number.'],
    ['itob', 'Makes a whole number yes or no.'],
    ['btoi', 'Makes yes or no a whole number.'],
    ['vectorEqual', 'Whether all the numbers of the two are the same.'],
    ['vectorNotEqual', 'Whether any of the numbers of the two differ.'],
    ['any', 'Whether any of the source is yes.'],
    ['all', 'Whether all of the source is yes.'],
    ['select', 'Picks one of two values.'],
];

const RECORDS: Record<number, [name: string, note: string]> = {
    0xa0: ['Kernel metadata', 'Something said about the whole kernel: who made it, what it does.'],
    0xa1: ['Parameter', 'A value the program gives the kernel, or one it gives back.'],
    0xa2: ['Parameter metadata', 'Something said about the parameter before it: the least and most it can be, and what it starts as.'],
    0xa3: ['Texture', 'A picture the kernel reads.'],
    0xa4: ['Name', 'What the kernel is called.'],
    0xa5: ['Version', 'Which version of the format this is.'],
};

/** A register: f0, f1… for floats, i0… for ints (the top bit of the number). */
const register = (r: number) => (r & 0x8000 ? `i${r & 0x7fff}` : `f${r}`);
/** A write mask (x 8, y 4, z 2, w 1) as letters. */
const maskLetters = (m: number) => ['x', 'y', 'z', 'w'].filter((_, i) => m & (8 >> i)).join('');
/** A swizzle: 2 bits a component, the first highest. */
const swizzle = (s: number, size: number) => Array.from({ length: size }, (_, i) => 'xyzw'[(s >> (6 - i * 2)) & 3]).join('');

/** Instructions that only use their source: what the destination held doesn't matter. */
const ONE = new Set('rcp sin cos tan asin acos atan exp exp2 log log2 sqrt rsqrt abs sign floor ceil fract ftoi itof normalize length logicalNot ftob btof itob btoi any all'.split(' '));
const MATRICES: Record<number, string> = { 0: 'Not a matrix', 1: '2 by 2', 2: '3 by 3', 3: '4 by 4' };

const parser: FormatParser = {
    parse(data) {
        if (data[0] !== 0xa5) throw new Error('This isn’t a Pixel Bender kernel: it doesn’t start with its version.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const r = new FieldReader(data, 0);
        const warnings: string[] = [];
        const lines: string[] = [];
        const meta = new Map<string, string>();
        const params: string[] = [];
        const textures: string[] = [];
        let name = '';
        let version = 0;
        /** A record that runs past the end: what's read of it is kept, and nothing after it is looked for. */
        let cut = false;
        const end = data.length;
        const utf8 = new TextDecoder();
        const has = (bytes: number) => {
            if (r.at + bytes > end) cut = true;
            return !cut;
        };
        const string = (label: string, note: string) => {
            const nul = data.indexOf(0, r.at);
            if (nul < 0) cut = true;
            const size = (nul < 0 ? end : nul) - r.at;
            const text = utf8.decode(data.subarray(r.at, r.at + size));
            if (cut) {
                r.bytes(label, undefined, size, 'Cut short: the file ends before it does.');
                return text;
            }
            return r.fixed(label, undefined, size + 1, note, (b) => utf8.decode(b));
        };
        const typed = (note: string) => r.u8('Type', undefined, { show: (v) => (TYPES[v] ? `${TYPES[v][0]}: ${TYPES[v][2]}` : `Unknown (${h(v, 2)})`), note });
        /** A typed value: floats (big-endian), ints (16-bit), or a string. */
        const value = (type: number): string => {
            const note = 'What it’s set to.';
            if (type === 0x0c) return string('Value', note);
            const count = TYPES[type]?.[1] ?? 0;
            // How long a value of an unknown type is can't be told, so neither can where the next record starts.
            if (!count) cut = true;
            const floats = type <= 0x07;
            const each = floats ? 4 : 2;
            if (!has(count * each)) return '';
            const values = Array.from({ length: count }, (_, i) => (floats ? +view.getFloat32(r.at + i * 4, false).toPrecision(6) : view.getUint16(r.at + i * 2, true)));
            const text = count === 1 ? String(values[0]) : `(${values.join(', ')})`;
            const from = r.at;
            r.push({
                name: 'Value',
                offset: from,
                length: count * each,
                value: text,
                note: `${note} ${floats ? 'Each number takes 4 bytes, the highest first, unlike the rest of the file.' : 'Each whole number takes 2 bytes.'}`,
            });
            r.at += count * each;
            return text;
        };

        // The records before the code.
        while (!cut && r.at < end && data[r.at] >= 0xa0 && data[r.at] <= 0xa5) {
            const op = data[r.at];
            const [label, note] = RECORDS[op];
            r.group(
                label,
                undefined,
                () => {
                    r.u8('Record', undefined, {
                        show: (v) => `${h(v, 2)}: ${label.toLowerCase()}`,
                        note: 'Which kind of record this is. Those of the kernel’s description are 0xA0 to 0xA5; its instructions, below that.',
                    });
                    if (op === 0xa5) {
                        if (!has(4)) return;
                        version = r.u32('Version', undefined, { note: 'Always 1.' });
                        return String(version);
                    }
                    if (op === 0xa4) {
                        if (!has(2)) return;
                        const length = r.u16('Length', undefined, { note: 'How many bytes the name takes.' });
                        if (!has(length)) return;
                        name = length ? r.fixed('Name', undefined, length, 'The kernel’s name.', (b) => utf8.decode(b)) : '';
                        return name;
                    }
                    if (op === 0xa0 || op === 0xa2) {
                        if (!has(1)) return;
                        const type = typed('What kind of value it has.');
                        const key = string('Key', 'What’s being said.');
                        if (cut) return key;
                        const v = value(type);
                        if (op === 0xa0) meta.set(key, v);
                        else if (params.length) params[params.length - 1] += `\n    ${key}: ${v}`;
                        return `${key}: ${v}`;
                    }
                    if (op === 0xa1) {
                        if (!has(5)) return;
                        const out = r.pick('Direction', undefined, 1, { 1: 'In', 2: 'Out' }, 'Whether the program gives it to the kernel, or the kernel gives it back: the pixel it makes.') === 2;
                        const type = typed('What kind of value it is.');
                        const matrix = type >= 0x05 && type <= 0x07;
                        const reg = r.u16('Register', undefined, {
                            show: register,
                            note: 'Where the instructions find it. Registers hold four numbers each: f0, f1 and so on numbers with a decimal point, i0, i1 and so on whole ones.',
                        });
                        const mask = r.u8(matrix ? 'Matrix’s size' : 'Parts', undefined, {
                            show: (v) => (matrix ? `${v} by ${v}` : maskLetters(v) || 'None'),
                            note: matrix ? 'A matrix takes whole registers.' : 'Which of the register’s four numbers it takes, called x, y, z and w.',
                        });
                        const n = string('Name', 'What the program calls it.');
                        const said = `${out ? 'out' : 'in'} ${TYPES[type]?.[0] ?? '?'} ${n} (${register(reg)}${matrix ? '' : `.${maskLetters(mask)}`})`;
                        params.push(said);
                        return said;
                    }
                    if (!has(2)) return;
                    const index = r.u8('Number', undefined, { note: 'The number the instructions call it by.' });
                    const channels = r.u8('Channels', undefined, { note: 'How many numbers a pixel of it has: 4 for red, green, blue and how see-through it is.' });
                    const said = `${string('Name', 'What the program calls it.')} (texture ${index}, ${channels} channels)`;
                    textures.push(said);
                    return said;
                },
                note
            );
        }
        if (cut)
            warnings.push(
                `The kernel’s description breaks off at ${r.at.toLocaleString('en-US')}: a record runs past the end of the file, or has a kind of value no kernel does. What follows wasn’t read.`
            );

        // The code: 8-byte instructions.
        const count = cut ? 0 : Math.floor((end - r.at) / 8);
        const budget = new Budget();
        const unknown = new Set<number>();
        let indent = 1;
        const instruction = (i: number) => {
            const at = r.at;
            const op = data[at];
            const [opName, does] = OPS[op] ?? [`op ${h(op, 2)}`, 'No kernel’s compiler makes this instruction.'];
            if (!OPS[op]) unknown.add(op);
            const mask = data[at + 3];
            const size = (mask & 3) + 1;
            const matrix = (mask >> 2) & 3;
            const dst = view.getUint16(at + 1, true);
            const src = view.getUint16(at + 4, true);
            const out = `${register(dst)}${mask >> 4 ? `.${maskLetters(mask >> 4)}` : ''}`;
            const source = `${register(src)}${matrix ? '' : `.${swizzle(data[at + 6], size)}`}`;
            const sample = opName === 'sampleNearest' || opName === 'sampleLinear';
            let text = `${out} = ${opName}(${ONE.has(opName) ? '' : `${out}, `}${source})`;

            const outer = r.fields;
            r.fields = [];
            r.u8('Instruction', undefined, { show: () => opName, note: does });
            const nothing = (bytes: number) => r.bytes('Unused', undefined, bytes, 'This instruction has no use for them.');
            const readSource = (letters: number) => {
                r.u16('Source', undefined, { show: register, note: 'The register it takes its value from.' });
                r.u8('Source’s parts', undefined, {
                    show: (v) => (matrix ? 'All, as a matrix' : swizzle(v, letters)),
                    note: 'Which of the register’s four numbers it takes, and in which order: 2 bits for each, the first the highest.',
                });
            };
            if (opName === 'else' || opName === 'endif' || opName === 'nop') {
                text = opName;
                nothing(7);
            } else if (opName === 'if') {
                text = `if (${register(src)}.${swizzle(data[at + 6], 1)})`;
                nothing(3);
                readSource(1);
                nothing(1);
            } else {
                r.u16('Destination', undefined, { show: register, note: 'The register the result goes to.' });
                r.bits(
                    'Parts and size',
                    undefined,
                    1,
                    [
                        [4, 4, 'Parts written', undefined, 'Which of the destination’s four numbers change.', (v) => maskLetters(v) || 'All of the matrix'],
                        [2, 2, 'Matrix', undefined, 'Whether whole matrices are used, and of what size.', MATRICES],
                        [0, 2, 'Source’s size', undefined, 'How many numbers are taken from the source. Kept as one less.', (v) => String(v + 1)],
                    ],
                    'What changes, and how many numbers are worked on at once.',
                    (v) => (v >> 4 ? maskLetters(v >> 4) : 'Matrix')
                );
                if (opName === 'load') {
                    const whole = !!(dst & 0x8000);
                    const constant = whole ? view.getInt32(at + 4, false) : +view.getFloat32(at + 4, false).toPrecision(6);
                    text = `${out} = ${constant}`;
                    r.big('Number', undefined, 4, { show: () => (whole ? String(constant) : numberText(constant)), note: 'The number itself, its highest byte first, unlike the rest of the file.' });
                } else {
                    readSource(sample ? 2 : size);
                    if (sample) {
                        text = `${out} = ${opName}(texture ${data[at + 7]}, ${register(src)}.${swizzle(data[at + 6], 2)})`;
                        r.u8('Texture', undefined, { note: 'Which of the kernel’s pictures it reads.' });
                    } else {
                        if (opName === 'mov') text = `${out} = ${source}`;
                        nothing(1);
                    }
                }
            }
            if (opName === 'else' || opName === 'endif') indent = Math.max(1, indent - 1);
            lines.push(`${'    '.repeat(Math.min(indent, 40))}${text}`);
            if (opName === 'if' || opName === 'else') indent++;
            const f: Field = { name: `${i + 1}: ${opName}`, offset: at, length: 8, value: text, note: does, children: r.fields };
            r.fields = outer;
            if (budget.open) budget.take(f);
            else delete f.children;
            r.push(f);
        };
        if (count)
            r.group(
                'Code',
                undefined,
                () => {
                    for (let i = 0; i < count; i++) instruction(i);
                    return plural(count, 'instruction');
                },
                'What’s done for every pixel of the picture, one instruction after another, 8 bytes each. Registers hold what’s worked on.'
            );
        for (const op of unknown) warnings.push(`It has instructions numbered ${h(op, 2)}, which Pixel Bender doesn’t define.`);
        if (r.at < end) {
            if (!cut) warnings.push(`${bytesLabel(end - r.at)} after the last instruction are too few for another.`);
            r.bytes('Left over', undefined, end - r.at, 'Not read.');
        }

        const text = [
            `kernel ${name}`,
            ...[...meta].map(([k, v]) => `    ${k}: ${v}`),
            '',
            ...textures.map((t) => `input image ${t}`),
            ...params.map((p) => `parameter ${p}`),
            '',
            'evaluatePixel() {',
            ...lines,
            '}',
        ].join('\n');
        return {
            title: 'Pixel Bender kernel (PBJ)',
            summary: [
                ['Name', name],
                ['Bytecode version', String(version)],
                ...[...meta].map(([k, v]) => [k ? k[0].toUpperCase() + k.slice(1) : '(no key)', v] as [string, string]),
                ['Inputs', String(textures.length)],
                ['Parameters', String(params.length)],
                ['Instructions', count.toLocaleString('en-US')],
            ],
            fields: r.fields,
            preview: { kind: 'text', text },
            warnings,
        };
    },
};

export default parser;
