import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, h, n } from '../../core/field-reader';
import type { Field, FormatParser } from '../../core/types';
import { type Enhanced, readBasic, readEnhanced, readNt, readNt4, readStandard, readWindows95, type Windows95 } from './settings';
import { BASIC_SIZE, type PifSection, pifSections } from './sniff';

/**
 * Windows' program information files (.pif): how to run a DOS program. First the basic section IBM's TopView (1985) made
 * and DESQview and every Windows kept, 0x171 bytes: the window's title, the memory it needs, the program, the folder to
 * start in, its parameters, the screen. From Windows 3.0, sections follow, each a 16-character name, where the next one is,
 * and where its data is and how long: "MICROSOFT PIFEX" (the basic section itself), "WINDOWS 286 3.0" (standard mode),
 * "WINDOWS 386 3.0" (enhanced mode), "WINDOWS VMM 4.0" (Windows 95), "WINDOWS NT  3.1" and "WINDOWS NT  4.0".
 *
 * Windows runs a .pif by what's in it, not by its name: a program named .pif runs as one (the usual checks call that out).
 *
 * Microsoft never documented it. Facts only from:
 * - Michael Maurice, "The PIF File Format, or, TopView (sort of) Lives!" (Dr. Dobb's Journal, July 1993,
 *   https://jacobfilipp.com/DrDobbs/articles/DDJ/1993/9307/9307l/9307l.htm), and its PIFSTRUC.H: the list of sections, and
 *   the settings of the enhanced, standard and NT 3.1 sections.
 * - Ralf Brown's Interrupt List (INT 15h function 102Ch, https://www.cs.cmu.edu/~ralf/files.html): the basic section.
 * - Wine's winevdm.c, which agrees with them but for one bit, "uses graphics" (it has it as text): the PIF Editor's own
 *   files are for text, with the bit clear.
 * - Microsoft's PROPPRG structure (https://learn.microsoft.com/windows/win32/api/shlobj_core/ns-shlobj_core-propprg) and
 *   its SYSTEM.INI settings (Q83435), for the Windows 95 section, and rust-dos's pull request 2047 for its DPMI memory. The
 *   rest of that section and the NT 4.0 one were worked out from real files (see settings.ts).
 */

interface Known {
    /** Which Windows it's for. */
    name: string;
    size: number;
    note: string;
}

const SECTIONS: Record<string, Known> = {
    'MICROSOFT PIFEX': { name: 'The basic section', size: BASIC_SIZE, note: 'Marks the file as one with sections, and stands for the basic section at its start.' },
    'WINDOWS 286 3.0': { name: 'Windows 3 standard mode', size: 6, note: 'Settings for Windows 3 on a 286, or with little memory.' },
    'WINDOWS 386 3.0': { name: 'Windows 3 enhanced mode and later', size: 0x68, note: 'Settings for Windows 3 on a 386. Every Windows after it uses them too.' },
    'WINDOWS VMM 4.0': { name: 'Windows 95 and 98', size: 0x1ac, note: 'Settings from the Properties pages of Windows 95 and later.' },
    'WINDOWS NT  3.1': { name: 'Windows NT', size: 0x8e, note: 'The files Windows NT sets up its DOS with.' },
    'WINDOWS NT  4.0': { name: 'Windows NT 4 and 2000', size: 0x68c, note: 'The names and paths again, in Unicode.' },
};

const parser: FormatParser = {
    parse(data) {
        if (data.length < BASIC_SIZE) throw new Error(`A program information file is at least ${BASIC_SIZE} bytes (its basic section); this is ${bytesLabel(data.length)}.`);
        const warnings: string[] = [];
        const sections = pifSections(data);
        if (!sections && data.length > BASIC_SIZE) throw new Error("This isn't a program information file: after the basic section there's no list of sections that fits the file.");

        let sum = 0;
        for (let i = 2; i < BASIC_SIZE; i++) sum += data[i];
        const { field: basicField, basic } = readBasic(data, sum & 0xff);
        if (!basic.program) warnings.push("It doesn't name a program to run.");
        else if (!/^[\x20-\x7e]+$/.test(basic.program)) warnings.push('The program’s name has characters a DOS name can’t.');

        let enhanced: Enhanced | undefined;
        let win95: Windows95 | undefined;
        let nt: ReturnType<typeof readNt> | undefined;
        let nt4: ReturnType<typeof readNt4> | undefined;
        const settings = (s: PifSection, known: Known | undefined): Field => {
            const what = known?.name ?? `“${s.name}”`;
            const r = new FieldReader(data, s.dataAt);
            if (!known || s.length !== known.size)
                return field(
                    `Settings: ${what}`,
                    s.dataAt,
                    s.length,
                    bytesLabel(s.length),
                    known
                        ? `Not read: this section is always ${bytesLabel(known.size)}, so its settings aren’t where they should be.`
                        : 'No Windows has a section by this name, so nothing says what’s in it.'
                );
            return r.group(
                `Settings: ${what}`,
                undefined,
                () => {
                    // One that's switched off is shown, but isn't what the file does.
                    if (s.name === 'WINDOWS 386 3.0') {
                        const e = readEnhanced(r);
                        if (!s.off) enhanced ??= e;
                    } else if (s.name === 'WINDOWS 286 3.0') readStandard(r);
                    else if (s.name === 'WINDOWS VMM 4.0') {
                        const w = readWindows95(r);
                        if (!s.off) win95 ??= w;
                    } else if (s.name === 'WINDOWS NT  3.1') {
                        const t = readNt(r);
                        if (!s.off) nt ??= t;
                    } else {
                        const t = readNt4(r);
                        if (!s.off) nt4 ??= t;
                        const rest = s.dataAt + s.length - r.at;
                        r.push(
                            field('Not known', r.at, rest, data.subarray(r.at, r.at + rest).some((v) => v) ? bytesLabel(rest) : 'All 0', 'It was empty in the file this layout was worked out from.')
                        );
                        r.at += rest;
                    }
                    return bytesLabel(s.length);
                },
                s.off ? 'Switched off: Windows doesn’t read this one.' : known.note
            ) as Field;
        };

        const fields: Field[] = [basicField];
        const names: string[] = [];
        for (const s of sections ?? []) {
            const known = SECTIONS[s.name];
            if (!s.off) names.push(known ? `${s.name} (${known.name})` : s.name);
            if (!known) warnings.push(`There's a section "${s.name}", which no Windows defines; none would read it.`);
            if (known && s.length !== known.size) warnings.push(`The "${s.name}" section is ${bytesLabel(s.length)}; it's always ${bytesLabel(known.size)}.`);
            const first = s.name === 'MICROSOFT PIFEX';
            if (first && s.dataAt !== 0) warnings.push('The "MICROSOFT PIFEX" section should point at the basic section, at the start of the file.');
            fields.push({
                name: `Section: ${known?.name ?? s.name}`,
                offset: s.at,
                length: 22,
                value: s.off ? 'Switched off' : bytesLabel(s.length),
                note: known?.note ?? 'No Windows has a section by this name.',
                term: 'SECTIONHDR',
                children: [
                    field(
                        'Name',
                        s.at,
                        16,
                        s.off ? `${s.name} (its first letter erased)` : s.name,
                        s.off ? 'Windows 3.1’s PIF Editor erases the first letter when another section replaces this one.' : 'Which settings these are. Windows finds a section by its name.',
                        'name_string',
                        s.name
                    ),
                    field(
                        'Next section',
                        s.at + 16,
                        2,
                        s.next === 0xffff ? 'None: this is the last' : `At byte ${n(s.next)}`,
                        'Where the next section starts, counted from the start of the file. 0xFFFF after the last.',
                        'next_section',
                        h(s.next, 4)
                    ),
                    field('Settings', s.at + 18, 2, `At byte ${n(s.dataAt)}`, 'Where this section’s settings start, counted from the start of the file.', 'current_section', s.dataAt),
                    field('Settings’ size', s.at + 20, 2, bytesLabel(s.length), known ? `Always ${bytesLabel(known.size)} for this section.` : 'How long they are.', 'size_section', s.length),
                ],
            });
            if (!first && s.length) fields.push(settings(s, known));
        }

        // Anything nothing points to, between and after.
        fields.sort((x, y) => x.offset - y.offset || y.length - x.length);
        const placed: Field[] = [];
        let covered = 0;
        let stray = 0;
        for (const f of fields) {
            if (f.offset > covered) {
                const gap = data.subarray(covered, f.offset);
                const used = gap.some((v) => v);
                if (used) stray += gap.length;
                placed.push(
                    field(
                        used ? 'Not pointed to' : 'Padding',
                        covered,
                        gap.length,
                        bytesLabel(gap.length),
                        used ? 'No section has these bytes, so Windows never reads them.' : 'Zeros between sections.'
                    )
                );
            }
            if (f.offset < covered) {
                warnings.push(`“${f.name}” overlaps what comes before it in the file, so it isn't shown on its own: no Windows writes a file this way.`);
                if (f.offset + f.length > covered)
                    placed.push(field(`${f.name} (the rest)`, covered, f.offset + f.length - covered, bytesLabel(f.offset + f.length - covered), 'It starts inside the part before it.'));
            } else placed.push(f);
            covered = Math.max(covered, f.offset + f.length);
        }
        if (stray) warnings.push(`${bytesLabel(stray)} between the sections aren't pointed to by any header.`);

        const parameters = enhanced?.parameters || basic.parameters;
        const amount = (v: number) => (v === 0xffff ? 'no limit' : n(v));
        const [least, most] = enhanced ? [enhanced.least, enhanced.most] : [basic.least, basic.most];
        const icon = win95?.icon || nt4?.icon;
        const row = (name: string, value: string | undefined): [string, string][] => (value ? [[name, value]] : []);
        return {
            title: 'Program information file (PIF)',
            summary: [
                ['Title', basic.title || '(none)'],
                ['Runs', basic.program || '(nothing)'],
                ...row('With', parameters),
                ['Starts in', basic.folder || '(the program’s own folder)'],
                ['Memory', `${amount(least)} to ${amount(most)} KB`],
                ['Screen', `${data[0xe9]} rows × ${data[0xea]} columns${enhanced ? (enhanced.fullScreen ? ', full screen' : ', in a window') : ''}`],
                ...(enhanced ? [['Behind other programs', enhanced.background ? 'Keeps running' : 'Stops'] as [string, string]] : []),
                ...row('Hot key', enhanced?.hotKey),
                ['When it ends', basic.closes ? 'The window closes' : 'The window stays open'],
                ...row('Icon', icon && `${icon}${win95?.icon ? `, number ${win95.iconIndex}` : ''}`),
                ...row('DOS set up by', nt && [nt.config, nt.autoexec].filter(Boolean).join(' and ')),
                ...row('Saved as', nt4?.path),
                ['Sections', names.length ? names.join('; ') : 'None: the basic section only (Windows 1 and 2, TopView)'],
            ],
            fields: placed,
            // Past the last section is nothing the file has; the usual checks look at it.
            end: covered,
            warnings,
        };
    },
};

export default parser;
