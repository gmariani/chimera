import { type BitPart, FieldReader, glimpse, n, numberText, quoted } from '../../core/field-reader';
import type { RecordKind } from './ppt-records';
import {
    ANIMATED_KINDS,
    BEHAVIOR_PROPERTIES,
    BUILD_KINDS,
    CHART_PARTS,
    CONDITIONS,
    DIAGRAM_BUILDS,
    FILLS,
    MODIFIERS,
    NODE_KINDS,
    NODE_PROPERTIES,
    PARAGRAPH_BUILDS,
    RESTARTS,
    SCHEME_COLORS,
    TARGETS,
    TARGET_SOURCES,
    TRIGGERS,
    TRIGGER_OBJECTS,
    VALUE_KINDS,
} from './ppt-names';

/**
 * Animations as PowerPoint 2002 and later keep them ([MS-PPT] 2.8): a tree of time nodes, each saying when it starts and
 * ends and what it does, like the timing part of SMIL. The outermost is the slide's whole timing, and in it are the main
 * sequence, what each click starts, each effect, and at last the behaviors, which change one property of one shape.
 */

/** Containers whose records' instances say what they are. */
const NODE_LIST = 0xf13d;
const STRING_LIST = 0xf13e;
const BEHAVIOR = 0xf12a;

const time = (v: number) => (v === -1 ? 'No end' : v < 1000 && v > -1000 ? `${n(v)} ms` : `${numberText(v / 1000)} seconds`);
const set = (shift: number, name: string, term: string): BitPart => [shift, 1, name, term, 'It was set on purpose; without it, the usual value is used.'];
const SET_NOTE = 'Which of the values count. The others keep their usual value.';
const flags = (r: FieldReader, term: string, parts: BitPart[], note = SET_NOTE) => r.bits('What’s set', term, 4, parts, note);

/** A value of one of four kinds, after a byte that says which. */
function variant(r: FieldReader, end: number, name: string, note: string, term?: string, words?: Record<number, string>): string {
    const kind = r.pick('Kind of value', 'type', 1, VALUE_KINDS, 'What the value is.');
    if (kind === 0) return r.yes(name, term ?? 'boolValue', 1, note) ? 'Yes' : 'No';
    if (kind === 1) {
        const show = (v: number) => (words ? (words[v] ?? `Unknown (${n(v)})`) : n(v));
        return show(r.i32(name, term ?? 'intValue', { note, show }));
    }
    if (kind === 2) return numberText(Number(r.f32(name, term ?? 'floatValue', { note }).toPrecision(6)));
    if (kind === 3) return quoted(glimpse(r.utf16(name, term ?? 'stringValue', Math.max(0, end - r.at) >> 1, note).replace(/\0.*$/s, '')));
    return 'Unknown';
}

const lower = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);

/** What a loose value in a behavior is, by the behavior it's in and its instance. */
const VALUES: Record<number, Record<number, [name: string, term: string, note: string]>> = {
    0xf12b: {
        1: ['Changes by', 'varBy', 'How much the property changes.'],
        2: ['Starts from', 'varFrom', 'The property’s value at the start.'],
        3: ['Ends at', 'varTo', 'The property’s value at the end.'],
    },
    0xf12d: {
        1: ['Effect', 'varType', 'Which effect it is, and its variant: “wipe(left)”.'],
        2: ['How far', 'varProgress', 'How much of the effect has passed, from 0 to 1, where it stops.'],
        3: ['Versions that run it', 'varRuntimeContext', 'Which versions of PowerPoint can run it. It’s no longer used.'],
    },
    0xf12e: { 1: ['Path', 'varPath', 'The way the shape goes, as commands: M moves, L draws a line, C a curve, Z closes it. In widths and heights of the slide.'] },
    0xf131: { 1: ['Value', 'varTo', 'What the property is set to.'] },
    0xf132: { 1: ['Command', 'varCommand', 'What the target is told to do, such as “play” or a number of an object’s action.'] },
    0xf13f: {
        0: ['Value', 'varValue', 'The property’s value at that time.'],
        1: ['Formula', 'varFormula', 'A formula for the value: $ is the time from 0 to 1, and #ppt_x and others are the shape’s own place and size.'],
    },
};

const XY = 'In widths or heights of the slide.';
/** Two numbers each, across and down, for how much, from where and to where. */
const pairs = (r: FieldReader, by: string, from: string, to: string, note: string) => {
    for (const [name, term] of [
        [`${by}, across`, 'fXBy'],
        [`${by}, down`, 'fYBy'],
        [`${from}, across`, 'fXFrom'],
        [`${from}, down`, 'fYFrom'],
        [`${to}, across`, 'fXTo'],
        [`${to}, down`, 'fYTo'],
    ])
        r.f32(name, term, { note });
};
const BY_FROM_TO = [set(0, 'Changes by', 'fByPropertyUsed'), set(1, 'Starts from', 'fFromPropertyUsed'), set(2, 'Ends at', 'fToPropertyUsed')];

/** A color in an animation: which way it's given, then three numbers. */
function animatedColor(r: FieldReader, name: string, term: string, note: string, by: boolean): void {
    r.group(
        name,
        term,
        () => {
            const model = r.pick('Given as', 'model', 4, { 0: 'Red, green and blue', 1: 'Hue, saturation and lightness', 2: 'One of the slide’s colors' }, 'How the three numbers after are read.');
            if (model === 2) {
                const i = r.u32('Which color', 'index', { note: 'One of the 8 colors of the slide’s scheme.', show: (v) => SCHEME_COLORS[v] ?? n(v) });
                r.u32('Reserved', 'reserved1', { note: 'Always 0.' });
                r.u32('Reserved', 'reserved2', { note: 'Always 0.' });
                return SCHEME_COLORS[i] ?? n(i);
            }
            const parts = model === 1 ? ['hue', 'saturation', 'luminance'] : ['red', 'green', 'blue'];
            return parts.map((p) => n(r.i32(p[0].toUpperCase() + p.slice(1), p, { note: by ? 'How much it changes, from -255 to 255.' : 'From 0 to 255.' }))).join(', ');
        },
        note
    );
}

const target = (r: FieldReader): string => {
    const kind = r.pick('Applies to', 'type', 4, TARGETS, 'What the animation changes, or watches.');
    if (kind === 1) return TARGETS[1];
    const source = r.pick('Found by', 'refType', 4, TARGET_SOURCES, 'Whether the next number is a shape’s or a sound’s.');
    const id = r.u32(source === 2 ? 'Sound' : 'Shape', source === 2 ? 'soundIdRef' : 'shapeIdRef', {
        note: source === 2 ? 'Which of the presentation’s sounds.' : 'Which shape on the slide, by its number.',
    });
    if (kind === 5) {
        r.pick('Part of the chart', 'data1', 4, CHART_PARTS, 'How the chart is taken apart.');
        r.i32('Which one', 'data2', { note: 'Which of its parts, counting from 1; 0 is the background.' });
    } else {
        r.i32('From character', 'data1', { note: 'Where the text starts, when it’s part of a shape’s text.' });
        r.i32('To character', 'data2', { note: 'Where the text ends, when it’s part of a shape’s text.' });
    }
    return `${TARGETS[kind] ?? 'Unknown'}: ${source === 2 ? 'sound' : 'shape'} ${n(id)}`;
};

export const ANIMATIONS: Record<number, RecordKind> = {
    0x2b00: [
        'HashCode10Atom',
        'Animations’ check',
        'A number made from the slide’s animations, to tell whether an older version of PowerPoint changed them.',
        (r) => {
            r.u32('Check', 'hash', { note: 'The number.', hex: true });
        },
    ],
    0x2b02: ['BuildListContainer', 'Builds', 'Which shapes appear in steps, and how.'],
    0x2b03: [
        'BuildAtom',
        'Build',
        'Which shape is taken apart, and into what.',
        (r) => {
            const kind = r.pick('Kind', 'buildType', 4, BUILD_KINDS, 'What’s taken apart.');
            r.u32('Build’s number', 'buildId', { note: 'Its number, that time nodes name it by.' });
            const shape = r.u32('Shape', 'shapeIdRef', { note: 'Which shape on the slide, by its number.' });
            r.yes('Expanded', 'fExpanded', 1, 'Whether its steps are kept as time nodes.');
            r.yes('Shown expanded', 'fUIExpanded', 1, 'Whether the author sees its steps listed.');
            r.u16('Unused', 'unused', { note: 'Ignored.' });
            return `${BUILD_KINDS[kind] ?? 'Unknown'}, shape ${n(shape)}`;
        },
    ],
    0x2b04: ['ChartBuildContainer', 'Chart’s build', 'How a chart appears in steps.'],
    0x2b05: [
        'ChartBuildAtom',
        'Chart’s steps',
        'What each step shows of the chart.',
        (r) => {
            const kind = r.pick('Steps', 'chartBuild', 4, CHART_PARTS, 'What each step shows.');
            r.yes('Background too', 'fAnimBackground', 1, 'Whether the background has a step of its own.');
            r.bytes('Unused', 'unused', 3, 'Ignored.');
            return CHART_PARTS[kind];
        },
    ],
    0x2b06: ['DiagramBuildContainer', 'Diagram’s build', 'How a diagram appears in steps.'],
    0x2b07: ['DiagramBuildAtom', 'Diagram’s steps', 'What each step shows of the diagram.', (r) => DIAGRAM_BUILDS[r.pick('Steps', 'diagramBuild', 4, DIAGRAM_BUILDS, 'What each step shows.')]],
    0x2b08: ['ParaBuildContainer', 'Text’s build', 'How a shape’s text appears in steps.'],
    0x2b09: [
        'ParaBuildAtom',
        'Text’s steps',
        'What each step shows of the text.',
        (r) => {
            const kind = r.pick('Steps', 'paraBuild', 4, PARAGRAPH_BUILDS, 'What each step shows.');
            r.u32('Down to level', 'buildLevel', { note: 'Paragraphs down to this level have steps of their own.' });
            r.yes('Shape too', 'fAnimBackground', 1, 'Whether the shape itself is animated.');
            r.yes('Last to first', 'fReverse', 1, 'Whether it goes from the last paragraph to the first.');
            r.yes('Shape’s part set by hand', 'fUserSetAnimBackground', 1, 'Whether the author chose whether the shape is animated.');
            r.yes('By itself', 'fAutomatic', 1, 'Whether each step follows the one before without a click.');
            r.u32('Waits', 'delayTime', { note: 'How long to wait between steps, in milliseconds.', show: time });
            return PARAGRAPH_BUILDS[kind];
        },
    ],
    0x2b0a: ['LevelInfoAtom', 'Level', 'Which level of paragraphs the time node after is for.', (r) => `Level ${n(r.u32('Level', 'level', { note: 'The level, counting from 1.' }))}`],
    0xf125: ['TimeConditionContainer', 'Condition', 'When a time node starts or ends.', (_r, _d, c) => CONDITIONS[c.instance]],
    0xf127: [
        'TimeNodeAtom',
        'Timing',
        'What kind of node it is, how long it takes, and what happens after.',
        (r) => {
            const f = r.u32At(r.at + 28);
            r.u32('Reserved', 'reserved1', { note: 'Always 0.' });
            r.pick('Can restart', 'restart', 4, RESTARTS, 'Whether it can run again.');
            const kind = r.pick('Kind', 'type', 4, NODE_KINDS, 'How what’s in it runs.');
            r.pick('After its end', 'fill', 4, FILLS, 'What becomes of what it changed.');
            r.u32('Reserved', 'reserved2', { note: 'Always 0.' });
            r.u8('Reserved', 'reserved3', { note: 'Always 0.' });
            r.bytes('Unused', 'unused', 3, 'Ignored.');
            const long = r.i32('Takes', 'duration', { note: 'How long it runs, in milliseconds. -1 when it has no end of its own.', show: time });
            flags(r, 'fFillProperty to fDurationProperty', [
                set(0, 'After its end', 'fFillProperty'),
                set(1, 'Can restart', 'fRestartProperty'),
                set(3, 'Kind', 'fGroupingTypeProperty'),
                set(4, 'Takes', 'fDurationProperty'),
            ]);
            return `${(NODE_KINDS[kind] ?? 'Unknown').split(':')[0]}${f & 16 ? `, ${lower(time(long))}` : ''}`;
        },
    ],
    0xf128: [
        'TimeConditionAtom',
        'Event',
        'What has to happen.',
        (r) => {
            const what = r.pick('Watches', 'triggerObject', 4, TRIGGER_OBJECTS, 'What the event happens to.');
            const event = r.pick('Event', 'triggerEvent', 4, TRIGGERS, 'What has to happen.');
            r.u32('Time node', 'id', { note: 'Which time node, when it watches one.' });
            const delay = r.i32('Then waits', 'delay', { note: 'How long after the event, in milliseconds.', show: time });
            return [event ? TRIGGERS[event] : what ? TRIGGER_OBJECTS[what] : '', delay ? (delay === -1 ? 'never by itself' : `after ${time(delay)}`) : ''].filter(Boolean).join(', ') || 'At once';
        },
    ],
    0xf129: [
        'TimeModifierAtom',
        'Timing’s change',
        'Something that changes how the node’s time passes.',
        (r) => {
            const kind = r.pick('Changes', 'type', 4, MODIFIERS, 'What the value is.');
            const v = r.u32At(r.at);
            const f = new DataView(r.data.buffer, r.data.byteOffset);
            const value = r.at + 4 <= r.data.length ? f.getFloat32(r.at, true) : 0;
            // The specification calls it an unsigned integer. Real files have a floating-point number: 1 or 0.5.
            r.f32('Value', 'value', { note: 'How many times, when it repeats; for the speed, speeding up and slowing down, a share of 1.' });
            return `${MODIFIERS[kind] ?? 'Unknown'}: ${v === 0 ? 0 : numberText(Number(value.toPrecision(6)))}`;
        },
    ],
    0xf12a: ['TimeBehaviorContainer', 'Behavior’s target', 'What the behavior changes, and on what.'],
    0xf12b: ['TimeAnimateBehaviorContainer', 'Property’s change', 'Changes one of the target’s properties, such as its place or its size.'],
    0xf12c: ['TimeColorBehaviorContainer', 'Color’s change', 'Changes one of the target’s colors.'],
    0xf12d: ['TimeEffectBehaviorContainer', 'Effect', 'Shows or hides the target with an effect, such as a wipe or a fade.'],
    0xf12e: ['TimeMotionBehaviorContainer', 'Motion', 'Moves the target along a path.'],
    0xf12f: ['TimeRotationBehaviorContainer', 'Turn', 'Turns the target.'],
    0xf130: ['TimeScaleBehaviorContainer', 'Change of size', 'Makes the target larger or smaller.'],
    0xf131: ['TimeSetBehaviorContainer', 'Property set', 'Sets one of the target’s properties at once, such as whether it’s visible.'],
    0xf132: ['TimeCommandBehaviorContainer', 'Command', 'Tells the target to do something, such as to play.'],
    0xf133: [
        'TimeBehaviorAtom',
        'How it’s applied',
        'How the changed value goes with the property’s own.',
        (r) => {
            flags(r, 'fAdditivePropertyUsed, fAttributeNamesPropertyUsed', [set(0, 'With its own value', 'fAdditivePropertyUsed'), set(2, 'Properties’ names', 'fAttributeNamesPropertyUsed')]);
            const add = r.pick('With its own value', 'behaviorAdditive', 4, { 0: 'Replaces it', 1: 'Is added to it' }, 'What becomes of the value the property had.');
            r.pick('When it repeats', 'behaviorAccumulate', 4, { 0: 'Starts over' }, 'Whether repeats build on each other. Always 0: they don’t.');
            r.pick('Changes', 'behaviorTransform', 4, { 0: 'The property' }, 'What’s changed. Always 0: the property.');
            return add ? 'Added to its own value' : 'In place of its own value';
        },
    ],
    0xf134: [
        'TimeAnimateBehaviorAtom',
        'How it changes',
        'How the property gets from one value to the next.',
        (r) => {
            const MODES = { 0: 'In jumps', 1: 'Evenly', 2: 'By a formula' };
            const mode = r.pick('Changes', 'calcMode', 4, MODES, 'How it gets from one value to the next.') as 0;
            flags(r, 'fByPropertyUsed to fValueTypePropertyUsed', [
                ...BY_FROM_TO,
                set(3, 'How it changes', 'fCalcModePropertyUsed'),
                set(4, 'List of values', 'fAnimationValuesPropertyUsed'),
                set(5, 'Kind of property', 'fValueTypePropertyUsed'),
            ]);
            r.pick('Kind of property', 'valueType', 4, ANIMATED_KINDS, 'What the property’s value is.');
            return MODES[mode];
        },
    ],
    0xf135: [
        'TimeColorBehaviorAtom',
        'Colors',
        'How the color changes.',
        (r) => {
            flags(r, 'TimeColorBehaviorPropertyUsedFlag', [...BY_FROM_TO, set(3, 'Colors change by', 'fColorSpacePropertyUsed'), set(4, 'Around the color wheel', 'fDirectionPropertyUsed')]);
            animatedColor(r, 'Changes by', 'colorBy', 'How much the color changes.', true);
            animatedColor(r, 'Starts from', 'colorFrom', 'The color at the start.', false);
            animatedColor(r, 'Ends at', 'colorTo', 'The color at the end.', false);
        },
    ],
    0xf136: [
        'TimeEffectBehaviorAtom',
        'Shows or hides',
        'Whether the effect shows the target or hides it.',
        (r) => {
            flags(r, 'fTransitionPropertyUsed to fRuntimeContextObsolete', [
                set(0, 'Shows or hides', 'fTransitionPropertyUsed'),
                set(1, 'Effect', 'fTypePropertyUsed'),
                set(2, 'How far', 'fProgressPropertyUsed'),
                set(3, 'Versions that run it', 'fRuntimeContextObsolete'),
            ]);
            const out = r.pick('Shows or hides', 'effectTransition', 4, { 0: 'Shows it', 1: 'Hides it' }, 'Which way the effect goes.');
            return out ? 'Hides it' : 'Shows it';
        },
    ],
    0xf137: [
        'TimeMotionBehaviorAtom',
        'Movement',
        'Where the target goes, when it has no path.',
        (r) => {
            flags(r, 'fByPropertyUsed to fPointsTypesPropertyUsed', [
                ...BY_FROM_TO,
                set(3, 'Measured from', 'fOriginPropertyUsed'),
                set(4, 'Path', 'fPathPropertyUsed'),
                set(6, 'Path’s angle', 'fEditRotationPropertyUsed'),
                set(7, 'Path’s points', 'fPointsTypesPropertyUsed'),
            ]);
            pairs(r, 'Moves by', 'Starts at', 'Ends at', XY);
            r.pick('Measured from', 'behaviorOrigin', 4, { 0: 'The slide’s top left corner', 1: 'The slide’s top left corner', 2: 'The target’s center' }, 'Where the path starts from.');
        },
    ],
    0xf138: [
        'TimeRotationBehaviorAtom',
        'Angles',
        'How far the target turns.',
        (r) => {
            flags(r, 'fByPropertyUsed to fDirectionPropertyUsed', [...BY_FROM_TO, set(3, 'Direction', 'fDirectionPropertyUsed')]);
            const show = (v: number) => `${numberText(Number(v.toPrecision(6)))}°`;
            const by = r.f32('Turns by', 'fBy', { note: 'In degrees.', show });
            r.f32('Starts from', 'fFrom', { note: 'In degrees.', show });
            r.f32('Ends at', 'fTo', { note: 'In degrees.', show });
            const back = r.pick('Direction', 'rotationDirection', 4, { 0: 'Clockwise', 1: 'Counterclockwise' }, 'Which way it turns.');
            return `${show(by)}, ${back ? 'counterclockwise' : 'clockwise'}`;
        },
    ],
    0xf139: [
        'TimeScaleBehaviorAtom',
        'Sizes',
        'How much larger or smaller the target gets.',
        (r) => {
            flags(r, 'fByPropertyUsed to fZoomContentsUsed', [...BY_FROM_TO, set(3, 'Contents too', 'fZoomContentsUsed')]);
            pairs(r, 'Changes by', 'Starts at', 'Ends at', 'As a percentage of its size.');
            r.yes('Contents too', 'fZoomContents', 1, 'Whether what’s in it changes size as well.');
            r.bytes('Unused', 'unused', 3, 'Ignored.');
        },
    ],
    0xf13a: [
        'TimeSetBehaviorAtom',
        'What’s set',
        'What kind of value the property is set to.',
        (r) => {
            flags(r, 'fToPropertyUsed, fValueTypePropertyUsed', [set(0, 'Value', 'fToPropertyUsed'), set(1, 'Kind of property', 'fValueTypePropertyUsed')]);
            return ANIMATED_KINDS[r.pick('Kind of property', 'valueType', 4, ANIMATED_KINDS, 'What the property’s value is.')];
        },
    ],
    0xf13b: [
        'TimeCommandBehaviorAtom',
        'Kind of command',
        'How the command is given.',
        (r) => {
            const KINDS: Record<number, string> = { 0: 'An event', 1: 'A call', 2: 'An embedded object’s action' };
            flags(r, 'fTypePropertyUsed, fCommandPropertyUsed', [set(0, 'Kind of command', 'fTypePropertyUsed'), set(1, 'Command', 'fCommandPropertyUsed')]);
            return KINDS[r.pick('Kind of command', 'commandBehaviorType', 4, KINDS, 'How the command is given.')];
        },
    ],
    0xf13c: ['ClientVisualElementContainer', 'Target', 'What on the slide it’s about.'],
    0xf13d: ['TimePropertyList4TimeNodeContainer', 'Properties', 'More about the node, each a number or a text with its meaning in its instance.'],
    0xf13e: ['TimeStringListContainer', 'Properties it changes', 'The names of the properties, such as ppt_x, the shape’s place across.'],
    0xf13f: ['TimeAnimationValueListContainer', 'Values along the way', 'The property’s values at certain times: a time, then the value then.'],
    0xf140: [
        'TimeIterateDataAtom',
        'Part by part',
        'Whether the text is animated word by word or letter by letter.',
        (r) => {
            const PARTS = { 0: 'All at once', 1: 'By word', 2: 'By letter' };
            r.u32('Between parts', 'iterateInterval', { note: 'How long from one part to the next: milliseconds, or tenths of a percent of the animation’s time.' });
            const kind = r.pick('Parts', 'iterateType', 4, PARTS, 'What’s animated at a time.') as 0;
            r.pick('Order', 'iterateDirection', 4, { 0: 'Last to first', 1: 'First to last' }, 'Which part goes first.');
            r.pick('Time is in', 'iterateIntervalType', 4, { 0: 'Milliseconds', 1: 'Tenths of a percent' }, 'What the time between parts is counted in.');
            flags(r, 'fIterateDirectionPropertyUsed to fIterateIntervalTypePropertyUsed', [
                set(0, 'Order', 'fIterateDirectionPropertyUsed'),
                set(1, 'Parts', 'fIterateTypePropertyUsed'),
                set(2, 'Between parts', 'fIterateIntervalPropertyUsed'),
                set(3, 'Time is in', 'fIterateIntervalTypePropertyUsed'),
            ]);
            return PARTS[kind];
        },
    ],
    0xf141: [
        'TimeSequenceDataAtom',
        'Sequence',
        'How a sequence goes from one part to the next.',
        (r) => {
            const together = r.pick('Next can start', 'concurrency', 4, { 0: 'When this one ends', 1: 'While this one runs' }, 'When the next part can start.');
            r.pick('Going on', 'nextAction', 4, { 0: 'Leaves this one as it is', 1: 'Skips to this one’s end' }, 'What happens to the running part when the show goes on.');
            r.pick('Going back', 'previousAction', 4, { 0: 'Leaves this one as it is', 1: 'Goes back past parts that start by themselves' }, 'What happens when the show goes back.');
            r.u32('Reserved', 'reserved1', { note: 'Always 0.' });
            flags(r, 'fConcurrencyPropertyUsed to fPreviousActionPropertyUsed', [
                set(0, 'Next can start', 'fConcurrencyPropertyUsed'),
                set(1, 'Going on', 'fNextActionPropertyUsed'),
                set(2, 'Going back', 'fPreviousActionPropertyUsed'),
            ]);
            return together ? 'The next can start while this one runs' : 'One at a time';
        },
    ],
    0xf142: [
        'TimeVariant',
        'Value',
        'A value whose meaning its instance gives, by the record it’s in.',
        (r, deck, c) => {
            const parent = deck.path[deck.path.length - 1];
            if (parent === STRING_LIST)
                return variant(r, c.end, 'Property', 'The property’s name: ppt_x and ppt_y are the shape’s place, ppt_w and ppt_h its size, style.visibility whether it’s seen.');
            const listed = parent === NODE_LIST ? (deck.path[deck.path.length - 2] === BEHAVIOR ? BEHAVIOR_PROPERTIES : NODE_PROPERTIES)[c.instance] : undefined;
            const [name, term, note, words] = listed ?? VALUES[parent]?.[c.instance] ?? ['Value', undefined, 'The value.'];
            c.rename(name, term);
            return variant(r, c.end, name, note, undefined, words as Record<number, string> | undefined);
        },
    ],
    0xf143: [
        'TimeAnimationValueAtom',
        'Time',
        'When the value after it holds.',
        (r) => `${numberText(r.i32('Time', 'time', { note: 'How much of the animation has passed, in tenths of a percent.', show: (v) => `${numberText(v / 10)}%` }) / 10)}%`,
    ],
    0xf144: ['ExtTimeNodeContainer', 'Time node', 'One step of the slide’s animations, or several with steps of their own.'],
    0xf145: ['SubEffectContainer', 'Node that goes with it', 'A time node that runs with the one it’s in, such as a sound or a change after the effect.'],
    0x2afb: ['VisualShapeAtom', 'What it’s about', 'A shape on the slide, a part of one, or a sound.', target],
    0x2b01: ['VisualPageAtom', 'What it’s about', 'The slide itself.', target],
};
