import { bytesLabel, field } from '../core/bytes';
import { FieldReader } from '../core/field-reader';
import { refPackHeader, unRefPack } from '../core/refpack';
import { stepBudget, stepFields } from '../core/steps';
import { refPackSteps } from './refpack-steps';
import { sniffRefPack, wrapping } from './refpack-sniff';
import type { FormatParser } from '../core/types';
import { detect, extensionOf } from './index';

/**
 * A file packed whole with RefPack (see src/core/refpack.ts), under the name of what it holds, as Red Alert 3 keeps most
 * of its files in its BIG archives; or with Generals' wrapping, "EAR" and a NUL, then the unpacked size (little-endian),
 * then the RefPack stream, as Generals packs its maps. Generals' wrapping is as EA's released source reads it
 * (CompressionManager.cpp, GPL 3).
 */

const KINDS: Record<number, string> = { 0x10fb: '3-byte size', 0x11fb: 'Two 3-byte sizes, packed then unpacked', 0x90fb: '4-byte size', 0x91fb: 'Two 4-byte sizes, packed then unpacked' };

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
        const wrap = new FieldReader(data, 0);
        if (w.ear) {
            wrap.push(field('Mark', 0, 4, 'EAR', 'Always “EAR” and a zero: Generals’ mark for a file packed with RefPack.'));
            wrap.at = 4;
            wrap.u32('Size', undefined, { note: 'How big the file is unpacked. Little-endian, unlike the packed data’s own.', show: bytesLabel });
        }
        const r = new FieldReader(data, w.start);
        const width = header.type & 0x8000 ? 4 : 3;
        const kind = r.push(field('Kind', w.start, 2, KINDS[header.type], 'What the header has: 0x10FB, and two bits that change it.', 'type', `0x${header.type.toString(16).toUpperCase()}`));
        kind.children = [
            field('Sizes in 4 bytes', w.start, 1, header.type & 0x8000 ? 'Yes' : 'No', 'For files of 16 MB and more. The sizes are in 3 bytes otherwise.', 'bit 15', header.type >>> 15),
            field('Packed size given', w.start, 1, header.type & 0x100 ? 'Yes' : 'No', 'Whether the packed size comes before the unpacked one.', 'bit 8', (header.type >>> 8) & 1),
        ];
        r.at += 2;
        if (header.packed !== null) r.big('Packed size', undefined, width, { note: 'How many bytes the packed data takes. Big-endian.', show: bytesLabel });
        r.big('Size', 'ulen', width, { note: 'How big the file is unpacked. Big-endian.', show: bytesLabel });
        return {
            title: w.ear ? 'RefPack-packed file (Generals’ “EAR”)' : 'RefPack-packed file (EA)',
            summary: [
                ['Packed', bytesLabel(data.length)],
                ['Unpacked', bytesLabel(result.data.length)],
                ['Holds', inner.id === 'raw' ? 'Unrecognized data' : inner.name],
            ],
            fields: [
                ...(w.ear ? [{ ...field('Wrapping', 0, 8, 'EAR', 'What Generals puts before a packed file, so it can tell one.'), children: wrap.fields }] : []),
                { ...field('Header', w.start, header.start - w.start, bytesLabel(header.size), 'How the data is packed, and how big it is unpacked.'), children: r.fields },
                {
                    ...field(
                        'Packed data',
                        header.start,
                        result.read - header.start,
                        bytesLabel(result.read - header.start),
                        'Commands, one after another: each gives a few bytes as they are, then says to copy some from what’s already unpacked. The last one ends the file.'
                    ),
                    children: stepFields(data, header.start, result.read, header.size, stepBudget(), refPackSteps, Infinity),
                },
            ],
            entries: [{ name, label: name, offset: header.start, size: result.data.length, data: result.data, meta: { Packed: bytesLabel(result.read - header.start) } }],
            // Past the end command is nothing the stream has; the usual checks look at it.
            end: result.read,
            warnings,
        };
    },
};

export default parser;
