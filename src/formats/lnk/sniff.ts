/** A Windows shortcut (.lnk): a 76-byte header that says so, then its class ID, 00021401-0000-0000-C000-000000000046. */
const CLSID = [0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];

export function sniffLnk(data: Uint8Array): boolean {
    return data.length >= 76 && data[0] === 0x4c && data[1] === 0 && data[2] === 0 && data[3] === 0 && CLSID.every((b, i) => data[4 + i] === b);
}
