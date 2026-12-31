import type { DocumentStyle } from '../core/types';

/** Fonts programs asked Windows for, and ones a browser is likely to have that look like them. */
const SUBSTITUTES: Record<string, string> = {
    helv: 'Arial, Helvetica',
    helvetica: 'Helvetica, Arial',
    'ms sans serif': "'Microsoft Sans Serif', Tahoma, Arial",
    'tms rmn': "'Times New Roman', Times",
    'ms serif': "'Times New Roman', Times",
    times: "'Times New Roman', Times",
    courier: "'Courier New', Courier",
    system: 'Tahoma, Arial',
    calibri: 'Carlito, Arial',
    'calibri light': 'Carlito, Arial',
    aptos: 'Carlito, Arial',
    'aptos display': 'Carlito, Arial',
    cambria: 'Caladea, Georgia',
    'ms shell dlg': "'Microsoft Sans Serif', Tahoma, Arial",
    'ms shell dlg 2': 'Tahoma, Arial',
};

/** A font a file names, as CSS's list of families: itself, one like it, and its kind. */
export function fontFamily(name: string | undefined, family: DocumentStyle['family']): string {
    // Quotes and backslashes would end the name early, or change what's after it.
    const face = name?.replace(/['"\\\n\r\f\0]/g, '').trim();
    return [face && `'${face}'`, face && SUBSTITUTES[face.toLowerCase()], family ?? 'sans-serif'].filter(Boolean).join(', ');
}
