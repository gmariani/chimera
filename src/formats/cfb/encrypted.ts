import { bytesLabel } from '../../core/bytes';
import { h, n } from '../../core/field-reader';
import type { Entry, ParseContext, Parsed, Preview } from '../../core/types';
import zip from '../zip';
import { sniffZip } from '../zip-sniff';
import { packageLayout, readDataSpaces } from './data-spaces';
import { readEncryptionInfo } from './encryption-info';
import type { StreamLayout } from './msg';
import { BUILT_IN, open, type Opened, quick, unreadable } from './office-crypt';

/**
 * An Office file from 2007 on that's encrypted: a compound file with the document in its EncryptedPackage stream. It's
 * opened with the password the user gives, or with one of Office's own, and shown as the document it is.
 */

export interface Encrypted {
    title: string;
    summary: [string, string][];
    items: { title: string; preview: Preview }[];
    entries: Entry[];
    layouts: Map<string, StreamLayout>;
    warnings: string[];
    alerts: string[];
    locked?: Parsed['locked'];
    /** The path of the stream the document is in. */
    from: string;
}

/** What these files are named: a document that's encrypted keeps its own kind's name. */
export const ENCRYPTED_NAMES = 'docx docm dotx dotm xlsx xlsm xltx xltm xlam xlsb pptx pptm ppsx ppsm potx potm ppam thmx'.split(' ');

/** A stream by its path, whatever its case: names in a compound file don't tell one case from another, and a file can use that to be missed. */
function stream(streams: ReadonlyMap<string, Uint8Array>, name: string): [path: string, data: Uint8Array] | undefined {
    const data = streams.get(name);
    return data ? [name, data] : [...streams].find(([path]) => path.toLowerCase() === name.toLowerCase());
}

export function isEncryptedOffice(streams: ReadonlyMap<string, Uint8Array>): boolean {
    return !!stream(streams, 'EncryptedPackage') && (!!stream(streams, 'EncryptionInfo') || [...streams.keys()].some((k) => /^\[6\]DataSpaces\//i.test(k)));
}

/** `layoutsOnly` is for when only the streams are to be explained. */
export function readEncrypted(streams: ReadonlyMap<string, Uint8Array>, context: ParseContext, layoutsOnly = false): Encrypted {
    const [from, body] = stream(streams, 'EncryptedPackage')!;
    const settings = stream(streams, 'EncryptionInfo');
    const spaces = readDataSpaces(streams);
    const out: Encrypted = { title: 'Office document, encrypted', summary: [], items: [], entries: [], layouts: spaces.layouts, warnings: [], alerts: [], from };
    out.layouts.set(from, packageLayout(body));
    if (!settings) {
        const how = spaces.rights ? 'By rights management (IRM)' : 'Yes, without saying how';
        out.summary.push(['Encrypted', how]);
        if (spaces.people.length) out.summary.push(['Opened by', spaces.people.slice(0, 10).join(', ')]);
        out.warnings.push(
            spaces.rights
                ? 'The document is encrypted by rights management (IRM): only the people its owner allows can open it, signed in to the server that manages it. There’s no password to try.'
                : 'The document is encrypted, but the EncryptionInfo stream that says how isn’t in the file: Office can’t open it.'
        );
        return out;
    }
    const info = readEncryptionInfo(settings[1]);
    out.layouts.set(settings[0], info.layout);
    if (layoutsOnly) return out;
    out.summary.push(['Encrypted', info.how]);
    out.warnings.push(...info.problems);

    const why = info.method ? unreadable(info.method) : info.why;
    if (!info.method || why) {
        out.warnings.push(`The document is encrypted, and can’t be opened here: ${why}.`);
        return out;
    }
    const method = info.method;
    const given = context.password;
    const known = quick(method) ? BUILT_IN : [];
    // Excel's first, unless its name says it's PowerPoint's: each try takes a good part of a second.
    const powerpoint = /\.(p[pot][a-z]*|thmx)$/i.test(context.name ?? '');
    const tries = given !== undefined ? [given] : known.filter((k) => (k.program === 'PowerPoint') === powerpoint).map((k) => k.password);
    let opened: Opened | null = null;
    try {
        for (const password of tries) if ((opened = open(method, body, password))) break;
    } catch (e) {
        out.warnings.push(`The document can’t be decrypted: ${e instanceof Error ? e.message : e}.`);
        return out;
    }
    if (!opened) {
        out.locked = { why: 'The document is encrypted. With its password, it’s decrypted here, in your browser, and shown.', ...(given !== undefined ? { wrong: true } : {}) };
        return out;
    }
    const builtIn = known.find((k) => k.password === opened.password);
    if (builtIn) {
        out.summary.push(['Password', `“${builtIn.password}”, which is built into ${builtIn.program}`]);
    } else out.summary.push(['Password', 'the one given opens it']);
    if (opened.intact !== null) out.summary.push(['Changed since', opened.intact ? 'no, by its keyed hash' : 'yes, by its keyed hash']);
    if (opened.intact === false)
        out.warnings.push('The encrypted document isn’t the one its keyed hash (HMAC) was made for: it was changed or damaged after it was encrypted. Office wouldn’t open it.');
    if (opened.short) out.warnings.push(`It says the document is ${bytesLabel(opened.short)}, but only ${bytesLabel(opened.data.length)} of it are there: the rest is lost.`);

    /** Office's own passwords, once what it is is known: each opens without asking only in its own program. */
    const tell = (kind: string) => {
        if (!builtIn) return;
        const { program, password } = builtIn;
        if (kind.startsWith(program))
            out.alerts.push(
                `It’s encrypted with the password built into ${program}, “${password}”: ${program} opens it without asking for one, but a scanner that doesn’t try it sees only encrypted bytes. Malware is hidden this way. What’s inside is shown here, decrypted.`
            );
        else out.warnings.push(`It’s encrypted with the password built into ${program}, “${password}”, though it isn’t one of ${program}’s files: the program that opens it asks for the password.`);
    };
    const { data } = opened;
    const stem = (context.name ?? context.label ?? 'document').replace(/^.*[\\/]/, '');
    const entry = (ext: string): Entry => ({ name: `decrypted ${stem}`, label: `decrypted ${/\.[^.]+$/.test(stem) ? stem : `${stem}.${ext}`}`, offset: 0, size: data.length, data });
    if (!sniffZip(data)) {
        tell('');
        const first = data.length >= 4 ? h(((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0, 8) : 'nothing';
        out.warnings.push(`What’s decrypted isn’t a ZIP file, as an Office document is: it starts with ${first}. It’s under Contents, as it is.`);
        out.entries.push(entry('bin'));
        return out;
    }
    out.entries.push(entry('zip'));
    try {
        const inner = zip.parse(data, { ...context, password: undefined, inside: undefined });
        out.title = `${inner.title}, encrypted`;
        tell(inner.title);
        out.summary.push(...inner.summary);
        out.items.push(...(inner.preview?.kind === 'stack' ? inner.preview.items : inner.preview ? [{ title: 'Files', preview: inner.preview }] : []));
        out.warnings.push(...inner.warnings);
        out.alerts.push(...(inner.alerts ?? []));
    } catch (e) {
        out.warnings.push(`The decrypted document can’t be read: ${e instanceof Error ? e.message : e} It’s under Contents (${n(data.length)} bytes).`);
    }
    return out;
}
