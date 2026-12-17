/**
 * Syntax highlighting for text previews: the text cut into pieces, each with what it is, for the page to color. Only
 * ever drawn as text in spans, never as HTML, so a hostile file can't put anything on the page.
 */

export type XmlPiece = 'tag' | 'attribute' | 'value' | 'punctuation' | 'comment' | 'declaration' | 'cdata' | 'entity' | 'text';

/** Pieces colored, at most: past them, the rest is shown plain, since tens of thousands of spans would freeze the page. (Length alone doesn't matter: an XMP packet's base64 thumbnails are one long piece.) */
export const MOST_PIECES = 20_000;

/**
 * XML (and XMP, and XFA) cut into pieces, every character in exactly one: markup and its names, attributes and their
 * values, comments, declarations and processing instructions, CDATA, entities, and the text between. Something left
 * unclosed at the end is text. With `html`, what's inside <script> and <style> is text up to their end tag, as HTML
 * reads it: it isn't markup, and a < in it isn't a tag. (HTML's other differences, such as names in any case,
 * attributes without quotes and Outlook's <![if …]> blocks, already come out right.)
 */
export function xmlPieces(text: string, { html = false }: { html?: boolean } = {}): [XmlPiece, string][] {
    const out: [XmlPiece, string][] = [];
    const push = (kind: XmlPiece, s: string) => {
        if (!s) return;
        const last = out.at(-1);
        if (last && last[0] === kind) last[1] += s;
        else out.push([kind, s]);
    };
    let i = 0;
    const n = text.length;
    /** From `i`, up to and including `end`; or null when it never comes. */
    const until = (end: string) => {
        const at = text.indexOf(end, i);
        return at < 0 ? null : text.slice(i, at + end.length);
    };
    while (i < n) {
        const lt = text.indexOf('<', i);
        const amp = text.indexOf('&', i);
        const next = Math.min(lt < 0 ? n : lt, amp < 0 ? n : amp);
        push('text', text.slice(i, next));
        i = next;
        if (i >= n) break;
        if (text[i] === '&') {
            const m = /^&(#x[0-9a-fA-F]+|#\d+|[A-Za-z_][\w.-]*);/.exec(text.slice(i, i + 40));
            const s = m ? m[0] : '&';
            push(m ? 'entity' : 'text', s);
            i += s.length;
            continue;
        }
        const special = text.startsWith('<!--', i)
            ? ['comment', '-->']
            : text.startsWith('<![CDATA[', i)
              ? ['cdata', ']]>']
              : text.startsWith('<?', i)
                ? ['declaration', '?>']
                : text.startsWith('<!', i)
                  ? ['declaration', '>']
                  : null;
        if (special) {
            const s = until(special[1]) ?? text.slice(i);
            push(special[0] as XmlPiece, s);
            i += s.length;
            continue;
        }
        // A tag: <, maybe /, its name, its attributes, then > or />.
        const tag = /^<\/?([^\s/>=]*)/.exec(text.slice(i, i + 256));
        if (!tag || !tag[1]) {
            push('text', '<');
            i++;
            continue;
        }
        const closing = tag[0].startsWith('</');
        push('punctuation', closing ? '</' : '<');
        push('tag', tag[1]);
        i += tag[0].length;
        const raw = html && !closing && /^(script|style)$/i.test(tag[1]) ? tag[1].toLowerCase() : null;
        while (i < n) {
            const c = text[i];
            if (c === '>') {
                push('punctuation', '>');
                i++;
                // The script's or style sheet's own text, up to its end tag (or the end, if it has none).
                if (raw) {
                    const end = text.toLowerCase().indexOf(`</${raw}`, i);
                    const s = end < 0 ? text.slice(i) : text.slice(i, end);
                    push('text', s);
                    i += s.length;
                }
                break;
            }
            if (c === '/' && text[i + 1] === '>') {
                push('punctuation', '/>');
                i += 2;
                break;
            }
            if (c === '<') break;
            if (/\s/.test(c)) {
                const m = /^\s+/.exec(text.slice(i, i + 4096))![0];
                push('text', m);
                i += m.length;
            } else if (c === '=') {
                push('punctuation', '=');
                i++;
            } else if (c === '"' || c === "'") {
                const end = text.indexOf(c, i + 1);
                const s = end < 0 ? text.slice(i) : text.slice(i, end + 1);
                push('value', s);
                i += s.length;
            } else {
                const m = /^[^\s/>=<"']+/.exec(text.slice(i, i + 256));
                const s = m ? m[0] : c;
                push('attribute', s);
                i += s.length;
            }
        }
    }
    return out;
}
