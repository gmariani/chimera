import type { Entry, Preview } from '../core/types';
import { detect, FORMATS } from '../formats';
import { inspect } from '../formats/inspect';
import { readNameList } from '../formats/mix/names';
import { expandPalette } from '../formats/westwood/vga';
import type { NamedPalette } from '../lib/palettes';
import { ARCHIVES, Library } from './library';
import { readBlob } from './read-blob';
import { sound, thumbnail } from './thumbnail';
import { readJascPalette } from '../formats/jasc-pal-sniff';
import type { DataRef, FromPage, FromWorker, Request, Results, WireEntry, WireInspection, WirePreview } from './protocol';

/**
 * The worker's side: it holds the bytes it's been sent, the session's files,
 * and the functions previews call later, and answers the page's requests one
 * at a time (so the page can tell which one a hang belongs to: the one
 * started and not done). Separate from the worker itself so it can be tested
 * in-process.
 */
export function serve(post: (message: FromWorker, transfer?: Transferable[]) => void): (message: FromPage) => void {
    const store = new Map<number, Uint8Array>();
    const handles = new Map<number, (...args: never[]) => unknown>();
    const library = new Library();
    let nextHandle = 1;
    // Keys the worker makes are negative, so they never meet the page's.
    let nextKey = -1;

    const resolve = (ref: DataRef): Uint8Array => {
        const known = store.get(ref.key);
        if (known) return known;
        let data: Uint8Array;
        if ('blob' in ref) throw new Error(`The worker hasn't read buffer ${ref.key} yet.`);
        if ('data' in ref) data = ref.data;
        else if ('parent' in ref) data = resolve(ref.parent).subarray(ref.offset, ref.offset + ref.length);
        else throw new Error(`The worker doesn't have buffer ${ref.key}.`);
        store.set(ref.key, data);
        return data;
    };

    /** Reads the files a request sends as Files (see DataRef), so resolve finds their bytes. Here, off the page's thread. */
    const readAhead = async (ref: DataRef | undefined): Promise<void> => {
        if (!ref || store.has(ref.key)) return;
        if ('blob' in ref) store.set(ref.key, await readBlob(ref.blob));
        else if ('parent' in ref) await readAhead(ref.parent);
    };
    const refsOf = (r: Request): (DataRef | undefined)[] => [
        'data' in r ? r.data : undefined,
        ...('beside' in r ? (r.beside ?? []).map((b) => b.data) : []),
        'inside' in r ? r.inside?.data : undefined,
    ];

    /** Bytes of the worker's own, to send with a key so the page can send them back as one. */
    const own = (part: Uint8Array) => {
        // Only the bytes in view: a message copies the whole buffer they're in, for each of them.
        const bytes = part.byteLength === part.buffer.byteLength ? part : part.slice();
        const key = nextKey--;
        store.set(key, bytes);
        return { key, bytes };
    };

    const handle = (fn: (...args: never[]) => unknown) => {
        const id = nextHandle++;
        handles.set(id, fn);
        return id;
    };

    const wirePreview = (p: Preview): WirePreview => {
        switch (p.kind) {
            case 'images':
            case 'picture': {
                const { toggle, ...rest } = p;
                if (!toggle) return rest as WirePreview;
                // An images switch can start off, and carry a key to what it draws.
                const extra = 'startsOff' in toggle || 'legend' in toggle ? { startsOff: toggle.startsOff, legend: toggle.legend } : {};
                return { ...rest, toggle: { label: toggle.label, off: handle(() => toggle.off()), ...extra } } as WirePreview;
            }
            case 'video': {
                const { frame, ...rest } = p;
                return { ...rest, frame: handle((i) => frame(i)) };
            }
            case 'slides': {
                const { draw, ...rest } = p;
                return { ...rest, draw: handle((i) => draw(i)) };
            }
            case 'stack':
                return { kind: 'stack', items: p.items.map((item) => ({ title: item.title, preview: wirePreview(item.preview) })) };
            default:
                return p;
        }
    };

    const wireEntries = (entries: Entry[], parent: Uint8Array): WireEntry[] =>
        entries.map((e) => {
            const { data, ...rest } = e;
            // A part of the file itself goes back as its place; the page has the bytes.
            const inside = data.buffer === parent.buffer && data.byteOffset >= parent.byteOffset && data.byteOffset + data.length <= parent.byteOffset + parent.length;
            // What the file it came from says it is, when that's a format here; otherwise what its bytes and name say.
            const said = e.format && FORMATS.some((f) => f.id === e.format) ? e.format : null;
            return { ...rest, format: said ?? detect(data, e.name).id, data: inside ? { offset: data.byteOffset - parent.byteOffset, length: data.length } : own(data) };
        });

    async function run<R extends Request>(request: R): Promise<Results[R['op']]> {
        const r = request as Request;
        switch (r.op) {
            case 'names':
                library.setUserNames(r.names);
                return undefined as Results[R['op']];
            case 'add': {
                const result = await library.add(r.name, resolve(r.data), r.how);
                return { ...result, learned: library.learned } as Results[R['op']];
            }
            case 'remove':
                library.remove(r.id);
                return { learned: library.learned } as Results[R['op']];
            case 'inspect': {
                const data = resolve(r.data);
                // The files beside it in its archive first (by name, without case), then the files in use.
                const beside = (r.beside ?? []).map((b) => ({ name: b.name.replace(/^.*[\\/]/, '').toLowerCase(), data: b.data }));
                const besideSource = 'beside it, in the archive it came from';
                const find = (name: string) => [...beside.filter((b) => b.name === name.toLowerCase()).map((b) => ({ data: resolve(b.data), source: besideSource })), ...library.find(name, r.near)];
                const found = await inspect(
                    data,
                    { name: r.name, names: library.names, password: r.password, find, inside: r.inside && { ...r.inside, data: resolve(r.inside.data) } },
                    { as: r.as, hint: r.hint, shownName: r.shownName }
                );
                const { entries, preview, ...parsed } = found.parsed;
                const result: WireInspection = {
                    ...parsed,
                    format: found.format.id,
                    companions: found.format.companions === true,
                    entries: entries && wireEntries(entries, data),
                    preview: preview && wirePreview(preview),
                    checks: found.checks,
                    alternatives: found.alternatives.map((f) => f.id),
                };
                return result as Results[R['op']];
            }
            case 'call': {
                const fn = handles.get(r.handle);
                if (!fn) throw new Error('That preview is out of date; open the file again.');
                return (fn as (...args: unknown[]) => unknown)(...r.args) as Results[R['op']];
            }
            case 'palettes':
                return (await palettesIn(r.name, resolve(r.data), library.names)) as Results[R['op']];
            case 'find': {
                for (const name of r.names) {
                    const hit = library.find(name, r.near)[0];
                    if (hit) return { name, data: own(hit.data) } as Results[R['op']];
                }
                return null as Results[R['op']];
            }
            case 'thumbnail': {
                const format = FORMATS.find((f) => f.id === r.format);
                return (format ? await thumbnail(resolve(r.data), format, r.name, r.size) : null) as Results[R['op']];
            }
            case 'sound': {
                const format = FORMATS.find((f) => f.id === r.format);
                return (format ? await sound(resolve(r.data), format, r.name) : null) as Results[R['op']];
            }
            case 'readNames':
                return readNameList(resolve(r.data)) as Results[R['op']];
            case 'release':
                for (const key of r.keys) store.delete(key);
                for (const h of r.handles) handles.delete(h);
                return undefined as Results[R['op']];
        }
    }

    // One request at a time, in order.
    let queue = Promise.resolve();
    return ({ id, request }) => {
        queue = queue.then(async () => {
            post({ id, type: 'start' });
            try {
                for (const ref of refsOf(request)) await readAhead(ref);
                const result = await run(request);
                post({ id, type: 'done', result }, request.op === 'call' ? frameBuffers(result) : undefined);
            } catch (e) {
                post({ id, type: 'error', name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e) });
            }
        });
    };
}

/**
 * A video frame's picture, handed over to the page rather than copied (a 1080p frame is 8 MB, 30 times a second).
 * Readers make a new array for each frame (see VideoFrame), so the worker has no further use for it.
 */
function frameBuffers(result: unknown): Transferable[] | undefined {
    if (!result || typeof result !== 'object') return undefined;
    const picture = 'rgba' in result ? result.rgba : 'pixels' in result ? result.pixels : undefined;
    return picture instanceof Uint8Array && picture.byteOffset === 0 && picture.byteLength === picture.buffer.byteLength && picture.buffer instanceof ArrayBuffer ? [picture.buffer] : undefined;
}

/** How deep to look inside archives within archives (Red Alert keeps palettes two levels down). */
const PALETTE_DEPTH = 3;

/** Every palette in a file: the file itself, or any palette inside it or the archives it holds. */
export async function palettesIn(name: string, data: Uint8Array, names: readonly string[], depth = 0): Promise<NamedPalette[]> {
    const format = detect(data, name);
    if (format.id === 'pal') return data.length >= 768 ? [{ id: `${name}:${data.length}:${data[0]}${data[1]}${data[2]}`, label: name, colors: expandPalette(data) }] : [];
    if (format.id === 'jasc-pal') {
        const jasc = readJascPalette(data);
        if (!jasc?.count) return [];
        const colors = new Uint8Array(768);
        colors.set(jasc.colors.subarray(0, 768));
        return [{ id: `${name}:${data.length}:jasc`, label: name, colors }];
    }
    if (!ARCHIVES.has(format.id) || depth >= PALETTE_DEPTH) return [];
    let entries: Entry[];
    try {
        entries = (await format.load()).parse(data, { name, names }).entries ?? [];
    } catch {
        return [];
    }
    const found: NamedPalette[] = [];
    for (const e of entries) {
        const id = detect(e.data, e.name).id;
        if (id !== 'pal' && !ARCHIVES.has(id)) continue;
        const inner = await palettesIn(e.name ?? `${e.label}.${id}`, e.data, names, depth + 1);
        for (const p of inner) found.push({ ...p, id: `${name}/${p.id}`, label: `${name} › ${p.label}` });
    }
    return found;
}
