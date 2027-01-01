/**
 * The encodings of Chinese, Japanese and Korean text a PDF may name without carrying them (ISO 32000-1 table 118):
 * whose collection of characters each is for, and what it is in plain words. Each has a form for text across the page
 * (-H) and one for text down it (-V), but for 83pv-RKSJ, which only goes across.
 */
const NAMED: [collection: string, name: string, what: string][] = [
    ['GB1', 'GB-EUC', 'Simplified Chinese: GB 2312 in EUC'],
    ['GB1', 'GBpc-EUC', 'Simplified Chinese: GB 2312 in EUC, as Mac OS has it'],
    ['GB1', 'GBK-EUC', 'Simplified Chinese: GBK (code page 936)'],
    ['GB1', 'GBKp-EUC', 'Simplified Chinese: GBK, with proportional Latin letters'],
    ['GB1', 'GBK2K', 'Simplified Chinese: GB 18030'],
    ['GB1', 'UniGB-UCS2', 'Simplified Chinese: Unicode (UCS-2)'],
    ['GB1', 'UniGB-UTF16', 'Simplified Chinese: Unicode (UTF-16)'],
    ['CNS1', 'B5pc', 'Traditional Chinese: Big5, as Mac OS has it'],
    ['CNS1', 'HKscs-B5', 'Traditional Chinese: Big5 with Hong Kong’s characters'],
    ['CNS1', 'ETen-B5', 'Traditional Chinese: Big5 with ETen’s characters (code page 950)'],
    ['CNS1', 'ETenms-B5', 'Traditional Chinese: Big5 with ETen’s characters, with proportional Latin letters'],
    ['CNS1', 'CNS-EUC', 'Traditional Chinese: CNS 11643 in EUC'],
    ['CNS1', 'UniCNS-UCS2', 'Traditional Chinese: Unicode (UCS-2)'],
    ['CNS1', 'UniCNS-UTF16', 'Traditional Chinese: Unicode (UTF-16)'],
    ['Japan1', '83pv-RKSJ', 'Japanese: Shift-JIS, as the Mac’s KanjiTalk 6 has it'],
    ['Japan1', '90ms-RKSJ', 'Japanese: Shift-JIS, as Windows has it (code page 932)'],
    ['Japan1', '90msp-RKSJ', 'Japanese: Shift-JIS, as Windows has it, with proportional Latin letters'],
    ['Japan1', '90pv-RKSJ', 'Japanese: Shift-JIS, as the Mac’s KanjiTalk 7 has it'],
    ['Japan1', 'Add-RKSJ', 'Japanese: Shift-JIS with Fujitsu’s characters'],
    ['Japan1', 'EUC', 'Japanese: JIS X 0208 in EUC'],
    ['Japan1', 'Ext-RKSJ', 'Japanese: Shift-JIS with NEC’s characters'],
    ['Japan1', '', 'Japanese: JIS X 0208'],
    ['Japan1', 'UniJIS-UCS2', 'Japanese: Unicode (UCS-2)'],
    ['Japan1', 'UniJIS-UCS2-HW', 'Japanese: Unicode (UCS-2), with half-width Latin letters'],
    ['Japan1', 'UniJIS-UTF16', 'Japanese: Unicode (UTF-16)'],
    ['Korea1', 'KSC-EUC', 'Korean: KS X 1001 in EUC'],
    ['Korea1', 'KSCms-UHC', 'Korean: Unified Hangul Code (code page 949)'],
    ['Korea1', 'KSCms-UHC-HW', 'Korean: Unified Hangul Code, with half-width Latin letters'],
    ['Korea1', 'KSCpc-EUC', 'Korean: KS X 1001 in EUC, as Mac OS has it'],
    ['Korea1', 'UniKS-UCS2', 'Korean: Unicode (UCS-2)'],
    ['Korea1', 'UniKS-UTF16', 'Korean: Unicode (UTF-16)'],
];

export const ENCODING_NAMES: Record<string, { collection: string; what: string }> = Object.fromEntries(
    NAMED.flatMap(([collection, name, what]) =>
        (name === '83pv-RKSJ' ? ['H'] : ['H', 'V']).map((way) => [name ? `${name}-${way}` : way, { collection, what: `${what}, ${way === 'H' ? 'horizontal' : 'vertical'}` }])
    )
);
