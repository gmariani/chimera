import { child, type EachXml, elements, parseXml, textIn, type XmlNode } from '../../core/xml';

/**
 * The package a new Office file is: a ZIP of parts, each with a type ([Content_Types].xml says which) and with
 * relationships, kept beside it in _rels folders, that say what other parts, or places outside the file, it uses and
 * what for. Programs find everything by them, from the package's own (_rels/.rels) on: a part's name means nothing.
 *
 * ECMA-376, "Office Open XML File Formats", part 2, "Open Packaging Conventions"
 * (https://ecma-international.org/publications-and-standards/standards/ecma-376/).
 */

/** Each namespace's prefix here: the usual ("transitional") one, and the one files in the strict variety use. */
const NAMESPACES: Record<string, string> = {
    'http://schemas.openxmlformats.org/package/2006/content-types': 'ct',
    'http://schemas.openxmlformats.org/package/2006/relationships': 'rel',
    'http://schemas.openxmlformats.org/package/2006/metadata/core-properties': 'cp',
    'http://purl.org/dc/elements/1.1/': 'dc',
    'http://purl.org/dc/terms/': 'dcterms',
    'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties': 'ep',
    'http://purl.oclc.org/ooxml/officeDocument/extendedProperties': 'ep',
    'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties': 'cust',
    'http://purl.oclc.org/ooxml/officeDocument/customProperties': 'cust',
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
    'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
    'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
    'http://schemas.openxmlformats.org/spreadsheetml/2006/main': 'x',
    'http://purl.oclc.org/ooxml/spreadsheetml/main': 'x',
    // Office 2007's beta.
    'http://schemas.microsoft.com/office/excel/2006/2': 'x',
    'http://schemas.microsoft.com/office/excel/2006/main': 'xm',
    'http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac': 'x15ac',
    'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments': 'tc',
    'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing': 'xdr',
    'http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing': 'xdr',
    'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
    'http://purl.oclc.org/ooxml/drawingml/main': 'a',
    'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
    'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
    'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
    'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
    'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
    'http://purl.oclc.org/ooxml/drawingml/chart': 'c',
    'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing': 'cdr',
    'http://purl.oclc.org/ooxml/drawingml/chartDrawing': 'cdr',
    'http://schemas.microsoft.com/office/drawing/2014/chartex': 'cx',
    'http://schemas.microsoft.com/office/drawing/2007/8/2/chart': 'c14',
    'http://schemas.microsoft.com/office/drawing/2012/chart': 'c15',
    'http://schemas.openxmlformats.org/drawingml/2006/diagram': 'dgm',
    'http://purl.oclc.org/ooxml/drawingml/diagram': 'dgm',
    'http://schemas.microsoft.com/office/drawing/2008/diagram': 'dsp',
    'http://schemas.microsoft.com/office/drawing/2010/main': 'a14',
    'http://schemas.openxmlformats.org/presentationml/2006/main': 'p',
    'http://purl.oclc.org/ooxml/presentationml/main': 'p',
    'http://schemas.microsoft.com/office/powerpoint/2010/main': 'p14',
    'http://schemas.microsoft.com/office/powerpoint/2018/8/main': 'p188',
    'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
    'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
    'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
    'urn:schemas-microsoft-com:vml': 'v',
    'urn:schemas-microsoft-com:office:office': 'o',
    'http://schemas.openxmlformats.org/officeDocument/2006/customXml': 'ds',
    'http://purl.oclc.org/ooxml/officeDocument/customXml': 'ds',
    'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
    'http://schemas.microsoft.com/office/word/2012/wordml': 'w15',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
};

export interface PackageFile {
    name: string;
    data: Uint8Array;
}

export interface Relationship {
    id: string;
    /** The last part of its type's address, which is what it's for: "image", "hyperlink", "vbaProject". */
    type: string;
    target: string;
    /** It leads outside the file. */
    external: boolean;
    /** The part it leads to, when it's inside and there. */
    part?: PackageFile;
}

/** Bytes of XML kept read, for parts asked for more than once: past this, they're read again. */
const MOST_KEPT = 1 << 24;
/** Relationships read from one file; more than any real one has. */
const MOST_RELATIONSHIPS = 50_000;

const folderOf = (name: string) => name.slice(0, name.lastIndexOf('/') + 1);
const unescapedName = (s: string) => {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
};

export class Package {
    readonly problems: string[] = [];
    private readonly byName = new Map<string, PackageFile>();
    private readonly defaults = new Map<string, string>();
    private readonly overrides = new Map<string, string>();
    private readonly trees = new Map<string, XmlNode | null>();
    private readonly related = new Map<string, Relationship[]>();
    private readonly byId = new Map<string, Map<string, Relationship>>();
    private count = 0;
    private kept = 0;
    private readonly told = new Set<string>();

    constructor(readonly files: readonly PackageFile[]) {
        for (const f of files) {
            const key = f.name.toLowerCase();
            // The first of two by one name.
            if (!this.byName.has(key)) this.byName.set(key, f);
        }
        for (const e of elements(this.xml('[Content_Types].xml'))) {
            const type = e.attributes.ContentType ?? '';
            if (e.name === 'ct:Default') this.defaults.set((e.attributes.Extension ?? '').toLowerCase(), type);
            else if (e.name === 'ct:Override') this.overrides.set((e.attributes.PartName ?? '').replace(/^\//, '').toLowerCase(), type);
        }
    }

    /** A part by its name, whatever its case, or its name with %20 and the like in it. */
    part(name: string): PackageFile | undefined {
        const plain = name.replace(/^\/+/, '');
        return this.byName.get(plain.toLowerCase()) ?? this.byName.get(unescapedName(plain).toLowerCase());
    }

    /** What the package says a part is. */
    typeOf(name: string): string {
        const key = name.toLowerCase();
        return this.overrides.get(key) ?? this.defaults.get(key.slice(key.lastIndexOf('.') + 1)) ?? '';
    }

    /** A part's XML, or null when it isn't there or has none; what's wrong with it is said once. */
    xml(name: string): XmlNode | null {
        const file = this.part(name);
        if (!file) return null;
        const kept = this.trees.get(file.name);
        if (kept !== undefined) return kept;
        const before = this.problems.length;
        const root = this.read(file);
        // One read before said what's wrong with it then.
        if (this.told.has(file.name)) this.problems.length = before;
        this.told.add(file.name);
        this.kept += file.data.length;
        if (this.kept > MOST_KEPT) {
            this.trees.clear();
            this.kept = file.data.length;
        }
        this.trees.set(file.name, root);
        return root;
    }

    /**
     * A part's XML without its elements of one kind, which are handed over one at a time instead, however many there are.
     * Nothing is kept: what's wrong with the part is said each time it's read.
     */
    each(file: PackageFile, name: string, use: EachXml['use']): XmlNode | null {
        return this.read(file, { name, use });
    }

    protected read(file: PackageFile, each?: EachXml): XmlNode | null {
        const { root, problem, doctype } = parseXml(file.data, NAMESPACES, each);
        if (doctype)
            this.problems.push(
                `${file.name} has a document type declaration, which these files can’t have: Office refuses them, because one can make a program fetch other files, or run out of memory. It’s passed over here.`
            );
        if (problem) this.problems.push(`${file.name} isn’t well-formed XML: ${problem}. Office would call the file damaged; what comes before that is read here.`);
        return root;
    }

    /** What a part uses; the package's own when it's ''. */
    relationships(source: string): Relationship[] {
        const kept = this.related.get(source);
        if (kept) return kept;
        const folder = folderOf(source);
        const list: Relationship[] = [];
        for (const e of elements(this.xml(`${folder}_rels/${source.slice(folder.length)}.rels`))) {
            if (e.name !== 'rel:Relationship' || ++this.count > MOST_RELATIONSHIPS) continue;
            const { Id: id = '', Type: type = '', Target: target = '', TargetMode: mode = '' } = e.attributes;
            const external = mode.toLowerCase() === 'external';
            list.push({ id, type: type.replace(/\/+$/, '').split('/').pop() ?? '', target, external, ...(external ? {} : { part: this.part(resolved(folder, target)) }) });
        }
        this.related.set(source, list);
        return list;
    }

    /** The one a part's XML names by its ID. */
    relationship(source: string, id: string | undefined): Relationship | undefined {
        if (id === undefined) return undefined;
        let ids = this.byId.get(source);
        // The first of two by one ID.
        if (!ids)
            this.byId.set(
                source,
                (ids = new Map(
                    this.relationships(source)
                        .toReversed()
                        .map((r) => [r.id, r])
                ))
            );
        return ids.get(id);
    }

    /** The parts that have relationships, the package itself ('') first. */
    get sources(): string[] {
        const list: string[] = [];
        for (const f of this.files) {
            const m = /^(.*?)_rels\/([^/]*)\.rels$/i.exec(f.name);
            if (m) list.push(m[1] + m[2]);
        }
        return list.sort((a, b) => Number(a !== '') - Number(b !== ''));
    }

    /** The first part `source` uses for one of these things. */
    related1(source: string, ...types: string[]): PackageFile | undefined {
        return this.relationships(source).find((r) => types.includes(r.type) && r.part)?.part;
    }
}

/** A target's part name, from the folder of the part it's in: "../media/image1.png" from "word/" is "media/image1.png". */
function resolved(folder: string, target: string): string {
    const path = target.split('#')[0].replace(/\\/g, '/');
    const out: string[] = [];
    for (const step of (path.startsWith('/') ? path : folder + path).split('/')) {
        if (step === '..') out.pop();
        else if (step && step !== '.') out.push(step);
    }
    return out.join('/');
}

const DATES = new Set(['created', 'modified', 'lastPrinted']);
/** A date as the file's properties have it (2012-01-03T10:00:00Z), as the app shows dates. */
export const dateText = (s: string) => s.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?Z$/, '$1 $2 UTC').replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)$/, '$1 $2');

/** What the file says about itself: Dublin Core's title and dates, Office's program and company, and what was added by hand. */
export function properties(pkg: Package): { summary: [string, string][]; custom: [string, string][] } {
    const core = pkg.xml(pkg.related1('', 'core-properties')?.name ?? 'docProps/core.xml');
    const app = pkg.xml(pkg.related1('', 'extended-properties', 'extendedProperties')?.name ?? 'docProps/app.xml');
    const custom = pkg.xml(pkg.related1('', 'custom-properties', 'customProperties')?.name ?? 'docProps/custom.xml');
    const summary: [string, string][] = [];
    const add = (label: string, node: XmlNode | null, name: string) => {
        const e = child(node, name);
        const value = e ? textIn(e).trim() : '';
        if (value) summary.push([label, (DATES.has(name.split(':')[1]) ? dateText(value) : value).slice(0, 2_000)]);
    };
    add('Title', core, 'dc:title');
    add('Subject', core, 'dc:subject');
    add('Author', core, 'dc:creator');
    add('Keywords', core, 'cp:keywords');
    add('Comments', core, 'dc:description');
    add('Category', core, 'cp:category');
    add('Status', core, 'cp:contentStatus');
    add('Company', app, 'ep:Company');
    add('Manager', app, 'ep:Manager');
    add('Created', core, 'dcterms:created');
    add('Last saved', core, 'dcterms:modified');
    add('Last saved by', core, 'cp:lastModifiedBy');
    add('Last printed', core, 'cp:lastPrinted');
    add('Times saved', core, 'cp:revision');
    const program = textIn(child(app, 'ep:Application')).trim();
    const version = textIn(child(app, 'ep:AppVersion')).trim();
    if (program) summary.push(['Written by', `${program}${version ? `, version ${version}` : ''}`.slice(0, 300)]);
    return {
        summary,
        custom: elements(custom)
            .slice(0, 1_000)
            .map((p) => [p.attributes.name ?? '', dateText(textIn(p).trim()).slice(0, 2_000)]),
    };
}
