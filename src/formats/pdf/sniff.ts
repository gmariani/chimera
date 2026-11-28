/**
 * PDF: "%PDF-" and a version digit, at the start or anywhere in the first 1,024 bytes, since Acrobat reads past
 * whatever is in front of it (the PDF Reference's implementation note 13). Other formats are tried first, so a file
 * that's something else with a PDF tucked in its start (a polyglot) opens as that, with the PDF found after.
 */
export function sniffPdf(data: Uint8Array): boolean {
    const end = Math.min(data.length - 6, 1024);
    for (let i = 0; i <= end; i++)
        if (data[i] === 0x25 && data[i + 1] === 0x50 && data[i + 2] === 0x44 && data[i + 3] === 0x46 && data[i + 4] === 0x2d && data[i + 5] >= 0x31 && data[i + 5] <= 0x39) return true;
    return false;
}
