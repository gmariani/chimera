import { field } from '../core/bytes';
import { h } from '../core/field-reader';
import type { Field } from '../core/types';
import { type Flag, flagsField, flagWords } from './pe-fields';

/**
 * Window styles: how a dialog and the controls in it look and behave, as bits. The high half means the same for every
 * window; the low half depends on what the window is. From Microsoft's "Window Styles", "Extended Window Styles",
 * "Dialog Box Styles" and the styles of each kind of control (https://learn.microsoft.com/windows/win32/winmsg/window-styles,
 * .../winmsg/extended-window-styles, .../dlgbox/dialog-box-styles, .../controls/button-styles and the pages beside it).
 */

const WINDOW: Flag[] = [
    [0x80000000, 'Pop-up', 'WS_POPUP', 'A window of its own, not inside another.'],
    [0x40000000, 'Child', 'WS_CHILD', 'It’s inside another window.'],
    [0x20000000, 'Starts minimized', 'WS_MINIMIZE', 'It starts as an icon.'],
    [0x10000000, 'Visible', 'WS_VISIBLE', 'It’s shown right away. Otherwise the program shows it when it’s ready.'],
    [0x08000000, 'Disabled', 'WS_DISABLED', 'It’s dimmed, and can’t be used until the program allows it.'],
    [0x04000000, 'Not drawn over by neighbors', 'WS_CLIPSIBLINGS', 'Windows beside it aren’t drawn over it.'],
    [0x02000000, 'Not drawn over its children', 'WS_CLIPCHILDREN', 'It doesn’t draw where the windows inside it are.'],
    [0x01000000, 'Starts maximized', 'WS_MAXIMIZE', 'It starts filling the screen.'],
    [0x00200000, 'Vertical scroll bar', 'WS_VSCROLL', 'It has a scroll bar down its side.'],
    [0x00100000, 'Horizontal scroll bar', 'WS_HSCROLL', 'It has a scroll bar along the bottom.'],
];
const CAPTION: Flag = [0x00c00000, 'Title bar', 'WS_CAPTION', 'It has a title bar. These are the border’s and the dialog frame’s bits together.'];
const EDGES: Flag[] = [
    [0x00800000, 'Border', 'WS_BORDER', 'It has a thin line around it.'],
    [0x00400000, 'Dialog frame', 'WS_DLGFRAME', 'It has a dialog’s frame around it, with no title bar.'],
];
const TOP: Flag[] = [
    [0x00080000, 'Window menu', 'WS_SYSMENU', 'Its title bar has the window menu, and the button that closes it.'],
    [0x00040000, 'Can be resized', 'WS_THICKFRAME', 'Its edges can be dragged.'],
    [0x00020000, 'Minimize button', 'WS_MINIMIZEBOX', 'Its title bar has the button that minimizes it.'],
    [0x00010000, 'Maximize button', 'WS_MAXIMIZEBOX', 'Its title bar has the button that maximizes it.'],
];
/** In a control, the bits a window has its minimize and maximize buttons in say how the keyboard moves. */
const CONTROL: Flag[] = [
    [0x00080000, 'Window menu', 'WS_SYSMENU', 'It has a window menu, which few controls do.'],
    [0x00040000, 'Can be resized', 'WS_THICKFRAME', 'Its edges can be dragged.'],
    [0x00020000, 'Starts a group', 'WS_GROUP', 'The arrow keys move among the controls from this one to the next that starts a group.'],
    [0x00010000, 'Tab stops here', 'WS_TABSTOP', 'The Tab key moves to it.'],
];
const DIALOG: Flag[] = [
    [0x0001, 'Placed on the screen', 'DS_ABSALIGN', 'Its place is counted from the screen’s corner, not its owner’s.'],
    [0x0002, 'In front of everything', 'DS_SYSMODAL', 'It stays in front of every other window.'],
    [0x0004, '3D look', 'DS_3DLOOK', 'Its controls are drawn raised and sunken. Since Windows 95 every dialog is.'],
    [0x0008, 'Fixed-width font', 'DS_FIXEDSYS', 'It uses the system’s fixed-width font. With “own font”, its font is the current Windows’ dialog font.'],
    [0x0010, 'Made despite errors', 'DS_NOFAILCREATE', 'The dialog opens even if a control in it can’t be made.'],
    [0x0020, 'Text boxes in the program’s memory', 'DS_LOCALEDIT', 'Its text boxes keep their text in the program’s own memory. Only 16-bit Windows used this.'],
    [0x0040, 'Own font', 'DS_SETFONT', 'It says which font to use.'],
    [0x0080, 'Dialog’s frame', 'DS_MODALFRAME', 'It has the frame of a dialog that has to be answered.'],
    [0x0100, 'No idle messages', 'DS_NOIDLEMSG', 'The program isn’t told when the dialog is waiting.'],
    [0x0200, 'Brought to the front', 'DS_SETFOREGROUND', 'It comes to the front when it opens.'],
    [0x0400, 'Goes inside another', 'DS_CONTROL', 'It works as part of another dialog, as a tab’s page does.'],
    [0x0800, 'Centered', 'DS_CENTER', 'It opens in the middle of the screen.'],
    [0x1000, 'Centered on the mouse', 'DS_CENTERMOUSE', 'It opens under the mouse’s pointer.'],
    [0x2000, 'Help button', 'DS_CONTEXTHELP', 'Its title bar has a question mark, for asking what a control does.'],
];
const EXTENDED: Flag[] = [
    [0x00000001, 'Double border', 'WS_EX_DLGMODALFRAME', 'It has a dialog’s double border.'],
    [0x00000004, 'Doesn’t tell its parent', 'WS_EX_NOPARENTNOTIFY', 'The window it’s in isn’t told when it’s made or closed.'],
    [0x00000008, 'Always on top', 'WS_EX_TOPMOST', 'It stays above windows that aren’t.'],
    [0x00000010, 'Takes dropped files', 'WS_EX_ACCEPTFILES', 'Files can be dragged onto it.'],
    [0x00000020, 'See-through', 'WS_EX_TRANSPARENT', 'What’s under it is drawn first.'],
    [0x00000040, 'A document’s window', 'WS_EX_MDICHILD', 'It’s one of several documents’ windows inside another.'],
    [0x00000080, 'Tool window', 'WS_EX_TOOLWINDOW', 'It has a small title bar, and isn’t on the taskbar.'],
    [0x00000100, 'Raised edge', 'WS_EX_WINDOWEDGE', 'Its border has a raised edge.'],
    [0x00000200, 'Sunken edge', 'WS_EX_CLIENTEDGE', 'Its border has a sunken edge.'],
    [0x00000400, 'Help button', 'WS_EX_CONTEXTHELP', 'Its title bar has a question mark, for asking what a control does.'],
    [0x00001000, 'Aligned right', 'WS_EX_RIGHT', 'It’s laid out from the right, in languages written that way.'],
    [0x00002000, 'Text runs right to left', 'WS_EX_RTLREADING', 'Its text reads right to left, in languages written that way.'],
    [0x00004000, 'Scroll bar on the left', 'WS_EX_LEFTSCROLLBAR', 'Its scroll bar is on the left, in languages written right to left.'],
    [0x00010000, 'Tab goes inside', 'WS_EX_CONTROLPARENT', 'The Tab key moves among the controls inside it.'],
    [0x00020000, 'Flat 3D border', 'WS_EX_STATICEDGE', 'It has the border of something that’s shown, not used.'],
    [0x00040000, 'On the taskbar', 'WS_EX_APPWINDOW', 'It has a button on the taskbar.'],
    [0x00080000, 'Layered', 'WS_EX_LAYERED', 'It may be partly see-through.'],
    [0x00100000, 'Its direction isn’t passed on', 'WS_EX_NOINHERITLAYOUT', 'Windows inside it don’t take its direction of writing.'],
    [0x00400000, 'Mirrored', 'WS_EX_LAYOUTRTL', 'It’s laid out from right to left.'],
    [0x02000000, 'Drawn all at once', 'WS_EX_COMPOSITED', 'Everything inside it is drawn before any of it shows.'],
    [0x08000000, 'Doesn’t come forward', 'WS_EX_NOACTIVATE', 'Clicking it doesn’t bring it to the front.'],
];

/** What the low bits of a control's style say for one class of control: which kind it is, in `mask`, then the flags. */
interface Own {
    mask: number;
    kinds: Record<number, [name: string, term: string]>;
    flags: Flag[];
}

const PICTURE_ITEMS: Flag[] = [
    [0x10, 'Program draws the items', 'OWNERDRAWFIXED', 'The program draws each item, all of one height.'],
    [0x20, 'Program draws items of any height', 'OWNERDRAWVARIABLE', 'The program draws each item, and says how high it is.'],
];
const OWN: Record<string, Own> = {
    button: {
        mask: 0xf,
        kinds: {
            0: ['A button', 'BS_PUSHBUTTON'],
            1: ['The default button: Enter presses it', 'BS_DEFPUSHBUTTON'],
            2: ['A check box the program checks', 'BS_CHECKBOX'],
            3: ['A check box', 'BS_AUTOCHECKBOX'],
            4: ['A radio button the program selects', 'BS_RADIOBUTTON'],
            5: ['A check box with a third, gray state, which the program checks', 'BS_3STATE'],
            6: ['A check box with a third, gray state', 'BS_AUTO3STATE'],
            7: ['A box around a group of controls', 'BS_GROUPBOX'],
            8: ['A button the program draws, as Windows 2 had it', 'BS_USERBUTTON'],
            9: ['A radio button', 'BS_AUTORADIOBUTTON'],
            10: ['A button without its border', 'BS_PUSHBOX'],
            11: ['A button the program draws', 'BS_OWNERDRAW'],
            12: ['A button with a menu', 'BS_SPLITBUTTON'],
            13: ['The default button, with a menu', 'BS_DEFSPLITBUTTON'],
            14: ['A button with an arrow and a description', 'BS_COMMANDLINK'],
            15: ['The default button, with an arrow and a description', 'BS_DEFCOMMANDLINK'],
        },
        flags: [
            [0x0020, 'Label on the left', 'BS_LEFTTEXT', 'The text is to the left of the box or circle.'],
            [0x0040, 'Shows an icon', 'BS_ICON', 'It shows an icon rather than text.'],
            [0x0080, 'Shows a bitmap', 'BS_BITMAP', 'It shows a bitmap rather than text.'],
            [0x0100, 'Text at the left', 'BS_LEFT', 'With “text at the right”, it’s in the middle.'],
            [0x0200, 'Text at the right', 'BS_RIGHT', 'With “text at the left”, it’s in the middle.'],
            [0x0400, 'Text at the top', 'BS_TOP', 'With “text at the bottom”, it’s in the middle.'],
            [0x0800, 'Text at the bottom', 'BS_BOTTOM', 'With “text at the top”, it’s in the middle.'],
            [0x1000, 'Looks like a button', 'BS_PUSHLIKE', 'A check box or radio button that stays pressed when it’s on.'],
            [0x2000, 'Several lines', 'BS_MULTILINE', 'Its text wraps.'],
            [0x4000, 'Tells about focus and double clicks', 'BS_NOTIFY', 'The program is told of more than clicks.'],
            [0x8000, 'Flat', 'BS_FLAT', 'It’s drawn without shading.'],
        ],
    },
    edit: {
        mask: 0x3,
        kinds: { 0: ['Text at the left', 'ES_LEFT'], 1: ['Text in the middle', 'ES_CENTER'], 2: ['Text at the right', 'ES_RIGHT'] },
        flags: [
            [0x0004, 'Several lines', 'ES_MULTILINE', 'It takes more than one line of text.'],
            [0x0008, 'Capitals only', 'ES_UPPERCASE', 'What’s typed is made capital.'],
            [0x0010, 'Small letters only', 'ES_LOWERCASE', 'What’s typed is made small.'],
            [0x0020, 'A password', 'ES_PASSWORD', 'What’s typed is shown as dots or stars.'],
            [0x0040, 'Scrolls up and down', 'ES_AUTOVSCROLL', 'It scrolls when Enter is pressed on the last line.'],
            [0x0080, 'Scrolls sideways', 'ES_AUTOHSCROLL', 'It scrolls when the text reaches its edge.'],
            [0x0100, 'Selection stays visible', 'ES_NOHIDESEL', 'What’s selected stays marked while another control is used.'],
            [0x0400, 'Only characters DOS has', 'ES_OEMCONVERT', 'What’s typed is turned into DOS’s characters and back, for file names.'],
            [0x0800, 'Can’t be typed in', 'ES_READONLY', 'Its text can be read and copied, not changed.'],
            [0x1000, 'Enter starts a new line', 'ES_WANTRETURN', 'Enter goes into the text, rather than pressing the default button.'],
            [0x2000, 'Digits only', 'ES_NUMBER', 'Only digits can be typed.'],
        ],
    },
    static: {
        mask: 0x1f,
        kinds: {
            0: ['Text at the left', 'SS_LEFT'],
            1: ['Text in the middle', 'SS_CENTER'],
            2: ['Text at the right', 'SS_RIGHT'],
            3: ['An icon', 'SS_ICON'],
            4: ['A box filled with the color of window frames', 'SS_BLACKRECT'],
            5: ['A box filled with the color of the desktop', 'SS_GRAYRECT'],
            6: ['A box filled with the color of windows', 'SS_WHITERECT'],
            7: ['A frame in the color of window frames', 'SS_BLACKFRAME'],
            8: ['A frame in the color of the desktop', 'SS_GRAYFRAME'],
            9: ['A frame in the color of windows', 'SS_WHITEFRAME'],
            10: ['Something the program supplies', 'SS_USERITEM'],
            11: ['One line of text that doesn’t change', 'SS_SIMPLE'],
            12: ['Text at the left that doesn’t wrap', 'SS_LEFTNOWORDWRAP'],
            13: ['Something the program draws', 'SS_OWNERDRAW'],
            14: ['A bitmap', 'SS_BITMAP'],
            15: ['A metafile', 'SS_ENHMETAFILE'],
            16: ['A line across, sunken', 'SS_ETCHEDHORZ'],
            17: ['A line down, sunken', 'SS_ETCHEDVERT'],
            18: ['A frame, sunken', 'SS_ETCHEDFRAME'],
        },
        flags: [
            [0x0040, 'Picture fits the control', 'SS_REALSIZECONTROL', 'The picture is stretched to the control’s size.'],
            [0x0080, '& is just &', 'SS_NOPREFIX', 'An & in the text doesn’t underline the letter after it.'],
            [0x0100, 'Tells about clicks', 'SS_NOTIFY', 'The program is told when it’s clicked.'],
            [0x0200, 'Centered', 'SS_CENTERIMAGE', 'What it shows is in the middle, from top to bottom.'],
            [0x0400, 'Bottom right corner stays', 'SS_RIGHTJUST', 'When it changes size for its picture, this corner doesn’t move.'],
            [0x0800, 'Picture keeps its size', 'SS_REALSIZEIMAGE', 'An icon is shown at its own size.'],
            [0x1000, 'Sunken', 'SS_SUNKEN', 'It has a sunken border.'],
            [0x4000, 'Cut short with …', 'SS_ENDELLIPSIS', 'Text too long for it ends in three dots.'],
            [0x8000, 'Cut in the middle with …', 'SS_PATHELLIPSIS', 'A path too long for it has three dots in the middle. With “cut short”, whole words are cut.'],
        ],
    },
    listbox: {
        mask: 0,
        kinds: {},
        flags: [
            [0x0001, 'Tells about choices', 'LBS_NOTIFY', 'The program is told when an item is chosen.'],
            [0x0002, 'Sorted', 'LBS_SORT', 'Its items are in alphabetical order.'],
            [0x0004, 'Not redrawn', 'LBS_NOREDRAW', 'It isn’t drawn again when its items change.'],
            [0x0008, 'Several choices', 'LBS_MULTIPLESEL', 'Each click adds an item, or takes it away.'],
            ...PICTURE_ITEMS.map(([v, a, t, m]): Flag => [v, a, `LBS_${t}`, m]),
            [0x0040, 'Keeps its items’ text', 'LBS_HASSTRINGS', 'The list keeps the text, even when the program draws the items.'],
            [0x0080, 'Tabs line up', 'LBS_USETABSTOPS', 'Tabs in its text make columns.'],
            [0x0100, 'Any height', 'LBS_NOINTEGRALHEIGHT', 'Its height isn’t rounded to whole items.'],
            [0x0200, 'Several columns', 'LBS_MULTICOLUMN', 'Its items run in columns, and scroll sideways.'],
            [0x0400, 'Program sees the keys', 'LBS_WANTKEYBOARDINPUT', 'The program is told of keys pressed in it.'],
            [0x0800, 'Shift and Ctrl choose several', 'LBS_EXTENDEDSEL', 'Several items are chosen with Shift, Ctrl or the mouse.'],
            [0x1000, 'Scroll bar stays', 'LBS_DISABLENOSCROLL', 'With too few items to scroll, its scroll bar is dimmed, not gone.'],
            [0x2000, 'Asks for its items', 'LBS_NODATA', 'It keeps only how many items there are, and asks the program to draw them.'],
            [0x4000, 'Nothing can be chosen', 'LBS_NOSEL', 'Its items can only be read.'],
            [0x8000, 'Part of a drop-down list', 'LBS_COMBOBOX', 'It’s the list of another control.'],
        ],
    },
    combobox: {
        mask: 3,
        kinds: { 1: ['A text box with a list that’s always open', 'CBS_SIMPLE'], 2: ['A text box with a list that drops down', 'CBS_DROPDOWN'], 3: ['A list that drops down', 'CBS_DROPDOWNLIST'] },
        flags: [
            ...PICTURE_ITEMS.map(([v, a, t, m]): Flag => [v, a, `CBS_${t}`, m]),
            [0x0040, 'Scrolls sideways', 'CBS_AUTOHSCROLL', 'Its text box scrolls when the text reaches its edge.'],
            [0x0080, 'Only characters DOS has', 'CBS_OEMCONVERT', 'What’s typed is turned into DOS’s characters and back, for file names.'],
            [0x0100, 'Sorted', 'CBS_SORT', 'Its items are in alphabetical order.'],
            [0x0200, 'Keeps its items’ text', 'CBS_HASSTRINGS', 'The list keeps the text, even when the program draws the items.'],
            [0x0400, 'Any height', 'CBS_NOINTEGRALHEIGHT', 'Its list’s height isn’t rounded to whole items.'],
            [0x0800, 'Scroll bar stays', 'CBS_DISABLENOSCROLL', 'With too few items to scroll, its scroll bar is dimmed, not gone.'],
            [0x2000, 'Capitals only', 'CBS_UPPERCASE', 'Its text is made capital.'],
            [0x4000, 'Small letters only', 'CBS_LOWERCASE', 'Its text is made small.'],
        ],
    },
    scrollbar: {
        mask: 1,
        kinds: { 0: ['Across', 'SBS_HORZ'], 1: ['Down', 'SBS_VERT'] },
        flags: [
            [0x0002, 'At the top or left', 'SBS_TOPALIGN', 'It’s as thick as scroll bars usually are, at the top or left of its place.'],
            [0x0004, 'At the bottom or right', 'SBS_BOTTOMALIGN', 'It’s as thick as scroll bars usually are, at the bottom or right of its place.'],
            [0x0008, 'A box to resize with', 'SBS_SIZEBOX', 'It’s a corner to drag, not a scroll bar.'],
            [0x0010, 'A raised box to resize with', 'SBS_SIZEGRIP', 'It’s a corner to drag, drawn raised.'],
        ],
    },
};

const top = (style: number, last: Flag[]) => [...WINDOW, ...((style & 0xc00000) === 0xc00000 ? [CAPTION] : EDGES), ...last];
/** A field of the styles that are set, for reading: there are too many to list those that aren't. */
const NOTE = 'How it looks and behaves. Only what’s set is listed.';

export function dialogStyle(at: number, style: number): Field {
    return flagsField('Style', at, 4, style, [...top(style, TOP), ...DIALOG], NOTE, 'style', false);
}

export function extendedStyle(at: number, style: number, term: string): Field {
    return flagsField('More styles', at, 4, style, EXTENDED, 'Styles Windows added after the first ran out of bits. Only what’s set is listed.', term, false);
}

/** A control's style: the window's, then those of its class. A class Windows doesn't define has its own low bits, which only it knows. */
export function controlStyle(at: number, style: number, className: string): Field {
    const low = style & 0xffff;
    const own = OWN[className.toLowerCase()];
    const high = top(style, CONTROL);
    if (!own) {
        const more = low ? [field('The control’s own styles', at, 4, h(low, 4), `Only a ${className || 'control'} knows what these bits mean.`)] : [];
        const f = flagsField('Style', at, 4, style, high, NOTE, 'style', false, 0xffff, more);
        return f;
    }
    const kind = own.mask || own.kinds[0] ? own.kinds[low & own.mask] : undefined;
    const more = own.mask ? [field('Kind', at, 4, kind?.[0] ?? `Unknown (${low & own.mask})`, 'Which kind of this control it is.', kind?.[1], low & own.mask)] : [];
    const flags = [...own.flags, ...high];
    const f = flagsField('Style', at, 4, style, flags, NOTE, 'style', false, own.mask, more);
    return { ...f, value: [kind?.[0], flagWords(style, flags)].filter((w) => w && w !== 'None').join(', ') || 'None' };
}
