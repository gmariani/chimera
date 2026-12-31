import { elements, textIn, type XmlNode } from '../../core/xml';
import type { Package } from './package';

/** What data kept with every document goes by, when a content control shows it: its title, author, company. */
const STANDARD: Record<string, [type: string, name: string]> = {
    '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}': ['core-properties', 'docProps/core.xml'],
    '{6668398D-A668-4E3E-A5EB-62B293D839F1}': ['extended-properties', 'docProps/app.xml'],
};

/**
 * The data kept with a document that its content controls can show: XML of any kind, each piece with an ID in the
 * properties beside it. A control says which one, and where in it, as a path of elements (ECMA-376, part 1, 17.5.2.6).
 */
export class BoundData {
    private readonly stores = new Map<string, XmlNode | null>();
    /** Elements it may go through in all. */
    private left = 20_000_000;

    constructor(pkg: Package, main: string) {
        for (const r of pkg.relationships(main)) {
            if (r.type !== 'customXml' || !r.part) continue;
            const id = pkg.xml(pkg.related1(r.part.name, 'customXmlProps')?.name ?? '')?.attributes['ds:itemID'];
            if (id) this.stores.set(id.toUpperCase(), pkg.xml(r.part.name));
        }
        for (const [id, [type, name]] of Object.entries(STANDARD)) if (!this.stores.has(id)) this.stores.set(id, pkg.xml(pkg.related1('', type)?.name ?? name));
    }

    /** What's at a path in it: plain steps from the top ("/ns0:root[1]/ns0:name[1]", "/@id"), by their local names. Others aren't followed. */
    value(id: string, path: string): string | null {
        let at: XmlNode | null = this.stores.get(id.toUpperCase()) ?? null;
        const steps = path.split('/').slice(1);
        if (!at || !steps.length || steps.length > 100) return null;
        for (const [i, step] of steps.entries()) {
            if (step === 'text()' && i === steps.length - 1) break;
            const m = /^(@)?(?:[\w.-]+:)?([\w.-]+)(?:\[(\d{1,6})\])?$/.exec(step);
            if (!m) return null;
            const local = (name: string) => name.slice(name.indexOf(':') + 1) === m[2];
            if (m[1]) {
                const key = Object.keys(at.attributes).find(local);
                return key === undefined ? null : at.attributes[key];
            }
            // A file with many controls into a long list would have it gone through for each.
            this.left -= at.children.length;
            if (this.left < 0) return null;
            const among: XmlNode[] = i ? elements(at) : [at];
            const next: XmlNode | undefined = among.filter((e) => local(e.name))[Number(m[3] ?? 1) - 1];
            if (!next) return null;
            at = next;
        }
        return textIn(at);
    }
}
