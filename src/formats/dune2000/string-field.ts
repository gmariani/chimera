import { glimpse, plural, type FieldReader } from '../../core/field-reader';

/**
 * A string of Dune 2000's UI files, as fields: its length in 16 bits, then its text and the NUL that ends it. The names
 * are .chimera's: OpenD2K, whose readers say what the files hold, doesn't name their parts.
 */
export function stringFields(r: FieldReader, name: string, note: string): string {
    const length = r.u16At(r.at);
    r.u16(`${name}’s length`, undefined, { show: (v) => plural(v, 'byte'), note: 'How many bytes the text after it takes, with the 0 that ends it.' });
    const end = r.at + length;
    const at = r.at;
    const text = r.string(name, undefined, end, note);
    // The text to its first NUL; what's past that inside its length is never shown.
    r.bytes('Never shown', undefined, end - r.at, 'What’s after the 0 that ends the text. The game never gets to it.');
    const f = r.fields.find((x) => x.offset === at && x.name === name);
    if (f?.value) f.value = glimpse(f.value, 200);
    return text;
}
