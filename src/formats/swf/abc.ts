import { bytesLabel, field } from '../../core/bytes';
import type { Flag } from '../pe-fields';
import type { Movie } from './records';
import { h, n, plural, type SwfReader } from './reader';

/**
 * ActionScript 3 bytecode (an "abcFile"), as Adobe's ActionScript Virtual Machine 2 (AVM2) Overview (May 2007) lays it
 * out, its names for the parts the Structure view's terms: the versions, the constant pool (integers, numbers, strings,
 * namespaces, namespace sets and multinames), each method's signature, metadata, classes (instance_info and
 * class_info), scripts, and method bodies, whose code is marked and not listed. Names are resolved through the pool,
 * so a class says what it's called and what it extends, and a method body whose method it is.
 *
 * Where the overview and Flash Player differ, Flash Player's way is followed, as the Tamarin source (avmplus's
 * AbcParser) and real files show: a metadata entry's keys all come before its values, not in pairs; s32 isn't sign
 * extended from fewer than 5 bytes; and multiname kind 0x1D (TypeName, for Vector.<T>) is read, which the overview
 * doesn't have.
 */

const NAMESPACE_KINDS: Record<number, [string, string]> = {
    0x08: ['Namespace', 'CONSTANT_Namespace'],
    0x16: ['Package', 'CONSTANT_PackageNamespace'],
    0x17: ['Package internal', 'CONSTANT_PackageInternalNs'],
    0x18: ['Protected', 'CONSTANT_ProtectedNamespace'],
    0x19: ['Explicit', 'CONSTANT_ExplicitNamespace'],
    0x1a: ['Static protected', 'CONSTANT_StaticProtectedNs'],
    0x05: ['Private', 'CONSTANT_PrivateNs'],
};

const MULTINAME_KINDS: Record<number, [string, string]> = {
    0x07: ['Qualified name', 'CONSTANT_QName'],
    0x0d: ['Qualified name (attribute)', 'CONSTANT_QNameA'],
    0x0f: ['Run-time qualified name', 'CONSTANT_RTQName'],
    0x10: ['Run-time qualified name (attribute)', 'CONSTANT_RTQNameA'],
    0x11: ['Run-time qualified name, late', 'CONSTANT_RTQNameL'],
    0x12: ['Run-time qualified name, late (attribute)', 'CONSTANT_RTQNameLA'],
    0x09: ['Multiname', 'CONSTANT_Multiname'],
    0x0e: ['Multiname (attribute)', 'CONSTANT_MultinameA'],
    0x1b: ['Multiname, late', 'CONSTANT_MultinameL'],
    0x1c: ['Multiname, late (attribute)', 'CONSTANT_MultinameLA'],
    0x1d: ['Generic type name', 'CONSTANT_TypeName'],
};

const CONSTANT_KINDS: Record<number, [string, string]> = {
    0x00: ['Undefined', 'CONSTANT_Undefined'],
    0x01: ['String', 'CONSTANT_Utf8'],
    0x03: ['Integer', 'CONSTANT_Int'],
    0x04: ['Unsigned integer', 'CONSTANT_UInt'],
    0x06: ['Number', 'CONSTANT_Double'],
    0x0a: ['False', 'CONSTANT_False'],
    0x0b: ['True', 'CONSTANT_True'],
    0x0c: ['Null', 'CONSTANT_Null'],
    ...NAMESPACE_KINDS,
};

const METHOD_FLAGS: Flag[] = [
    [0x01, 'Needs arguments', 'NEED_ARGUMENTS', 'It uses an “arguments” object.'],
    [0x02, 'Needs activation', 'NEED_ACTIVATION', 'It makes an activation object, for closures to reach its variables.'],
    [0x04, 'Needs the rest', 'NEED_REST', 'It takes any number of arguments more, as an array (…rest).'],
    [0x08, 'Has optional parameters', 'HAS_OPTIONAL', 'Whether the default values of its last parameters follow.'],
    [0x10, 'Ignores the rest', 'IGNORE_REST', 'It ignores arguments past its parameters.'],
    [0x20, 'Native', 'NATIVE', 'It’s built into Flash Player, with no body here.'],
    [0x40, 'Sets the default namespace', 'SET_DXNS', 'It changes the default XML namespace.'],
    [0x80, 'Has parameter names', 'HAS_PARAM_NAMES', 'Whether its parameters’ names follow (for debugging).'],
];

const INSTANCE_FLAGS: Flag[] = [
    [0x01, 'Sealed', 'CONSTANT_ClassSealed', 'Its objects can’t have properties added at run time.'],
    [0x02, 'Final', 'CONSTANT_ClassFinal', 'No class can extend it.'],
    [0x04, 'Interface', 'CONSTANT_ClassInterface', 'It’s an interface, not a class.'],
    [0x08, 'Has a protected namespace', 'CONSTANT_ClassProtectedNs', 'Whether its protected namespace follows.'],
];

const TRAIT_KINDS: [string, string][] = [
    ['Variable', 'Trait_Slot'],
    ['Method', 'Trait_Method'],
    ['Getter', 'Trait_Getter'],
    ['Setter', 'Trait_Setter'],
    ['Class', 'Trait_Class'],
    ['Function', 'Trait_Function'],
    ['Constant', 'Trait_Const'],
];

/** The constant pool's values, as text, for naming things by. Index 0 of each is the implicit empty value. */
interface Pool {
    ints: number[];
    uints: number[];
    doubles: number[];
    strings: string[];
    namespaces: string[];
    nsSets: string[];
    multinames: string[];
}

class Abc {
    readonly pool: Pool = { ints: [0], uints: [0], doubles: [NaN], strings: ['*'], namespaces: ['*'], nsSets: [''], multinames: ['*'] };
    /** Methods' names, as the traits and classes that refer to them give them. */
    readonly methodNames = new Map<number, string>();
    methodCount = 0;
    classNames: string[] = [];
    readonly methodFields: (ReturnType<SwfReader['group']> | undefined)[] = [];

    constructor(
        private readonly r: SwfReader,
        private readonly m: Movie
    ) {}

    u30(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        const v = this.r.encodedU32(name, term, note, show);
        if (v >= 2 ** 30) this.m.problems.add('abc-u30', this.m.where);
        return v;
    }

    /** An index into one of the pool's lists, shown as what it names. */
    index(name: string, term: string, list: string[], note: string, kind: string): string {
        let text = '';
        this.u30(name, term, note, (v) => {
            if (v >= list.length) {
                this.m.problems.add('abc-index', this.m.where);
                text = `${kind} ${v}, which isn’t in the pool`;
            } else text = v === 0 && list === this.pool.strings ? '(none)' : list[v];
            return text;
        });
        return text;
    }

    string = (name: string, term: string, note: string) => this.index(name, term, this.pool.strings, note, 'String');
    multiname = (name: string, term: string, note: string) => this.index(name, term, this.pool.multinames, note, 'Multiname');
    namespace = (name: string, term: string, note: string) => this.index(name, term, this.pool.namespaces, note, 'Namespace');

    /** A count, then that many items; returns the count. */
    list(countName: string, countTerm: string, countNote: string, cost: number, what: string, read: (i: number) => void, groupName: string, groupTerm: string, groupNote: string, from = 0): number {
        const r = this.r;
        const start = r.at;
        const g = r.fields.length;
        const count = this.u30(countName, countTerm, countNote);
        r.list(
            cost,
            (i) => i + from < count,
            (i) => read(i + from),
            what
        );
        r.group(groupName, groupTerm, g, start, plural(Math.max(0, count - from), what), groupNote);
        return count;
    }

    constantPool(): void {
        const r = this.r;
        const p = this.pool;
        const start = r.at;
        const g = r.fields.length;
        const pooled = (i: number) => `, counting from 1: entry 0 is ${i ? 'the empty value' : 'implied'}, and not stored.`;
        this.list(
            'Integers',
            'int_count',
            `How many integers the pool has, plus 1${pooled(1)}`,
            1,
            'integer',
            (i) => p.ints.push(this.s32(`Integer ${i}`, 'integer')),
            'Integers',
            'integer',
            'The pool’s signed 32-bit integers.',
            1
        );
        this.list(
            'Unsigned integers',
            'uint_count',
            `How many unsigned integers the pool has, plus 1${pooled(1)}`,
            1,
            'unsigned integer',
            (i) => p.uints.push(this.u30(`Unsigned integer ${i}`, 'uinteger')),
            'Unsigned integers',
            'uinteger',
            'The pool’s unsigned 32-bit integers.',
            1
        );
        this.list(
            'Numbers',
            'double_count',
            `How many numbers the pool has, plus 1${pooled(1)}`,
            1,
            'number',
            (i) => p.doubles.push(r.f64(`Number ${i}`, 'double', 'A 64-bit floating-point number.')),
            'Numbers',
            'double',
            'The pool’s floating-point numbers.',
            1
        );
        this.list(
            'Strings',
            'string_count',
            `How many strings the pool has, plus 1${pooled(1)}`,
            1,
            'string',
            (i) => {
                const at = r.at;
                const length = r.encodedU32('Length', 'size');
                if (!r.quiet) {
                    r.fields.pop();
                    r.budget.left++;
                }
                if (length > r.left) throw new Error(`Its string ${i} says it’s ${bytesLabel(length)}, past the end of the tag.`);
                const text = new TextDecoder().decode(r.data.subarray(r.at, r.at + length));
                r.at += length;
                p.strings.push(text);
                r.push(field(`String ${i}`, at, r.at - at, JSON.stringify(text), 'Its length in bytes (a u30), then its UTF-8.', 'string_info'));
            },
            'Strings',
            'string',
            'Every name and text the code uses.',
            1
        );
        this.list(
            'Namespaces',
            'namespace_count',
            `How many namespaces the pool has, plus 1${pooled(1)}`,
            3,
            'namespace',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const kind = r.u8('Kind', 'kind', 'What kind of namespace.', (v) => NAMESPACE_KINDS[v]?.[0] ?? `${h(v)}, not a namespace kind`);
                if (!NAMESPACE_KINDS[kind]) throw new Error(`Its namespace ${i} is of kind ${h(kind)}, which isn’t one AVM2 has.`);
                const name = this.string('Name', 'name', 'The namespace’s name: a package’s, or a URI.');
                const text = kind === 0x16 ? name : `${NAMESPACE_KINDS[kind][0].toLowerCase()} ${name}`;
                p.namespaces.push(kind === 0x16 ? (name === '(none)' ? '' : name) : text);
                r.group(`Namespace ${i}`, 'namespace_info', f, s, text);
            },
            'Namespaces',
            'namespace',
            'The namespaces names are in: packages, and the private, protected and internal namespaces of classes.',
            1
        );
        this.list(
            'Namespace sets',
            'ns_set_count',
            `How many namespace sets the pool has, plus 1${pooled(1)}`,
            4,
            'set',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const count = this.u30('Namespaces', 'count', 'How many namespaces the set has.');
                const names: string[] = [];
                for (let j = 0; j < count; j++) names.push(this.namespace(`Namespace ${j + 1}`, 'ns', 'A namespace in the set.'));
                p.nsSets.push(names.join(', '));
                r.group(`Set ${i}`, 'ns_set_info', f, s, plural(count, 'namespace'));
            },
            'Namespace sets',
            'ns_set',
            'Sets of namespaces, for names looked up in any of several.',
            1
        );
        this.list(
            'Multinames',
            'multiname_count',
            `How many multinames the pool has, plus 1${pooled(1)}`,
            4,
            'multiname',
            (i) => p.multinames.push(this.multinameInfo(i)),
            'Multinames',
            'multiname',
            'Names as code refers to them: a name and the namespace (or namespaces) it’s in.',
            1
        );
        r.group(
            'Constant pool',
            'constant_pool',
            g,
            start,
            `${plural(p.strings.length - 1, 'string')}, ${plural(p.multinames.length - 1, 'name')}`,
            'The values and names the code refers to by number.'
        );
    }

    private s32(name: string, term: string): number {
        const r = this.r;
        const start = r.at;
        let v = 0;
        for (let i = 0; i < 5; i++) {
            const b = r.data[r.take(1, name.toLowerCase())];
            v += (b & 0x7f) * 2 ** (7 * i);
            if (!(b & 0x80)) break;
        }
        const signed = (v % 2 ** 32) | 0;
        r.push(field(name, start, r.at - start, n(signed), 'A signed 32-bit integer, 7 bits per byte, low first.', term, signed));
        return signed;
    }

    private multinameInfo(i: number): string {
        const r = this.r;
        const s = r.at;
        const f = r.fields.length;
        const kind = r.u8('Kind', 'kind', 'What kind of name, and what follows.', (v) => MULTINAME_KINDS[v]?.[0] ?? `${h(v)}, not a multiname kind`);
        let text: string;
        switch (kind) {
            case 0x07:
            case 0x0d: {
                const ns = this.index('Namespace', 'ns', this.pool.namespaces, 'The namespace it’s in.', 'Namespace');
                const name = this.string('Name', 'name', 'The name.');
                text = ns && ns !== '*' ? `${ns}::${name}` : name;
                break;
            }
            case 0x0f:
            case 0x10:
                text = this.string('Name', 'name', 'The name; its namespace is given when the code runs.');
                break;
            case 0x11:
            case 0x12:
                text = '(name and namespace given at run time)';
                break;
            case 0x09:
            case 0x0e: {
                const name = this.string('Name', 'name', 'The name.');
                this.index('Namespace set', 'ns_set', this.pool.nsSets, 'The namespaces it’s looked for in.', 'Namespace set');
                text = name;
                break;
            }
            case 0x1b:
            case 0x1c:
                this.index('Namespace set', 'ns_set', this.pool.nsSets, 'The namespaces it’s looked for in; the name is given at run time.', 'Namespace set');
                text = '(name given at run time)';
                break;
            case 0x1d: {
                const base = this.multiname('Type', 'qname', 'The generic type: Vector.');
                const count = this.u30('Parameters', 'param_count', 'How many type parameters follow: 1, for a Vector.');
                const params: string[] = [];
                for (let j = 0; j < count; j++) params.push(this.multiname(`Parameter ${j + 1}`, 'params', 'A type parameter, by its multiname.'));
                text = `${base}.<${params.join(', ')}>`;
                break;
            }
            default:
                throw new Error(`Its multiname ${i} is of kind ${h(kind)}, which isn’t one AVM2 has.`);
        }
        r.group(`Multiname ${i}`, 'multiname_info', f, s, text);
        return text;
    }

    methods(): void {
        const r = this.r;
        this.methodCount = this.list(
            'Methods',
            'method_count',
            'How many methods follow.',
            8,
            'method',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const params = this.u30('Parameters', 'param_count', 'How many parameters it takes.');
                const returns = this.multiname('Returns', 'return_type', 'The type it returns, by its multiname: 0 for any (*).');
                const types: string[] = [];
                for (let j = 0; j < params; j++) types.push(this.multiname(`Parameter ${j + 1} type`, 'param_type', 'The parameter’s type, by its multiname: 0 for any (*).'));
                const name = this.string('Name', 'name', 'Its name, for debugging: often empty.');
                const flags = r.flags('Flags', 'flags', 1, METHOD_FLAGS, 'What it needs, and what follows.');
                if (flags & 0x08) {
                    const os = r.at;
                    const of = r.fields.length;
                    const options = this.u30('Optional parameters', 'option_count', 'How many of its last parameters have default values.');
                    for (let j = 0; j < options; j++) {
                        const ds = r.at;
                        const df = r.fields.length;
                        const value = this.constant('val', 'kind');
                        r.group(`Default ${j + 1}`, 'option_detail', df, ds, value);
                    }
                    r.group('Defaults', 'option_info', of, os, plural(options, 'value'));
                }
                if (flags & 0x80) {
                    const ps = r.at;
                    const pf = r.fields.length;
                    for (let j = 0; j < params; j++) this.string(`Parameter ${j + 1} name`, 'param_name', 'The parameter’s name.');
                    r.group('Parameter names', 'param_info', pf, ps, plural(params, 'name'));
                }
                this.methodFields[i] = r.quiet ? undefined : r.group(`Method ${i}`, 'method_info', f, s, `(${types.join(', ')}): ${returns}`);
                if (name !== '(none)' && name) this.methodNames.set(i, name);
            },
            'Methods',
            'method',
            'Every method’s signature: its parameters and their types, and what it returns. Their code is in the method bodies.'
        );
    }

    /** A constant: its index, then its kind (option_detail's and a slot's value). */
    private constant(indexTerm: string, kindTerm: string): string {
        const r = this.r;
        const at = r.at;
        const index = this.u30('Value', indexTerm, 'Which value, in the pool list its kind says.');
        const kind = r.u8('Kind', kindTerm, 'What kind of value, and which pool list it’s in.', (v) => CONSTANT_KINDS[v]?.[0] ?? `${h(v)}, not a kind of value`);
        const p = this.pool;
        const list = kind === 0x01 ? p.strings : kind === 0x03 ? p.ints : kind === 0x04 ? p.uints : kind === 0x06 ? p.doubles : NAMESPACE_KINDS[kind] ? p.namespaces : null;
        if (!CONSTANT_KINDS[kind] || (list && index >= list.length)) this.m.problems.add('abc-index', this.m.where);
        const value = list ? (kind === 0x01 ? JSON.stringify(list[index] ?? '') : String(list[index] ?? '?')) : (CONSTANT_KINDS[kind]?.[0].toLowerCase() ?? '?');
        if (!r.quiet && r.fields.length >= 2 && r.fields[r.fields.length - 2].offset === at) r.fields[r.fields.length - 2].value = value;
        return value;
    }

    metadata(): void {
        const r = this.r;
        this.list(
            'Metadata',
            'metadata_count',
            'How many metadata entries follow.',
            6,
            'entry',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const name = this.string('Name', 'name', 'The entry’s name, as in [Embed] or [SWF].');
                const count = this.u30('Items', 'item_count', 'How many key and value pairs it has.');
                // All the keys, then all the values: the overview shows them in pairs, but Flash Player reads them this way.
                const keys: string[] = [];
                for (let j = 0; j < count; j++) keys.push(this.string(`Key ${j + 1}`, 'key', 'A key, by its string: 0 for none.'));
                const values: string[] = [];
                for (let j = 0; j < count; j++) values.push(this.string(`Value ${j + 1}`, 'value', 'The value of the key in the same place.'));
                const items = keys.map((k, j) => (k === '(none)' ? values[j] : `${k}=${JSON.stringify(values[j])}`));
                r.group(`Entry ${i}`, 'metadata_info', f, s, `[${name}${items.length ? `(${items.join(', ')})` : ''}]`);
            },
            'Metadata',
            'metadata',
            'Annotations in square brackets in the source, kept for Flash Player or tools to read.'
        );
    }

    /** Traits: a count, then each trait (a variable, constant, method, accessor, class or function) of what's being read. */
    traits(owner: string): void {
        const r = this.r;
        this.list(
            'Traits',
            'trait_count',
            'How many traits follow.',
            8,
            'trait',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const name = this.multiname('Name', 'name', 'Its name, by its multiname.');
                const kindAt = r.at;
                const kindByte = r.u8('Kind', 'kind', 'What kind of trait (the low 4 bits), and its attributes (the high 4: final, override, has metadata).', (v) => {
                    const kind = TRAIT_KINDS[v & 15]?.[0] ?? `${v & 15}, not a trait kind`;
                    const attributes = [v & 0x10 && 'final', v & 0x20 && 'override', v & 0x40 && 'with metadata'].filter(Boolean);
                    return attributes.length ? `${kind}, ${attributes.join(', ')}` : kind;
                });
                const kind = kindByte & 15;
                if (!TRAIT_KINDS[kind]) throw new Error(`Its trait ${i + 1} of ${owner} is of kind ${kind}, which isn’t one AVM2 has.`);
                if (!r.quiet) {
                    const k = r.fields[r.fields.length - 1];
                    k.children = [
                        field('Kind', kindAt, 1, TRAIT_KINDS[kind][0], 'The low 4 bits.', TRAIT_KINDS[kind][1], kind),
                        field('Final', kindAt, 1, kindByte & 0x10 ? 'Yes' : 'No', 'Whether it can’t be overridden.', 'ATTR_Final', (kindByte >> 4) & 1),
                        field('Override', kindAt, 1, kindByte & 0x20 ? 'Yes' : 'No', 'Whether it overrides its base class’s.', 'ATTR_Override', (kindByte >> 5) & 1),
                        field('Has metadata', kindAt, 1, kindByte & 0x40 ? 'Yes' : 'No', 'Whether metadata follows.', 'ATTR_Metadata', (kindByte >> 6) & 1),
                    ];
                    r.budget.left -= 4;
                }
                let value = `${TRAIT_KINDS[kind][0]} ${name}`;
                const term = ['trait_slot', 'trait_method', 'trait_method', 'trait_method', 'trait_class', 'trait_function', 'trait_slot'][kind];
                if (kind === 0 || kind === 6) {
                    this.u30('Slot', 'slot_id', 'Its slot’s number: 0 lets Flash Player choose.');
                    const type = this.multiname('Type', 'type_name', 'Its type, by its multiname: 0 for any (*).');
                    const vindexAt = r.at;
                    const vindex = this.u30('Value', 'vindex', 'Which value it starts with, in the pool list the kind after says: 0 for none.');
                    if (vindex) {
                        r.at = vindexAt;
                        if (!r.quiet) {
                            r.fields.pop();
                            r.budget.left++;
                        }
                        const v = this.constant('vindex', 'vkind');
                        value += `: ${type} = ${v}`;
                    } else value += `: ${type}`;
                } else if (kind === 4) {
                    this.u30('Slot', 'slot_id', 'Its slot’s number: 0 lets Flash Player choose.');
                    const c = this.u30(
                        'Class',
                        'classi',
                        'Which class, in the classes that follow.',
                        (v) => this.classNames[v] ?? (v < this.classCount ? `Class ${v}` : `Class ${v}, which isn’t there`)
                    );
                    if (c >= this.classCount) this.m.problems.add('abc-index', this.m.where);
                } else {
                    this.u30(kind === 5 ? 'Slot' : 'Dispatch ID', kind === 5 ? 'slot_id' : 'disp_id', kind === 5 ? 'Its slot’s number.' : 'Its place in the method table: 0 lets Flash Player choose.');
                    const method = this.u30(kind === 5 ? 'Function' : 'Method', kind === 5 ? 'function' : 'method', 'Which method, in the methods before.', (v) => `Method ${v}`);
                    if (method >= this.methodCount) this.m.problems.add('abc-index', this.m.where);
                    const plain = name.replace(/^.*::/, '');
                    this.methodNames.set(method, `${owner}${owner ? '.' : ''}${kind === 2 ? 'get ' : kind === 3 ? 'set ' : ''}${plain}`);
                }
                if (kindByte & 0x40) {
                    const count = this.u30('Metadata', 'metadata_count', 'How many metadata entries it has.');
                    for (let j = 0; j < count; j++) this.u30(`Metadata ${j + 1}`, 'metadata', 'An entry, by its number in the metadata.');
                }
                r.group(`Trait ${i + 1}`, term, f, s, value);
            },
            'Traits',
            'traits_info',
            'Its members: variables, constants, methods, getters and setters, classes and functions.'
        );
    }

    classCount = 0;

    classes(): void {
        const r = this.r;
        const start = r.at;
        const g = r.fields.length;
        const count = this.u30('Classes', 'class_count', 'How many classes follow: each has an instance_info here, then a class_info after them all.');
        this.classCount = count;
        const names: string[] = [];
        const inst = r.at;
        const ig = r.fields.length;
        r.list(
            12,
            (i) => i < count,
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const name = this.multiname('Name', 'name', 'The class’s name, by its multiname.');
                names.push(name);
                this.classNames[i] = name;
                const base = this.multiname('Extends', 'super_name', 'The class it extends, by its multiname: 0 for none (Object’s).');
                const flags = r.flags('Flags', 'flags', 1, INSTANCE_FLAGS, 'What kind of class.');
                if (flags & 0x08) this.namespace('Protected namespace', 'protectedNs', 'The namespace its protected members are in.');
                const interfaces = this.u30('Interfaces', 'intrf_count', 'How many interfaces it implements.');
                const named: string[] = [];
                for (let j = 0; j < interfaces; j++) named.push(this.multiname(`Interface ${j + 1}`, 'interface', 'An interface it implements, by its multiname.'));
                const plain = name.replace(/^.*::/, '');
                const init = this.u30('Constructor', 'iinit', 'Which method makes its objects.', (v) => `Method ${v}`);
                this.methodNames.set(init, `${plain} constructor`);
                this.traits(plain);
                r.group(
                    `Instance ${i}`,
                    'instance_info',
                    f,
                    s,
                    `${flags & 0x04 ? 'interface' : 'class'} ${name}${base && base !== '*' ? ` extends ${base}` : ''}${named.length ? ` implements ${named.join(', ')}` : ''}`
                );
            },
            'class'
        );
        r.group('Instances', 'instance', ig, inst, plural(count, 'class'), 'Each class’s name, what it extends, and its objects’ members.');
        const cs = r.at;
        const cg = r.fields.length;
        r.list(
            6,
            (i) => i < count,
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const plain = (names[i] ?? `Class ${i}`).replace(/^.*::/, '');
                const init = this.u30('Static initializer', 'cinit', 'Which method sets up the class itself, once.', (v) => `Method ${v}`);
                this.methodNames.set(init, `${plain} static initializer`);
                this.traits(plain);
                r.group(`Class ${i}`, 'class_info', f, s, names[i]);
            },
            'class'
        );
        r.group('Classes', 'class', cg, cs, plural(count, 'class'), 'Each class’s static members, and the method that sets them up.');
        r.group('Classes', undefined, g, start, plural(count, 'class'), 'The classes the code defines: their instance parts, then their static parts.');
    }

    scripts(): void {
        const r = this.r;
        this.list(
            'Scripts',
            'script_count',
            'How many scripts follow.',
            6,
            'script',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const init = this.u30('Initializer', 'init', 'Which method runs the script.', (v) => `Method ${v}`);
                this.methodNames.set(init, `Script ${i} initializer`);
                this.traits('');
                r.group(`Script ${i}`, 'script_info', f, s);
            },
            'Scripts',
            'script',
            'The code’s scripts: each defines the classes and functions in its traits, and is run when one of them is first needed. The last is run first.'
        );
    }

    bodies(): number {
        const r = this.r;
        let code = 0;
        // Each method now has the name its traits give it.
        for (const [i, name] of this.methodNames) {
            const f = this.methodFields[i];
            if (f) f.value = `${name}${f.value}`;
        }
        this.list(
            'Method bodies',
            'method_body_count',
            'How many method bodies follow.',
            14,
            'body',
            (i) => {
                const s = r.at;
                const f = r.fields.length;
                const method = this.u30('Method', 'method', 'Which method this is the code of.', (v) => this.methodNames.get(v) ?? `Method ${v}`);
                if (method >= this.methodCount) this.m.problems.add('abc-index', this.m.where);
                this.u30('Stack', 'max_stack', 'The most values it keeps on the stack at once.');
                this.u30('Locals', 'local_count', 'How many local registers it uses, “this” and its parameters among them.');
                this.u30('Scope depth at start', 'init_scope_depth', 'How deep the scope stack is when it starts.');
                this.u30('Most scope depth', 'max_scope_depth', 'The deepest its scope stack gets.');
                const length = this.u30('Code length', 'code_length', 'How many bytes of code follow.', bytesLabel);
                if (length > r.left) throw new Error(`Its method body ${i} says its code is ${bytesLabel(length)}, past the end of the tag.`);
                r.bytes('Code', 'code', length, 'The method’s AVM2 bytecode. Marked, not listed: .chimera doesn’t decompile.');
                code += length;
                const es = r.at;
                const eg = r.fields.length;
                const exceptions = this.u30('Exception handlers', 'exception_count', 'How many try blocks’ handlers follow.');
                for (let j = 0; j < exceptions; j++) {
                    const xs = r.at;
                    const xf = r.fields.length;
                    const from = this.u30('From', 'from', 'Where the try block starts in the code.', (v) => `byte ${n(v)}`);
                    const to = this.u30('To', 'to', 'Where it ends.', (v) => `byte ${n(v)}`);
                    this.u30('Handler', 'target', 'Where the code that handles the error starts.', (v) => `byte ${n(v)}`);
                    const type = this.multiname('Type', 'exc_type', 'What it catches, by its multiname: 0 for anything.');
                    this.multiname('Variable', 'var_name', 'The name the error goes by in the handler.');
                    if (from > length || to > length) this.m.problems.add('abc-exception', this.m.where);
                    r.group(`Handler ${j + 1}`, 'exception_info', xf, xs, `catches ${type}`);
                }
                if (exceptions) r.group('Exceptions', 'exception', eg, es, plural(exceptions, 'handler'));
                this.traits(this.methodNames.get(method) ?? `Method ${method}`);
                r.group(`Body ${i}`, 'method_body_info', f, s, `${this.methodNames.get(method) ?? `Method ${method}`}, ${bytesLabel(length)} of code`);
            },
            'Method bodies',
            'method_body',
            'The code of each method that has some, and what it needs to run.'
        );
        return code;
    }
}

/** An abcFile, from DoABC: returns a summary of what's in it. */
export function readAbc(r: SwfReader, m: Movie): string {
    const start = r.at;
    const from = r.fields.length;
    const minor = r.u16('Minor version', 'minor_version', 'The ABC format’s minor version: 16 from Flash Player 9.');
    const major = r.u16('Major version', 'major_version', 'The ABC format’s major version: 46 from Flash Player 9.');
    if (major !== 46 && major !== 47) m.problems.add('abc-version', m.where);
    const abc = new Abc(r, m);
    abc.constantPool();
    abc.methods();
    abc.metadata();
    abc.classes();
    abc.scripts();
    abc.bodies();
    if (r.left) {
        m.problems.add('abc-after', m.where);
        r.bytes('After the ABC data', undefined, r.left, 'Bytes after the last method body, which Flash Player doesn’t read.');
    }
    const value = `ABC ${major}.${minor}: ${plural(abc.classCount, 'class')}, ${plural(abc.methodCount, 'method')}`;
    r.group(
        'ABC data',
        'abcFile',
        from,
        start,
        value,
        'ActionScript 3, compiled for Flash Player’s second virtual machine (AVM2): a pool of constants and names, then methods, classes and scripts, and the methods’ code.'
    );
    return abc.classNames.filter(Boolean).length ? `${abc.classNames.filter(Boolean).slice(0, 3).join(', ')}${abc.classCount > 3 ? '…' : ''}` : value;
}
