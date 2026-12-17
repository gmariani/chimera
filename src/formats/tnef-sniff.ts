/** TNEF's signature, 78 9F 3E 22, then after the 2-byte key, an attribute's level: 1 for the message, 2 for an attachment. */
export function sniffTnef(d: Uint8Array): boolean {
    return d.length >= 7 && d[0] === 0x78 && d[1] === 0x9f && d[2] === 0x3e && d[3] === 0x22 && (d[6] === 1 || d[6] === 2);
}
