/** Windows' font character sets (a font's CharSet, RTF's \fcharset) and the code page each one's text is in ([MS-WMF] 2.3.3.5). */
export const CHARSETS: Record<number, number> = {
    77: 10000,
    128: 932,
    129: 949,
    130: 1361,
    134: 936,
    136: 950,
    161: 1253,
    162: 1254,
    163: 1258,
    177: 1255,
    178: 1256,
    186: 1257,
    204: 1251,
    222: 874,
    238: 1250,
    255: 437,
};
