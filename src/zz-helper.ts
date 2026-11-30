import { detect } from './formats/index';
export async function parseFile(data: Uint8Array, name: string, find: (n: string) => { data: Uint8Array; source: string }[]) {
    const f = detect(data, name);
    const p = await f.load();
    return p.parse(data, { name, names: [], find });
}
