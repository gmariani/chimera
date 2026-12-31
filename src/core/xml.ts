/**
 * XML, read strictly enough to trust: what isn't well formed stops it, with what's wrong and what came before kept.
 * Nothing outside the file is ever fetched, and a document type declaration's own entities aren't expanded (a few
 * lines of them can expand to gigabytes, or name a file to read): they stay as they're written.
 *
 * Names are given by their namespace rather than by the prefix the file happens to use: `prefixes` says which prefix
 * each namespace goes by here. One it doesn't list goes by "?".
 *
 * Extensible Markup Language (XML) 1.0, fifth edition (https://www.w3.org/TR/xml/), and Namespaces in XML 1.0
 * (https://www.w3.org/TR/xml-names/).
 */

export interface XmlNode {
    /** "w:p": its namespace's prefix here, and its local name; the local name alone when it's in no namespace. */
    name: string;
    attributes: Readonly<Record<string, string>>;
    children: (XmlNode | string)[];
}

export interface XmlDocument {
    /** Null when there's no element at all. */
    root: XmlNode | null;
    /** What isn't well formed, when something isn't: the tree is what came before it. */
    problem: string | null;
    /** Whether it has a document type declaration. */
    doctype: boolean;
}

/** Elements and pieces of text kept from one document: past any real one, and still within memory. */
const MOST_NODES = 1_500_000;
/** Elements inside elements: more than any program writes. */
const MOST_NESTED = 1_000;

const NONE: Readonly<Record<string, string>> = Object.freeze(Object.create(null));
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const NAME = /[^\s/>=<"'&]+/y;
const SPACE = /[ \t\r\n]*/y;

class Malformed extends Error {}

/** Text with its entities and character references as what they stand for. */
function unescaped(s: string): string {
    if (!s.includes('&')) return s;
    return s.replace(/&(?:#x([\da-fA-F]{1,6})|#(\d{1,7})|(\w{1,16}));/g, (whole, hex?: string, decimal?: string, name?: string) => {
        if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
        const code = hex ? parseInt(hex, 16) : Number(decimal);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : whole;
    });
}

/** The bytes as text: UTF-8 or UTF-16, or what its declaration says. */
function decoded(data: Uint8Array): string {
    const wide =
        data[0] === 0xff && data[1] === 0xfe
            ? 'utf-16le'
            : data[0] === 0xfe && data[1] === 0xff
              ? 'utf-16be'
              : data[0] === 0x3c && data[1] === 0
                ? 'utf-16le'
                : data[0] === 0 && data[1] === 0x3c
                  ? 'utf-16be'
                  : null;
    if (wide) return new TextDecoder(wide).decode(data);
    const said = /^\uFEFF?<\?xml[^>]*?encoding\s*=\s*["']([\w.-]+)["']/.exec(new TextDecoder('latin1').decode(data.subarray(0, 200)).replace(/^\u00EF\u00BB\u00BF/, ''))?.[1];
    try {
        return new TextDecoder(said && !/^utf-?16/i.test(said) ? said : 'utf-8').decode(data);
    } catch {
        return new TextDecoder().decode(data);
    }
}

/** Elements to hand over one at a time as each ends, rather than keep: a big sheet's rows. */
export interface EachXml {
    name: string;
    use(node: XmlNode): void;
}

export function parseXml(data: Uint8Array, prefixes: Readonly<Record<string, string>> = {}, each?: EachXml): XmlDocument {
    const text = decoded(data);
    const result: XmlDocument = { root: null, problem: null, doctype: false };
    /** The elements open here, with the name each was opened by and the namespaces in force in it. */
    const open: { node: XmlNode; tag: string; spaces: Map<string, string>; before: number }[] = [];
    let nodes = 0;
    let at = 0;

    const line = () => {
        let count = 1;
        for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) count++;
        return count.toLocaleString('en-US');
    };
    /** An element has ended: one that's to be handed over is, and what it took is free again. */
    const ended = (node: XmlNode, before: number) => {
        if (!each || node.name !== each.name) return;
        open[open.length - 1]?.node.children.pop();
        nodes = before;
        each.use(node);
    };
    const until = (end: string, from: number, what: string) => {
        const i = text.indexOf(end, from);
        if (i < 0) throw new Malformed(`${what} never ends`);
        return i;
    };
    const name = () => {
        NAME.lastIndex = at;
        const m = NAME.exec(text);
        if (!m) throw new Malformed('a tag has no name');
        at = NAME.lastIndex;
        return m[0];
    };
    const space = () => {
        SPACE.lastIndex = at;
        SPACE.exec(text);
        at = SPACE.lastIndex;
    };
    const count = () => {
        if (++nodes > MOST_NODES) throw new Malformed(`it has more than the ${MOST_NODES.toLocaleString('en-US')} parts the app reads from one file`);
    };
    const addText = (s: string) => {
        if (!s) return;
        const inside = open[open.length - 1]?.node.children;
        if (!inside) {
            if (/[^\s\uFEFF]/.test(s)) throw new Malformed('there’s text outside its elements');
            return;
        }
        if (typeof inside[inside.length - 1] === 'string') inside[inside.length - 1] += s;
        else {
            count();
            inside.push(s);
        }
    };
    const named = (tag: string, spaces: Map<string, string>, attribute = false) => {
        const colon = tag.indexOf(':');
        if (colon < 0 && attribute) return tag;
        const prefix = colon < 0 ? '' : tag.slice(0, colon);
        const local = colon < 0 ? tag : tag.slice(colon + 1);
        if (prefix === 'xml') return tag;
        const uri = spaces.get(prefix);
        if (uri === undefined && prefix) throw new Malformed(`the prefix “${prefix.slice(0, 40)}” of “${tag.slice(0, 80)}” isn’t given a meaning`);
        if (!uri) return local;
        return `${Object.hasOwn(prefixes, uri) ? prefixes[uri] : '?'}:${local}`;
    };

    try {
        while (at < text.length) {
            const tag = text.indexOf('<', at);
            if (tag !== at) {
                addText(unescaped(text.slice(at, tag < 0 ? text.length : tag)));
                if (tag < 0) break;
                at = tag;
            }
            const next = text[at + 1];
            if (next === '?') at = until('?>', at, 'a processing instruction') + 2;
            else if (next === '!') {
                if (text.startsWith('<!--', at)) at = until('-->', at + 4, 'a comment') + 3;
                else if (text.startsWith('<![CDATA[', at)) {
                    const end = until(']]>', at, 'a CDATA section');
                    addText(text.slice(at + 9, end));
                    at = end + 3;
                } else if (text.startsWith('<!DOCTYPE', at) && !result.root) {
                    result.doctype = true;
                    // Its own declarations are in brackets, and may have ">" in them.
                    const close = until('>', at, 'the document type declaration');
                    const bracket = text.indexOf('[', at);
                    at = bracket >= 0 && bracket < close ? until('>', until(']', bracket, 'the document type declaration'), 'the document type declaration') + 1 : close + 1;
                } else throw new Malformed('it has a declaration where none can be');
            } else if (next === '/') {
                at += 2;
                const closed = name();
                space();
                if (text[at] !== '>') throw new Malformed(`the end of “${closed.slice(0, 80)}” isn’t closed`);
                const last = open.pop();
                if (last?.tag !== closed) throw new Malformed(last ? `“${last.tag.slice(0, 80)}” is ended by “${closed.slice(0, 80)}”` : `“${closed.slice(0, 80)}” ends without having started`);
                at++;
                ended(last.node, last.before);
            } else {
                at++;
                const started = name();
                let raw: Map<string, string> | null = null;
                let spaces = open[open.length - 1]?.spaces ?? new Map<string, string>();
                let own = false;
                for (;;) {
                    space();
                    const c = text[at];
                    if (c === '>' || c === '/') break;
                    if (c === undefined) throw new Malformed(`the tag “${started.slice(0, 80)}” never ends`);
                    const key = name();
                    space();
                    if (text[at] !== '=') throw new Malformed(`the attribute “${key.slice(0, 80)}” has no value`);
                    at++;
                    space();
                    const quote = text[at];
                    if (quote !== '"' && quote !== "'") throw new Malformed(`the value of “${key.slice(0, 80)}” isn’t in quotes`);
                    const end = until(quote, at + 1, `the value of “${key.slice(0, 80)}”`);
                    const value = unescaped(text.slice(at + 1, end));
                    at = end + 1;
                    if (key === 'xmlns' || key.startsWith('xmlns:')) {
                        if (!own) spaces = new Map(spaces);
                        own = true;
                        spaces.set(key === 'xmlns' ? '' : key.slice(6), value);
                    } else {
                        raw ??= new Map();
                        if (raw.has(key)) throw new Malformed(`“${started.slice(0, 80)}” has the attribute “${key.slice(0, 80)}” twice`);
                        raw.set(key, value);
                    }
                }
                let attributes = NONE;
                if (raw) {
                    const list: Record<string, string> = Object.create(null);
                    for (const [key, value] of raw) list[named(key, spaces, true)] = value;
                    attributes = list;
                }
                const before = nodes;
                count();
                const node: XmlNode = { name: named(started, spaces), attributes, children: [] };
                const inside = open[open.length - 1];
                if (inside) inside.node.children.push(node);
                else if (result.root) throw new Malformed('it has more than one outermost element');
                else result.root = node;
                if (text[at] === '/') {
                    if (text[at + 1] !== '>') throw new Malformed(`the tag “${started.slice(0, 80)}” isn’t closed`);
                    at += 2;
                    ended(node, before);
                } else {
                    at++;
                    if (open.length >= MOST_NESTED) throw new Malformed(`its elements are nested more than ${MOST_NESTED.toLocaleString('en-US')} deep`);
                    open.push({ node, tag: started, spaces, before });
                }
            }
        }
        if (open.length) throw new Malformed(`it ends inside “${open[open.length - 1].tag.slice(0, 80)}”: it’s been cut short`);
        if (!result.root) throw new Malformed('it has no elements');
    } catch (e) {
        if (!(e instanceof Malformed)) throw e;
        result.problem = `${e.message} (line ${line()})`;
        // The one it stopped in the middle of, as far as it goes.
        const cut = each && open.find((o) => o.node.name === each.name);
        if (cut) {
            const inside = open[open.indexOf(cut) - 1]?.node.children;
            if (inside?.[inside.length - 1] === cut.node) inside.pop();
            each.use(cut.node);
        }
    }
    return result;
}

/** The elements inside, without the text between them. */
export const elements = (node: XmlNode | null | undefined): XmlNode[] => (node ? node.children.filter((c): c is XmlNode => typeof c !== 'string') : []);
/** The first element of that name inside, going down through each name in turn. */
export function child(node: XmlNode | null | undefined, ...names: string[]): XmlNode | undefined {
    let found: XmlNode | undefined = node ?? undefined;
    for (const name of names) found = found?.children.find((c): c is XmlNode => typeof c !== 'string' && c.name === name);
    return found;
}
/** All the text inside, at any depth. */
export function textIn(node: XmlNode | null | undefined): string {
    let out = '';
    const stack: (XmlNode | string)[] = node ? [node] : [];
    while (stack.length) {
        const c = stack.pop()!;
        if (typeof c === 'string') out += c;
        else for (let i = c.children.length - 1; i >= 0; i--) stack.push(c.children[i]);
    }
    return out;
}
/** Every element inside, at any depth, in the order the file has them. */
export function* descendants(node: XmlNode | null | undefined): Generator<XmlNode> {
    const stack = elements(node).reverse();
    while (stack.length) {
        const c = stack.pop()!;
        yield c;
        for (let i = c.children.length - 1; i >= 0; i--) {
            const inside = c.children[i];
            if (typeof inside !== 'string') stack.push(inside);
        }
    }
}
