import { Bytes, bytesLabel, field, formatSize, hex } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import { sha1 } from '../../core/sha1';
import type { Entry, Field, FormatParser, Overlay, ParseContext, Parsed } from '../../core/types';
import { Blowfish } from './blowfish';
import { ID_SCHEMES, type IdScheme } from './ids';
import { KEY_SOURCE_SIZE, blowfishKey } from './key';
import { builtInNames, readLocalMixDatabase } from './names';
import { tiberianSunNames } from './ts-names';
import { CHECKSUM_SIZE, FLAG_CHECKSUM, FLAG_ENCRYPTED, INDEX_ENTRY_SIZE } from './sniff';

/**
 * Westwood MIX archives (Command & Conquer: Tiberian Dawn, Red Alert, Tiberian
 * Sun, Red Alert 2). A header, an index of {id, offset, size}, then the files
 * stored back to back, uncompressed. See https://xhp.xwis.net/documents/MIX_Format.html,
 * and ModdingWiki's page (https://moddingwiki.shikadi.net/wiki/MIX_Format_(Westwood)),
 * which the checksum check and the handling of bytes no entry covers were added from,
 * and whose names for the fields the Structure view uses.
 */

const LOCAL_DATABASE = 'local mix database.dat';
/** Bodies up to this size have their checksum checked as they open (about a quarter of a second); bigger ones would hold the page up. */
const MAX_CHECKED_BODY = 32 * 1024 * 1024;

/** Runs of the body that no index entry covers, in order: the packer's leftovers, padding, or files taken out of the index. */
export function unlistedRanges(index: MixIndexEntry[], bodyLength: number): { offset: number; length: number }[] {
    const ranges = index.map((e) => [e.offset, Math.min(e.offset + e.size, bodyLength)] as const).sort((a, b) => a[0] - b[0]);
    const out: { offset: number; length: number }[] = [];
    let covered = 0;
    for (const [start, end] of ranges) {
        if (start > covered) out.push({ offset: covered, length: Math.min(start, bodyLength) - covered });
        covered = Math.max(covered, end);
    }
    if (bodyLength > covered) out.push({ offset: covered, length: bodyLength - covered });
    return out.filter((r) => r.length > 0);
}

export interface MixIndexEntry {
    id: number;
    offset: number;
    size: number;
}

export interface MixLayout {
    /** Tiberian Dawn's layout has no flags; later games start with a flags dword. */
    layout: 'td' | 'ra';
    flags: number;
    encrypted: boolean;
    checksum: boolean;
    count: number;
    bodySize: number;
    /** Where the file count is: 0 (TD), 4 (RA), or 84 (encrypted, after the key source). */
    headerStart: number;
    bodyStart: number;
    /** The header and index as plain bytes (decrypted if need be), starting with the file count. */
    header: Uint8Array;
    index: MixIndexEntry[];
    keySource?: Uint8Array;
    key?: Uint8Array;
    /** How many bytes of the file are encrypted, a whole number of 8-byte blocks. */
    encryptedSize?: number;
}

export class MixError extends Error {}

export function readLayout(data: Uint8Array): MixLayout {
    const bytes = new Bytes(data);
    if (data.length < 6) throw new MixError('Too short to be a MIX file.');

    let layout: MixLayout['layout'] = 'td';
    let flags = 0;
    let headerStart = 0;
    let header: Uint8Array;
    let keySource: Uint8Array | undefined;
    let key: Uint8Array | undefined;
    let encryptedSize: number | undefined;

    if (bytes.u16(0) === 0) {
        layout = 'ra';
        flags = bytes.u32(0);
        headerStart = 4;
    }
    const encrypted = (flags & FLAG_ENCRYPTED) !== 0;

    if (encrypted) {
        headerStart = 4 + KEY_SOURCE_SIZE;
        if (data.length < headerStart + 8) throw new MixError('The header is encrypted, but the file ends before it does.');
        keySource = data.slice(4, headerStart);
        key = blowfishKey(keySource);
        const blowfish = new Blowfish(key);
        const first = new Bytes(blowfish.decrypt(data.subarray(headerStart, headerStart + 8)));
        const count = first.u16(0);
        encryptedSize = Math.ceil((6 + count * INDEX_ENTRY_SIZE) / 8) * 8;
        if (headerStart + encryptedSize > data.length)
            throw new MixError(`The decrypted header lists ${count} files, which would run past the end of the file. Either the file is cut short, or it isn't a MIX file.`);
        header = blowfish.decrypt(data.subarray(headerStart, headerStart + encryptedSize));
    } else {
        const count = bytes.u16(headerStart);
        const length = 6 + count * INDEX_ENTRY_SIZE;
        if (headerStart + length > data.length) throw new MixError(`The header lists ${count} files, which would run past the end of the file. Either the file is cut short, or it isn't a MIX file.`);
        header = data.subarray(headerStart, headerStart + length);
    }

    const plain = new Bytes(header);
    const count = plain.u16(0);
    const index: MixIndexEntry[] = [];
    for (let i = 0; i < count; i++) {
        const at = 6 + i * INDEX_ENTRY_SIZE;
        index.push({ id: plain.u32(at), offset: plain.u32(at + 4), size: plain.u32(at + 8) });
    }

    return {
        layout,
        flags,
        encrypted,
        checksum: (flags & FLAG_CHECKSUM) !== 0,
        count,
        bodySize: plain.u32(2),
        headerStart,
        bodyStart: headerStart + (encryptedSize ?? 6 + count * INDEX_ENTRY_SIZE),
        header,
        index,
        keySource,
        key,
        encryptedSize,
    };
}

/** id → name for each scheme, for a list of candidate names. */
function hashNames(names: Iterable<string>): Record<IdScheme, Map<number, string>> {
    const maps = { classic: new Map<number, string>(), crc: new Map<number, string>() };
    for (const name of names) {
        for (const scheme of ['classic', 'crc'] as const) {
            const id = ID_SCHEMES[scheme].id(name);
            if (!maps[scheme].has(id)) maps[scheme].set(id, name);
        }
    }
    return maps;
}

/** The built-in names. Tiberian Sun's own only count for the IDs it uses: TD and RA's hash collides too easily to try them there. */
function hashBuiltIn(): Record<IdScheme, Map<number, string>> {
    const maps = hashNames(builtInNames());
    for (const name of tiberianSunNames()) {
        const id = ID_SCHEMES.crc.id(name);
        if (!maps.crc.has(id)) maps.crc.set(id, name);
    }
    return maps;
}

let builtInHashes: Record<IdScheme, Map<number, string>> | null = null;
/** The same list of extra names comes with every archive opened (and those inside it), so hash it once. */
const extraHashCache = new WeakMap<readonly string[], Record<IdScheme, Map<number, string>>>();

/** Picks the ID scheme that names the most files, and those names. */
function resolveNames(mix: MixLayout, data: Uint8Array, extra: readonly string[]): { scheme: IdScheme; names: Map<number, string>; fromDatabase: number } {
    builtInHashes ??= hashBuiltIn();
    let extraHashes = extraHashCache.get(extra);
    if (!extraHashes) extraHashCache.set(extra, (extraHashes = hashNames(extra)));
    const ids = new Set(mix.index.map((e) => e.id));

    // The archive's own name list, if XCC (or Westwood, in TS and later) left one.
    let database: string[] = [];
    let databaseScheme: IdScheme | null = null;
    // XCC has been known to put both kinds in one archive by mistake (as Mixtool's author found): the one whose names are
    // the archive's files is taken.
    let matched = -1;
    for (const scheme of ['classic', 'crc'] as const) {
        const entry = mix.index.find((e) => e.id === ID_SCHEMES[scheme].id(LOCAL_DATABASE));
        const found = entry && readLocalMixDatabase(data.subarray(mix.bodyStart + entry.offset, mix.bodyStart + entry.offset + entry.size));
        if (!found) continue;
        const hits = found.filter((name) => ids.has(ID_SCHEMES[scheme].id(name))).length;
        if (hits > matched) {
            database = found;
            databaseScheme = scheme;
            matched = hits;
        }
    }
    const databaseHashes = hashNames(database);

    // Which name wins when several hash to the same ID: the archive's own list, then the games' real file names, then the
    // names given or guessed (the guesses from INIs are tens of thousands of words, each with every extension). TD and RA's
    // hash collides easily: t06.bik has the same ID as s22.des, DESERT.MIX's shore tiles, so a guess before the built-in
    // names hid the real ones (and a desert map couldn't find its tiles).
    const pick = (scheme: IdScheme) => {
        const names = new Map<number, string>();
        let fromDatabase = 0;
        for (const source of [databaseHashes, builtInHashes!, extraHashes!]) {
            for (const id of ids) {
                const name = source[scheme].get(id);
                if (name !== undefined && !names.has(id)) {
                    names.set(id, name);
                    if (source === databaseHashes) fromDatabase++;
                }
            }
        }
        if (ids.has(ID_SCHEMES[scheme].id(LOCAL_DATABASE))) names.set(ID_SCHEMES[scheme].id(LOCAL_DATABASE), LOCAL_DATABASE);
        return { scheme, names, fromDatabase };
    };

    // Tiberian Dawn's layout (no flags) is also what TS and RA2 write when they don't encrypt, with their own IDs; so pick whichever names more.
    if (databaseScheme) return pick(databaseScheme);
    const classic = pick('classic');
    const crc = pick('crc');
    return crc.names.size > classic.names.size ? crc : classic;
}

function gameName(mix: MixLayout, scheme: IdScheme): string {
    if (scheme === 'crc') return 'Tiberian Sun / Red Alert 2';
    return mix.layout === 'td' ? 'Tiberian Dawn' : 'Red Alert';
}

function toHex(bytes: Uint8Array): string {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
}

export function parseMix(data: Uint8Array, context: ParseContext): Parsed {
    const mix = readLayout(data);
    const warnings: string[] = [];
    const { scheme, names, fromDatabase } = resolveNames(mix, data, context.names);
    const game = gameName(mix, scheme);

    const entries: Entry[] = mix.index.map((e, i) => {
        const start = mix.bodyStart + e.offset;
        const name = names.get(e.id) ?? null;
        if (start + e.size > data.length) warnings.push(`${name ?? hex(e.id)} (entry ${i + 1}) runs ${bytesLabel(start + e.size - data.length)} past the end of the file; it has been cut short.`);
        return {
            name,
            label: name ?? hex(e.id),
            offset: start,
            size: e.size,
            data: data.subarray(Math.min(start, data.length), Math.min(start + e.size, data.length)),
            meta: { ID: hex(e.id) },
        };
    });

    // Sanity checks: the things a game (or another tool) would trip over.
    const expectedEnd = mix.bodyStart + mix.bodySize + (mix.checksum ? CHECKSUM_SIZE : 0);
    if (expectedEnd !== data.length) {
        const inflated = expectedEnd > data.length && entries.every((e) => e.data.length === e.size);
        warnings.push(
            `The header says the body is ${bytesLabel(mix.bodySize)}${mix.checksum ? ' plus a 20-byte checksum' : ''}, which would end the file at ${bytesLabel(expectedEnd)}, but the file is ${bytesLabel(data.length)}.` +
                (inflated ? ' Every file is still whole, so the size may have been raised on purpose: some mods do that so XCC Mixer refuses the archive, which the games load anyway.' : '')
        );
    }

    // Bytes in the body that no entry points to: the games never see them, but they're there.
    const bodyLength = Math.max(0, Math.min(mix.bodySize, data.length - mix.bodyStart));
    const unlisted = unlistedRanges(mix.index, bodyLength).map((r) => ({ ...r, data: data.subarray(mix.bodyStart + r.offset, mix.bodyStart + r.offset + r.length) }));
    // Padding: zeros, or (as TS and RA2 pack files on 16-byte boundaries) fewer than 16 bytes of whatever was in memory before a file that starts on one.
    const isPadding = (r: (typeof unlisted)[number]) => r.data.every((b) => b === 0) || (r.length < 16 && ((r.offset + r.length) % 16 === 0 || r.offset + r.length === bodyLength));
    const hidden = unlisted.filter((r) => !isPadding(r));
    const padding = unlisted.filter(isPadding);
    for (const r of hidden) {
        const label = `unlisted at ${mix.bodyStart + r.offset}`;
        entries.push({ name: null, label, offset: mix.bodyStart + r.offset, size: r.length, data: r.data, meta: { ID: '', Note: 'Not in the index: the game never reads it' } });
    }

    // The checksum: a SHA-1 of the body (all 153 in TD, RA, TS and RA2 that have one are exactly that).
    let checksumState: 'matches' | 'differs' | 'unchecked' | null = null;
    if (mix.checksum) {
        const at = mix.bodyStart + mix.bodySize;
        if (at + CHECKSUM_SIZE > data.length) checksumState = 'unchecked';
        else if (mix.bodySize > MAX_CHECKED_BODY) checksumState = 'unchecked';
        else {
            const stored = data.subarray(at, at + CHECKSUM_SIZE);
            checksumState = sha1(data.subarray(mix.bodyStart, at)).every((b, i) => b === stored[i]) ? 'matches' : 'differs';
            if (checksumState === 'differs') warnings.push("The checksum doesn't match the body, so a file was changed after it was made (the games don't check it).");
        }
    }
    if (mix.flags & ~(FLAG_CHECKSUM | FLAG_ENCRYPTED)) warnings.push(`Unknown flag bits are set: 0x${hex(mix.flags & ~(FLAG_CHECKSUM | FLAG_ENCRYPTED))}.`);
    // Westwood's packer sometimes stored a file twice. Harmless if the copies match.
    const firstById = new Map<number, Entry>();
    const copies: Entry[] = [];
    entries.slice(0, mix.index.length).forEach((entry, i) => {
        const first = firstById.get(mix.index[i].id);
        if (!first) return void firstById.set(mix.index[i].id, entry);
        if (first.data.length === entry.data.length && first.data.every((b, j) => b === entry.data[j])) copies.push(entry);
        else warnings.push(`ID ${hex(mix.index[i].id)} appears more than once with different contents; the game will only ever find one of them.`);
    });
    // Files that share bytes: no archive the games ship has them (none of 246 in TD, RA, TS and RA2), and Westwood's
    // packer's duplicates are copies of their own. Overlapping files are a crafted archive's, or a damaged one's.
    const spans = mix.index.filter((e) => e.size).sort((a, b) => a.offset - b.offset);
    let overlapping = 0;
    for (let i = 1, end = spans[0]?.offset ?? 0; i < spans.length; i++) {
        end = Math.max(end, spans[i - 1].offset + spans[i - 1].size);
        if (spans[i].offset < end) overlapping++;
    }
    if (overlapping)
        warnings.push(
            `${overlapping.toLocaleString('en-US')} ${overlapping === 1 ? 'file overlaps' : 'files overlap'} another in the body: they share bytes, which no archive the games ship does (a damaged archive, or one made to).`
        );
    // The games binary-search the index by ID, compared as signed numbers (every TS and RA2 archive is sorted that way too).
    if (mix.index.some((e, i) => i > 0 && (mix.index[i - 1].id | 0) > (e.id | 0))) {
        warnings.push("The index isn't sorted by ID (as signed numbers), so the game's binary search may not find some files.");
    }

    // The structure tree.
    const fields: Field[] = [];
    const hs = mix.headerStart;
    // The header as the game reads it: decrypted, when it's encrypted, and shown at the bytes it comes from.
    const r = new FieldReader(mix.header, 0, hs);
    r.u16('Files', 'FileCount', { note: 'How many files the index has.' });
    r.u32('Files’ size', 'DataSize', { note: 'How many bytes everything after the index takes, not counting a checksum.', show: bytesLabel });
    const listed = new Listed('More entries', 'File Entry', { fields: 20_000, files: 5_000 });
    mix.index.forEach((e, i) => {
        const at = 6 + i * INDEX_ENTRY_SIZE;
        const known = entries[i].name;
        listed.add(field(entries[i].label, hs + at, INDEX_ENTRY_SIZE, bytesLabel(e.size), 'Which file it is, by a number made from its name, and where it is.', 'File Entry'), () => {
            const q = new FieldReader(mix.header, at, hs);
            q.u32('ID', 'Id', {
                note: `A number the game works out from the file’s name, to find it by. The name itself isn’t kept. ${known ? `This is the ${ID_SCHEMES[scheme].label} hash of “${known}”.` : 'No name known here gives this one.'}`,
                hex: true,
            });
            q.u32('Place', 'Offset', { note: 'Where the file starts, in bytes from the end of the index.', show: (v) => `${n(v)} (${n(mix.bodyStart + v)} in the archive)` });
            q.u32('Size', 'Size', { note: 'How many bytes the file takes.', show: bytesLabel });
            return q.fields;
        });
    });
    const headerFields: Field[] = [
        ...r.fields,
        ...(mix.count
            ? [
                  {
                      ...field(
                          'Index',
                          hs + 6,
                          mix.count * INDEX_ENTRY_SIZE,
                          `${n(mix.count)} ${mix.count === 1 ? 'entry' : 'entries'}`,
                          'An entry of 12 bytes for each file, sorted by ID. The game halves the list again and again to find the one it wants.',
                          'File Entry[]'
                      ),
                      children: listed.fields,
                  },
              ]
            : []),
    ];

    if (mix.layout === 'ra') {
        const q = new FieldReader(data, 0);
        q.bits(
            'Flags',
            'Flags',
            4,
            [
                [0, 16, 'Always 0', 'bits 0 to 15', 'Tiberian Dawn’s archives start with how many files they have, which is never 0: that’s how the two are told apart.'],
                [16, 1, 'Has a checksum', '0x00010000', 'A SHA-1 checksum of the files follows them.'],
                [17, 1, 'Encrypted', '0x00020000', 'The header and index are encrypted, and the key comes before them.'],
            ],
            'What else the archive has. From Red Alert on; Tiberian Dawn’s have no flags.'
        );
        fields.push(...q.fields);
    }
    if (mix.encrypted && mix.keySource && mix.key && mix.encryptedSize) {
        fields.push(
            field(
                'Key',
                4,
                KEY_SOURCE_SIZE,
                `${toHex(mix.keySource.subarray(0, 8))}…`,
                `What the header’s key is worked out from: two 40-byte numbers, each decrypted with RSA and Westwood’s public key, which every game has. Here, the Blowfish key they give is ${toHex(mix.key)}.`,
                'Key'
            )
        );
        const padding = mix.encryptedSize - 6 - mix.count * INDEX_ENTRY_SIZE;
        fields.push({
            ...field(
                'Encrypted header',
                hs,
                mix.encryptedSize,
                `${n(mix.encryptedSize / 8)} Blowfish blocks`,
                'The header and index, encrypted with Blowfish 8 bytes at a time. The values here are decrypted. Turn on “decrypted” in the hex view to see their bytes.'
            ),
            children:
                padding > 0
                    ? [...headerFields, field('Padding', hs + mix.encryptedSize - padding, padding, bytesLabel(padding), 'Fills out the last 8 bytes, as Blowfish encrypts 8 at a time.')]
                    : headerFields,
        });
    } else {
        fields.push({
            ...field('Header', hs, 6 + mix.count * INDEX_ENTRY_SIZE, `${n(mix.count)} file${mix.count === 1 ? '' : 's'}`, 'How many files there are, and where each one is.'),
            children: headerFields,
        });
    }

    const byOffset = entries.map((e, i) => ({ e, i })).sort((a, b) => a.e.offset - b.e.offset);
    fields.push({
        ...field(
            'Body',
            mix.bodyStart,
            Math.min(mix.bodySize, data.length - mix.bodyStart),
            bytesLabel(mix.bodySize),
            'The files themselves, one after another. They’re neither packed nor encrypted.',
            'data section'
        ),
        children: [
            ...byOffset
                .filter(({ i }) => i < mix.index.length)
                .map(({ e, i }) => ({ name: e.label, offset: e.offset, length: e.data.length, value: formatSize(e.size), note: `The file that entry ${n(i + 1)} of the index points to.` })),
            ...unlisted.map((r) => ({
                name: hidden.includes(r) ? 'Unlisted data' : 'Padding',
                offset: mix.bodyStart + r.offset,
                length: r.length,
                value: formatSize(r.length),
                note: hidden.includes(r)
                    ? 'Nothing in the index points here, so the game never reads it. It’s in Contents, to open.'
                    : 'Nothing in the index points here: zeros, or a few leftover bytes before a file that starts at a multiple of 16.',
            })),
        ].sort((a, b) => a.offset - b.offset),
    });
    if (mix.checksum) {
        const at = mix.bodyStart + mix.bodySize;
        const verdict = {
            matches: 'Matches the body.',
            differs: 'Doesn’t match the body.',
            unchecked: `Not checked: ${mix.bodySize > MAX_CHECKED_BODY ? `the body is over ${formatSize(MAX_CHECKED_BODY)}, too big to hash as it opens` : 'the file ends before it'}.`,
        }[checksumState!];
        fields.push(
            field(
                'Checksum',
                at,
                CHECKSUM_SIZE,
                toHex(data.subarray(at, at + CHECKSUM_SIZE)),
                `A SHA-1 checksum of the body. ${verdict} The games don’t check it, so it can be taken out along with its flag.`,
                'SHA1 hash'
            )
        );
    }

    const overlays: Overlay[] = mix.encrypted ? [{ offset: hs, bytes: mix.header, label: 'decrypted' }] : [];

    const layoutLabel = mix.layout === 'td' ? 'Tiberian Dawn layout (no flags)' : `Red Alert layout, ${mix.encrypted ? 'encrypted header' : 'plain header'}${mix.checksum ? ', with checksum' : ''}`;
    return {
        title: `${game} MIX archive`,
        summary: [
            ['Game', game],
            ['Layout', layoutLabel],
            ['Files', mix.count.toLocaleString('en-US')],
            ...(hidden.length
                ? [['Unlisted data', `${formatSize(hidden.reduce((n, r) => n + r.length, 0))} in ${hidden.length} place${hidden.length === 1 ? '' : 's'} no entry points to`] as [string, string]]
                : []),
            ...(padding.length
                ? [['Padding', `${bytesLabel(padding.reduce((n, r) => n + r.length, 0))} between files (zeros, or leftovers before a file on a 16-byte boundary)`] as [string, string]]
                : []),
            ...(checksumState ? [['Checksum', { matches: 'SHA-1, matches', differs: "SHA-1, doesn't match", unchecked: 'SHA-1, not checked (too big)' }[checksumState]] as [string, string]] : []),
            ['Body', `${formatSize(mix.bodySize)}, starting at offset ${mix.bodyStart}`],
            ['Names', `${names.size} of ${mix.count} known${fromDatabase ? ` (${fromDatabase} from the archive's own name list)` : ''}`],
            ['File IDs', `${ID_SCHEMES[scheme].label} hashes`],
            ...(copies.length
                ? [
                      [
                          'Duplicates',
                          `${copies.length} file${copies.length === 1 ? ' is' : 's are'} stored twice, as identical copies (${formatSize(copies.reduce((n, e) => n + e.size, 0))} wasted)`,
                      ] as [string, string],
                  ]
                : []),
            ...(mix.key ? [['Blowfish key', toHex(mix.key)] as [string, string]] : []),
        ],
        fields,
        entries,
        overlays,
        warnings,
    };
}

const parser: FormatParser = { parse: parseMix };
export default parser;
