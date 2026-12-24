import { Bytes, bytesLabel } from '../../core/bytes';
import { finishOrigins, type Origins } from '../../core/placing';
import { decoder } from './properties';

/**
 * VBA macro projects, as Office keeps them in a compound file: a storage named VBA (under "Macros" in a Word document,
 * "_VBA_PROJECT_CUR" in an Excel workbook, at the root of an Office 2007 file's vbaProject.bin) and a PROJECT stream
 * beside it.
 *
 * In the VBA storage, the "dir" stream says what the project holds: a run of records, each a 16-bit ID, a 32-bit size
 * and that many bytes, for the project (its code page, its name), the libraries it refers to, and each module (its
 * name, its stream's name, and where in that stream its source starts). A module's stream is the module compiled (the
 * "performance cache", which Office runs when it can) and then its source. The dir stream and the source are kept
 * compressed: a byte 1, then chunks of up to 4,096 bytes each, each a 16-bit header (its size less 3, the signature 3,
 * and whether it's compressed) and either the bytes as they are or groups of eight tokens, a flag byte saying which are
 * bytes as they are and which are 16-bit copies of what came before in the chunk.
 *
 * The PROJECT stream is text, in the project's code page: the modules the VBA editor shows, and the editor's settings.
 * Every stream's structure, field by field, is in vba-fields.ts.
 *
 * The compiled code isn't read here: only the source, and the source is what the editor shows. A file can have its
 * source taken out and its compiled code kept ("VBA stomping"), which Office still runs in the version that compiled it.
 *
 * See [MS-OVBA], "Office VBA File Format Structure" (https://learn.microsoft.com/openspecs/office_file_formats/ms-ovba),
 * section 2.4.1 for the compression and 2.3.4 for the dir stream. oledump (Didier Stevens, public domain), whose -v
 * decompresses the same source, was the check.
 */

/** A chunk decompresses to this many bytes, only the last to fewer. */
const CHUNK = 4096;
/** Past this much decompressed, where its bytes came from isn't kept: a dir stream is a few kilobytes. */
const TRACED = 1 << 20;
/** More source than this from one stream is no real module. */
const MOST = 1 << 26;

export interface VbaChunk {
    /** Where its header is in the compressed bytes. */
    at: number;
    /** Its bytes there, header and all. */
    size: number;
    /** What it decompresses to. */
    out: number;
    compressed: boolean;
    /**
     * When asked for: for each byte it decompresses to, where in the compressed bytes the token that wrote it is (a flag
     * byte goes with the token after it), and at `out` where the chunk ends. See src/core/placing.ts.
     */
    origins?: Origins;
}

export interface Decompressed {
    data: Uint8Array;
    chunks: VbaChunk[];
    /** Where the compressed bytes end (they're read to the end of what they're in). */
    end: number;
    problems: string[];
}

/** Decompresses a compressed container ([MS-OVBA] 2.4.1) starting at `from`, as far as it's whole. */
export function decompressVba(data: Uint8Array, from = 0, trace = false): Decompressed {
    const problems: string[] = [];
    const chunks: VbaChunk[] = [];
    const parts: Uint8Array[] = [];
    let total = 0;
    if (from >= data.length || data[from] !== 1) {
        problems.push(from >= data.length ? 'There’s nothing there.' : `It starts with 0x${data[from].toString(16).padStart(2, '0').toUpperCase()}, not the 1 compressed data starts with.`);
        return { data: new Uint8Array(0), chunks, end: from, problems };
    }
    let p = from + 1;
    const buffer = new Uint8Array(CHUNK);
    const origins = trace ? new Int32Array(CHUNK + 1) : null;
    while (p < data.length) {
        const n = chunks.length + 1;
        if (p + 2 > data.length) {
            problems.push(`It ends partway through chunk ${n}’s header.`);
            p = data.length;
            break;
        }
        const header = data[p] | (data[p + 1] << 8);
        const size = (header & 0xfff) + 3;
        const compressed = (header & 0x8000) !== 0;
        if (((header >> 12) & 7) !== 3) {
            problems.push(`Chunk ${n}’s header (0x${header.toString(16).padStart(4, '0').toUpperCase()}) doesn’t have the signature 3 every chunk’s has: what’s from there on isn’t read.`);
            break;
        }
        let chunkEnd = p + size;
        if (chunkEnd > data.length) {
            problems.push(`Chunk ${n} says it’s ${bytesLabel(size)}, but only ${(data.length - p).toLocaleString('en-US')} are left.`);
            chunkEnd = data.length;
        }
        let out = 0;
        /** Why the chunk stops short, when it does. */
        let broken = '';
        const tooLong = `Chunk ${n} decompresses to more than the 4,096 bytes a chunk holds: what’s past them isn’t read.`;
        if (!compressed) {
            if (size !== CHUNK + 2) problems.push(`Chunk ${n} is kept as it is, which takes 4,096 bytes, but it says it holds ${bytesLabel(size - 2)}.`);
            out = Math.min(chunkEnd - p - 2, CHUNK);
            buffer.set(data.subarray(p + 2, p + 2 + out));
            if (origins) for (let i = 0; i < out; i++) origins[i] = p + 2 + i;
        } else {
            let q = p + 2;
            origins?.fill(-1);
            tokens: while (q < chunkEnd) {
                let code = q;
                const flags = data[q++];
                for (let bit = 0; bit < 8 && q < chunkEnd; bit++, code = q) {
                    if (origins && out < CHUNK) origins[out] = code;
                    if (!(flags & (1 << bit))) {
                        if (out === CHUNK) {
                            broken = tooLong;
                            break tokens;
                        }
                        buffer[out++] = data[q++];
                        continue;
                    }
                    if (q + 2 > chunkEnd) {
                        problems.push(`Chunk ${n} ends partway through a copy.`);
                        break tokens;
                    }
                    const token = data[q] | (data[q + 1] << 8);
                    q += 2;
                    // The more of the chunk there is so far, the more of the token says how far back to copy from.
                    let bits = 4;
                    while (1 << bits < out) bits++;
                    const offset = (token >> (16 - bits)) + 1;
                    const length = (token & (0xffff >> bits)) + 3;
                    if (offset > out) {
                        broken = `Chunk ${n} copies from ${bytesLabel(offset)} back, before the chunk’s start: what’s from there on isn’t read.`;
                        break tokens;
                    }
                    if (out + length > CHUNK) {
                        broken = tooLong;
                        break tokens;
                    }
                    for (let i = 0; i < length; i++, out++) buffer[out] = buffer[out - offset];
                }
            }
            if (broken) problems.push(broken);
        }
        chunks.push({ at: p, size: chunkEnd - p, out, compressed, ...(origins && total < TRACED && { origins: finishOrigins(origins.slice(0, out + 1), out, chunkEnd) }) });
        if (total + out > MOST) {
            problems.push(`It decompresses to more than ${(MOST / 2 ** 20).toLocaleString('en-US')} MB, far more than any module: what’s past that isn’t read.`);
            break;
        }
        parts.push(buffer.slice(0, out));
        total += out;
        p = chunkEnd;
        if (broken) break;
        // Every chunk but the last is a whole 4,096 bytes: a short one before the end puts what follows in the wrong place.
        if (out < CHUNK && p < data.length) problems.push(`Chunk ${n} decompresses to ${bytesLabel(out)}, but only the last chunk is short of 4,096.`);
    }
    const result = new Uint8Array(total);
    let o = 0;
    for (const part of parts) {
        result.set(part, o);
        o += part.length;
    }
    return { data: result, chunks, end: p, problems };
}

/** What each record of a dir stream is, by its ID. */
export const DIR_RECORDS: Record<number, string> = {
    0x0001: 'System (16- or 32-bit Windows, Mac, 64-bit Windows)',
    0x004a: 'Compatible version',
    0x0002: 'Language (LCID)',
    0x0014: 'Language for calls (LCID)',
    0x0003: 'Code page',
    0x0004: 'Project name',
    0x0005: 'Description',
    0x0040: 'Description (UTF-16)',
    0x0006: 'Help file',
    0x003d: 'Help file (second)',
    0x0007: 'Help topic',
    0x0008: 'Library flags',
    0x0009: 'Version',
    0x000c: 'Constants for conditional compiling',
    0x003c: 'Constants for conditional compiling (UTF-16)',
    0x0016: 'Reference name',
    0x003e: 'Reference name (UTF-16)',
    0x000d: 'Reference to a registered library',
    0x000e: 'Reference to another project',
    0x002f: 'Reference to a control library',
    0x0030: 'Reference to a control library (extended)',
    0x0033: 'Reference to a control library (original)',
    0x000f: 'Module count',
    0x0013: 'Project cookie',
    0x0019: 'Module name',
    0x0047: 'Module name (UTF-16)',
    0x001a: 'Module stream name',
    0x0032: 'Module stream name (UTF-16)',
    0x001c: 'Module description',
    0x0048: 'Module description (UTF-16)',
    0x0031: 'Where the source starts',
    0x001e: 'Module help topic',
    0x002c: 'Module cookie',
    0x0021: 'Module type: procedural',
    0x0022: 'Module type: document or class',
    0x0025: 'Read-only',
    0x0028: 'Private',
    0x002b: 'End of module',
    0x0010: 'End of the dir stream',
};

export interface DirRecord {
    id: number;
    /** Where it is in the decompressed dir stream, and its length, ID and size included. */
    at: number;
    length: number;
    /** What's after the ID and size. */
    data: Uint8Array;
}

export interface VbaModule {
    name: string;
    /** The stream it's in, in the VBA storage. */
    stream: string;
    kind: 'procedural' | 'document or class';
    /** Where its source starts in its stream: what's before it is the compiled code. */
    offset: number;
    readOnly: boolean;
    private: boolean;
}

export interface VbaReference {
    name: string;
    kind: string;
    /** Which library: its GUID, version, file and description, as one string (a "LibidReference"). */
    library: string;
}

export interface VbaDir {
    records: DirRecord[];
    name: string;
    codePage: number;
    modules: VbaModule[];
    references: VbaReference[];
    constants: string;
    problems: string[];
}

/** The dir stream's records, decompressed ([MS-OVBA] 2.3.4.2), and what they say. */
export function readDir(dir: Uint8Array): VbaDir {
    const b = new Bytes(dir);
    const problems: string[] = [];
    const records: DirRecord[] = [];
    let p = 0;
    let ended = false;
    while (p + 6 <= dir.length) {
        const id = b.u16(p);
        // The version record's size field is a reserved 4, but 6 bytes follow it: a major version and a minor.
        const size = id === 0x0009 ? 6 : b.u32(p + 2);
        if (p + 6 + size > dir.length) {
            problems.push(`Its record 0x${id.toString(16).padStart(4, '0').toUpperCase()} says it’s ${bytesLabel(size)}, past the end of the stream.`);
            p = dir.length;
            break;
        }
        records.push({ id, at: p, length: 6 + size, data: dir.subarray(p + 6, p + 6 + size) });
        p += 6 + size;
        if (id === 0x0010) {
            ended = true;
            break;
        }
    }
    if (!ended) problems.push('It has no end record (0x0010): it may be cut short.');
    else if (p < dir.length) problems.push(`It has ${bytesLabel(dir.length - p)} after its end record.`);

    const u16 = (r: DirRecord | undefined) => (r && r.data.length >= 2 ? r.data[0] | (r.data[1] << 8) : 0);
    const codePage = u16(records.find((r) => r.id === 0x0003)) || 1252;
    const text = decoder(codePage);
    const utf16 = new TextDecoder('utf-16le');
    const name = text.decode(records.find((r) => r.id === 0x0004)?.data ?? new Uint8Array(0));
    const constants = text.decode(records.find((r) => r.id === 0x000c)?.data ?? new Uint8Array(0));

    // The references, each named by the record before it.
    const references: VbaReference[] = [];
    let refName = '';
    const libid = (data: Uint8Array) => {
        const n = data.length >= 4 ? new Bytes(data).u32(0) : 0;
        return text.decode(data.subarray(4, 4 + Math.min(n, data.length - 4)));
    };
    for (const r of records) {
        if (r.id === 0x0016) refName = text.decode(r.data);
        else if (r.id === 0x003e && r.data.length) refName = utf16.decode(r.data);
        else if (r.id === 0x000d) references.push({ name: refName, kind: 'registered library', library: libid(r.data) });
        else if (r.id === 0x000e) references.push({ name: refName, kind: 'another project', library: libid(r.data) });
        else if (r.id === 0x002f) references.push({ name: refName, kind: 'control library', library: libid(r.data) });
        if (r.id === 0x000d || r.id === 0x000e || r.id === 0x002f) refName = '';
    }

    // The modules: from each module name to its end record.
    const modules: VbaModule[] = [];
    let m: (VbaModule & { ansiStream: string }) | null = null;
    for (const r of records) {
        if (r.id === 0x0019) m = { name: text.decode(r.data), stream: '', ansiStream: '', kind: 'procedural', offset: 0, readOnly: false, private: false };
        if (!m) continue;
        if (r.id === 0x0047 && r.data.length) m.name = utf16.decode(r.data);
        else if (r.id === 0x001a) m.ansiStream = text.decode(r.data);
        else if (r.id === 0x0032) m.stream = utf16.decode(r.data);
        else if (r.id === 0x0031) m.offset = r.data.length >= 4 ? new Bytes(r.data).u32(0) : 0;
        else if (r.id === 0x0022) m.kind = 'document or class';
        else if (r.id === 0x0025) m.readOnly = true;
        else if (r.id === 0x0028) m.private = true;
        else if (r.id === 0x002b) {
            const { ansiStream, ...done } = m;
            modules.push({ ...done, stream: done.stream || ansiStream });
            m = null;
        }
    }
    if (m) problems.push(`Its last module (“${m.name}”) has no end record.`);
    const said = u16(records.find((r) => r.id === 0x000f));
    if (said !== modules.length) problems.push(`It says the project has ${said.toLocaleString('en-US')} module${said === 1 ? '' : 's'}, but it lists ${modules.length.toLocaleString('en-US')}.`);
    return { records, name, codePage, modules, references, constants, problems };
}

export interface VbaSource {
    module: VbaModule;
    /** The module's stream, by its path in the compound file. */
    path: string;
    /** The source as stored, or null when it couldn't be read. */
    bytes: Uint8Array | null;
    text: string;
    /** Whether it has any code: more than the attributes, options and comments every module starts with. */
    code: boolean;
    /** The source as decompressed, chunk by chunk. */
    unpacked: Decompressed | null;
}

export interface VbaProject {
    /** The VBA storage's path. */
    path: string;
    dir: VbaDir;
    /** The dir stream as decompressed, with where each byte came from. */
    unpacked: Decompressed;
    sources: VbaSource[];
    /** Modules the dir stream lists but the PROJECT stream doesn't, which the VBA editor doesn't show. */
    hidden: string[];
    problems: string[];
}

/** Lines that every module may have without being code: what Office writes at the top of each, options, comments. */
const NOT_CODE = /^\s*(Attribute VB_\w+\s*=.*|Option\s+(Explicit|Base\s+\d+|Compare\s+\w+|Private\s+Module)|'.*|Rem(\s.*)?|)\s*$/i;

/** Reads the project in the VBA storage at `path`: its dir stream, each module's source, and the PROJECT stream beside it. */
export function readVbaProject(path: string, stream: (path: string) => Uint8Array | null): VbaProject {
    const problems: string[] = [];
    const where = `The macro project in “${path}”`;
    const packed = stream(`${path}/dir`)!;
    const unpacked = decompressVba(packed, 0, true);
    for (const w of unpacked.problems) problems.push(`${where}: its dir stream: ${w}`);
    const dir = readDir(unpacked.data);
    for (const w of dir.problems) problems.push(`${where}: its dir stream: ${w}`);
    const text = decoder(dir.codePage);

    const sources: VbaSource[] = [];
    for (const module of dir.modules) {
        const at = `${path}/${module.stream}`;
        const data = stream(at);
        const source: VbaSource = { module, path: at, bytes: null, text: '', code: false, unpacked: null };
        sources.push(source);
        if (!data) {
            problems.push(`${where}: the module “${module.name}” is said to be in the stream “${at}”, which isn’t there.`);
            continue;
        }
        if (module.offset >= data.length) {
            problems.push(`${where}: the module “${module.name}”’s source is said to start at byte ${module.offset.toLocaleString('en-US')} of its stream, which is ${bytesLabel(data.length)}.`);
            continue;
        }
        const s = decompressVba(data, module.offset);
        for (const w of s.problems) problems.push(`${where}: the module “${module.name}”’s source: ${w}`);
        source.bytes = s.data;
        source.unpacked = s;
        source.text = text.decode(s.data);
        source.code = source.text.split(/\r\n|\r|\n/).some((line) => !NOT_CODE.test(line));
    }

    // The PROJECT stream names the modules the editor shows: Document=, Module=, Class= and BaseClass= lines.
    const hidden: string[] = [];
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const project = stream(parent ? `${parent}/PROJECT` : 'PROJECT');
    if (project) {
        const shown = new Set<string>();
        for (const line of text.decode(project).split(/\r\n|\r|\n/)) {
            if (line.startsWith('[')) break;
            const kv = /^(Document|Module|Class|BaseClass)=([^/]*)/.exec(line);
            if (kv) shown.add(kv[2].toLowerCase());
        }
        for (const m of dir.modules) if (!shown.has(m.name.toLowerCase())) hidden.push(m.name);
    } else problems.push(`${where} has no PROJECT stream beside it, which says what the VBA editor shows.`);
    return { path, dir, unpacked, sources, hidden, problems };
}

/** What a dir stream record says, in words. */
export function recordValue(r: DirRecord, codePage: number): string {
    const b = new Bytes(r.data);
    const n = r.data.length;
    const text = () => decoder(codePage).decode(r.data);
    const utf16 = () => new TextDecoder('utf-16le').decode(r.data);
    const libid = (from: number) => {
        const size = n >= from + 4 ? b.u32(from) : 0;
        return decoder(codePage).decode(r.data.subarray(from + 4, from + 4 + Math.min(size, Math.max(0, n - from - 4))));
    };
    switch (r.id) {
        case 0x0001:
            return n >= 4 ? (['16-bit Windows', '32-bit Windows', 'Mac', '64-bit Windows'][b.u32(0)] ?? `${b.u32(0)}`) : '';
        case 0x0002:
        case 0x0014:
            return n >= 4 ? `0x${b.u32(0).toString(16).padStart(4, '0').toUpperCase()}` : '';
        case 0x0003:
        case 0x000f:
            return n >= 2 ? `${b.u16(0)}` : '';
        case 0x0013:
        case 0x002c:
            return n >= 2 ? `0x${b.u16(0).toString(16).padStart(4, '0').toUpperCase()}` : '';
        case 0x0007:
        case 0x0008:
        case 0x001e:
        case 0x004a:
            return n >= 4 ? `${b.u32(0)}` : '';
        case 0x0009:
            return n >= 6 ? `${b.u32(0)}.${b.u16(4)}` : '';
        case 0x0031:
            return n >= 4 ? `byte ${b.u32(0).toLocaleString('en-US')} of the module’s stream` : '';
        case 0x000d:
        case 0x000e:
        case 0x002f:
        case 0x0030:
            return libid(0);
        case 0x0033:
            return text();
        case 0x0040:
        case 0x003c:
        case 0x003e:
        case 0x0047:
        case 0x0032:
        case 0x0048:
            return utf16();
        case 0x0004:
        case 0x0005:
        case 0x0006:
        case 0x003d:
        case 0x000c:
        case 0x0016:
        case 0x0019:
        case 0x001a:
        case 0x001c:
            return text();
        default:
            return n ? `${n.toLocaleString('en-US')} bytes` : '';
    }
}
