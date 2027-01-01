import { SIGNATURE } from './segments';

/** JBIG2: 97, “JB2”, and CR LF, Ctrl-Z, LF (T.88 section D.4.1). */
export const sniffJbig2 = (data: Uint8Array): boolean => data.length > 12 && SIGNATURE.every((b, i) => data[i] === b);
