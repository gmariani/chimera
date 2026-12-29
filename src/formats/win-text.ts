import { field } from '../core/bytes';
import { type FieldReader, n, quoted, textOf, wideText } from '../core/field-reader';

/**
 * Text as Windows' resources keep it, UTF-16 in a 32-bit program's and in the code page (taken as Western) in a 16-bit
 * module's, ending in a zero; and the places a resource has either a number or a text.
 */

/** Text to its zero, at most to `end`. `cut` when there's no zero before it. */
export function terminated(
    r: FieldReader,
    end: number,
    wide: boolean,
    name: string,
    term: string | undefined,
    note?: string,
    show: (s: string) => string = (s) => s || '(empty)'
): { text: string; cut: boolean } {
    const step = wide ? 2 : 1;
    let z = r.at;
    while (z + step <= end && (wide ? r.u16At(z) : r.u8At(z))) z += step;
    const cut = z + step > end;
    const text = (wide ? wideText : textOf)(r.data.subarray(r.at, z));
    const next = Math.max(r.at, Math.min(end, z + step));
    if (next > r.at) r.push(field(name, r.at, next - r.at, show(text), note, term, text));
    r.at = next;
    return { text, cut };
}

/** A number, after a mark that says it's one (0xFFFF; 0xFF in a 16-bit module's), or text. */
export function numberOrText(
    r: FieldReader,
    end: number,
    wide: boolean,
    name: string,
    term: string | undefined,
    note: string,
    show: (v: number | string) => string = (v) => (typeof v === 'number' ? `#${n(v)}` : v ? quoted(v) : 'None')
): { value: number | string; cut: boolean } {
    const mark = wide ? 2 : 1;
    if (wide ? r.u16At(r.at) !== 0xffff : r.u8At(r.at) !== 0xff) {
        const t = terminated(r, end, wide, name, term, note, show);
        return { value: t.text, cut: t.cut };
    }
    const value = r.u16At(r.at + mark);
    const next = Math.max(r.at, Math.min(end, r.at + mark + 2));
    if (next > r.at) r.push(field(name, r.at, next - r.at, show(value), `${note} ${wide ? '0xFFFF' : '0xFF'} first says a number follows, not text.`, term, value));
    r.at = next;
    return { value, cut: false };
}

/** Skips to the next multiple of `to` bytes, counted from `from`, as padding. */
export function aligned(r: FieldReader, from: number, to: number, end: number): void {
    const next = Math.min(Math.max(end, r.at), from + Math.ceil((r.at - from) / to) * to);
    if (next > r.at) {
        const used = r.data.subarray(r.at, next).some((v) => v);
        r.push(
            field(
                'Padding',
                r.at,
                next - r.at,
                `${next - r.at} byte${next - r.at === 1 ? '' : 's'}`,
                `Skipped, so that what follows starts on a multiple of ${to} bytes.${used ? ' It isn’t zeros, as it usually is: whatever was in memory there.' : ''}`
            )
        );
    }
    r.at = next;
}

/** A label without the & that marks its underlined letter. */
export const plainLabel = (s: string) => s.replace(/&(.)/g, '$1');
