/**
 * What tells Dune 2000's small tables (in its DATA\BIN, and UI_DATA) from other bytes of the same length. Each has a
 * fixed length; past that, what each table's values allow. Where nothing in a table's values would tell it apart
 * (VARS.BIN's numbers, TECHPOS.BIN's), the registry knows it by its file name instead.
 */

/** Printable ASCII up to a NUL, then NULs: a fixed-width name as the game's tables have them. */
export function paddedName(data: Uint8Array, at: number, width: number): string | null {
    let s = '';
    let i = 0;
    for (; i < width && data[at + i]; i++) {
        if (data[at + i] < 0x20 || data[at + i] > 0x7e) return null;
        s += String.fromCharCode(data[at + i]);
    }
    for (; i < width; i++) if (data[at + i]) return null;
    return s;
}

export const TILEATR_TILES = 800;

/**
 * TILEATR*.BIN: 800 tiles' attributes, then 800 hints. The bits for what's on a cell while the game runs (its owner,
 * what's on it: bits 0 to 9) are never set in a tile set's, and a hint is -1 or a text's number.
 */
export function sniffTileAttributes(data: Uint8Array): boolean {
    if (data.length !== TILEATR_TILES * 8) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let any = false;
    for (let i = 0; i < TILEATR_TILES; i++) {
        const flags = view.getUint32(i * 4, true);
        if (flags & 0x3ff) return false;
        any ||= flags !== 0;
        const hint = view.getInt32(TILEATR_TILES * 4 + i * 4, true);
        if (hint < -1 || hint > 65535) return false;
    }
    return any;
}

/** SPEED.BIN: 8 × 4 speeds (floats, 0 to 10), 4 names of 32 bytes, then 128 zeros. */
export function sniffSpeed(data: Uint8Array): boolean {
    if (data.length !== 384) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < 32; i++) {
        const v = view.getFloat32(i * 4, true);
        if (!(v >= 0 && v <= 10)) return false;
    }
    for (let i = 0; i < 4; i++) if (!paddedName(data, 128 + i * 32, 32)) return false;
    return data.subarray(256).every((b) => !b);
}

/** ARMOUR.BIN: 30 warheads' damage against 12 armor types, then 30 warhead names and 12 armor names of 50 bytes. */
export const ARMOUR_SIZE = 2702;
export function sniffArmour(data: Uint8Array): boolean {
    if (data.length < ARMOUR_SIZE) return false;
    for (let i = 0; i < 42; i++) if (paddedName(data, 600 + i * 50, 50) === null) return false;
    return data[2700] <= 30 && data[2701] <= 12 && data[2700] > 0 && !!paddedName(data, 600, 50);
}

/** TILEDATA.BIN: 1,000 entries, each kind 0 (a unit), 1 (a misc object), 2 (an explosion), 128 (a building) or 255. */
export function sniffTileData(data: Uint8Array): boolean {
    if (data.length !== 4000) return false;
    let used = 0;
    for (let i = 0; i < 1000; i++) {
        const [side, kind] = [data[i * 4 + 2], data[i * 4 + 3]];
        if (kind === 255) continue;
        if (kind !== 0 && kind !== 1 && kind !== 2 && kind !== 128) return false;
        if (side > 7) return false;
        used++;
    }
    return used > 0;
}

/** BUILEXP.BIN: 100 buildings, 33 bytes each, starting with how many of its 8 animations it uses. */
export function sniffBuildingExplosions(data: Uint8Array): boolean {
    if (data.length !== 3300) return false;
    let any = false;
    for (let i = 0; i < 100; i++) {
        if (data[i * 33] > 8) return false;
        any ||= data[i * 33] > 0;
    }
    return any;
}

/** CIRCLES.BIN: for each sight radius 0 to 7, a square of (2r + 1)² bytes: 0 inside the circle, 0xFF outside. */
export function sniffCircles(data: Uint8Array): boolean {
    if (data.length !== 680) return false;
    let at = 0;
    for (let r = 0; r < 8; r++) {
        const n = 2 * r + 1;
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++) {
                const v = data[at + y * n + x];
                if (v !== 0 && v !== 0xff) return false;
                // Symmetric both ways, as a circle is.
                if (v !== data[at + (n - 1 - y) * n + x] || v !== data[at + y * n + (n - 1 - x)]) return false;
            }
        if (data[at + r * n + r] !== 0) return false;
        at += n * n;
    }
    return true;
}

/** PALETTE.RES: color tables of 256 bytes, the first changing nothing (0, 1, 2 … 255). */
export function sniffPaletteRes(data: Uint8Array): boolean {
    if (data.length < 512 || data.length % 256) return false;
    for (let i = 0; i < 256; i++) if (data[i] !== i) return false;
    return true;
}

/** COLOURS.UIB: a count, then each color's name (a 16-bit length and the name, ending in a NUL) and its 0x00RRGGBB. */
export function uiColours(data: Uint8Array): { at: number; name: string; rgb: number }[] | null {
    if (data.length < 8) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(0, true);
    if (!count || count > (data.length - 4) / 7) return null;
    const out: { at: number; name: string; rgb: number }[] = [];
    let at = 4;
    for (let i = 0; i < count; i++) {
        if (at + 2 > data.length) return null;
        const length = view.getUint16(at, true);
        if (!length || at + 2 + length + 4 > data.length || data[at + 2 + length - 1] !== 0) return null;
        const name = paddedName(data, at + 2, length);
        if (!name) return null;
        out.push({ at, name, rgb: view.getUint32(at + 2 + length, true) });
        at += 2 + length + 4;
    }
    return at === data.length && out.every((c) => c.rgb <= 0xffffff) ? out : null;
}

/** MENUS.UIB: a count, then each menu's name and layout file (each a 16-bit length and text ending in a NUL) and two numbers. */
export function uiMenus(data: Uint8Array): { at: number; name: string; file: string; first: number; second: number }[] | null {
    if (data.length < 8) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(0, true);
    if (!count || count > (data.length - 4) / 12) return null;
    const out: { at: number; name: string; file: string; first: number; second: number }[] = [];
    let at = 4;
    const text = () => {
        if (at + 2 > data.length) return null;
        const length = view.getUint16(at, true);
        if (!length || at + 2 + length > data.length || data[at + 2 + length - 1] !== 0) return null;
        const s = paddedName(data, at + 2, length);
        at += 2 + length;
        return s || null;
    };
    for (let i = 0; i < count; i++) {
        const start = at;
        const name = text();
        const file = name ? text() : null;
        if (!name || !file || at + 8 > data.length) return null;
        out.push({ at: start, name, file, first: view.getUint32(at, true), second: view.getUint32(at + 4, true) });
        at += 8;
    }
    return at === data.length ? out : null;
}

/** CAMPAIGN.UIB: 3 houses × 10 records of 260 bytes, each mission's name a short printable one ("a1v1") or none. */
export const CAMPAIGN_RECORD = 0x104;
export function sniffCampaign(data: Uint8Array): boolean {
    if (data.length !== 3 * 10 * CAMPAIGN_RECORD) return false;
    let named = 0;
    for (let r = 0; r < 30; r++) {
        const p = r * CAMPAIGN_RECORD;
        if (data[p] > 27 || data[p + 1] > 27) return false;
        for (const at of [p + 2, p + 7]) {
            const name = paddedName(data, at, 5);
            if (name === null) return false;
            if (name) named++;
        }
    }
    return named > 0;
}

export const sniffUiColours = (data: Uint8Array): boolean => uiColours(data) !== null;
export const sniffUiMenus = (data: Uint8Array): boolean => uiMenus(data) !== null;
