/**
 * Numbers as Office's number formats write them: "#,##0.0", "0%", "mmm yy". A chart's axes and labels are nothing but
 * these, so they're followed more closely than a list of cells needs: dates in the order the format has them, its own
 * words around the number, and its different formats for negative numbers and zero.
 *
 * ECMA-376 part 1, 18.8.30 and 18.8.31.
 */

/** Characters of a format that are read; Excel takes 255. */
const LONGEST = 500;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Token {
    /** Written as it is, or one that stands for something. */
    kind: 'text' | 'code' | 'elapsed';
    text: string;
}
interface Section {
    tokens: Token[];
    /** [<100] and the like. */
    when?: { how: string; than: number };
}

const kept = new Map<string, Section[]>();

/** A format's sections, each cut in tokens. */
function sections(format: string): Section[] {
    const before = kept.get(format);
    if (before) return before;
    const out: Section[] = [{ tokens: [] }];
    const s = format.slice(0, LONGEST);
    const say = (kind: Token['kind'], text: string) => out[out.length - 1].tokens.push({ kind, text });
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === ';') out.push({ tokens: [] });
        else if (c === '"') {
            const end = s.indexOf('"', i + 1);
            say('text', s.slice(i + 1, end < 0 ? undefined : end));
            i = end < 0 ? s.length : end;
        } else if (c === '\\') say('text', s[++i] ?? '');
        else if (c === '_') {
            i++;
            say('text', ' ');
        } else if (c === '*') i++;
        else if (c === '[') {
            const end = s.indexOf(']', i);
            const inside = s.slice(i + 1, end < 0 ? undefined : end);
            i = end < 0 ? s.length : end;
            const money = /^\$([^-]*)/.exec(inside);
            const when = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(inside);
            if (money) say('text', money[1]);
            else if (when) out[out.length - 1].when = { how: when[1], than: Number(when[2]) };
            else if (/^(h+|m+|s+)$/i.test(inside)) say('elapsed', inside.toLowerCase());
        } else {
            const code = /^(?:General|AM\/PM|A\/P|y+|m+|d+|h+|s+|[0#?]|[.,%@]|E[+-]|\/)/i.exec(s.slice(i, i + 12))?.[0];
            if (code) i += code.length - 1;
            say(code ? 'code' : 'text', code ?? c);
        }
    }
    if (kept.size > 500) kept.clear();
    kept.set(format, out);
    return out;
}

const holds = (v: number, { how, than }: NonNullable<Section['when']>) =>
    how === '<' ? v < than : how === '<=' ? v <= than : how === '>' ? v > than : how === '>=' ? v >= than : how === '=' ? v === than : v !== than;

/** A number with nothing said about it: as many digits as it has, up to ten. */
export function plainNumber(v: number): string {
    if (!Number.isFinite(v)) return '';
    const size = Math.abs(v);
    if (size && (size >= 1e11 || size < 1e-9))
        return Number(v.toPrecision(6))
            .toExponential()
            .replace('e', 'E')
            .replace(/([+-])(\d)$/, '$10$2');
    return String(Number(v.toPrecision(10)));
}

export function formatted(v: number, format: string | undefined, from1904 = false): string {
    if (!Number.isFinite(v)) return '';
    if (!format || /^general$/i.test(format)) return plainNumber(v);
    const all = sections(format);
    let use = all[0];
    /** Its own section says how a negative number looks, a minus sign or not. */
    let bare = false;
    if (all.some((s) => s.when)) use = all.find((s) => s.when && holds(v, s.when)) ?? all.find((s) => !s.when) ?? all[0];
    else if (v < 0 && all.length > 1) [use, bare] = [all[1], true];
    else if (v === 0 && all.length > 2) use = all[2];
    const tokens = [...use.tokens];
    const codes = tokens.filter((t) => t.kind === 'code').map((t) => t.text.toLowerCase());
    if (tokens.some((t) => t.kind === 'elapsed') || codes.some((c) => /^[ymdhs]/.test(c))) return dated(v, tokens, from1904) ?? plainNumber(v);
    if (codes.includes('general') || codes.includes('@')) return tokens.map((t) => (t.kind === 'text' ? t.text : /^(general|@)$/i.test(t.text) ? plainNumber(bare ? -v : v) : '')).join('');
    if (codes.includes('/')) return plainNumber(v);

    // The digits: those before the point, those after it, and those of an exponent.
    const digit = (t: Token) => t.kind === 'code' && /^[0#?]$/.test(t.text);
    const point = tokens.findIndex((t) => t.kind === 'code' && t.text === '.');
    const power = tokens.findIndex((t) => t.kind === 'code' && /^e/i.test(t.text));
    const first = tokens.findIndex(digit);
    if (first < 0 && point < 0) return tokens.map((t) => (t.kind === 'text' || t.text === '%' ? t.text : '')).join('');
    const end = power >= 0 ? power : tokens.length;
    const whole = tokens.slice(0, point >= 0 ? point : end).filter(digit);
    const places = point >= 0 ? tokens.slice(point, end).filter(digit) : [];
    const last = tokens.findLastIndex((t, i) => i < end && (digit(t) || i === point));
    // A comma between digits groups them by thousands; after the last one, it divides by a thousand.
    let thousands = 0;
    while (tokens[last + 1 + thousands]?.kind === 'code' && tokens[last + 1 + thousands].text === ',') thousands++;
    const grouped = tokens.slice(Math.max(0, first), last).some((t) => t.kind === 'code' && t.text === ',');
    const percents = codes.filter((c) => c === '%').length;
    let size = (Math.abs(v) * 100 ** Math.min(3, percents)) / 1000 ** Math.min(9, thousands);
    let exponent = 0;
    if (power >= 0 && size) {
        exponent = Math.floor(Math.log10(size) + 1e-12);
        size /= 10 ** exponent;
    }
    if (size >= 1e21) return plainNumber(v);
    const least = places.filter((t) => t.text === '0').length;
    let text = size.toLocaleString('en-US', {
        minimumIntegerDigits: Math.min(21, Math.max(1, whole.filter((t) => t.text === '0').length)),
        minimumFractionDigits: Math.min(20, least),
        maximumFractionDigits: Math.min(20, places.length),
        useGrouping: grouped,
    });
    const zero = !/[1-9]/.test(text);
    if (whole.length && !whole.some((t) => t.text === '0')) text = text.replace(/^0(?=\.|$)/, places.length && !zero ? '' : zero && !least ? '' : '0');
    let out = '';
    const begin = first >= 0 ? first : point;
    const lastWhole = tokens.findLastIndex((t, i) => digit(t) && (point < 0 || i < point) && i < end);
    if (!grouped && tokens.slice(begin, lastWhole).some((t) => t.kind === 'text')) {
        // Marks among the digits stay where they are, however few digits there are: "(###) ###-####", or "#'##0".
        const [digits, rest = ''] = text.split(/(?=\.)/);
        let left = digits;
        let among = '';
        for (let i = lastWhole; i >= begin; i--) {
            const t = tokens[i];
            if (t.kind === 'text') among = t.text + among;
            else if (digit(t)) [left, among] = i === begin ? ['', left + among] : [left.slice(0, -1), left.slice(-1) + among];
        }
        text = among + rest;
        tokens.splice(begin + 1, lastWhole - begin, ...tokens.slice(begin + 1, lastWhole + 1).map((t): Token => (t.kind === 'text' ? { kind: 'text', text: '' } : t)));
    }
    tokens.forEach((t, i) => {
        if (i === (first >= 0 ? Math.min(first, point >= 0 ? point : first) : point)) out += text;
        if (t.kind === 'text' || t.text === '%') out += t.text;
        else if (i === power) out += `E${exponent < 0 ? '-' : t.text.endsWith('+') ? '+' : ''}${String(Math.abs(exponent)).padStart(tokens.slice(power).filter(digit).length || 1, '0')}`;
    });
    return `${v < 0 && !bare && !zero ? '-' : ''}${out}`;
}

/** A day's number, and the time in its fraction; null when there's no such day. */
function dated(v: number, tokens: Token[], from1904: boolean): string | null {
    if (v < 0 || v > 2_958_466) return null;
    const total = Math.round(v * 86_400);
    const whole = Math.floor(total / 86_400);
    const seconds = total - whole * 86_400;
    // Excel counts February 29, 1900, which never was: days before it are one off.
    const days = from1904 ? whole + 1_462 : whole < 60 ? whole + 1 : whole;
    const date = new Date((days - 25_569) * 86_400_000);
    const [y, mo, d, wd] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCDay()];
    const [h, mi, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    const half = tokens.some((t) => t.kind === 'code' && /^a/i.test(t.text));
    const two = (x: number, code: string) => (code.length > 1 ? String(x).padStart(2, '0') : String(x));
    let out = '';
    tokens.forEach((t, i) => {
        const c = t.text.toLowerCase();
        if (t.kind === 'text') out += t.text;
        else if (t.kind === 'elapsed') out += two(c[0] === 'h' ? Math.floor(total / 3600) : c[0] === 'm' ? Math.floor(total / 60) : total, c);
        else if (c[0] === 'y') out += c.length > 2 ? String(y) : String(y % 100).padStart(2, '0');
        else if (c[0] === 'm') {
            // Minutes, when it's after hours or before seconds; months otherwise.
            const near = (step: number) => {
                for (let k = i + step; k >= 0 && k < tokens.length; k += step) if (tokens[k].kind !== 'text' && /^[ymdhs]/i.test(tokens[k].text)) return tokens[k].text[0].toLowerCase();
                return '';
            };
            if (c.length < 3 && (near(-1) === 'h' || near(1) === 's')) out += two(mi, c);
            else out += c.length > 4 ? MONTHS[mo][0] : c.length === 4 ? MONTHS[mo] : c.length === 3 ? MONTHS[mo].slice(0, 3) : two(mo + 1, c);
        } else if (c[0] === 'd') out += c.length > 3 ? DAYS[wd] : c.length === 3 ? DAYS[wd].slice(0, 3) : two(d, c);
        else if (c[0] === 'h') out += two(half ? h % 12 || 12 : h, c);
        else if (c[0] === 's') out += two(s, c);
        else if (c === 'am/pm') out += h < 12 ? 'AM' : 'PM';
        else if (c === 'a/p') out += h < 12 ? 'A' : 'P';
        else if (/^[.,/]$/.test(c)) out += c;
    });
    return out;
}
