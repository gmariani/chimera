/** What the numbers in a PowerPoint presentation stand for ([MS-PPT] 2.13, and the tables beside the fields that have them). */

type Words = Record<number, string>;

export const YES_NO: Words = { 0: 'No', 1: 'Yes' };
export const SLIDE_SIZES: Words = { 0: 'Screen', 1: 'Letter paper', 2: 'A4 paper', 3: '35 mm slides', 4: 'Overhead projector', 5: 'Banner', 6: 'Its own size' };
export const LAYOUTS: Words = {
    0: 'Title and subtitle',
    1: 'Title and text',
    2: 'Title master',
    7: 'Title only',
    8: 'Title and two columns',
    9: 'Title and two rows',
    10: 'Title, a column, and two rows at its right',
    11: 'Title, two rows, and a column at their right',
    13: 'Title, two columns, and a row under them',
    14: 'Title and four parts',
    15: 'One large part',
    16: 'Blank',
    17: 'Vertical title and text',
    18: 'Vertical title and two texts',
};
export const PLACEHOLDERS: Words = {
    0: 'None',
    1: 'Master’s title',
    2: 'Master’s text',
    3: 'Master’s centered title',
    4: 'Master’s subtitle',
    5: 'Master’s picture of the slide',
    6: 'Master’s notes',
    7: 'Master’s date',
    8: 'Master’s slide number',
    9: 'Master’s footer',
    10: 'Master’s header',
    11: 'Picture of the slide',
    12: 'Notes',
    13: 'Title',
    14: 'Text',
    15: 'Centered title',
    16: 'Subtitle',
    17: 'Vertical title',
    18: 'Vertical text',
    19: 'Any object',
    20: 'Graph',
    21: 'Table',
    22: 'Clip art',
    23: 'Organization chart',
    24: 'Sound or movie',
    25: 'Vertical object',
    26: 'Picture',
};
export const PLACEHOLDER_SIZES: Words = { 0: 'Full', 1: 'Half', 2: 'A quarter' };
export const TEXT_TYPES: Words = { 0: 'Title', 1: 'Text', 2: 'Notes', 4: 'Other text', 5: 'Subtitle', 6: 'Centered title', 7: 'Text, half size', 8: 'Text, a quarter of the size' };
export const ALIGNMENT: Words = {
    0: 'Left',
    1: 'Centered',
    2: 'Right',
    3: 'Justified',
    4: 'Distributed',
    5: 'Distributed (Thai)',
    6: 'Justified low (Arabic)',
};
export const FONT_ALIGNMENT: Words = { 0: 'On the baseline', 1: 'From the top of the line', 2: 'In the middle of the line', 3: 'On the very bottom of the line' };
export const TAB_KINDS: Words = { 0: 'Left', 1: 'Centered', 2: 'Right', 3: 'On the decimal point' };
export const TEXT_DIRECTION: Words = { 0: 'Left to right', 1: 'Right to left' };
export const SCHEME_COLORS = ['Background', 'Text', 'Shadow', 'Title text', 'Fill', 'Accent 1', 'Accent 2', 'Accent 3'];
export const NUMBERING: Words = {
    0: 'a., b., c.',
    1: 'A., B., C.',
    2: '1), 2), 3)',
    3: '1., 2., 3.',
    4: '(i), (ii), (iii)',
    5: 'i), ii), iii)',
    6: 'i., ii., iii.',
    7: 'I., II., III.',
    8: '(a), (b), (c)',
    9: 'a), b), c)',
    10: '(A), (B), (C)',
    11: 'A), B), C)',
    12: '(1), (2), (3)',
    13: '1, 2, 3',
    14: '(I), (II), (III)',
    15: 'I), II), III)',
    16: 'Simplified Chinese',
    17: 'Simplified Chinese with a period',
    18: 'Numbers in circles',
    19: 'Numbers in white circles',
    20: 'Numbers in black circles',
    21: 'Traditional Chinese',
    22: 'Traditional Chinese with a period',
    23: 'Arabic alphabet, with a minus sign',
    24: 'Arabic abjad, with a minus sign',
    25: 'Hebrew, with a minus sign',
    26: 'Japanese or Korean',
    27: 'Japanese or Korean with a period',
    28: 'Wide Arabic numerals',
    29: 'Wide Arabic numerals with a wide period',
    30: 'Thai letters with a period',
    31: 'Thai letters with a parenthesis',
    32: 'Thai letters in parentheses',
    33: 'Thai numerals with a period',
    34: 'Thai numerals with a parenthesis',
    35: 'Thai numerals in parentheses',
    36: 'Hindi letters with a period',
    37: 'Hindi numerals with a period',
    38: 'Japanese with a wide period',
    39: 'Hindi numerals with a parenthesis',
    40: 'Hindi consonants with a period',
};
export const VIEWS: Words = {
    1: 'Slide',
    2: 'Slide master',
    3: 'Notes',
    4: 'Handout',
    5: 'Notes master',
    6: 'Outline master',
    7: 'Outline',
    8: 'Slide sorter',
    9: 'Visual Basic',
    10: 'Title master',
    11: 'Slide show',
    12: 'Slide show, full screen',
    13: 'Notes text',
    14: 'Print preview',
    15: 'Thumbnails',
    16: 'Master thumbnails',
    17: 'Presenter’s slides',
    18: 'Presenter’s notes',
};
export const BUILTIN_SOUNDS: Words = {
    100: 'Cash register',
    101: 'Typewriter',
    102: 'Screeching brakes',
    103: 'Whoosh',
    104: 'Laser',
    105: 'Camera',
    106: 'Chime',
    107: 'Clapping',
    108: 'Applause',
    109: 'Drive by',
    110: 'Drum roll',
    111: 'Explosion',
    112: 'Breaking glass',
    113: 'Gunshot',
    114: 'Slide projector',
    115: 'Ricochet',
    116: 'Arrow',
    117: 'Bomb',
    118: 'Breeze',
    119: 'Click',
    120: 'Coin',
    121: 'Hammer',
    122: 'Push',
    123: 'Suction',
    124: 'Voltage',
    125: 'Wind',
};

const LINES: Words = { 0: 'Vertical', 1: 'Horizontal' };
const ACROSS: Words = { 0: 'Horizontal', 1: 'Vertical' };
const SIDES: Words = { 0: 'To the left', 1: 'Up', 2: 'To the right', 3: 'Down' };
const CORNERS: Words = { 4: 'To the top left', 5: 'To the top right', 6: 'To the bottom left', 7: 'To the bottom right' };
const ANY_WAY = { ...SIDES, ...CORNERS };
const SPLIT: Words = { 0: 'Horizontally, outward', 1: 'Horizontally, inward', 2: 'Vertically, outward', 3: 'Vertically, inward' };
const SPOKES: Words = { 1: '1 spoke', 2: '2 spokes', 3: '3 spokes', 4: '4 spokes', 8: '8 spokes' };
const BLACK: Words = { 0: 'Directly', 1: 'Through black', 2: 'Directly' };
/** How one slide gives way to the next, and what the direction means for each. */
export const TRANSITIONS: Record<number, [name: string, ways?: Words]> = {
    0: ['Cut', BLACK],
    1: ['Random'],
    2: ['Blinds', LINES],
    3: ['Checkerboard', ACROSS],
    4: ['Cover', ANY_WAY],
    5: ['Dissolve'],
    6: ['Fade'],
    7: ['Uncover', ANY_WAY],
    8: ['Random bars', ACROSS],
    9: ['Strips', CORNERS],
    10: ['Wipe', SIDES],
    11: ['Box', { 0: 'Outward', 1: 'Inward' }],
    13: ['Split', SPLIT],
    17: ['Diamond'],
    18: ['Plus'],
    19: ['Wedge'],
    20: ['Push', SIDES],
    21: ['Comb', ACROSS],
    22: ['Newsflash'],
    23: ['Smooth fade'],
    26: ['Wheel', SPOKES],
    27: ['Circle'],
    255: ['Not set'],
};
/** How a shape appears, as PowerPoint 97 animates it, and what the direction means for each. */
export const EFFECTS: Record<number, [name: string, ways?: Words]> = {
    ...TRANSITIONS,
    7: ['Pull', ANY_WAY],
    11: ['Zoom', { 0: 'Outward', 1: 'Inward' }],
    12: [
        'Fly in',
        {
            0: 'From the left',
            1: 'From the top',
            2: 'From the right',
            3: 'From the bottom',
            4: 'From the top left',
            5: 'From the top right',
            6: 'From the bottom left',
            7: 'From the bottom right',
            8: 'From its own left edge',
            9: 'From its own bottom edge',
            10: 'From its own right edge',
            11: 'From its own top edge',
            12: 'Crawling from the left',
            13: 'Crawling from the top',
            14: 'Crawling from the right',
            15: 'Crawling from the bottom',
            16: 'Zooming in',
            17: 'Zooming in slightly',
            18: 'Zooming out',
            19: 'Zooming out slightly',
            20: 'Zooming in from the screen’s center',
            21: 'Zooming out from the screen’s bottom',
            22: 'Stretching across',
            23: 'Stretching from the left',
            24: 'Stretching from the top',
            25: 'Stretching from the right',
            26: 'Stretching from the bottom',
            27: 'Swiveling',
            28: 'In a spiral',
        },
    ],
    14: ['Flash', { 0: 'Briefly', 1: 'For a while', 2: 'For a long time' }],
};
export const SPEEDS: Words = { 0: 'Slow (0.75 seconds)', 1: 'Medium (0.5 seconds)', 2: 'Fast (0.25 seconds)' };
export const AFTER_EFFECTS: Words = { 0: 'Stays as it is', 1: 'Changes color', 2: 'Hidden at the next click', 3: 'Hidden at once' };
export const BUILDS: Words = {
    0: 'None',
    1: 'All at once',
    2: 'By level 1 paragraphs',
    3: 'By level 2 paragraphs',
    4: 'By level 3 paragraphs',
    5: 'By level 4 paragraphs',
    6: 'By level 5 paragraphs',
    7: 'A chart, by series',
    8: 'A chart, by category',
    9: 'A chart, by element in series',
    10: 'A chart, by element in category',
    254: 'As the master has it',
};
export const TEXT_BUILDS: Words = { 0: 'All at once', 1: 'By word', 2: 'By letter' };
export const VERBS: Words = { 0: 'Its first', 1: 'Its second', 2: 'Its third' };
export const ACTIONS: Words = {
    0: 'Nothing',
    1: 'Run a macro',
    2: 'Run a program',
    3: 'Go to a slide',
    4: 'Follow a link',
    5: 'Use an embedded object',
    6: 'Play a sound or movie',
    7: 'Show a custom show',
};
export const JUMPS: Words = { 0: 'None', 1: 'Next slide', 2: 'Previous slide', 3: 'First slide', 4: 'Last slide', 5: 'Last slide viewed', 6: 'End the show' };
export const LINK_KINDS: Words = {
    0: 'Next slide',
    1: 'Previous slide',
    2: 'First slide',
    3: 'Last slide',
    6: 'A custom show',
    7: 'A slide',
    8: 'A web address',
    9: 'Another presentation',
    10: 'Another file',
    255: 'None',
};
export const OLE_KINDS: Words = { 0: 'Embedded', 1: 'Linked', 2: 'ActiveX control' };
export const OLE_SUBTYPES: Words = {
    0: 'Any other',
    1: 'Clip Gallery picture',
    2: 'Word document',
    3: 'Excel sheet',
    4: 'Microsoft Graph chart',
    5: 'Organization chart',
    6: 'Equation',
    7: 'WordArt',
    8: 'Sound',
    12: 'Project',
    13: 'Note-It',
    14: 'Excel chart',
    15: 'Media Player',
    16: 'WordPad document',
    17: 'Visio drawing',
    18: 'OpenDocument text',
    19: 'OpenDocument spreadsheet',
    20: 'OpenDocument presentation',
};
export const ASPECTS: Words = { 1: 'Its contents', 2: 'A thumbnail', 4: 'An icon', 8: 'As printed' };
export const PRINTED: Words = {
    0: 'Slides',
    1: 'Slides, with the steps of their animations',
    2: 'Handouts, 2 slides per page',
    3: 'Handouts, 3 slides per page',
    4: 'Handouts, 6 slides per page',
    5: 'Notes',
    6: 'Outline',
    7: 'Handouts, 4 slides per page',
    8: 'Handouts, 9 slides per page',
    9: 'Handouts, 1 slide per page',
};
export const PRINT_COLORS: Words = { 0: 'Black and white', 1: 'Shades of gray', 2: 'Color' };
export const PANES: Words = { 0: 'Minimized', 1: 'Between', 2: 'Maximized' };
export const ALBUM_LAYOUTS: Words = {
    0: 'Each fills its slide',
    1: '1 per slide',
    2: '2 per slide',
    3: '4 per slide',
    4: '1 per slide, with a title',
    5: '2 per slide, with a title',
    6: '4 per slide, with a title',
};
export const ALBUM_FRAMES: Words = { 0: 'Rectangle', 1: 'Rounded rectangle', 2: 'Beveled', 3: 'Oval', 4: 'Octagon', 5: 'Cross', 6: 'Plaque' };
export const WEB_COLORS: Words = { 0: 'The browser’s', 1: 'The presentation’s text colors', 2: 'The presentation’s accent colors', 3: 'White on black', 4: 'Black on white' };
export const WEB_BROWSERS: Words = { 1: 'Version 3 browsers', 2: 'Version 4 browsers and later', 4: 'Both' };
export const LINE_BREAKS: Words = { 0: 'Standard', 1: 'Strict (Japanese)', 2: 'Its own' };
export const DIFFERENCES: Words = {
    0: 'Document',
    2: 'Slide',
    3: 'Master',
    4: 'List of slides',
    5: 'List of masters',
    6: 'List of shapes',
    7: 'Shape',
    9: 'Text',
    10: 'Notes',
    11: 'Slide show',
    12: 'Header and footer',
    14: 'Custom show',
    15: 'List of custom shows',
    18: 'Recoloring',
    19: 'External object',
    21: 'List of tables',
    22: 'Table',
    23: 'Action',
};

// Animations, as PowerPoint 2002 and later keep them.
export const NODE_KINDS: Words = { 0: 'Parallel: what’s in it can run together', 1: 'Sequence: one after another', 3: 'Behavior: one change to one thing', 4: 'Sound or movie' };
export const RESTARTS: Words = { 0: 'Never', 1: 'At any time', 2: 'When it isn’t running', 3: 'Never' };
export const FILLS: Words = { 0: 'Stays while what it’s in runs', 1: 'Goes back', 2: 'Stays until the next one', 3: 'Stays while what it’s in runs', 4: 'Goes back' };
export const CONDITIONS: Words = { 1: 'None', 2: 'Begins', 3: 'Ends', 4: 'Goes on to the next', 5: 'Goes back to the one before', 6: 'Ends together' };
export const TRIGGERS: Words = {
    0: 'None',
    1: 'It begins',
    3: 'The other one begins',
    4: 'The other one ends',
    5: 'A click',
    7: 'The mouse is over it',
    9: 'The show goes on',
    10: 'The show goes back',
    11: 'A sound is stopped',
};
export const TRIGGER_OBJECTS: Words = { 0: 'Nothing', 1: 'A shape or sound', 2: 'Another time node', 3: 'What’s in this node' };
export const MODIFIERS: Words = { 0: 'Repeats', 1: 'Repeats for', 2: 'Speed', 3: 'Speeds up', 4: 'Slows down', 5: 'Reverses' };
export const VALUE_KINDS: Words = { 0: 'Yes or no', 1: 'Whole number', 2: 'Number', 3: 'Text' };
export const ANIMATED_KINDS: Words = { 0: 'Text', 1: 'Number', 2: 'Color' };
export const TARGETS: Words = {
    0: 'A shape and its text',
    1: 'The slide',
    2: 'Part of a shape’s text',
    3: 'A shape’s sound',
    4: 'A shape’s movie',
    5: 'Part of a chart',
    6: 'A shape without its text',
    8: 'All of a shape’s text',
};
export const TARGET_SOURCES: Words = { 1: 'Shape', 2: 'Sound' };
export const CHART_PARTS: Words = { 0: 'All of it', 1: 'By series', 2: 'By category', 3: 'By element in series', 4: 'By element in category', 5: 'Its own way' };
export const BUILD_KINDS: Words = { 1: 'Paragraphs', 2: 'Chart', 3: 'Diagram' };
export const PARAGRAPH_BUILDS: Words = { 0: 'All at once', 1: 'By level', 2: 'Its own way', 3: 'With its shape' };
export const DIAGRAM_BUILDS: Words = {
    0: 'As one',
    1: 'Depth first, by part',
    2: 'Depth first, by branch',
    3: 'Level by level, by part',
    4: 'Level by level',
    5: 'Clockwise',
    6: 'Clockwise, inward',
    7: 'Clockwise, outward',
    8: 'Counterclockwise',
    9: 'Counterclockwise, inward',
    10: 'Counterclockwise, outward',
    11: 'By ring, inward',
    12: 'By ring, outward',
    13: 'Upward',
    14: 'Downward',
    15: 'All at once',
    16: 'Its own way',
};

/** A time node's properties, by the record's instance: plain name, term, note, and what the values mean. */
export const NODE_PROPERTIES: Record<number, [name: string, term: string, note: string, words?: Words]> = {
    2: ['Shown in the list', 'TimeDisplayType', 'Whether the animation is in the list the author sees.', { 0: 'Shown', 1: 'Hidden' }],
    5: ['With its master', 'TimeMasterRelType', 'When it starts, next to the node it goes with.', { 0: 'Doesn’t start', 2: 'Starts with it' }],
    6: ['Subordinate kind', 'TimeSubType', 'What kind of node goes with another.', { 1: 'Works out its own time' }],
    9: ['Effect', 'TimeEffectID', 'Which of PowerPoint’s effects it is, by number: which one depends on the kind of effect.'],
    10: ['Effect’s direction', 'TL_TPID_EffectDir', 'The effect’s direction or variant, by number.'],
    11: [
        'Kind of effect',
        'TimeEffectType',
        'What the effect does to the shape.',
        { 1: 'Entrance', 2: 'Exit', 3: 'Emphasis', 4: 'Motion path', 5: 'Action of an object', 6: 'Sound or movie command' },
    ],
    13: ['After effect', 'TL_TPID_AfterEffect', 'Whether it’s what happens after an effect ends.'],
    15: ['Slides it plays over', 'TL_TPID_SlideCount', 'How many slides a sound or movie goes on for.'],
    16: ['Time filter', 'TimeNodeTimeFilter', 'Changes the time as it passes, as pairs of numbers.'],
    17: ['Event filter', 'TimeEventFilter', 'Which events it stops from going further.'],
    18: ['Hidden when stopped', 'TL_TPID_HideWhenStopped', 'Whether a movie is hidden when it isn’t playing.'],
    19: ['Build', 'TimeGroupID', 'Which of the slide’s builds it belongs to, by number.'],
    20: [
        'Part it plays',
        'TimeEffectNodeType',
        'What the node is for in the slide’s timing.',
        {
            1: 'Effect at a click',
            2: 'Effect with the one before',
            3: 'Effect after the one before',
            4: 'Main sequence',
            5: 'Sequence started by a shape',
            6: 'What one click starts',
            7: 'What runs with the one before',
            8: 'What runs after the one before',
            9: 'The slide’s whole timing',
        },
    ],
    21: ['Placeholder', 'TL_TPID_PlaceholderNode', 'Whether the node stands for another.'],
    22: ['Volume', 'TL_TPID_MediaVolume', 'How loud the sound is.'],
    23: ['Muted', 'TL_TPID_MediaMute', 'Whether the sound is off.'],
    26: ['Full screen', 'TL_TPID_ZoomToFullScreen', 'Whether a movie fills the screen.'],
};
/** A behavior's properties, by the record's instance. */
export const BEHAVIOR_PROPERTIES: typeof NODE_PROPERTIES = {
    1: ['Unknown', 'TL_TBPID_UnknownPropertyList', 'A property the specification only names.'],
    2: ['Versions that run it', 'TimeRuntimeContext', 'Which versions of PowerPoint can run it, such as “PPT” or “>=10.0”.'],
    3: ['Path moves with the shape', 'TL_TBPID_MotionPathEditRelative', 'Whether the path moves along when the shape is moved while editing.'],
    4: ['Colors change by', 'TimeColorModel', 'Which of a color’s parts change evenly.', { 0: 'Red, green and blue', 1: 'Hue, saturation and lightness', 2: 'The color scheme' }],
    5: ['Around the color wheel', 'TimeColorDirection', 'Which way round the hue changes.', { 0: 'Clockwise', 1: 'Counterclockwise' }],
    6: ['Replaces', 'TimeOverride', 'Whether it replaces the look of the parts inside the shape too.', { 1: 'The parts inside too' }],
    7: ['Path’s angle', 'TL_TBPID_PathEditRotationAngle', 'How far the path is turned.'],
    8: ['Path’s center, across', 'TL_TBPID_PathEditRotationX', 'Where the path is turned around, across.'],
    9: ['Path’s center, down', 'TL_TBPID_PathEditRotationY', 'Where the path is turned around, down.'],
    10: ['Path’s points', 'TimePointsTypes', 'What kind each point of the path is, a letter for each.'],
};
