import { bytesLabel, field } from '../core/bytes';
import { refPackHeader, unRefPack } from '../core/refpack';
import { sniffRefPack, wrapping } from './refpack-sniff';
import type { Field, FormatParser } from '../core/types';
import { detect, extensionOf } from './index';

/**
 * A file packed whole with RefPack (see src/core/refpack.ts), under the name of what it holds, as Red Alert 3 keeps most
 * of its files in its BIG archives; or with Generals' wrapping, "EAR" and a NUL, then the unpacked size (little-endian),
 * then the RefPack stream, as Generals packs its maps. Generals' wrapping is as EA's released source reads it
 * (CompressionManager.cpp, GPL 3).
 */

const KINDS: Record<number, string> = { 0x10fb: '3-byte size', 0x11fb: '3-byte sizes, packed then unpacked', 0x90fb: '4-byte size', 0x91fb: '4-byte sizes, packed then unpacked' };

const parser: FormatParser = {
    parse(data, context) {
        const w = wrapping(data);
        if (!w || !sniffRefPack(data))
            throw new Error('This isn’t a RefPack-packed file: it has to start with 10 FB (or 11 FB, 90 FB, 91 FB), or “EAR” and a NUL before one, and say a size it could unpack to.');
        const header = refPackHeader(data, w.start)!;
        const result = unRefPack(data, w.start, 1 << 29)!;
        const warnings: string[] = [];
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (w.ear && view.getUint32(4, true) !== header.size)
            warnings.push(`Its wrapping says it unpacks to ${bytesLabel(view.getUint32(4, true))}, but the packed data says ${bytesLabel(header.size)}.`);
        if (!result.ended) warnings.push('The packed data ends without its end command: the file has been cut short, or is damaged.');
        if (result.data.length < header.size) warnings.push(`It unpacks to ${bytesLabel(result.data.length)}, short of the ${bytesLabel(header.size)} its header says.`);
        if (result.overrun)
            warnings.push(`Its commands write ${bytesLabel(result.overrun)} past the ${bytesLabel(header.size)} its header says: a decoder that trusted the header would write past its buffer.`);
        if (result.badRefs)
            warnings.push(
                `It copies from before the start of what it’s unpacked ${result.badRefs.toLocaleString('en-US')} time${result.badRefs === 1 ? '' : 's'}: it’s damaged, or made to trip up a decoder.`
            );
        if (header.packed !== null && header.packed !== data.length - w.start)
            warnings.push(`Its header says it’s ${bytesLabel(header.packed)} packed, but there are ${bytesLabel(data.length - w.start)}.`);

        // It goes by the name of what it holds; with no name, it's named for what that turns out to be.
        const base = context.name?.split(/[\\/]/).at(-1);
        const inner = detect(result.data, base ?? null);
        const name = base ?? `unpacked.${inner.id === 'raw' ? 'bin' : extensionOf(inner)}`;
        const headerFields: Field[] = [
            field('Kind', w.start, 2, `${((header.type >> 8) & 0xff).toString(16).toUpperCase()} FB`, KINDS[header.type]),
            ...(header.packed !== null ? [field('Packed size', w.start + 2, (header.start - w.start - 2) / 2, bytesLabel(header.packed))] : []),
            field('Size', header.packed !== null ? w.start + 2 + (header.start - w.start - 2) / 2 : w.start + 2, header.type & 0x8000 ? 4 : 3, bytesLabel(header.size), 'Unpacked, big-endian.'),
        ];
        return {
            title: w.ear ? 'RefPack-packed file (Generals’ “EAR”)' : 'RefPack-packed file (EA)',
            summary: [
                ['Packed', bytesLabel(data.length)],
                ['Unpacked', bytesLabel(result.data.length)],
                ['Holds', inner.id === 'raw' ? 'Unrecognized data' : inner.name],
            ],
            fields: [
                ...(w.ear
                    ? [
                          {
                              name: 'Wrapping',
                              offset: 0,
                              length: 8,
                              children: [field('Tag', 0, 4, 'EAR', 'Generals’ mark for RefPack.'), field('Unpacked size', 4, 4, bytesLabel(view.getUint32(4, true)), 'Little-endian.')],
                          },
                      ]
                    : []),
                { name: 'Header', offset: w.start, length: header.start - w.start, children: headerFields },
                field('Packed data', header.start, result.read - header.start, bytesLabel(result.read - header.start), `Commands, to ${bytesLabel(result.data.length)}.`),
            ],
            entries: [{ name, label: name, offset: header.start, size: result.data.length, data: result.data, meta: { Packed: bytesLabel(result.read - header.start) } }],
            // Past the end command is nothing the stream has; the usual checks look at it.
            end: result.read,
            warnings,
        };
    },
};

export default parser;
