/** A Flash shared object: a tag of type 2 with a 32-bit length (00 BF), then "TCSO". */
export function sniffSol(data: Uint8Array): boolean {
    return data.length >= 16 && data[0] === 0x00 && data[1] === 0xbf && data[6] === 0x54 && data[7] === 0x43 && data[8] === 0x53 && data[9] === 0x4f;
}
