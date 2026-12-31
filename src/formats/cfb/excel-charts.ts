import { bytesLabel } from '../../core/bytes';
import { bitsOf, glimpse, h, n, numberText, plural, quoted } from '../../core/field-reader';
import { fontName, formatName, type RecordReader } from './excel-book';
import { choice, nothing, number, PATTERNS, points, READING, type RecordFields, rotation, rounded, textRun, TURNED } from './excel-readers';

/** What's in each kind of record that charts are made of, value by value ([MS-XLS] 2.4). */

const POSITION: Record<number, string> = {
    0: 'In points, from the chart’s corner',
    1: 'In points',
    2: 'As its owner says',
    3: 'In 1,000ths of the plot area, from the usual place',
    5: 'In 4,000ths of the chart',
};
const LINES: Record<number, string> = { 0: 'Solid', 1: 'Dashes', 2: 'Dots', 3: 'Dash-dot', 4: 'Dash-dot-dot', 5: 'None', 6: 'Dark gray', 7: 'Medium gray', 8: 'Light gray' };
const THICKNESS: Record<number, string> = { [-1]: 'Hairline', 0: 'Thin', 1: 'Medium', 2: 'Thick' };
const MARKS: Record<number, string> = { 0: 'None', 1: 'Inside', 2: 'Outside', 3: 'Across' };
const BACKGROUND: Record<number, string> = { 1: 'See-through', 2: 'Filled' };
const DATA_PARTS: Record<number, string> = { 0: 'Name', 1: 'Values', 2: 'Categories', 3: 'Bubble sizes' };
const SHAPES: Record<number, string> = { 0: 'None', 1: 'Squares', 2: 'Diamonds', 3: 'Triangles', 4: 'Xs', 5: 'Asterisks', 6: 'Short bars', 7: 'Long bars', 8: 'Circles', 9: 'Plus signs' };
// prettier-ignore
const BLOCKS: Record<number, string> = {
    0: 'Axis group', 2: 'Label', 4: 'Axis', 5: 'Chart group', 6: 'Data table', 7: 'Frame', 9: 'Legend', 10: 'Legend entry', 11: 'Error bars or trendline', 12: 'Series', 13: 'Chart sheet',
    14: 'Data point format', 15: 'Up or down bars',
};
const EXCEL_BUILDS: Record<number, string> = { 9: 'Excel 2000', 10: 'Excel 2002', 11: 'Excel 2003', 12: 'Excel 2007', 14: 'Excel 2010', 15: 'Excel 2013', 16: 'Excel 2016 or later' };
const PLACE: [name: string, term: string][] = [
    ['Left', 'x'],
    ['Top', 'y'],
    ['Width', 'dx'],
    ['Height', 'dy'],
];

const longColor = (r: RecordReader, name: string, term: string, note?: string) => r.color(name, term, note);

const layout =
    (plot: boolean): RecordFields =>
    (r) => {
        r.future();
        r.u32('Checksum', 'dwCheckSum', { note: 'Whether the older records about it were changed since: if so, this is ignored.', hex: true });
        r.u16('Options', plot ? 'fLayoutTargetInner' : 'autolayouttype', {
            note: plot ? 'Whether it’s the area inside the axes, without their labels.' : 'Where a legend goes when Excel places it.',
            hex: true,
        });
        if (plot)
            for (const [name, term] of [
                ['Left, for older versions', 'xTL'],
                ['Top, for older versions', 'yTL'],
                ['Right, for older versions', 'xBR'],
                ['Bottom, for older versions', 'yBR'],
            ])
                r.i16(name, term, { note: 'In 4,000ths of the chart.' });
        const modes = { 0: 'Picked by Excel', 1: 'From the usual place', 2: 'From the chart’s corner' };
        r.pick('Left is', 'wXMode', 2, modes, 'What the left edge is measured from.');
        r.pick('Top is', 'wYMode', 2, modes, 'What the top edge is measured from.');
        r.pick('Width is', 'wWidthMode', 2, modes, 'Whether the width is given, or picked by Excel.');
        r.pick('Height is', 'wHeightMode', 2, modes, 'Whether the height is given, or picked by Excel.');
        const v = PLACE.map(([name, term]) => rounded(r.f64(name, term, { note: 'As a share of the chart: 1 is all of it.' }), 3));
        r.u16('Reserved', 'reserved2', { note: 'Always 0.' });
        return `${v[0]}, ${v[1]}; ${v[2]} × ${v[3]}`;
    };

const xmlStream: RecordFields = (r) => {
    r.future();
    r.u16('Part of the chart', 'wObjContext', { note: 'What the look is for.' });
    r.u16('Unused', 'unused', { note: 'Always 0.' });
    r.u32('Checksum', 'dwChecksum', { note: 'A checksum of the older records about the same thing: if they were changed since, this is ignored.', hex: true });
    const size = r.u32('XML’s size', 'cb', { note: 'How many bytes of XML follow.', show: bytesLabel });
    const count = Math.min(size, r.room);
    const text = new TextDecoder().decode(r.data.subarray(r.at, r.at + count));
    r.bytesAs('XML', 'rgb', count, glimpse(text), 'The look as DrawingML, the XML that .xlsx files use.');
    return bytesLabel(size);
};

const stacking = (v: number, share: number) => (v & share ? 'stacked to 100%' : v & (share >> 1) ? 'stacked' : 'side by side');
const stack: RecordFields = (r) => {
    const v = r.bits(
        'Options',
        'fStacked, f100, fHasShadow',
        2,
        [
            [0, 1, 'Stacked', 'fStacked', 'Each series starts where the one before ends.'],
            [1, 1, 'Up to 100%', 'f100', 'Each stack is stretched to 100%.'],
            [2, 1, 'Shadows', 'fHasShadow', 'It has a shadow.'],
        ],
        'How the series are stacked.'
    );
    return stacking(v, 2).replace(/^s/, 'S');
};

export const CHART_READERS: Record<number, RecordFields> = {
    2128: (r) => {
        r.future(true);
        const show = (v: number) => EXCEL_BUILDS[v] ?? n(v);
        const by = r.u8('Made by', 'verOriginator', { note: 'The version of Excel that made the chart.', show });
        const last = r.u8('Saved by', 'verWriter', { note: 'The version of Excel that saved it last.', show });
        const count = r.u16('Ranges of records', 'cCFRTID', { note: 'How many ranges of record numbers follow.' });
        for (let i = 0; i < count && r.room >= 4 && i < 100; i++)
            r.group(
                `Records ${n(i + 1)}`,
                `rgCFRTID[${i}]`,
                () => {
                    const a = r.u16('From', 'rtFirst', { note: 'The first kind of record it covers.', hex: true });
                    return `${h(a, 4)} to ${h(r.u16('To', 'rtLast', { note: 'The last kind of record it covers.', hex: true }), 4)}`;
                },
                'Newer records the chart may use.'
            );
        return `${show(by)}, saved by ${show(last)}`;
    },
    2130: (r) => {
        r.future(true);
        const kind = r.pick('Part of the chart', 'iObjectKind', 2, BLOCKS, 'What the newer records are about.');
        r.u16('More about it', 'iObjectContext', { note: 'Which of that part’s kinds, when it has several.' });
        r.u16('Number', 'iObjectInstance1', { note: 'Which one, by number.' });
        r.u16('Second number', 'iObjectInstance2', { note: 'Which one inside that.' });
        return BLOCKS[kind];
    },
    2131: (r) => {
        r.future(true);
        const kind = r.pick('Part of the chart', 'iObjectKind', 2, BLOCKS, 'What the newer records were about.');
        r.bytes('Unused', 'unused1 to unused3', 6, 'Ignored.');
        return BLOCKS[kind];
    },
    2134: (r) => {
        r.future(true);
        r.u16('Distance from the axis', 'wOffset', { note: 'In percent of the usual distance.', show: (v) => `${n(v)}%` });
        r.pick('Aligned', 'at', 2, { 1: 'Start', 2: 'Center', 3: 'End' }, 'Where the labels are along the axis, against their marks.');
        r.bits(
            'Options',
            'cAutoCatLabelReal',
            2,
            [[0, 1, 'Labels skipped by themselves', 'cAutoCatLabelReal', 'Excel picks which labels to leave out when they don’t all fit.']],
            'Whether Excel skips labels by itself when they don’t fit.'
        );
        r.rest('Reserved', 'reserved', 'Always 0.');
    },
    2205: layout(false),
    2206: (r) => {
        r.future();
        const size = r.u32('Size', 'cb', { note: 'How many bytes the settings take.', show: bytesLabel });
        r.bytes('Settings', 'xmltkChain', Math.min(size, r.room), 'Settings from the XML that Excel 2007 keeps charts in, as numbered items.');
        r.rest('Unused', 'unused', 'Ignored.');
        return bytesLabel(size);
    },
    2212: xmlStream,
    2213: xmlStream,
    2214: xmlStream,
    2215: layout(true),
    4097: number('Reserved', 'reserved', n, 'Always 0.'),
    4098: (r) => {
        const v = PLACE.map(([name, term]) => rounded(r.fixedPoint(name, term, 'In points, 72 to the inch.'), 1));
        return `${v[2]} × ${v[3]} points`;
    },
    4099: (r) => {
        const kinds = { 1: 'Numbers', 3: 'Text' };
        r.pick('Categories are', 'sdtX', 2, kinds, 'What the categories are, or a scatter chart’s values across.');
        r.pick('Values are', 'sdtY', 2, kinds, 'Always numbers.');
        const x = r.u16('Categories', 'cValx', { note: 'How many categories it has.' });
        const y = r.u16('Values', 'cValy', { note: 'How many values it has.' });
        r.pick('Bubble sizes are', 'sdtBSize', 2, kinds, 'Always numbers.');
        r.u16('Bubble sizes', 'cValBSize', { note: 'How many bubble sizes it has.' });
        return `${plural(y, 'value')}, ${plural(x, 'category')}`;
    },
    4102: (r) => {
        const point = r.u16('Point', 'xi', { note: 'Which of the series’ points, counting from 0; 0xFFFF for the whole series.', show: (v) => (v === 0xffff ? 'The whole series' : n(v + 1)) });
        const series = r.u16('Series', 'yi', { note: 'Which series, counting from 0.', show: (v) => n(v + 1) });
        r.u16('Look', 'iss', { note: 'Which of the usual looks it starts from.' });
        r.u16('Reserved', 'fXL4iss, reserved', { note: 'Always 0.' });
        return `Series ${n(series + 1)}${point === 0xffff ? '' : `, point ${n(point + 1)}`}`;
    },
    4103: (r) => {
        const color = longColor(r, 'Color', 'rgb', 'The line’s color.');
        const kind = r.pick('Pattern', 'lns', 2, LINES, 'Solid, dashed, dotted, or none.');
        r.i16('Thickness', 'we', { note: 'How thick the line is.', show: (v) => THICKNESS[v] ?? n(v) });
        const flags = r.bits(
            'Options',
            'fAuto, fAxisOn, fAutoCo',
            2,
            [
                [0, 1, 'Automatic', 'fAuto', 'Excel picks how it looks, whatever the rest says.'],
                [2, 1, 'Axis shown', 'fAxisOn', 'For an axis: its line is drawn.'],
                [3, 1, 'Automatic color', 'fAutoCo', 'Excel picks its color.'],
            ],
            'Whether Excel picks how the line looks.'
        );
        r.colorIndex('Color in the palette', 'icv');
        return flags & 1 ? 'Automatic' : kind === 5 ? 'None' : `${LINES[kind] ?? 'Unknown'}, ${color}`;
    },
    4105: (r) => {
        longColor(r, 'Border’s color', 'rgbFore', 'The color of the marker’s outline.');
        longColor(r, 'Inside color', 'rgbBack', 'The color of the marker’s inside.');
        const kind = r.pick('Shape', 'imk', 2, SHAPES, 'The marker’s shape.');
        const v = r.bits(
            'Options',
            'fAuto, fNotShowInt, fNotShowBrd',
            2,
            [
                [0, 1, 'Automatic', 'fAuto', 'Excel picks how they look.'],
                [4, 1, 'Not filled', 'fNotShowInt', 'The marker’s inside isn’t drawn.'],
                [5, 1, 'No border', 'fNotShowBrd', 'The marker’s outline isn’t drawn.'],
            ],
            'Whether Excel picks how the markers look, and which parts are drawn.'
        );
        r.colorIndex('Border’s color in the palette', 'icvFore');
        r.colorIndex('Inside color in the palette', 'icvBack');
        r.u32('Size', 'miSize', { note: 'In twentieths of a point.', show: points });
        return v & 1 ? 'Automatic' : SHAPES[kind];
    },
    4106: (r) => {
        const color = longColor(r, 'Color', 'rgbFore', 'The pattern’s color; all of a solid fill.');
        longColor(r, 'Color behind', 'rgbBack', 'The color behind the pattern.');
        const kind = r.pick('Pattern', 'fls', 2, PATTERNS, 'The pattern the area is filled with.');
        const v = r.bits(
            'Options',
            'fAuto, fInvertNeg',
            2,
            [
                [0, 1, 'Automatic', 'fAuto', 'Excel picks how it looks, whatever the rest says.'],
                [1, 1, 'Swapped below 0', 'fInvertNeg', 'The two colors are swapped for values below 0.'],
            ],
            'Whether Excel picks how the area looks.'
        );
        r.colorIndex('Color in the palette', 'icvFore');
        r.colorIndex('Color behind, in the palette', 'icvBack');
        return v & 1 ? 'Automatic' : kind ? `${PATTERNS[kind] ?? 'Unknown'}, ${color}` : 'None';
    },
    4107: (r) => `${n(r.i16('Pulled out', 'pcExplode', { note: 'In percent of the pie’s radius.', show: (v) => `${n(v)}%` }))}%`,
    4109: (r) => {
        r.u16('Reserved', 'reserved', { note: 'Always 0.' });
        return quoted(r.text('Text', 'stText', 1, 'The text.'));
    },
    4116: (r) => {
        r.bytes('Reserved', 'reserved1 to reserved4', 16, 'Always zeros.');
        r.bits('Options', 'fVaried', 2, [[0, 1, 'Each point its own color', 'fVaried', 'With one series, each of its points gets a color.']], 'How the chart group colors its points.');
        r.u16('Drawing order', 'icrt', { note: 'Which chart group is drawn first, counting from 0.' });
    },
    4117: (r) => {
        for (const [name, term] of PLACE) r.u32(name, term, { note: 'In 4,000ths of the chart.' });
        r.u8('Unused', 'unused', { note: 'Where the legend goes, in older versions.' });
        r.u8('Space between entries', 'wSpace', { note: 'Always 1, for 40 twips.' });
        const v = r.bits(
            'Options',
            'fAutoPosition to fWasDataTable',
            2,
            [
                [0, 1, 'Placed by Excel', 'fAutoPosition', 'Excel picks where it goes.'],
                [1, 1, 'Reserved', 'reserved1', 'Always 1.'],
                [2, 1, 'Left set by Excel', 'fAutoPosX', 'Excel picks how far from the left it is.'],
                [3, 1, 'Top set by Excel', 'fAutoPosY', 'Excel picks how far from the top it is.'],
                [4, 1, 'One entry below another', 'fVert', 'The entries are one below another, not side by side.'],
                [5, 1, 'In the data table', 'fWasDataTable', 'The legend is shown in the chart’s data table.'],
            ],
            'Where the legend is, and how its entries are laid out.'
        );
        return v & 1 ? 'Placed by Excel' : undefined;
    },
    4119: (r) => {
        r.i16('Overlap', 'pcOverlap', { note: 'How much bars of one category overlap, in percent of a bar’s width.', show: (v) => `${n(v)}%` });
        r.u16('Gap', 'pcGap', { note: 'The space between categories, in percent of a bar’s width.', show: (v) => `${n(v)}%` });
        const v = r.bits(
            'Options',
            'fTranspose, fStacked, f100, fHasShadow',
            2,
            [
                [0, 1, 'Across', 'fTranspose', 'The bars go across; otherwise, they’re columns.'],
                [1, 1, 'Stacked', 'fStacked', 'Each series starts where the one before ends.'],
                [2, 1, 'Up to 100%', 'f100', 'Each stack is stretched to 100%.'],
                [3, 1, 'Shadows', 'fHasShadow', 'It has a shadow.'],
            ],
            'Which way the bars go, and how the series are stacked.'
        );
        return `${v & 1 ? 'Bars' : 'Columns'}, ${stacking(v, 4)}`;
    },
    4120: stack,
    4121: (r) => {
        const angle = r.u16('First slice’s angle', 'anStart', { note: 'Degrees clockwise from the top.', show: (v) => `${n(v)}°` });
        const hole = r.u16('Hole', 'pcDonut', { note: 'The hole of a doughnut, in percent of its size; 0 for a pie.', show: (v) => `${n(v)}%` });
        r.bits('Options', 'fHasShadow, fShowLdrLines', 2, [
            [0, 1, 'Shadows', 'fHasShadow', 'It has a shadow.'],
            [1, 1, 'Lines to the labels', 'fShowLdrLines', 'Lines join the labels to their slices.'],
        ]);
        return `${hole ? 'Doughnut' : 'Pie'}, from ${n(angle)}°`;
    },
    4122: stack,
    4123: (r) => {
        r.u16('Bubbles’ size', 'pcBubbleSizeRatio', { note: 'In percent of the usual.', show: (v) => `${n(v)}%` });
        r.pick('Size stands for', 'wBubbleSize', 2, { 1: 'The bubbles’ area', 2: 'The bubbles’ width' }, 'What the bubbles’ values set.');
        const v = r.bits(
            'Options',
            'fBubbles, fShowNegBubbles, fHasShadow',
            2,
            [
                [0, 1, 'Bubbles', 'fBubbles', 'It’s a bubble chart; otherwise, a scatter chart.'],
                [1, 1, 'Bubbles below 0 shown', 'fShowNegBubbles', 'Bubbles for values below 0 are drawn.'],
                [2, 1, 'Shadows', 'fHasShadow', 'It has a shadow.'],
            ],
            'Whether it’s a bubble chart, and how its bubbles are drawn.'
        );
        return v & 1 ? 'Bubbles' : 'Scatter';
    },
    4125: (r) => {
        const axes: Record<number, string> = { 0: 'Categories, or values across', 1: 'Values', 2: 'Series' };
        const kind = r.pick('Which axis', 'wType', 2, axes, 'Which way the axis goes.');
        r.bytes('Reserved', 'reserved1 to reserved4', 16, 'Always zeros.');
        return axes[kind];
    },
    4126: (r) => {
        r.pick('Major marks', 'tktMajor', 1, MARKS, 'Where the major tick marks are, against the axis.');
        r.pick('Minor marks', 'tktMinor', 1, MARKS, 'Where the minor tick marks are, against the axis.');
        const where: Record<number, string> = { 0: 'None', 1: 'At the low end', 2: 'At the high end', 3: 'Next to the axis' };
        const labels = r.pick('Labels', 'tlt', 1, where, 'Where the axis’s labels are.');
        r.pick('Labels’ background', 'wBkgMode', 1, BACKGROUND, 'Whether the labels’ background is clear or filled.');
        longColor(r, 'Labels’ color', 'rgb', 'The color of the labels’ text.');
        r.bytes('Reserved', 'reserved1 to reserved4', 16, 'Always zeros.');
        r.bits(
            'Options',
            'fAutoCo to iReadingOrder',
            2,
            [
                [0, 1, 'Automatic color', 'fAutoCo', 'Excel picks the labels’ color.'],
                [1, 1, 'Automatic background', 'fAutoMode', 'Excel picks the labels’ background.'],
                [2, 3, 'Turned, for older versions', 'rot', 'How the labels are turned, in the four ways Excel 95 knew.', TURNED],
                [5, 1, 'Turned by Excel', 'fAutoRot', 'Excel picks how the labels are turned.'],
                [14, 2, 'Reading order', 'iReadingOrder', 'Which way the text reads.', READING],
            ],
            'How the axis’s labels look.'
        );
        r.colorIndex('Color in the palette', 'icv');
        r.u16('Turned', 'trot', { note: 'Degrees the labels are turned.', show: rotation });
        return `Labels: ${(where[labels] ?? 'unknown').toLowerCase()}`;
    },
    4127: (r) => {
        const flags = r.u16At(r.at + 40);
        const v = (name: string, term: string, bit: number, note: string) =>
            r.f64(name, term, { note: `${note} Excel picks it instead when it’s set to be automatic.`, show: (x) => (flags & bit ? `Automatic (${numberText(x)})` : numberText(x)) });
        const low = v('Least', 'numMin', 1, 'The axis’s smallest value.');
        const high = v('Greatest', 'numMax', 2, 'The axis’s largest value.');
        v('Between major marks', 'numMajor', 4, 'How far apart the major tick marks are.');
        v('Between minor marks', 'numMinor', 8, 'How far apart the minor tick marks are.');
        v('Other axis crosses at', 'numCross', 16, 'The value where the other axis crosses this one.');
        r.bits(
            'Options',
            'fAutoMin to fMaxCross',
            2,
            [
                [0, 1, 'Automatic least', 'fAutoMin', 'Excel picks the least value.'],
                [1, 1, 'Automatic greatest', 'fAutoMax', 'Excel picks the greatest value.'],
                [2, 1, 'Automatic major marks', 'fAutoMajor', 'Excel picks how far apart the major marks are.'],
                [3, 1, 'Automatic minor marks', 'fAutoMinor', 'Excel picks how far apart the minor marks are.'],
                [4, 1, 'Automatic crossing', 'fAutoCross', 'Excel picks where the other axis crosses.'],
                [5, 1, 'Logarithmic', 'fLog', 'The scale is logarithmic: each step is ten times the last.'],
                [6, 1, 'Reversed', 'fReversed', 'The values run the other way.'],
                [7, 1, 'Crossed at the greatest', 'fMaxCross', 'The other axis crosses at the greatest value, whatever the field above says.'],
                [8, 1, 'Unused', 'unused', 'Ignored. Excel sets it.'],
            ],
            'Which of the values before it Excel picks, and how the scale runs.'
        );
        return `${flags & 1 ? 'Automatic' : numberText(low)} to ${flags & 2 ? 'automatic' : numberText(high)}${flags & 32 ? ', logarithmic' : ''}`;
    },
    4128: (r) => {
        r.i16('Other axis crosses at', 'catCross', { note: 'Which category, counting from 1.' });
        r.i16('Categories for each label', 'catLabel', { note: 'How many categories each label is for: 1 labels each one.' });
        r.i16('Categories for each mark', 'catMark', { note: 'How many categories are between tick marks.' });
        r.bits(
            'Options',
            'fBetween, fMaxCross, fReverse',
            2,
            [
                [0, 1, 'Crossed between categories', 'fBetween', 'The other axis crosses between categories, not on one.'],
                [1, 1, 'Crossed at the last', 'fMaxCross', 'The other axis crosses at the last category.'],
                [2, 1, 'Reversed', 'fReverse', 'The categories run the other way.'],
            ],
            'Where the other axis crosses, and which way the categories run.'
        );
    },
    4129: choice('Part', 'id', { 0: 'The axis itself', 1: 'Major gridlines', 2: 'Minor gridlines', 3: 'Walls or floor' }),
    4130: (r) => r.rest('Unused', 'unused', 'Ignored.'),
    4132: choice('Which text', 'id', { 0: 'Labels without values or percents', 1: 'Labels with values or percents', 2: 'Text not scaled with the chart', 3: 'Text scaled with the chart' }),
    4133: (r) => {
        r.pick('Aligned across', 'at', 1, { 1: 'Left', 2: 'Center', 3: 'Right', 4: 'Justified', 7: 'Distributed' }, 'How the text is aligned, left to right.');
        r.pick('Aligned down', 'vat', 1, { 1: 'Top', 2: 'Center', 3: 'Bottom', 4: 'Justified', 7: 'Distributed' }, 'How the text is aligned, top to bottom.');
        r.pick('Background', 'wBkgMode', 2, BACKGROUND, 'Whether the text’s background is clear or filled.');
        longColor(r, 'Color', 'rgbText', 'The text’s color.');
        for (const [name, term] of PLACE) r.i32(name, term, { note: 'In 4,000ths of the chart. A Pos record after it takes its place.' });
        r.bits(
            'Options',
            'fAutoColor to fShowLabel',
            2,
            [
                [0, 1, 'Automatic color', 'fAutoColor', 'Excel picks the text’s color.'],
                [1, 1, 'Legend’s mark shown', 'fShowKey', 'The legend’s mark for the series is shown by the label.'],
                [2, 1, 'Value shown', 'fShowValue', 'The label shows the data point’s value.'],
                [3, 1, 'Unused', 'unused1', 'Ignored.'],
                [4, 1, 'Automatic text', 'fAutoText', 'Excel makes the text from the data.'],
                [5, 1, 'Automatic look', 'fGenerated', 'Excel made the text, and picks how it looks.'],
                [6, 1, 'Deleted', 'fDeleted', 'Someone took this label out.'],
                [7, 1, 'Automatic background', 'fAutoMode', 'Excel picks the background.'],
                [11, 1, 'Name and percent shown', 'fShowLabelAndPerc', 'The label shows the category’s name and its percent.'],
                [12, 1, 'Percent shown', 'fShowPercent', 'The label shows the point’s percent of the whole.'],
                [13, 1, 'Bubble’s size shown', 'fShowBubbleSizes', 'The label shows the bubble’s size.'],
                [14, 1, 'Category shown', 'fShowLabel', 'The label shows the category’s name.'],
            ],
            'What the text shows, and what Excel picks for it.'
        );
        r.colorIndex('Color in the palette', 'icvText');
        // prettier-ignore
        const places = { 0: 'As usual', 1: 'Outside the end', 2: 'Inside the end', 3: 'Center', 4: 'Inside the base', 5: 'Above', 6: 'Below', 7: 'Left', 8: 'Right', 9: 'Placed by Excel', 10: 'Placed by hand' };
        r.bits(
            'Placed',
            'dlp, iReadingOrder',
            2,
            [
                [0, 4, 'Label’s place', 'dlp', 'Where a data label goes.', places],
                [4, 10, 'Unused', 'unused3', 'Ignored.'],
                [14, 2, 'Reading order', 'iReadingOrder', 'Which way the text reads.', READING],
            ],
            'Where the label is, and which way it reads.',
            (v) => (places as Record<number, string>)[v & 15] ?? h(v, 4)
        );
        r.u16('Turned', 'trot', { note: 'Degrees the text is turned: up to 90 counterclockwise, 91 to 180 clockwise, 255 for letters stacked.', show: rotation });
    },
    4134: (r, book) => fontName(book, r.fontIndex('Font', 'iFont', 'Which of the workbook’s fonts. Number 4 is skipped.')),
    4135: (r) => {
        const things: Record<number, string> = {
            1: 'The chart’s title',
            2: 'The value axis’s title',
            3: 'The category axis’s title',
            4: 'A series or a point',
            7: 'The series axis’s title',
            12: 'The axis’s units',
        };
        const what = r.pick('For', 'wLinkObj', 2, things, 'Which part of the chart the text belongs to.');
        const series = r.u16('Series', 'wLinkVar1', { note: 'Counting from 0.', show: (v) => (what === 4 ? n(v + 1) : n(v)) });
        const point = r.u16('Point', 'wLinkVar2', { note: 'Counting from 0; 0xFFFF for all of them.', show: (v) => (v === 0xffff ? 'All' : n(v)) });
        return what === 4 ? `Series ${n(series + 1)}${point === 0xffff ? '' : `, point ${n(point + 1)}`}` : things[what];
    },
    4146: (r) => {
        r.pick('Kind', 'frt', 2, { 0: 'A frame', 4: 'A frame with a shadow' }, 'Whether the frame has a shadow.');
        r.bits(
            'Options',
            'fAutoSize, fAutoPosition',
            2,
            [
                [0, 1, 'Sized by Excel', 'fAutoSize', 'Excel picks its size.'],
                [1, 1, 'Placed by Excel', 'fAutoPosition', 'Excel picks where it goes.'],
            ],
            'Whether Excel picks the frame’s size and place.'
        );
    },
    4147: nothing,
    4148: nothing,
    4149: nothing,
    4161: (r) => {
        const v = r.pick('Which', 'iax', 2, { 0: 'First', 1: 'Second' }, 'Whether the axes are the chart’s first or its second.');
        r.bytes('Unused', 'unused', 16, 'Where its axes are, in older versions.');
        return v ? 'Second' : 'First';
    },
    4164: (r) => {
        r.bits(
            'Options',
            'fManSerAlloc to fAlwaysAutoPlotArea',
            2,
            [
                [0, 1, 'Series set by hand', 'fManSerAlloc', 'Someone chose which data makes each series.'],
                [1, 1, 'Only cells that show', 'fPlotVisOnly', 'Hidden cells aren’t drawn.'],
                [2, 1, 'Not sized with the window', 'fNotSizeWith', 'The chart keeps its size when its window changes size.'],
                [3, 1, 'Plot area set by hand', 'fManPlotArea', 'The plot area’s place was set by hand.'],
                [4, 1, 'Uses the plot area’s position', 'fAlwaysAutoPlotArea', 'Excel’s usual size is used for the plot area, whatever its place says.'],
            ],
            'How the chart is drawn from its data.'
        );
        const blanks: Record<number, string> = { 0: 'Left out', 1: 'As 0', 2: 'Bridged by a line' };
        const v = r.pick('Empty cells are', 'mdBlank', 1, blanks, 'How the chart shows a cell with nothing in it.');
        r.rest('Reserved', 'reserved2', 'Always 0.');
        return `Empty cells ${(blanks[v] ?? 'unknown').toLowerCase()}`;
    },
    4165: number('Chart group', 'id', n, 'Which chart group, counting from 0.'),
    4166: number('Axis groups', 'cAxes'),
    4174: (r, book) =>
        formatName(book, r.u16('Number format', 'ifmt', { note: 'How the numbers are shown. Numbers under 164 are Excel’s own formats.', show: (v) => `${n(v)}: ${formatName(book, v)}` })),
    4175: (r) => {
        r.pick('Top left is', 'mdTopLt', 2, POSITION, 'What the top left corner is measured in.');
        r.pick('Size is', 'mdBotRt', 2, POSITION, 'What the size is measured in.');
        const v = PLACE.map(([name], i) => {
            const x = r.i16(name, ['x1', 'y1', 'x2', 'y2'][i], { note: 'In what the field above says it’s measured in: points, or 4,000ths of the chart.' });
            r.u16('Unused', `unused${i + 1}`, { note: 'Ignored.' });
            return n(x);
        });
        return `${v[0]}, ${v[1]}; ${v[2]} × ${v[3]}`;
    },
    4176: (r) => {
        const count = r.u16('Runs', 'cRuns', { note: 'How many follow.' });
        for (let i = 0; i < count && r.room >= 4 && i < 2000; i++) textRun(r, `rgRuns[${i}]`, i);
        return plural(count, 'run');
    },
    4177: (r, book) => {
        const part = r.pick('Part', 'id', 1, DATA_PARTS, 'Which part of the series the data is.');
        const from: Record<number, string> = { 0: 'Excel’s own', 1: 'Kept in the chart', 2: 'From cells' };
        const how = r.pick('Comes from', 'rt', 1, from, 'Where the data comes from.');
        r.bits('Options', 'fUnlinkedIfmt', 2, [[0, 1, 'Its own number format', 'fUnlinkedIfmt', 'The format is this record’s, not the cells’.']], 'Whether the number format is the record’s own.');
        r.u16('Number format', 'ifmt', { note: 'How the numbers are shown. Numbers under 164 are Excel’s own formats.', show: (v) => `${n(v)}: ${formatName(book, v)}` });
        const size = r.u16('Formula’s size', 'formula.cce', { note: 'How many bytes the formula’s codes take.', show: bytesLabel });
        const cells = r.tokens('Cells', 'formula.rgce', size, { note: 'Which cells the data is in, as Excel’s codes for a formula.' });
        return `${DATA_PARTS[part] ?? 'Unknown'}: ${(from[how] ?? 'unknown').replace(/^[KF]/, (c) => c.toLowerCase())}${cells ? `, ${cells.replace(/^=/, '')}` : ''}`;
    },
    4188: (r) => {
        const count = r.u16('Colors', 'ccv', { note: 'How many colors follow: always 3.' });
        const names = ['Text', 'Background', 'Border'];
        for (let i = 0; i < count && r.room >= 4 && i < 16; i++) r.color(names[i] ?? `Color ${i + 1}`, `rgColor[${i}]`, 'One of the chart’s own colors.');
        return plural(count, 'color');
    },
    4189: (r) => {
        r.bits(
            'Options',
            'fSmoothedLine, f3DBubbles, fArShadow',
            2,
            [
                [0, 1, 'Smooth lines', 'fSmoothedLine', 'The lines are drawn as curves.'],
                [1, 1, '3D bubbles', 'f3DBubbles', 'The bubbles are drawn to look round.'],
                [2, 1, 'Shadows', 'fArShadow', 'It has a shadow.'],
            ],
            'How the series is drawn.'
        );
    },
    4191: (r) => {
        const base = r.pick('Base', 'riser', 1, { 0: 'Square', 1: 'Round' }, 'The shape of the bars’ base.');
        const top = r.pick('Top', 'taper', 1, { 0: 'Straight', 1: 'To a point', 2: 'To a point at the greatest value' }, 'How the bars narrow from base to tip.');
        return base ? (top ? 'Cone' : 'Cylinder') : top ? 'Pyramid' : 'Box';
    },
    4192: (r, book) => {
        r.u16('Width at first', 'dmixBasis', { note: 'How wide the chart was when the font was set, in twips.' });
        r.u16('Height at first', 'dmiyBasis', { note: 'How high the chart was, in twips.' });
        r.twips('Font’s height at first', 'twpHeightBasis', 'How big the font was.');
        r.pick('Scaled by', 'scab', 2, { 0: 'The chart area', 1: 'The plot area' }, 'What the chart’s text grows and shrinks with.');
        return fontName(book, r.fontIndex('Font', 'ifnt', 'Which of the workbook’s fonts.'));
    },
    4194: (r) => {
        const units = { 0: 'Days', 1: 'Months', 2: 'Years' };
        r.u16('Least', 'catMin', { note: 'The first date, as a day number.' });
        r.u16('Greatest', 'catMax', { note: 'The last date, as a day number.' });
        r.u16('Between major marks', 'catMajor', { note: 'How far apart the major tick marks are, in the major unit.' });
        r.pick('Major unit', 'duMajor', 2, units, 'What the major marks are counted in.');
        r.u16('Between minor marks', 'catMinor', { note: 'How far apart the minor tick marks are, in the minor unit.' });
        r.pick('Minor unit', 'duMinor', 2, units, 'What the minor marks are counted in.');
        r.pick('Base unit', 'duBase', 2, units, 'The least step between dates.');
        r.u16('Other axis crosses at', 'catCrossDate', { note: 'The date, as a day number.' });
        const v = r.bits(
            'Options',
            'fAutoMin to fAutoDate',
            2,
            [
                [0, 1, 'Automatic least', 'fAutoMin', 'Excel picks the first date.'],
                [1, 1, 'Automatic greatest', 'fAutoMax', 'Excel picks the last date.'],
                [2, 1, 'Automatic major marks', 'fAutoMajor', 'Excel picks how far apart the major marks are.'],
                [3, 1, 'Automatic minor marks', 'fAutoMinor', 'Excel picks how far apart the minor marks are.'],
                [4, 1, 'Dates', 'fDateAxis', 'It’s laid out by date; otherwise, by category.'],
                [5, 1, 'Automatic base unit', 'fAutoBase', 'Excel picks the base unit.'],
                [6, 1, 'Automatic crossing', 'fAutoCross', 'Excel picks where the other axis crosses.'],
                [7, 1, 'Dates found by Excel', 'fAutoDate', 'Excel found the categories are dates, and made the axis a date axis.'],
            ],
            'Which of the values before it Excel picks.'
        );
        return bitsOf(v, 4, 1) ? 'By date' : 'By category';
    },
    4196: (r) => {
        const x = r.fixedPoint('Across', 'dxPlotGrowth', 'How many times wider.');
        return `${rounded(x, 2)} × ${rounded(r.fixedPoint('Down', 'dyPlotGrowth', 'How many times higher.'), 2)}`;
    },
    4197: choice('Which data', 'numIndex', { 1: 'Values', 2: 'Categories', 3: 'Bubble sizes' }),
};
