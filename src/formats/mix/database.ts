import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { XCC_SIGNATURE, readLocalMixDatabase } from './names';

const GAMES: Record<number, string> = { 0: 'Tiberian Dawn', 1: 'Red Alert', 2: 'Tiberian Sun' };

/**
 * XCC's "local mix database.dat": the names of the files in the MIX it sits
 * in, added by XCC Mixer so the archive can be browsed by name. A 52-byte
 * header, then NUL-terminated names. The fields' names are XCC's own source's
 * (t_xcc_header and t_xcc_lmd_header in its misc/cc_structures.h,
 * https://github.com/OlafvdSpek/xcc, GPL 3).
 */
const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const names = readLocalMixDatabase(data);
        if (!names) throw new Error("It doesn't start with XCC's signature.");
        let at = 52;
        const entries = new Listed('More names', undefined, { fields: 5_000, files: 5_000 });
        for (const name of names) {
            entries.add(
                field(`Name ${entries.fields.length + 1}`, at, name.length + 1, name, 'The name of a file in the MIX, ending in a zero. XCC works out its ID from it.', undefined, name),
                () => []
            );
            at += name.length + 1;
        }
        const r = new FieldReader(data, 0);
        r.push(field('Signature', 0, 32, XCC_SIGNATURE, `Always “${XCC_SIGNATURE}”, then the same eight bytes, the last of them 0.`, 'id'));
        r.at = 32;
        r.u32('Size', 'size', { note: 'How big this list is, header and all.', show: bytesLabel });
        r.u32('Kind', 'type', { note: 'Which of XCC’s files this is: 0 for a local mix database.', show: (v) => (v ? n(v) : 'Local mix database') });
        r.u32('Version', 'version', { note: 'The version of XCC’s files: 0.' });
        r.u32('Game', 'game', { note: 'Which game’s way of turning names into IDs the MIX uses.', show: (v) => GAMES[v] ?? n(v) });
        r.u32('Names', 'c_fnames', { note: 'How many names follow.' });
        // What a reader relies on, as Mixtool checks it: its size field is the file's, and its count the names in it.
        const warnings: string[] = [];
        if (b.u32(32) !== data.length) warnings.push(`Its header says it’s ${bytesLabel(b.u32(32))}, but it’s ${bytesLabel(data.length)}.`);
        if (b.u32(48) !== names.length) warnings.push(`Its header says it has ${b.u32(48).toLocaleString('en-US')} names, but ${names.length.toLocaleString('en-US')} are in it.`);

        return {
            title: 'File names (XCC local mix database)',
            summary: [
                ['Names', String(names.length)],
                ['Written by', 'XCC Mixer'],
            ],
            fields: [
                { ...field('Header', 0, 52, `${n(names.length)} names`, 'Whose list this is, and how many names it has.', 't_xcc_header, t_xcc_lmd_header'), children: r.fields },
                { ...field('Names', 52, at - 52, `${n(names.length)} names`, 'The names of the files in the MIX, which itself keeps only numbers made from them.'), children: entries.fields },
            ],
            preview: { kind: 'text', text: names.join('\n') },
            warnings,
        };
    },
};

export default parser;
