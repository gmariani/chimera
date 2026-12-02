/** RTF: "{\rt". Word reads no more of the header than that, and opens "{\rtfX…" or "{\rt…" as RTF too. */
export function sniffRtf(data: Uint8Array): boolean {
    return data.length >= 5 && data[0] === 0x7b && data[1] === 0x5c && data[2] === 0x72 && data[3] === 0x74;
}
