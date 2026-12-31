import { n, plural } from '../../core/field-reader';
import type { Relationship } from './package';

/** What a Word document or an Excel sheet holds that other programs open, and what's known to be done with it. */

export interface EmbeddedObject {
    /** The program it's for, by the name Windows has for it ("Equation.3"). */
    program: string;
    linked: boolean;
    target?: Relationship;
}

const HARMFUL = [
    [
        /^Equation\.3$/i,
        (program: string) =>
            `an Equation Editor 3.0 equation, which ${program} started when it was opened: the editor had flaws (CVE-2017-11882, CVE-2018-0802) that exploit documents use to run code, and Microsoft took it out of Office in 2018`,
    ],
    [/^Package$/i, () => 'a file of any kind, put in the document as an icon: Windows opens it, or runs it, when the icon is opened. Open it under Contents to see what it is'],
] as const;

/** `controls` are the ActiveX controls' names. */
export function embedded(objects: readonly EmbeddedObject[], controls: readonly string[], program: string): { summary: [string, string][]; warnings: string[] } {
    const summary: [string, string][] = [];
    const warnings: string[] = [];
    if (objects.length) {
        const kinds = new Map<string, number>();
        for (const o of objects) kinds.set(o.program || '(no program)', (kinds.get(o.program || '(no program)') ?? 0) + 1);
        const list = [...kinds].slice(0, 8).map(([k, c]) => (c > 1 ? `${k} × ${n(c)}` : k));
        summary.push(['Embedded objects', `${n(objects.length)} (${list.join(', ')}${kinds.size > 8 ? '…' : ''})`]);
    }
    for (const [kind, what] of HARMFUL) {
        const list = objects.filter((o) => kind.test(o.program));
        if (list.length)
            warnings.push(
                `${list.length === 1 ? 'An embedded object' : `${n(list.length)} embedded objects`} (${list
                    .slice(0, 3)
                    .map((o) => o.target?.part?.name ?? o.target?.target ?? 'not in the file')
                    .join(', ')}) ${list.length === 1 ? 'is' : 'are each'} ${what(program)}.`
            );
    }
    if (controls.length)
        warnings.push(
            `It has ${plural(controls.length, 'ActiveX control')}${controls.some(Boolean) ? ` (${controls.filter(Boolean).slice(0, 5).join(', ')})` : ''}: small programs ${program} starts when it shows them, after asking.`
        );
    return { summary, warnings };
}
