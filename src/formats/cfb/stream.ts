import { bytesLabel } from '../../core/bytes';
import type { FormatParser } from '../../core/types';
import compound, { type StreamView } from './index';

/**
 * One stream of a compound file, opened from it: PowerPoint's Current User, Word's tables, a message's subject. Such
 * streams lean on each other (a presentation's document says which picture is which in its Pictures stream), so the file
 * it's in is read again, and the stream is shown as that reading explains it, counted from the stream's own first byte.
 */
const parser: FormatParser = {
    parse(data, context) {
        const { inside } = context;
        if (!inside) throw new Error('This is a stream of a compound file, which is read with the rest of it: open the file it’s from.');
        const views = new Map<string, StreamView>();
        const whole = compound.parse(inside.data, { ...context, name: inside.name, label: undefined, password: inside.password, inside: undefined }, { views });
        const view = views.get(inside.entry);
        if (!view || view.data.length !== data.length || view.data.some((v, i) => v !== data[i]))
            throw new Error(`“${inside.name}” has no stream “${inside.entry}” with these bytes that can be explained.`);
        const { layout, items = [], entries = [] } = view;
        return {
            title: `${layout.name}, a stream of “${inside.name}”`,
            summary: [
                ['Stream', inside.entry],
                ['From', whole.title],
                ...(layout.value ? ([['Holds', layout.value]] as [string, string][]) : []),
                ...(layout.note ? ([['What it is', layout.note]] as [string, string][]) : []),
                ...(view.summary ?? []),
                ['Size', bytesLabel(data.length)],
            ],
            fields: layout.fields,
            entries: entries.length ? entries : undefined,
            preview: items.length > 1 ? { kind: 'stack', items } : items[0]?.preview,
            // Each layout marks the whole stream.
            end: data.length,
            warnings: view.warnings ?? [],
            alerts: view.alerts,
        };
    },
};

export default parser;
