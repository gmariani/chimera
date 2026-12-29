import { bytesLabel, field } from '../../core/bytes';
import { type BitPart, FieldReader, h, n, quoted, textOf, wideText } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * What the parts of a program information file hold, setting by setting. The names of settings are what Windows' PIF
 * Editor and Properties pages call them; the terms are PIFSTRUC.H's (Dr. Dobb's Journal, July 1993), or, in the
 * Windows 95 section, those of Microsoft's PROPPRG structure and SYSTEM.INI settings. See index.ts for the sources.
 */

const kb = (v: number) => (v === 0xffff ? 'No limit' : `${n(v)} KB`);

/**
 * Text in room of a fixed size: it ends in a NUL, or is padded with spaces. A shorter text written over a longer one
 * leaves the longer one's end behind it, and that often tells where the file was made: the note says what's there.
 */
export function text(r: FieldReader, name: string, term: string | undefined, size: number, note?: string, wide = false): string {
    const raw = r.data.subarray(r.at, r.at + size);
    const all = wide ? wideText(raw) : textOf(raw);
    const nul = all.indexOf('\0');
    const value = (nul < 0 ? all : all.slice(0, nul)).trimEnd();
    const left =
        nul < 0
            ? ''
            : all
                  .slice(nul + 1)
                  .split('\0')
                  .join(' ')
                  .trim();
    const leftover = left ? `After its end are bytes left from a longer text: ${quoted(left)}.` : '';
    r.push(field(name, r.at, size, value || '(empty)', [note, leftover].filter(Boolean).join(' ') || undefined, term, value));
    r.at += size;
    return value;
}

/** Bytes no source explains: said to be zero, or shown. */
function unknown(r: FieldReader, size: number, note = 'No source says what this is.', name = 'Not known'): void {
    const raw = r.data.subarray(r.at, r.at + size);
    r.push(
        field(
            name,
            r.at,
            size,
            raw.some((v) => v)
                ? size <= 4
                    ? h(
                          [...raw].reduceRight((a, v) => a * 256 + v, 0),
                          size * 2
                      )
                    : bytesLabel(size)
                : size === 1
                  ? '0'
                  : 'All 0',
            note
        )
    );
    r.at += size;
}

export interface Basic {
    title: string;
    program: string;
    folder: string;
    parameters: string;
    most: number;
    least: number;
    closes: boolean;
}

/** The first 0x171 bytes, which TopView, DESQview and every Windows share. */
export function readBasic(data: Uint8Array, checksum: number): { field: Field; basic: Basic } {
    const r = new FieldReader(data, 0);
    const basic = {} as Basic;
    const f = r.group(
        'Basic section',
        'PIF',
        () => {
            r.u8('Reserved', 'resv1', { note: 'Always 0.' });
            r.u8('Checksum', 'checksum', {
                note:
                    data[1] === checksum
                        ? 'The sum of the bytes after it in this section. It matches.'
                        : `The sum of the bytes after it in this section, which is ${checksum} here. Windows doesn’t check it and its own tools leave it out of date, so a wrong one is normal.`,
            });
            basic.title = text(r, 'Window’s title', 'title', 30, 'What the program’s window is called. Padded with spaces.');
            basic.most = r.u16('Memory, most', 'max_mem', { show: kb, note: 'The most ordinary DOS memory (below 640 KB) the program gets.' });
            basic.least = r.u16('Memory, least', 'min_mem', { show: kb, note: 'The ordinary DOS memory that must be free for the program to start.' });
            basic.program = text(r, 'Program', 'prog_path', 63, 'What runs: a program or a batch file, with its folder when it isn’t the one to start in.');
            const flags = r.bits(
                'Flags',
                'close_onexit',
                1,
                [
                    [4, 1, 'Closes the window when it ends', 'Close_OnExit', 'The window closes with the program, rather than staying to show its last screen.'],
                    [1, 1, 'Uses graphics', 'Graph286', 'The program draws in graphics, so more memory is kept for its screen.'],
                    [2, 1, 'Can’t be switched away from', 'PreventSwitch', 'The only way back to Windows is to end the program.'],
                    [3, 1, 'Screen can’t be copied', 'NoScreenExch', 'Print Screen doesn’t copy the program’s screen to the clipboard, which saves memory.'],
                    [6, 1, 'Takes over COM2', 'Com2', 'The program uses the second serial port itself.'],
                    [7, 1, 'Takes over COM1', 'Com1', 'The program uses the first serial port itself.'],
                ],
                'How it runs. Only closing the window counts in Windows’ enhanced mode and later; the rest are for standard mode.'
            );
            basic.closes = !!(flags & 0x10);
            r.u8('Drive to start in', 'def_drv', {
                show: (v) => (!v ? 'Not given' : v > 0x20 && v < 0x7f ? `${String.fromCharCode(v)}:` : n(v)),
                note: 'The drive’s letter, for TopView and DESQview. Windows has it in the folder.',
            });
            basic.folder = text(r, 'Folder to start in', 'def_dir', 64, 'The current folder when the program starts. Empty for the program’s own.');
            basic.parameters = text(r, 'Parameters', 'prog_param', 64, 'What the program is given to run with. The enhanced-mode section has its own, which Windows uses instead when there is one.');
            r.u8('Screen mode', 'initial_screenMode', { note: 'The BIOS video mode it starts in, for TopView and DESQview. 0 leaves it as it is.' });
            r.u8('Screen pages', 'text_pages', { note: 'How many screens of text the program keeps at once.' });
            r.u8('First interrupt to save', 'first_interrupt', {
                show: (v) => h(v, 2),
                note: 'The first of the interrupt vectors (addresses of DOS’s and the BIOS’s services) kept apart for this program.',
            });
            r.u8('Last interrupt to save', 'last_interrupt', { show: (v) => h(v, 2), note: 'The last of them. 0x00 to 0xFF is every one.' });
            r.u8('Rows', 'rows', { note: 'Lines of text on its screen.' });
            r.u8('Columns', 'cols', { note: 'Characters in each line.' });
            r.u8('Window’s row', 'window_pos_row', { note: 'Where TopView and DESQview open the window, in lines from the top.' });
            r.u8('Window’s column', 'window_pos_col', { note: 'Where they open it, in characters from the left.' });
            r.u16('System memory', 'sys_memory', { show: kb, note: 'What TopView and DESQview set aside to run the program, apart from the program’s own memory.' });
            text(r, 'Shared program', 'shared_prog_name', 64, 'A program TopView loads once for several others to use.');
            text(r, 'Shared program’s data', 'shared_prog_data_file', 64, 'The file that goes with it.');
            r.bits(
                'TopView flags',
                'flags1',
                1,
                [
                    [7, 1, 'Writes to the screen itself', undefined, 'The program puts text in the screen’s memory rather than asking DOS or the BIOS.'],
                    [6, 1, 'Only runs in front', undefined, 'It stops while another program is in front.'],
                    [5, 1, 'Uses a math coprocessor', undefined, 'It uses the 8087 or a later one.'],
                    [4, 1, 'Reads the keyboard buffer itself', undefined, 'It takes keys from the BIOS’s memory rather than asking for them.'],
                    [0, 1, 'Can be swapped out', undefined, 'It may be moved to the disk to make room.'],
                ],
                'For TopView and DESQview. Windows doesn’t use them.'
            );
            r.bits(
                'More TopView flags',
                'flags2',
                1,
                [
                    [6, 1, 'Uses the parameters', undefined, 'The parameters above are given to the program.'],
                    [5, 1, 'Swaps interrupt vectors', undefined, 'The interrupts above are saved and put back at each switch.'],
                ],
                'For TopView and DESQview. Windows doesn’t use them.'
            );
            return basic.title || basic.program || '(no title)';
        },
        'What to run and how, as TopView, DESQview and every Windows read it. The sections after it add settings for each kind of Windows.'
    ) as Field;
    return { field: f, basic };
}

/** The keys' names by scan code: the number a PC keyboard sends for a key, by its place. */
const SCAN: Record<number, string> = { 0x01: 'Esc', 0x0e: 'Backspace', 0x0f: 'Tab', 0x1c: 'Enter', 0x37: 'Num *', 0x39: 'Space', 0x4a: 'Num -', 0x4e: 'Num +', 0x57: 'F11', 0x58: 'F12' };
for (const [from, keys] of [
    [0x02, '1234567890-='],
    [0x10, 'QWERTYUIOP[]'],
    [0x1e, "ASDFGHJKL;'`"],
    [0x2b, '\\ZXCVBNM,./'],
] as const)
    [...keys].forEach((k, i) => (SCAN[from + i] = k));
for (let i = 0; i < 10; i++) SCAN[0x3b + i] = `F${i + 1}`;
['Home', 'Up', 'Page Up', '', 'Left', '5 on the number pad', 'Right', '', 'End', 'Down', 'Page Down', 'Insert', 'Delete'].forEach((k, i) => k && (SCAN[0x47 + i] = k));

const reserved = (shift: number, keys: string, term: string): BitPart => [
    shift,
    1,
    `${keys} goes to the program`,
    term,
    `Windows leaves ${keys} to the program while it’s in front, rather than acting on it.`,
];
/** A bit that switches something off: the field says whether it's on. */
const unless = (shift: number, name: string, term: string, note: string): BitPart => [shift, 1, name, term, `${note} The bit is set when it’s off.`, { 0: 'Yes', 1: 'No' }];

export interface Enhanced {
    most: number;
    least: number;
    fullScreen: boolean;
    background: boolean;
    hotKey: string;
    parameters: string;
}

/** "WINDOWS 386 3.0": what Windows 3's enhanced mode added, and later Windows kept using. */
export function readEnhanced(r: FieldReader): Enhanced {
    const most = r.u16('Memory, most', 'mem_limit', { show: kb, note: 'The most ordinary DOS memory the program gets. Used instead of the basic section’s.' });
    const least = r.u16('Memory, least', 'mem_req', { show: kb, note: 'What must be free for it to start. Used instead of the basic section’s.' });
    r.u16('Priority in front', 'for_pri', { note: 'Its share of the processor’s time while it’s in front, against other programs’ shares. 100 unless changed.' });
    r.u16('Priority behind', 'back_pri', { note: 'Its share while another program is in front. 50 unless changed.' });
    r.u16('Expanded memory, most', 'ems_max', { show: kb, note: 'The most expanded memory (EMS: swapped in 16 KB pages through a window below 1 MB) it gets.' });
    r.u16('Expanded memory, least', 'ems_min', { show: kb, note: 'What must be free for it to start.' });
    r.u16('Extended memory, most', 'xms_max', { show: kb, note: 'The most extended memory (XMS: above 1 MB) it gets.' });
    r.u16('Extended memory, least', 'xms_min', { show: kb, note: 'What must be free for it to start.' });
    const flags = r.bits(
        'Options',
        'flags_386',
        2,
        [
            [0, 1, 'May be closed while running', 'AllowCloseAct', 'Windows can close it without its being ended first, which can lose what it hasn’t saved.'],
            [1, 1, 'Runs behind other programs', 'BackgroundON', 'It keeps running while another program is in front.'],
            [2, 1, 'Stops the others', 'ExclusiveON', 'While it’s in front, no other program runs.'],
            [3, 1, 'Starts full screen', 'FullScreenYes', 'It takes the whole screen, rather than a window.'],
            reserved(5, 'Alt+Tab', 'RSV_ALTTAB'),
            reserved(6, 'Alt+Esc', 'RSV_ALTESC'),
            reserved(7, 'Alt+Space', 'RSV_ALTSPACE'),
            reserved(8, 'Alt+Enter', 'RSV_ALTENTER'),
            reserved(9, 'Alt+Print Screen', 'RSV_ALTPRTSCR'),
            reserved(10, 'Print Screen', 'RSV_PRTSCR'),
            reserved(11, 'Ctrl+Esc', 'RSV_CTRLESC'),
            [12, 1, 'Gives up time when idle', 'Detect_Idle', 'When it’s only waiting for a key, its time goes to other programs.'],
            unless(13, 'May use the high memory area', 'UseHMA', 'The first 64 KB above 1 MB.'),
            [15, 1, 'Expanded memory stays in place', 'EMS_Locked', 'It’s never moved to the disk.'],
        ],
        'How it runs beside other programs, and which keys Windows leaves to it.'
    );
    r.bits(
        'More options',
        'flags_XMS',
        2,
        [
            [0, 1, 'Extended memory stays in place', 'XMS_Locked', 'It’s never moved to the disk.'],
            [1, 1, 'Pastes fast', 'Allow_FastPst', 'Pasted text is handed over as fast as the program can take it, rather than key by key.'],
            [2, 1, 'Program stays in memory', 'Lock_App', 'Its ordinary memory is never moved to the disk.'],
        ],
        'How its memory is kept, and how text is pasted into it.'
    );
    r.bits(
        'Screen',
        'video',
        2,
        [
            [0, 1, 'Windows draws its text', 'VidEmulateTxt', 'Windows does the BIOS’s work of putting text on the screen, which is faster.'],
            unless(1, 'Watches text modes', 'MonitorText', 'Windows follows what the program does to the video card in text modes.'),
            unless(2, 'Watches low graphics modes', 'MonitorMGr', 'Windows follows what the program does to the video card in low-resolution graphics.'),
            unless(3, 'Watches high graphics modes', 'MonitorHiGr', 'Windows follows what the program does to the video card in high-resolution graphics.'),
            [4, 1, 'Starts in text', 'InitModeText', 'Memory for a screen of text is set aside at the start.'],
            [5, 1, 'Starts in low graphics', 'InitModeMGr', 'Memory for low-resolution graphics is set aside at the start.'],
            [6, 1, 'Starts in high graphics', 'InitModeHiGr', 'Memory for high-resolution graphics is set aside at the start.'],
            [7, 1, 'Keeps its video memory', 'VidRetainVid', 'What’s set aside for its screen isn’t given back when it goes to a smaller mode.'],
        ],
        'How Windows handles its screen.'
    );
    unknown(r, 2, 'Always 0.', 'Unused');
    const key = r.u16('Hot key', 'hot_key_scan', {
        show: (v) => (v ? (SCAN[v & 0x7f] ?? h(v, 2)) : 'None'),
        note: 'The key that brings the program to the front, as the keyboard’s scan code: a number for its place on the keyboard.',
    });
    const held = r.bits(
        'Keys held with it',
        'hot_key_state',
        2,
        [
            [0, 2, 'Shift', 'HOT_KEYSHIFT', 'A bit for each of the two Shift keys.', (v) => (v ? 'Yes' : 'No')],
            [2, 1, 'Ctrl', 'HOT_KEYCTRL', 'Ctrl is held.'],
            [3, 1, 'Alt', 'HOT_KEYALT', 'Alt is held.'],
        ],
        'Which keys are held down with the hot key.',
        (v) => [v & 4 && 'Ctrl', v & 8 && 'Alt', v & 3 && 'Shift'].filter(Boolean).join('+') || 'None'
    );
    r.u16('Hot key is set', 'hot_key_flag', { show: (v) => (v ? `Yes (${h(v, 2)})` : 'No'), note: '0x0F when there’s a hot key, 0 when there isn’t: which of the held keys must match.' });
    unknown(r, 10, 'Always 0 in the files its layout was worked out from.', 'Unused');
    const parameters = text(r, 'Parameters', 'opt_params', 64, 'What the program is given to run with. Used instead of the basic section’s.');
    const hotKey = key ? [held & 4 && 'Ctrl', held & 8 && 'Alt', held & 3 && 'Shift', SCAN[key & 0x7f] ?? h(key, 2)].filter(Boolean).join('+') : '';
    return { most, least, fullScreen: !!(flags & 8), background: !!(flags & 2), hotKey, parameters };
}

/** "WINDOWS 286 3.0": Windows 3's standard mode, on a 286 or with little memory. */
export function readStandard(r: FieldReader): void {
    r.u16('Extended memory, most', 'xmsLimit286', { show: kb, note: 'The most extended memory (above 1 MB) the program gets.' });
    r.u16('Extended memory, least', 'xmsReq286', { show: kb, note: 'What must be free for it to start.' });
    r.bits(
        'Options',
        'flags_286',
        1,
        [
            reserved(0, 'Alt+Tab', 'AltTab286'),
            reserved(1, 'Alt+Esc', 'AltEsc286'),
            reserved(2, 'Alt+Print Screen', 'AltPrtScr286'),
            reserved(3, 'Print Screen', 'PrtScr'),
            reserved(4, 'Ctrl+Esc', 'CtrlEsc286'),
            [5, 1, 'Screen isn’t saved', 'SaveScreen', 'The PIF Editor’s “No Save Screen”: the program draws its own screen again after a switch, so Windows keeps no copy.'],
        ],
        'Which keys Windows leaves to the program, and whether its screen is saved.'
    );
    r.bits(
        'Serial ports',
        'com_ports',
        1,
        [
            [6, 1, 'Takes over COM3', 'Com3', 'The program uses the third serial port itself.'],
            [7, 1, 'Takes over COM4', 'Com4', 'The program uses the fourth serial port itself.'],
        ],
        'COM1 and COM2 are in the basic section’s flags.'
    );
}

/** "WINDOWS NT  3.1": the files NT sets up its DOS with. */
export function readNt(r: FieldReader): { config: string; autoexec: string } {
    unknown(r, 12, 'No source says what these are: the only description calls them padding.');
    const config = text(r, 'CONFIG.SYS', undefined, 64, 'The file with the drivers DOS loads for this program, instead of the computer’s own.');
    const autoexec = text(r, 'AUTOEXEC.BAT', undefined, 64, 'The commands run before the program, instead of the computer’s own.');
    unknown(r, 2);
    return { config, autoexec };
}

/** "WINDOWS NT  4.0": what other sections have, in Unicode as well. Worked out from one real file, so what that leaves empty isn't named. */
export function readNt4(r: FieldReader): { title: string; program: string; path: string; icon: string } {
    unknown(r, 4);
    const pair = (name: string, chars: number, note: string) => {
        const wide = text(r, `${name}, in Unicode`, undefined, chars * 2, note, true);
        const old = text(r, name, undefined, chars, 'The same in Windows’ older character set.');
        return wide || old;
    };
    const program = pair('Program', 128, 'What runs, with its parameters.');
    pair('Another path', 80, 'Room for a path. It was empty in the file this layout was worked out from, so what it’s for isn’t known.');
    const path = pair('This file', 80, 'Where this file was when it was saved, on the computer that made it.');
    const title = pair('Window’s title', 30, 'What the program’s window is called.');
    const icon = pair('Icon’s file', 80, 'The file its icon comes from.');
    return { title, program, path, icon };
}

export interface Windows95 {
    icon: string;
    iconIndex: number;
}

const POINT = 'in pixels';

/**
 * "WINDOWS VMM 4.0": Windows 95's Properties pages. No full description of it was found: its start is Microsoft's PROPPRG
 * structure, and the rest was worked out from four real files. The window's place is a WINDOWPLACEMENT whose size agrees
 * with the window size before it; the flags agree with the enhanced-mode section's in each file; and the paste settings are
 * the defaults of seven SYSTEM.INI settings, in the order Microsoft lists them.
 */
export function readWindows95(r: FieldReader): Windows95 {
    const start = r.at;
    let icon = '';
    let iconIndex = 0;
    r.group(
        'Program',
        'PROPPRG',
        () => {
            r.u32('Enhanced-mode flags', 'dwEnhModeFlags', { hex: true, note: 'Microsoft’s description of it only says “Reserved”.' });
            r.u32('Real-mode flags', 'dwRealModeFlags', { hex: true, note: 'What the program needs when Windows has to restart in DOS for it, such as a mouse or a CD-ROM drive.' });
            text(r, 'Other file', 'achOtherFile', 80, 'Microsoft’s description names it only “the other file”.');
            icon = text(r, 'Icon’s file', 'achIconFile', 80, 'The file its icon comes from.');
            iconIndex = r.u16('Icon’s place in it', 'wIconIndex', { note: 'Which of the file’s icons it is, counted from 0.' });
            return icon;
        },
        'Settings of the Program page.'
    );
    r.group(
        'Running',
        undefined,
        () => {
            r.bits('Options', undefined, 2, [[1, 1, 'Runs behind other programs', undefined, 'It keeps running while another program is in front.']], 'How it runs beside other programs.');
            unknown(r, 10);
            r.u16('Idle sensitivity', undefined, { note: 'How soon Windows decides the program is only waiting, and gives its time to others: from 0 (late) to 100 (soon).' });
        },
        'Settings of the Misc page.'
    );
    r.group(
        'Screen',
        undefined,
        () => {
            r.bits(
                'Options',
                undefined,
                2,
                [
                    [0, 1, 'Windows draws its text', undefined, 'Windows does the BIOS’s work of putting text on the screen, which is faster.'],
                    [7, 1, 'Keeps its video memory', undefined, 'What’s set aside for its screen isn’t given back when it goes to a smaller mode.'],
                    [8, 1, 'Starts full screen', undefined, 'It takes the whole screen, rather than a window.'],
                ],
                'How its screen is handled.'
            );
            unknown(r, 8);
            r.u16('Lines at the start', undefined, { show: (v) => (v ? n(v) : 'Default'), note: 'How many lines of text its screen starts with.' });
        },
        'Settings of the Screen page.'
    );
    const ms = (v: number) => `${n(v)} ms`;
    r.group(
        'Keyboard',
        undefined,
        () => {
            r.bits(
                'Options',
                undefined,
                2,
                [[0, 1, 'Pastes fast', undefined, 'Pasted text is handed over as fast as the program can take it, rather than key by key.']],
                'How text is pasted into it.'
            );
            unknown(r, 2);
            r.u16('Wait after Alt', 'AltKeyDelay', { show: ms, note: 'How long Windows waits after Alt is pressed before the key that goes with it.' });
            r.u16('Wait after pasting Alt', 'AltPasteDelay', { show: ms, note: 'The same, when the keys come from pasted text.' });
            r.u16('Wait between pasted keys', 'KeyPasteDelay', { show: ms, note: 'How long Windows waits after each pasted key.' });
            r.u16('Wait when the buffer is full', 'KeyBufferDelay', { show: ms, note: 'How long pasting stops when the program hasn’t taken the keys it already has.' });
            r.u16('Give up pasting fast after', 'KeyPasteTimeout', { show: ms, note: 'If the program hasn’t read a key by then, pasting goes on slowly, key by key.' });
            r.u16('Empty answers between keys', 'KeyPasteSkipCount', { note: 'How many times the program is told there’s no key before it gets the next pasted one.' });
            r.u16('Empty answers after Enter', 'KeyPasteCRSkipCount', { note: 'The same after a pasted Enter, when a program often has more to do.' });
        },
        'How keys and pasted text are handed to the program.'
    );
    unknown(r, 8, 'Probably the mouse’s and the sound’s settings, by their place. No source says.', 'Other settings');
    r.group(
        'Font',
        undefined,
        () => {
            r.bits('Options', undefined, 2, [[4, 1, 'Size chosen by Windows', undefined, 'The letters’ size follows the window’s, rather than being fixed.']], 'How the font is chosen.');
            unknown(r, 2);
            const size = (name: string, note: string) => {
                r.u16(`${name}: width`, undefined, { note: `${note} The width of a letter, ${POINT}. 0 when it’s left to Windows.` });
                r.u16(`${name}: height`, undefined, { note: `The height of a line, ${POINT}.` });
            };
            size('Chosen size', 'The size picked for the window’s letters.');
            size('Size in use', 'The size the letters had when the settings were saved.');
            text(r, 'Bitmap font', undefined, 32, 'The font used at sizes it’s drawn for.');
            const name = text(r, 'TrueType font', undefined, 32, 'The font used at other sizes.');
            unknown(r, 2);
            return name;
        },
        'Settings of the Font page.'
    );
    r.group(
        'Window',
        undefined,
        () => {
            r.u16('Options', undefined, { hex: true, note: 'Whether there’s a toolbar and whether the window opens where it was, from the Screen page. No source says which bit is which.' });
            unknown(r, 2);
            const [cols, rows] = [r.u16('Columns', undefined, { note: 'Characters in each line.' }), r.u16('Rows', undefined, { note: 'Lines of text.' })];
            r.u16('Inside width', undefined, { note: `The window without its border and title, ${POINT}.` });
            r.u16('Inside height', undefined, { note: `The window without its border and title, ${POINT}.` });
            r.u16('Width', undefined, { note: `The whole window, ${POINT}.` });
            r.u16('Height', undefined, { note: `The whole window, ${POINT}.` });
            r.group(
                'Where it was',
                'WINDOWPLACEMENT',
                () => {
                    r.u16('Size of this part', 'length', { show: bytesLabel, note: 'Always 22 bytes.' });
                    r.u16('Flags', 'flags', { note: '1: the place for its icon is used. 2: it’s maximized when it’s restored.' });
                    const show = r.pick('Shown as', 'showCmd', 2, { 0: 'Not saved', 1: 'A normal window', 2: 'Minimized', 3: 'Maximized' }, 'How the window was when the settings were saved.');
                    const place = (name: string, term: string, note: string) => {
                        const at = (v: number) => (v === -1 ? 'Not set' : n(v));
                        r.i16(`${name}: x`, term, { show: at, note });
                        r.i16(`${name}: y`, term, { show: at, note: `From the top of the screen, ${POINT}.` });
                    };
                    place('When minimized', 'ptMinPosition', `Where its icon goes, from the left of the screen, ${POINT}.`);
                    place('When maximized', 'ptMaxPosition', `Where its corner goes, from the left of the screen, ${POINT}.`);
                    r.i16('Left', 'rcNormalPosition.left', { note: `The normal window’s left edge, ${POINT}.` });
                    r.i16('Top', 'rcNormalPosition.top', { note: `Its top edge, ${POINT}.` });
                    r.i16('Right', 'rcNormalPosition.right', { note: `Its right edge, ${POINT}.` });
                    r.i16('Bottom', 'rcNormalPosition.bottom', { note: `Its bottom edge, ${POINT}.` });
                    return show === 0 ? 'Not saved' : undefined;
                },
                'The window’s place on the screen when the settings were saved.'
            );
            return cols && rows ? `${n(cols)} × ${n(rows)} characters` : 'Not saved';
        },
        'The window’s size and place when its settings were last saved.'
    );
    unknown(
        r,
        0x1a8 - (r.at - start),
        'The Program page’s batch file and the Memory page’s environment size are probably here. It was empty in the files this layout was worked out from.',
        'Other settings'
    );
    r.u16('DPMI memory', undefined, {
        show: (v) => (!v ? 'Automatic' : v === 0xffff ? 'As much as Windows can give' : kb(v)),
        note: 'The most memory a program that runs in protected mode under DOS (as many late DOS games do) gets.',
    });
    r.u16('Revision', undefined, { note: 'The version of this section. 1 in every file seen.' });
    return { icon, iconIndex };
}
