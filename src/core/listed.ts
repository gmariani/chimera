import { field } from './bytes';
import { Budget } from './field-reader';
import type { Field } from './types';

/**
 * An archive's files as fields: each with its parts while there's room, then each by itself, then, when `rest` names
 * them, the ones left as one field. That needs them to lie one after another, as a directory's entries do.
 */
export class Listed {
    fields: Field[] = [];
    private budget = new Budget();
    private more: Field | null = null;
    private left = 0;

    constructor(
        private rest: string | null,
        private term?: string,
        private most = { fields: 20_000, files: 3_000 }
    ) {
        this.budget.left = most.fields;
    }

    /** What's left for another list that shares its room. */
    get spare(): { fields: number; files: number } {
        return { fields: Math.max(0, this.budget.left), files: Math.max(0, this.most.files - this.fields.length) };
    }

    add(whole: Field, parts: () => Field[]): void {
        if (this.fields.length >= this.most.files && this.rest) {
            if (!this.more) this.fields.push((this.more = field(this.rest, whole.offset, 0, '', 'More of the same: an archive this big has more than are shown one by one.', this.term)));
            this.more.length = whole.offset + whole.length - this.more.offset;
            this.more.value = `${(++this.left).toLocaleString('en-US')} more`;
            return;
        }
        if (this.budget.open) {
            const inside = parts();
            if (inside.length) whole.children = inside;
            this.budget.take(whole);
        } else whole.note = `${whole.note ?? ''} Its parts aren’t shown: the archive has too many files to show them all.`.trim();
        this.fields.push(whole);
    }
}
