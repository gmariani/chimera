import { Bytes, bytesLabel, field, fillGaps } from '../core/bytes';
import { Budget, cutAt, FieldReader, glimpse, n, quoted } from '../core/field-reader';
import { CHARSET_NAMES } from './charsets';
import { decodeDib } from './dib';
import { controlStyle, dialogStyle, extendedStyle } from './win-styles';
import { aligned, numberOrText, plainLabel, terminated } from './win-text';
import type { DialogControl, DialogControlKind, Field, Preview } from '../core/types';

/**
 * Dialog box resources: a template Windows builds a dialog from. A header (its style, how many controls, its place
 * and size, then its menu, window class and title, and with DS_SETFONT its font), then a template for each control
 * (its style, place and size, ID, window class, text, and creation data for the control's own use). Places and sizes
 * are in dialog units: a quarter of the font's average character width across, an eighth of its height down.
 *
 * There are four layouts. 32-bit programs (PE) use DLGTEMPLATE and DLGITEMTEMPLATE, with UTF-16 strings and each
 * control on a 4-byte boundary, or the extended DLGTEMPLATEEX and DLGITEMTEMPLATEEX (which start 1, 0xFFFF and add
 * help IDs and a fuller font): Microsoft's pages for each (https://learn.microsoft.com/windows/win32/api/winuser/ns-winuser-dlgtemplate,
 * https://learn.microsoft.com/windows/win32/dlgbox/dlgtemplateex and the item pages beside them). 16-bit modules (NE)
 * use the same, packed with no alignment, a byte for the count, and text in the code page, as Raymond Chen's "The
 * evolution of dialog templates" describes them (The Old New Thing, 2004:
 * https://devblogs.microsoft.com/oldnewthing/20040618-00/?p=38803 for 16-bit, ?p=38773 for 16-bit extended,
 * https://devblogs.microsoft.com/oldnewthing/20040621-00/?p=38793 for 32-bit; facts only).
 */

/** The window classes Windows predefines, by the ordinals templates use for them. */
const CLASSES: Record<number, string> = { 0x80: 'Button', 0x81: 'Edit', 0x82: 'Static', 0x83: 'ListBox', 0x84: 'ScrollBar', 0x85: 'ComboBox' };

const WS_VISIBLE = 0x10000000;
const WS_DISABLED = 0x08000000;
const WS_CAPTION = 0x00c00000;
const DS_SETFONT = 0x40;

/** Font weights by name (LOGFONT's lfWeight). */
const WEIGHTS: Record<number, string> = { 0: 'any', 100: 'thin', 200: 'extra light', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extra bold', 900: 'heavy' };

/** What a control is, by its class and style. */
function kindOf(className: string, style: number): { kind: DialogControlKind; align?: 'left' | 'center' | 'right'; what: string } {
    const cls = className.toLowerCase();
    if (cls === 'button') {
        const t = style & 0xf;
        if (t === 1) return { kind: 'default-button', what: 'default button' };
        if (t === 2 || t === 3 || t === 5 || t === 6) return { kind: 'checkbox', what: t >= 5 ? 'three-state check box' : 'check box' };
        if (t === 4 || t === 9) return { kind: 'radio', what: 'radio button' };
        if (t === 7) return { kind: 'group', what: 'group box' };
        if (t === 0xb) return { kind: 'custom', what: 'button the program draws itself' };
        return { kind: 'button', what: 'button' };
    }
    if (cls === 'edit' || cls.startsWith('richedit')) return { kind: 'edit', what: style & 4 ? 'text box, several lines' : 'text box' };
    if (cls === 'static') {
        const t = style & 0x1f;
        if (t === 1) return { kind: 'text', align: 'center', what: 'text' };
        if (t === 2) return { kind: 'text', align: 'right', what: 'text' };
        if (t === 3) return { kind: 'image', what: 'icon' };
        if (t === 0xe) return { kind: 'image', what: 'bitmap' };
        if (t === 0xf) return { kind: 'image', what: 'metafile' };
        if (t >= 4 && t <= 6) return { kind: 'rect', what: 'filled rectangle' };
        if ((t >= 7 && t <= 9) || t === 0x12) return { kind: 'frame', what: 'frame' };
        if (t === 0x10 || t === 0x11) return { kind: 'line', what: 'line' };
        if (t === 0xd) return { kind: 'custom', what: 'drawn by the program' };
        return { kind: 'text', align: 'left', what: 'text' };
    }
    if (cls === 'listbox') return { kind: 'list', what: 'list' };
    if (cls === 'combobox') return { kind: 'combo', what: (style & 3) === 1 ? 'list with a text box' : 'drop-down list' };
    if (cls === 'scrollbar') return { kind: 'scrollbar', what: 'scroll bar' };
    return { kind: 'custom', what: `a ${className} control` };
}

/** A picture an image control names (an icon group or a bitmap, by number or name), as drawn, if the program has it. */
export type FindPicture = (kind: 'icon' | 'bitmap', ref: number | string) => { width: number; height: number; rgba: Uint8Array } | null;

export interface Dialog {
    preview: Extract<Preview, { kind: 'dialog' }>;
    fields: Field[];
    /** How it's laid out, in words: "32-bit, extended". */
    layout: string;
    /** Where it ends. */
    end: number;
    /** The icons and bitmaps its image controls name. */
    pictures: { kind: 'icon' | 'bitmap'; ref: number | string }[];
    problems: string[];
}

/**
 * Reads a dialog template at `at`, at most `length` bytes; `wide` for a 32-bit program's (UTF-16, aligned), otherwise a
 * 16-bit module's. `find` gives the pictures its image controls name. Null when it's too short for even its header.
 */
export function readDialog(data: Uint8Array, at: number, length: number, wide: boolean, find?: FindPicture, budget = new Budget()): Dialog | null {
    const b = new Bytes(data);
    const r = new FieldReader(data, at);
    const end = Math.min(data.length, at + length);
    const problems: string[] = [];
    const extended = b.u16(at) === 1 && b.u16(at + 2) === 0xffff;
    const header = wide ? (extended ? 26 : 18) : extended ? 25 : 13;
    if (at + header > end) return null;
    let cut = false;

    const shown = (v: number | string) => (typeof v === 'number' ? `#${v}` : v ? quoted(v) : 'None');
    const text = (name: string, term: string, note: string) => {
        const t = terminated(r, end, wide, name, term, note);
        if (t.cut) cut = true;
        return t.text;
    };
    const either = (name: string, term: string, note: string, show = shown) => {
        const t = numberOrText(r, end, wide, name, term, note, show);
        if (t.cut) cut = true;
        return t.value;
    };
    const align = (to: number) => {
        if (wide) aligned(r, at, to, end);
    };
    const styled = (make: (at: number, v: number) => Field): number => {
        const v = r.u32At(r.at);
        r.push(make(r.at, v));
        r.at += 4;
        return v;
    };
    const units = (v: number) => `${n(v)} units`;
    const place = (from: string) => [
        r.i16('Left', 'x', { show: units, note: `Its left edge, in dialog units from the left of ${from}: each is a quarter of the width of the font’s average letter.` }),
        r.i16('Top', 'y', { show: units, note: `Its top edge, in dialog units from the top of ${from}: each is an eighth of the height of a letter.` }),
        r.i16('Width', 'cx', { show: units, note: 'In dialog units, so it grows with the font.' }),
        r.i16('Height', 'cy', { show: units, note: 'In dialog units, so it grows with the font.' }),
    ];
    const help = () => r.u32('Help ID', 'helpID', { note: 'The number the program is given when help is asked for here.' });

    // The header.
    let style = 0;
    let count = 0;
    let [cx, cy] = [0, 0];
    let title = '';
    let font = { name: '', size: 0 };
    const head = r.group(
        'Dialog',
        extended ? 'DLGTEMPLATEEX' : wide ? 'DLGTEMPLATE' : undefined,
        () => {
            const controls = () =>
                wide
                    ? r.u16('Controls', extended ? 'cDlgItems' : 'cdit', { note: 'How many controls the dialog has.' })
                    : r.u8('Controls', extended ? 'cDlgItems' : undefined, { note: 'How many controls the dialog has.' });
            if (extended) {
                r.u16('Layout', 'dlgVer', { note: 'The version of the extended layout, always 1.' });
                r.u16('Extended', 'signature', { hex: true, note: 'Always 0xFFFF: marks the extended layout, which no style of the older one could start with.' });
                help();
                styled((p, v) => extendedStyle(p, v, 'exStyle'));
                style = styled(dialogStyle);
            } else {
                style = styled(dialogStyle);
                if (wide) styled((p, v) => extendedStyle(p, v, 'dwExtendedStyle'));
            }
            count = controls();
            [, , cx, cy] = place(style & 1 ? 'the screen' : 'the window that opens it');
            either('Menu', 'menu', 'The dialog’s menu bar: a menu’s number or name. Dialogs seldom have one.');
            align(2);
            either('Window class', 'windowClass', 'What kind of window it is. Empty for Windows’ own dialog.', (v) => (v === '' ? 'Windows’ own for dialogs' : shown(v)));
            align(2);
            title = text('Title', 'title', 'What its title bar says.');
            // DS_SHELLFONT includes DS_SETFONT's bit.
            if (style & DS_SETFONT) {
                align(2);
                const size = r.u16('Font’s size', 'pointsize', { show: (v) => `${n(v)} point`, note: 'The size of its letters, in points: 72 to an inch.' });
                if (extended) {
                    r.u16('Font’s weight', 'weight', { show: (v) => `${n(v)}${WEIGHTS[v] ? ` (${WEIGHTS[v]})` : ''}`, note: 'How heavy the letters are, from 100 to 900.' });
                    r.yes('Italic', 'italic', 1, 'Whether the letters slant.');
                    r.pick('Character set', 'charset', 1, CHARSET_NAMES, 'Which characters the font is asked to have.');
                }
                font = { name: text('Font', 'typeface', 'The font of all its text.'), size };
            }
            return title || '(no title)';
        },
        'How the dialog looks as a whole. Its controls follow.'
    ) as Field;
    budget.take(head);

    // Each control. The smallest is 24 bytes (32-bit), 14 (16-bit), so the count can't ask for more than fit.
    const smallest = wide ? (extended ? 28 : 24) : extended ? 30 : 14;
    const fitting = Math.max(0, Math.floor((end - r.at) / smallest) + 1);
    if (count > fitting) problems.push(`The dialog says it has ${count.toLocaleString('en-US')} controls, more than its ${bytesLabel(length)} can hold.`);
    const controls: DialogControl[] = [];
    const pictures: { kind: 'icon' | 'bitmap'; ref: number | string }[] = [];
    for (let i = 0; i < Math.min(count, fitting); i++) {
        align(4);
        if (r.at + (wide ? 18 : 13) > end) {
            cut = true;
            break;
        }
        const from = r.at;
        const outer = r.fields;
        r.fields = [];
        // The style is said once the control's class is known: its low bits depend on it.
        let styleAt = 0;
        const skipStyle = () => {
            styleAt = r.at;
            r.at += 4;
            return r.u32At(styleAt);
        };
        const inDialog = 'the dialog';
        const ID = { note: 'The number the program knows this control by. Text it never touches often has −1, shown here as the largest number.' };
        let cStyle: number, id: number, box: number[];
        if (extended) {
            help();
            styled((p, v) => extendedStyle(p, v, 'exStyle'));
            cStyle = skipStyle();
            box = place(inDialog);
            id = r.u32('ID', 'id', ID);
        } else if (wide) {
            cStyle = skipStyle();
            styled((p, v) => extendedStyle(p, v, 'dwExtendedStyle'));
            box = place(inDialog);
            id = r.u16('ID', 'id', ID);
        } else {
            box = place(inDialog);
            id = r.u16('ID', 'id', ID);
            cStyle = skipStyle();
        }
        const [ix, iy, iw, ih] = box;
        align(2);
        const classOf = (v: number | string) => (typeof v === 'number' ? (CLASSES[v] ?? `class #${v}`) : v);
        const CLASS_NOTE = 'What kind of control it is. The six Windows 3 has are given by number.';
        let className: string;
        if (!wide && data[r.at] >= 0x80 && data[r.at] !== 0xff) className = classOf(r.u8('Kind of control', 'windowClass', { show: classOf, note: CLASS_NOTE }));
        else className = classOf(either('Kind of control', 'windowClass', CLASS_NOTE, classOf));
        r.push(controlStyle(styleAt, cStyle, className));
        r.fields.sort((x, y) => x.offset - y.offset);
        align(2);
        const t = { value: either('Text', 'title', 'What it says, or the number or name of the picture it shows.') };
        // Creation data: a count (a byte for 16-bit classic, a word otherwise), then that many bytes, on a word boundary for 32-bit.
        const extraSize = { show: bytesLabel, note: 'How many bytes for the control’s own use follow.' };
        const extra = wide || extended ? r.u16('Own data’s size', extended ? 'extraCount' : undefined, extraSize) : r.u8('Own data’s size', undefined, extraSize);
        if (extra) align(2);
        if (r.at + extra > end) cut = true;
        r.bytes('Own data', undefined, Math.min(extra, end - r.at), 'Given to the control when it’s made. Only the control knows what it means.');
        r.at = Math.min(r.at, end);
        const parts = cutAt(end, r.fields);
        r.fields = outer;

        const { kind, align: textAlign, what } = kindOf(className, cStyle);
        // A drop-down list's height is how far its list drops; closed, it's a line of text tall.
        const shownHeight = kind === 'combo' && (cStyle & 3) !== 1 ? Math.min(ih, 14) : ih;
        const control: DialogControl = {
            kind,
            x: ix,
            y: iy,
            width: iw,
            height: shownHeight,
            text: typeof t.value === 'string' ? t.value : '',
            id,
            className,
            ...(textAlign ? { align: textAlign } : {}),
        };
        if (!(cStyle & WS_VISIBLE)) control.hidden = true;
        if (cStyle & WS_DISABLED) control.disabled = true;
        if (kind === 'image') {
            const ref = t.value;
            if (ref !== '' && what !== 'metafile') pictures.push({ kind: what === 'icon' ? 'icon' : 'bitmap', ref });
            const picture = ref !== '' && what !== 'metafile' && find ? find(what === 'icon' ? 'icon' : 'bitmap', ref) : null;
            if (picture) control.picture = picture;
            else control.text = `${what[0].toUpperCase()}${what.slice(1)} ${ref === '' ? 'the program sets itself' : shown(ref)}`;
        }
        controls.push(control);
        const label = control.text && kind !== 'image' ? ` ${quoted(glimpse(plainLabel(control.text)))}` : '';
        const f: Field = {
            ...field(
                `Control ${i + 1}`,
                from,
                r.at - from,
                `${what[0].toUpperCase()}${what.slice(1)}${label}, ID ${id}`,
                `One of the things in the dialog.${control.hidden ? ' It’s hidden until the program shows it.' : ''}`,
                extended ? 'DLGITEMTEMPLATEEX' : wide ? 'DLGITEMTEMPLATE' : undefined
            ),
            children: parts,
        };
        if (budget.open) budget.take(f);
        else delete f.children;
        r.push(f);
    }
    // (A count past what fits has already been said: running out is then expected.)
    if (cut && count <= fitting) problems.push('The dialog runs past the end of its resource: what’s past it wasn’t read.');

    const p = Math.min(r.at, end);
    // Dialog units to pixels: a quarter of the font's average character width, an eighth of its height. Windows measures
    // the font; this takes the sizes MS Sans Serif and Tahoma have at 96 dots an inch (6 × 13 pixels at 8 points), and
    // the system font's 8 × 16 for a dialog with no font of its own.
    const tall = font.size ? Math.round(((font.size * 96) / 72) * 1.22) : 16;
    const across = font.size ? Math.round((tall * 6) / 13) : 8;
    return {
        preview: { kind: 'dialog', title, caption: (style & WS_CAPTION) === WS_CAPTION, width: cx, height: cy, units: [across / 4, tall / 8], font, controls },
        fields: fillGaps(data, cutAt(end, r.fields), at, p, 'Not read'),
        layout: `${wide ? '32-bit' : '16-bit'}${extended ? ', extended' : ''}`,
        end: p,
        pictures,
        problems,
    };
}

/**
 * The pictures a module's dialogs can show, from its resources: an icon group's image nearest 32 × 32 (as Windows
 * shows an icon control), or a bitmap. Resources are matched by number, or by name without regard to case.
 */
export function pictureFinder(data: Uint8Array, resources: { type: number; id: number; name: string; at: number; length: number }[]): FindPicture {
    const b = new Bytes(data);
    const named = (type: number, ref: number | string) => resources.find((r) => r.type === type && (typeof ref === 'number' ? r.id === ref : r.id < 0 && r.name.toUpperCase() === ref.toUpperCase()));
    return (kind, ref) => {
        if (kind === 'bitmap') {
            const r = named(2, ref);
            const dib = r && decodeDib(data, r.at, r.length, false);
            return dib && 'rgba' in dib ? { width: dib.info.width, height: dib.info.height, rgba: dib.rgba } : null;
        }
        const group = named(14, ref);
        if (!group || group.at + 6 > data.length) return null;
        // The group's images: 14 bytes each after its 6-byte header, the width first (0 for 256) and the icon's ID last.
        const count = Math.min(b.u16(group.at + 4), Math.floor((Math.min(group.length, data.length - group.at) - 6) / 14));
        const images = Array.from({ length: Math.max(0, count) }, (_, i) => {
            const e = group.at + 6 + i * 14;
            return { width: data[e] || 256, bits: b.u16(e + 6), id: b.u16(e + 12) };
        }).sort((x, y) => Math.abs(x.width - 32) - Math.abs(y.width - 32) || y.bits - x.bits);
        for (const image of images) {
            const icon = named(3, image.id);
            const dib = icon && decodeDib(data, icon.at, icon.length, true);
            if (dib && 'rgba' in dib) return { width: dib.info.width, height: dib.info.height, rgba: dib.rgba };
        }
        return null;
    };
}
