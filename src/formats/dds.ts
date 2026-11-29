import { bytesLabel, field } from '../core/bytes';
import { checkPixels, pixelBuffer } from '../core/limits';
import type { Field, FormatParser, Preview } from '../core/types';
import { BLOCK_BYTES, decodeBlocks, type BlockFormat } from './dds-blocks';

/**
 * DirectDraw Surfaces (.dds): Direct3D's texture files, from DirectX 7 (1999) on, and what the C&C Remastered
 * Collection keeps nearly all its art in (DXT1 and DXT5, with mipmaps). "DDS ", a 124-byte header (the size, which of
 * its fields count, the size of the picture and how many mipmaps, the pixel format, what kind of surface it is), and for
 * formats the old header can't name, a 20-byte DX10 header with a DXGI format. Then the surfaces: each mipmap level,
 * the largest first, halving down to 1 × 1; for a cube map, that for each of its six faces; for an array, for each
 * texture; for a volume, each level's slices.
 *
 * As Microsoft documents it: "DDS" and its DDS_HEADER, DDS_PIXELFORMAT and DDS_HEADER_DXT10 pages
 * (https://learn.microsoft.com/windows/win32/direct3ddds/dx-graphics-dds-pguide), and the DXGI_FORMAT enumeration.
 * Drawn here: the block-compressed formats BC1 to BC5 (DXT1 to DXT5, ATI1, ATI2) and uncompressed pixels of up to 32
 * bits by their masks or DXGI format; others (BC6H, BC7, floating point, video formats) are named, laid out, and not
 * drawn.
 */

const MAGIC = 0x20534444;
/** Surfaces listed in the structure, at most. */
const MOST_SURFACES = 256;

/** DDS_PIXELFORMAT's flags. */
const PF = { ALPHAPIXELS: 0x1, ALPHA: 0x2, FOURCC: 0x4, RGB: 0x40, YUV: 0x200, LUMINANCE: 0x20000 };
/** DDS_HEADER's flags (each says a field counts), and dwCaps2's. */
const FLAGS: [number, string][] = [
    [0x1, 'caps'],
    [0x2, 'height'],
    [0x4, 'width'],
    [0x8, 'pitch'],
    [0x1000, 'pixel format'],
    [0x20000, 'mipmap count'],
    [0x80000, 'linear size'],
    [0x800000, 'depth'],
];
const CUBE_FACES: [number, string][] = [
    [0x400, '+X'],
    [0x800, '−X'],
    [0x1000, '+Y'],
    [0x2000, '−Y'],
    [0x4000, '+Z'],
    [0x8000, '−Z'],
];

/** DXGI_FORMAT, by number. */
const DXGI: Record<number, string> = {
    0: 'UNKNOWN', 1: 'R32G32B32A32_TYPELESS', 2: 'R32G32B32A32_FLOAT', 3: 'R32G32B32A32_UINT', 4: 'R32G32B32A32_SINT', 5: 'R32G32B32_TYPELESS', 6: 'R32G32B32_FLOAT', 7: 'R32G32B32_UINT', 8: 'R32G32B32_SINT',
    9: 'R16G16B16A16_TYPELESS', 10: 'R16G16B16A16_FLOAT', 11: 'R16G16B16A16_UNORM', 12: 'R16G16B16A16_UINT', 13: 'R16G16B16A16_SNORM', 14: 'R16G16B16A16_SINT', 15: 'R32G32_TYPELESS', 16: 'R32G32_FLOAT',
    17: 'R32G32_UINT', 18: 'R32G32_SINT', 19: 'R32G8X24_TYPELESS', 20: 'D32_FLOAT_S8X24_UINT', 21: 'R32_FLOAT_X8X24_TYPELESS', 22: 'X32_TYPELESS_G8X24_UINT', 23: 'R10G10B10A2_TYPELESS', 24: 'R10G10B10A2_UNORM',
    25: 'R10G10B10A2_UINT', 26: 'R11G11B10_FLOAT', 27: 'R8G8B8A8_TYPELESS', 28: 'R8G8B8A8_UNORM', 29: 'R8G8B8A8_UNORM_SRGB', 30: 'R8G8B8A8_UINT', 31: 'R8G8B8A8_SNORM', 32: 'R8G8B8A8_SINT', 33: 'R16G16_TYPELESS',
    34: 'R16G16_FLOAT', 35: 'R16G16_UNORM', 36: 'R16G16_UINT', 37: 'R16G16_SNORM', 38: 'R16G16_SINT', 39: 'R32_TYPELESS', 40: 'D32_FLOAT', 41: 'R32_FLOAT', 42: 'R32_UINT', 43: 'R32_SINT', 44: 'R24G8_TYPELESS',
    45: 'D24_UNORM_S8_UINT', 46: 'R24_UNORM_X8_TYPELESS', 47: 'X24_TYPELESS_G8_UINT', 48: 'R8G8_TYPELESS', 49: 'R8G8_UNORM', 50: 'R8G8_UINT', 51: 'R8G8_SNORM', 52: 'R8G8_SINT', 53: 'R16_TYPELESS', 54: 'R16_FLOAT',
    55: 'D16_UNORM', 56: 'R16_UNORM', 57: 'R16_UINT', 58: 'R16_SNORM', 59: 'R16_SINT', 60: 'R8_TYPELESS', 61: 'R8_UNORM', 62: 'R8_UINT', 63: 'R8_SNORM', 64: 'R8_SINT', 65: 'A8_UNORM', 66: 'R1_UNORM',
    67: 'R9G9B9E5_SHAREDEXP', 68: 'R8G8_B8G8_UNORM', 69: 'G8R8_G8B8_UNORM', 70: 'BC1_TYPELESS', 71: 'BC1_UNORM', 72: 'BC1_UNORM_SRGB', 73: 'BC2_TYPELESS', 74: 'BC2_UNORM', 75: 'BC2_UNORM_SRGB', 76: 'BC3_TYPELESS',
    77: 'BC3_UNORM', 78: 'BC3_UNORM_SRGB', 79: 'BC4_TYPELESS', 80: 'BC4_UNORM', 81: 'BC4_SNORM', 82: 'BC5_TYPELESS', 83: 'BC5_UNORM', 84: 'BC5_SNORM', 85: 'B5G6R5_UNORM', 86: 'B5G5R5A1_UNORM', 87: 'B8G8R8A8_UNORM',
    88: 'B8G8R8X8_UNORM', 89: 'R10G10B10_XR_BIAS_A2_UNORM', 90: 'B8G8R8A8_TYPELESS', 91: 'B8G8R8A8_UNORM_SRGB', 92: 'B8G8R8X8_TYPELESS', 93: 'B8G8R8X8_UNORM_SRGB', 94: 'BC6H_TYPELESS', 95: 'BC6H_UF16', 96: 'BC6H_SF16',
    97: 'BC7_TYPELESS', 98: 'BC7_UNORM', 99: 'BC7_UNORM_SRGB', 100: 'AYUV', 101: 'Y410', 102: 'Y416', 103: 'NV12', 104: 'P010', 105: 'P016', 106: '420_OPAQUE', 107: 'YUY2', 108: 'Y210', 109: 'Y216', 110: 'NV11',
    111: 'AI44', 112: 'IA44', 113: 'P8', 114: 'A8P8', 115: 'B4G4R4A4_UNORM', 130: 'P208', 131: 'V208', 132: 'V408',
}; // prettier-ignore

/** Bits a pixel for the DXGI formats laid out pixel by pixel (the block and video formats aren't). */
function dxgiBits(f: number): number | null {
    if (f >= 1 && f <= 4) return 128;
    if (f >= 5 && f <= 8) return 96;
    if (f >= 9 && f <= 22) return 64;
    if ((f >= 23 && f <= 47) || (f >= 67 && f <= 69) || (f >= 87 && f <= 93)) return 32;
    if ((f >= 48 && f <= 59) || f === 85 || f === 86 || f === 115) return 16;
    if (f >= 60 && f <= 65) return 8;
    if (f === 66) return 1;
    return null;
}

/** The block formats, by DXGI format and by the old header's FourCC. */
const DXGI_BLOCKS: Record<number, BlockFormat | 'BC6H' | 'BC7'> = {
    70: 'BC1', 71: 'BC1', 72: 'BC1', 73: 'BC2', 74: 'BC2', 75: 'BC2', 76: 'BC3', 77: 'BC3', 78: 'BC3', 79: 'BC4', 80: 'BC4', 81: 'BC4S', 82: 'BC5', 83: 'BC5', 84: 'BC5S', 94: 'BC6H', 95: 'BC6H', 96: 'BC6H', 97: 'BC7', 98: 'BC7', 99: 'BC7',
}; // prettier-ignore
const FOURCC_BLOCKS: Record<string, BlockFormat> = { DXT1: 'BC1', DXT2: 'BC2', DXT3: 'BC2', DXT4: 'BC3', DXT5: 'BC3', ATI1: 'BC4', BC4U: 'BC4', BC4S: 'BC4S', ATI2: 'BC5', BC5U: 'BC5', BC5S: 'BC5S' };
/** FourCCs that are Direct3D 9's D3DFORMAT numbers, and the bits a pixel each takes. */
const D3DFMT: Record<number, [string, number]> = {
    36: ['A16B16G16R16', 64], 110: ['Q16W16V16U16', 64], 111: ['R16F', 16], 112: ['G16R16F', 32], 113: ['A16B16G16R16F', 64], 114: ['R32F', 32], 115: ['G32R32F', 64], 116: ['A32B32G32R32F', 128], 117: ['CxV8U8', 16],
}; // prettier-ignore
/** Packed 4:2:2 video FourCCs: two pixels in four bytes. */
const PACKED = new Set(['RGBG', 'GRGB', 'YUY2', 'UYVY']);

/** How the pixels are stored: in blocks, or each pixel a number of bits, with how to read one when it's drawn here. */
type Encoding =
    { kind: 'blocks'; format: BlockFormat | 'BC6H' | 'BC7'; bytes: number } | { kind: 'pixels'; bits: number; read?: (word: number, out: Uint8Array, at: number) => void } | { kind: 'unknown' };

/** Reads a pixel by its masks: each channel's bits, scaled to 8. A channel with no mask is 0, or 255 for alpha. */
function byMasks(r: number, g: number, b: number, a: number, luminance: boolean) {
    const channel = (mask: number) => {
        if (!mask) return null;
        const shift = 31 - Math.clz32(mask & -mask);
        const max = mask >>> shift;
        return (v: number) => Math.round((((v & mask) >>> shift) * 255) / max);
    };
    const [cr, cg, cb, ca] = [channel(r >>> 0), channel(g >>> 0), channel(b >>> 0), channel(a >>> 0)];
    return (v: number, out: Uint8Array, at: number) => {
        const red = cr ? cr(v) : 0;
        out[at] = red;
        out[at + 1] = luminance ? red : cg ? cg(v) : 0;
        out[at + 2] = luminance ? red : cb ? cb(v) : 0;
        out[at + 3] = ca ? ca(v) : 255;
    };
}

/** The DXGI formats drawn pixel by pixel, as masks over the pixel's little-endian bits. */
const DXGI_MASKS: Record<number, [number, number, number, number, boolean?]> = {
    27: [0xff, 0xff00, 0xff0000, 0xff000000], 28: [0xff, 0xff00, 0xff0000, 0xff000000], 29: [0xff, 0xff00, 0xff0000, 0xff000000], 30: [0xff, 0xff00, 0xff0000, 0xff000000],
    87: [0xff0000, 0xff00, 0xff, 0xff000000], 90: [0xff0000, 0xff00, 0xff, 0xff000000], 91: [0xff0000, 0xff00, 0xff, 0xff000000],
    88: [0xff0000, 0xff00, 0xff, 0], 92: [0xff0000, 0xff00, 0xff, 0], 93: [0xff0000, 0xff00, 0xff, 0],
    24: [0x3ff, 0xffc00, 0x3ff00000, 0xc0000000], 49: [0xff, 0xff00, 0, 0], 60: [0xff, 0, 0, 0, true], 61: [0xff, 0, 0, 0, true], 62: [0xff, 0, 0, 0, true], 65: [0, 0, 0, 0xff],
    85: [0xf800, 0x7e0, 0x1f, 0], 86: [0x7c00, 0x3e0, 0x1f, 0x8000], 115: [0xf00, 0xf0, 0xf, 0xf000],
}; // prettier-ignore

const n = (v: number) => v.toLocaleString('en-US');

const parser: FormatParser = {
    parse(data) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u32 = (at: number) => (at + 4 <= data.length ? view.getUint32(at, true) : 0);
        if (data.length < 128 || u32(0) !== MAGIC) throw new Error('This isn’t a DDS: it doesn’t start with “DDS ” and a whole header.');
        const warnings: string[] = [];
        const headerSize = u32(4);
        if (headerSize !== 124) throw new Error(`This isn’t a DDS: its header says it’s ${n(headerSize)} bytes, not 124.`);
        const flags = u32(8);
        const height = u32(12);
        const width = u32(16);
        const pitch = u32(20);
        const depthField = u32(24);
        const mipField = u32(28);
        const pfSize = u32(76);
        const pfFlags = u32(80);
        const fourCC = String.fromCharCode(...data.subarray(84, 88));
        const fourCCNumber = u32(84);
        const rgbBits = u32(88);
        const masks = [u32(92), u32(96), u32(100), u32(104)];
        const caps = u32(108);
        const caps2 = u32(112);
        if (pfSize !== 32) warnings.push(`Its pixel format says it’s ${n(pfSize)} bytes, not 32.`);
        checkPixels(width, height, 'The texture');
        if (!width || !height) throw new Error(`This isn’t a DDS a texture can be: it’s ${n(width)} × ${n(height)}.`);

        // The DX10 header, when the old one says "DX10".
        const dx10 = pfFlags & PF.FOURCC && fourCC === 'DX10';
        let dxgi = 0;
        let dimension = 3;
        let arraySize = 1;
        let cubeDx10 = false;
        if (dx10) {
            if (data.length < 148) throw new Error('Its header says a DX10 header follows, but the file ends first.');
            dxgi = u32(128);
            dimension = u32(132);
            cubeDx10 = (u32(136) & 4) !== 0;
            arraySize = u32(140);
            if (!DXGI[dxgi]) warnings.push(`Its DXGI format is ${dxgi}, which isn’t one Direct3D has.`);
            if (![2, 3, 4].includes(dimension)) warnings.push(`Its resource dimension is ${dimension}, which isn’t a texture’s (2 to 4: 1D, 2D, 3D).`);
            if (arraySize < 1) {
                warnings.push(`Its array size is ${arraySize}: it should be at least 1, and is taken as 1.`);
                arraySize = 1;
            }
        }
        const dataStart = dx10 ? 148 : 128;

        // How the pixels are stored.
        let encoding: Encoding;
        let formatName: string;
        if (dx10) {
            const block = DXGI_BLOCKS[dxgi];
            const bits = dxgiBits(dxgi);
            const m = DXGI_MASKS[dxgi];
            formatName = `DXGI_FORMAT_${DXGI[dxgi] ?? dxgi}`;
            encoding = block
                ? { kind: 'blocks', format: block, bytes: block === 'BC6H' || block === 'BC7' ? 16 : BLOCK_BYTES[block] }
                : bits
                  ? { kind: 'pixels', bits, read: m ? byMasks(m[0], m[1], m[2], m[3], !!m[4]) : undefined }
                  : { kind: 'unknown' };
        } else if (pfFlags & PF.FOURCC) {
            const block = FOURCC_BLOCKS[fourCC];
            const d3d = D3DFMT[fourCCNumber];
            formatName = d3d ? `D3DFMT_${d3d[0]}` : /^[\x20-\x7e]{4}$/.test(fourCC) ? fourCC : `FourCC 0x${fourCCNumber.toString(16)}`;
            encoding = block
                ? { kind: 'blocks', format: block, bytes: BLOCK_BYTES[block] }
                : d3d
                  ? { kind: 'pixels', bits: d3d[1] }
                  : PACKED.has(fourCC)
                    ? { kind: 'pixels', bits: 16 }
                    : { kind: 'unknown' };
            if (encoding.kind === 'unknown') warnings.push(`Its FourCC is “${fourCC.replace(/[^\x20-\x7e]/g, '·')}”, which isn’t a format Direct3D names.`);
            if (fourCC === 'DXT2' || fourCC === 'DXT4') formatName += ' (its colors premultiplied by alpha)';
        } else if (pfFlags & (PF.RGB | PF.LUMINANCE | PF.ALPHA | PF.YUV)) {
            const luminance = (pfFlags & PF.LUMINANCE) !== 0;
            const alphaOnly = (pfFlags & (PF.RGB | PF.LUMINANCE | PF.YUV)) === 0;
            const [r, g, b, a] = masks;
            const kind = luminance ? 'luminance' : alphaOnly ? 'alpha' : pfFlags & PF.YUV ? 'YUV' : 'RGB';
            formatName = `${rgbBits}-bit ${kind}${pfFlags & PF.ALPHAPIXELS && !alphaOnly ? ' with alpha' : ''}`;
            if (![8, 16, 24, 32].includes(rgbBits)) {
                warnings.push(`Its pixels are said to be ${n(rgbBits)} bits, which DDS doesn’t have (8, 16, 24 or 32).`);
                encoding = { kind: 'unknown' };
            } else
                encoding = {
                    kind: 'pixels',
                    bits: rgbBits,
                    read: pfFlags & PF.YUV ? undefined : byMasks(alphaOnly ? 0 : r, luminance ? 0 : g, luminance ? 0 : b, pfFlags & (PF.ALPHAPIXELS | PF.ALPHA) ? a : 0, luminance),
                };
        } else {
            formatName = 'none given';
            encoding = { kind: 'unknown' };
            warnings.push('Its pixel format says neither a FourCC nor RGB, luminance or alpha masks: what its pixels are can’t be told.');
        }

        // The surfaces: faces (or array textures), then each one's mipmaps, largest first.
        const cubeOld = (caps2 & 0x200) !== 0;
        const faceNames = cubeOld ? CUBE_FACES.filter(([bit]) => caps2 & bit).map(([, name]) => name) : cubeDx10 ? CUBE_FACES.map(([, name]) => name) : [];
        const volume = dx10 ? dimension === 4 : (caps2 & 0x200000) !== 0;
        const depth = volume ? Math.max(1, depthField) : 1;
        const most = 1 + Math.floor(Math.log2(Math.max(width, height, depth)));
        let mips = Math.max(1, mipField);
        if (mips > most) {
            warnings.push(`It says it has ${n(mipField)} mipmap levels, but a ${n(width)} × ${n(height)} texture has at most ${most}.`);
            mips = most;
        }
        const textures = (cubeOld ? 1 : arraySize) * Math.max(1, faceNames.length || (cubeDx10 ? 6 : 1));
        const levelSize = (w: number, h: number, d: number): number | null => {
            if (encoding.kind === 'blocks') return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * encoding.bytes * d;
            if (encoding.kind === 'pixels') return Math.ceil((w * encoding.bits) / 8) * h * d;
            return null;
        };
        const surfaces: { label: string; at: number; size: number; width: number; height: number }[] = [];
        let at = dataStart;
        let laidOut = encoding.kind !== 'unknown';
        for (let t = 0; t < textures && laidOut; t++) {
            const face = faceNames.length ? faceNames[t % faceNames.length] : '';
            const slice = faceNames.length ? Math.floor(t / faceNames.length) : t;
            const name = [textures > (faceNames.length || 1) ? `texture ${slice + 1}` : '', face && `face ${face}`].filter(Boolean).join(', ');
            for (let m = 0; m < mips; m++) {
                const w = Math.max(1, width >> m);
                const h = Math.max(1, height >> m);
                const d = Math.max(1, depth >> m);
                const size = levelSize(w, h, d)!;
                surfaces.push({ label: `${name ? `${name[0].toUpperCase()}${name.slice(1)}, l` : 'L'}evel ${m}`, at, size, width: w, height: h });
                at += size;
                if (at > data.length) {
                    laidOut = false;
                    break;
                }
            }
        }
        // With nothing laid out, the rest is the pixels, in a format whose size isn't known: all of it is the texture's.
        const end = surfaces.length ? Math.min(at, data.length) : data.length;
        // What all of them need, worked out rather than laid out: a crafted array size can be in the billions.
        if (encoding.kind !== 'unknown' && at > data.length) {
            let chain = 0;
            for (let m = 0; m < mips; m++) chain += levelSize(Math.max(1, width >> m), Math.max(1, height >> m), Math.max(1, depth >> m))!;
            warnings.push(`Its surfaces need ${bytesLabel(chain * textures)} after the header, but there are ${bytesLabel(data.length - dataStart)}: it’s been cut short.`);
        }

        // The fields.
        const flagText = (v: number, list: [number, string][]) =>
            list
                .filter(([bit]) => v & bit)
                .map(([, name]) => name)
                .join(', ') || 'none';
        const header: Field[] = [
            field('Size', 4, 4, headerSize, 'Always 124.'),
            field('Flags', 8, 4, flagText(flags, FLAGS), 'Which fields count. Readers don’t rely on these: many writers leave some out.'),
            field('Height', 12, 4, height),
            field('Width', 16, 4, width),
            field('Pitch or linear size', 20, 4, n(pitch), 'Bytes in a row (uncompressed) or in the top level (compressed); often left 0.'),
            field('Depth', 24, 4, depthField, 'Slices, for a volume texture.'),
            field('Mipmap count', 28, 4, mipField, 'Levels, each half the size of the one before, down to 1 × 1.'),
            field('Reserved', 32, 44),
            {
                name: 'Pixel format',
                offset: 76,
                length: 32,
                value: formatName,
                children: [
                    field('Size', 76, 4, pfSize, 'Always 32.'),
                    field('Flags', 80, 4, `0x${pfFlags.toString(16)}`, '1: alpha; 2: alpha only; 4: a FourCC; 0x40: RGB; 0x200: YUV; 0x20000: luminance.'),
                    field('FourCC', 84, 4, pfFlags & PF.FOURCC ? formatName : '(not used)', 'Which compressed or special format, as four letters (or a Direct3D 9 format number).'),
                    field('Bits per pixel', 88, 4, rgbBits),
                    field('Red mask', 92, 4, `0x${masks[0].toString(16)}`),
                    field('Green mask', 96, 4, `0x${masks[1].toString(16)}`),
                    field('Blue mask', 100, 4, `0x${masks[2].toString(16)}`),
                    field('Alpha mask', 104, 4, `0x${masks[3].toString(16)}`),
                ],
            },
            field('Caps', 108, 4, `0x${caps.toString(16)}`, '0x8: more than one surface; 0x1000: a texture; 0x400000: mipmaps.'),
            field(
                'Caps 2',
                112,
                4,
                cubeOld ? `cube map (${faceNames.join(' ') || 'no faces'})` : volume ? 'volume' : `0x${caps2.toString(16)}`,
                '0x200: a cube map, with a bit for each face; 0x200000: a volume.'
            ),
            field('Caps 3 and 4, reserved', 116, 12),
        ];
        const fields: Field[] = [field('Magic', 0, 4, 'DDS'), { name: 'Header', offset: 4, length: 124, value: `${n(width)} × ${n(height)}, ${formatName}`, children: header }];
        if (dx10)
            fields.push({
                name: 'DX10 header',
                offset: 128,
                length: 20,
                children: [
                    field('DXGI format', 128, 4, `${DXGI[dxgi] ?? '?'} (${dxgi})`),
                    field('Dimension', 132, 4, ['', '', '1D', '2D', '3D'][dimension] ?? dimension),
                    field('Flags', 136, 4, cubeDx10 ? 'a cube map' : u32(136), '4: a cube map.'),
                    field('Array size', 140, 4, arraySize, 'Textures in the array (cube maps: sets of six faces).'),
                    field('Alpha mode', 144, 4, ['unknown', 'straight', 'premultiplied', 'opaque', 'custom'][u32(144) & 7] ?? u32(144)),
                ],
            });
        const shown = surfaces.slice(0, MOST_SURFACES).map((s) => field(s.label, s.at, Math.min(s.size, data.length - s.at), `${n(s.width)} × ${n(s.height)}, ${bytesLabel(s.size)}`));
        if (surfaces.length > MOST_SURFACES) {
            const from = surfaces[MOST_SURFACES].at;
            shown.push(field('More surfaces', from, end - from, `${n(surfaces.length - MOST_SURFACES)} more`));
        }
        if (shown.length) fields.push({ name: 'Surfaces', offset: dataStart, length: end - dataStart, value: `${n(surfaces.length)}`, children: shown });
        else if (data.length > dataStart) fields.push(field('Pixel data', dataStart, data.length - dataStart, bytesLabel(data.length - dataStart), 'Its format isn’t one whose size is known here.'));

        // The picture: the top level of the first texture, or of each face.
        const draw = (s: (typeof surfaces)[number]): Uint8Array | null => {
            const rgba = pixelBuffer(s.width, s.height, 4, 'The texture');
            if (encoding.kind === 'blocks') {
                if (encoding.format === 'BC6H' || encoding.format === 'BC7') return null;
                decodeBlocks(encoding.format, data, s.at, s.width, s.height, rgba);
                return rgba;
            }
            if (encoding.kind !== 'pixels' || !encoding.read || encoding.bits > 32) return null;
            const bytes = encoding.bits / 8;
            const row = Math.ceil(s.width * bytes);
            for (let y = 0; y < s.height; y++)
                for (let x = 0; x < s.width; x++) {
                    const p = s.at + y * row + x * bytes;
                    if (p + bytes > data.length) return rgba;
                    let v = 0;
                    for (let k = bytes - 1; k >= 0; k--) v = v * 256 + data[p + k];
                    encoding.read(v, rgba, (y * s.width + x) * 4);
                }
            return rgba;
        };
        let preview: Preview | undefined;
        const tops = surfaces.filter((s) => s.label.endsWith('evel 0'));
        const faces = faceNames.length ? tops.slice(0, faceNames.length) : tops.slice(0, 1);
        const drawn = faces.map((s) => ({ s, rgba: draw(s) })).filter((x): x is { s: (typeof surfaces)[number]; rgba: Uint8Array } => x.rgba !== null);
        if (drawn.length === 1) preview = { kind: 'picture', width: drawn[0].s.width, height: drawn[0].s.height, rgba: drawn[0].rgba };
        else if (drawn.length)
            preview = { kind: 'stack', items: drawn.map(({ s, rgba }) => ({ title: s.label.replace(/, level 0$/, ''), preview: { kind: 'picture', width: s.width, height: s.height, rgba } })) };
        const notDrawn = surfaces.length && !drawn.length ? `${formatName} isn’t drawn here` : '';

        return {
            title: `Texture (DDS${encoding.kind === 'blocks' ? `, ${encoding.format}` : ''})`,
            summary: [
                ['Size', `${n(width)} × ${n(height)}${volume ? ` × ${n(depth)}` : ''}`],
                ['Format', formatName],
                ['Mipmaps', mips > 1 ? `${mips} levels, down to ${n(Math.max(1, width >> (mips - 1)))} × ${n(Math.max(1, height >> (mips - 1)))}` : 'none'],
                ...(faceNames.length ? [['Cube map', `${faceNames.length} faces: ${faceNames.join(' ')}`] as [string, string]] : []),
                ...(arraySize > 1 ? [['Array', `${n(arraySize)} textures`] as [string, string]] : []),
                ...(notDrawn ? [['Not drawn', notDrawn] as [string, string]] : []),
            ],
            fields,
            preview,
            end,
            warnings,
        };
    },
};

export default parser;
