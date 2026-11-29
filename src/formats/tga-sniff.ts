/**
 * Truevision TGA pictures have no signature at their start, so they're told by a header that holds together: an image
 * type TGA has (1 to 3, or 9 to 11 run-length encoded), a color map where the type needs one and a pixel size the type
 * allows, and then either TGA 2.0's footer ("TRUEVISION-XFILE") at the end, or exactly as many bytes as the pixels
 * take (uncompressed), or run-length packets that make up the picture inside the file (compressed). Without one of
 * those, a few bytes of anything could pass for a header.
 */
export function sniffTga(data: Uint8Array): boolean {
    return tgaShape(data) !== null;
}

export interface TgaShape {
    idLength: number;
    mapType: number;
    type: number;
    mapFirst: number;
    mapLength: number;
    mapBits: number;
    width: number;
    height: number;
    bits: number;
    descriptor: number;
    /** Where the pixels start, and whether TGA 2.0's footer is at the end. */
    pixelsAt: number;
    footer: boolean;
}

const FOOTER = 'TRUEVISION-XFILE.\0';

export function hasFooter(data: Uint8Array): boolean {
    if (data.length < 18 + 26) return false;
    for (let i = 0; i < 18; i++) if (data[data.length - 18 + i] !== FOOTER.charCodeAt(i)) return false;
    return true;
}

/** The header, when it holds together as a TGA's; null when it doesn't. */
export function tgaShape(data: Uint8Array): TgaShape | null {
    if (data.length < 18) return null;
    const u16 = (at: number) => data[at] | (data[at + 1] << 8);
    const [idLength, mapType, type] = [data[0], data[1], data[2]];
    const [mapFirst, mapLength, mapBits] = [u16(3), u16(5), data[7]];
    const [width, height, bits, descriptor] = [u16(12), u16(14), data[16], data[17]];
    const base = type & 7;
    if (![1, 2, 3].includes(base) || (type !== base && type !== base + 8)) return null;
    if (mapType > 1 || (base === 1 && mapType !== 1)) return null;
    if (mapType === 1 && (![15, 16, 24, 32].includes(mapBits) || mapLength === 0)) return null;
    if (!width || !height || descriptor & 0xc0) return null;
    if (base === 1 ? ![8, 16].includes(bits) : base === 3 ? ![8, 16].includes(bits) : ![15, 16, 24, 32].includes(bits)) return null;
    const pixelsAt = 18 + idLength + (mapType ? mapLength * Math.ceil(mapBits / 8) : 0);
    if (pixelsAt > data.length) return null;
    const footer = hasFooter(data);
    const shape = { idLength, mapType, type, mapFirst, mapLength, mapBits, width, height, bits, descriptor, pixelsAt, footer };
    if (footer) return shape;
    const bytes = Math.ceil(bits / 8);
    const pixels = width * height;
    if (type === base) return pixelsAt + pixels * bytes === data.length ? shape : null;
    // Run-length packets: they must make up the picture within the file.
    let at = pixelsAt;
    for (let done = 0; done < pixels;) {
        if (at >= data.length) return null;
        const head = data[at++];
        const count = (head & 0x7f) + 1;
        at += head & 0x80 ? bytes : count * bytes;
        done += count;
    }
    return at <= data.length ? shape : null;
}
