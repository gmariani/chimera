import { field } from './bytes';
import { Budget } from './field-reader';
import type { Field } from './types';

/** What a list may take: fields in all, and items one by one. Steps of compressed data in them have a budget of their own, and don't count. */
export interface Room {
    fields: number;
    files: number;
    steps?: Budget;
}

/**
 * A long list as fields, such as an archive's files: each with its parts while there's room, then each by itself, then, when `rest` names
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
        private most: Room = { fields: 20_000, files: 3_000 }
    ) {
        this.budget.left = most.fields;
    }

    /** What's left for another list that shares its room. */
    get spare(): Room {
        return { ...this.most, fields: Math.max(0, this.budget.left), files: Math.max(0, this.most.files - this.fields.length) };
    }

    add(whole: Field, parts: () => Field[]): void {
        if (this.fields.length >= this.most.files && this.rest) {
            if (!this.more) this.fields.push((this.more = field(this.rest, whole.offset, 0, '', 'More of the same: there are too many to show one by one.', this.term)));
            this.more.length = whole.offset + whole.length - this.more.offset;
            this.more.value = `${(++this.left).toLocaleString('en-US')} more`;
            return;
        }
        if (this.budget.open) {
            const before = this.most.steps?.left ?? 0;
            const inside = parts();
            if (inside.length) whole.children = inside;
            this.budget.take(whole);
            this.budget.left += before - (this.most.steps?.left ?? 0);
        } else whole.note = `${whole.note ?? ''} Its parts aren’t shown: there are too many to show them all.`.trim();
        this.fields.push(whole);
    }
}
