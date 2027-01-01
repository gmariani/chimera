import type { Inline } from './inlines';

/**
 * HTML inside Markdown, as far as a preview needs it: which tags there are and what they say. Nothing is run or
 * fetched, and nothing of it is put on the page as HTML.
 */

export interface Tag {
    name: string;
    closes: boolean;
    attributes: Record<string, string>;
}

const ATTRIBUTES = /([A-Za-z_:][\w.:-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

/** A tag as its name and attributes, in lower case; null for a comment and the like. */
export function readTag(html: string): Tag | null {
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(html);
    if (!m) return null;
    const attributes: Record<string, string> = {};
    for (const a of html.slice(m[0].length).matchAll(ATTRIBUTES)) attributes[a[1].toLowerCase()] ??= (a[2] ?? '').replace(/^(["'])([\s\S]*)\1$/, '$2');
    return { name: m[2].toLowerCase(), closes: m[1] === '/', attributes };
}

/** What a comment says; null when it isn't one. */
export const commentText = (html: string): string | null =>
    html.startsWith('<!--')
        ? html
              .slice(4)
              .replace(/--!?>\s*$/, '')
              .trim()
        : null;

/** A block of HTML cut into tags, comments and the text between them. */
export function htmlPieces(html: string): Inline[] {
    const out: Inline[] = [];
    for (const [piece] of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<[!?][^>]*>?|<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^'"<>])*>|[^<]+|</g))
        out.push(piece.length > 1 && piece[0] === '<' ? { kind: 'html', text: piece } : { kind: 'text', text: piece });
    return out;
}

/** What makes HTML run or load something, in words; null for a tag that only formats. */
export function active(tag: Tag): string | null {
    if (tag.closes) return null;
    if (tag.name === 'script') return 'a script';
    // (With no address, it's as likely a word in angle brackets: “returns an <object>”.)
    if (['iframe', 'object', 'embed', 'frame'].includes(tag.name) && (tag.attributes.src || tag.attributes.data || tag.attributes.srcdoc)) return `another page or program put in it (<${tag.name}>)`;
    if (tag.name === 'meta' && /refresh/i.test(tag.attributes['http-equiv'] ?? '')) return 'an order to go to another page (<meta refresh>)';
    const handler = Object.keys(tag.attributes).find((a) => /^on[a-z]+$/.test(a));
    if (handler) return `a script that runs by itself or at a click (${handler}, on <${tag.name}>)`;
    return null;
}
