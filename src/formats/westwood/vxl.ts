import { laidOut } from '../../core/blocks';
import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser, IndexedImage, ParseContext, VoxelPart } from '../../core/types';
import { Links } from '../links';
import { Ini } from '../ini-sections';
import { decodeVxl, readHva, TAILER, transformFields, type Limb, type Vxl } from './voxel-data';
import { paletteField } from './vga';
import { normalTable } from './voxel-normals';
import { VOXELS_PER_CELL } from './voxel-sprite';
import { maxOf } from '../../core/math';

/**
 * TS and RA2 voxel models (.vxl): units drawn from 3D blocks. A header (with a
 * palette the games ignore; they use the theater's unit palette), a 28-byte
 * header per limb (a part: a body, a turret), the body of voxel data, then a
 * 92-byte tailer per limb with its size, scale, transform and bounds.
 *
 * The animation (.hva) of the same name places and moves the limbs. Tanks keep
 * their turret and barrel in models of their own (htnktur.vxl, htnkbarl.vxl);
 * when those are in an opened archive, they're shown too.
 *
 * The layout is as OpenRA's reader has it
 * (OpenRA.Mods.Cnc/FileFormats/VxlReader.cs, GPL 3:
 * https://github.com/OpenRA/OpenRA): the 802-byte header, the 28-byte limb
 * headers, the spans and the 92-byte tailers. What the voxels and normals mean
 * is from ModEnc's page (https://modenc.renegadeprojects.com/VXL). Checked
 * against TS's and RA2's models. The fields' terms are XCC's names for them
 * (misc/cc_structures.h, GPL 3: https://github.com/OlafvdSpek/xcc).
 */

/** Each limb seen four ways: from above, the front, the side, and from above at an angle as in the game. */
function views(l: Limb): IndexedImage[] {
    const [sx, sy, sz] = l.size;
    const at = (x: number, y: number, z: number) => l.colors[x + sx * (y + sy * z)];
    const ortho = (w: number, h: number, pick: (u: number, v: number) => number): IndexedImage => {
        const pixels = new Uint8Array(w * h);
        for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) pixels[v * w + u] = pick(u, v);
        return { width: w, height: h, pixels };
    };
    const first = (n: number, f: (i: number) => number) => {
        for (let i = 0; i < n; i++) if (f(i)) return f(i);
        return 0;
    };
    const top = ortho(sx, sy, (x, y) => first(sz, (i) => at(x, y, sz - 1 - i)));
    const front = ortho(sx, sz, (x, v) => first(sy, (i) => at(x, sy - 1 - i, sz - 1 - v)));
    const side = ortho(sy, sz, (y, v) => first(sx, (i) => at(sx - 1 - i, y, sz - 1 - v)));
    // Turned 45° and seen from above: each voxel a 2 × 2 block, farthest drawn first.
    const w = (sx + sy) * 2 + 2;
    const h = sx + sy + sz * 2 + 2;
    const pixels = new Uint8Array(w * h);
    for (let s = 0; s < sx + sy + sz; s++) {
        for (let z = 0; z < sz; z++) {
            for (let x = 0; x < sx; x++) {
                const y = s - x - z;
                if (y < 0 || y >= sy) continue;
                const c = at(x, y, z);
                if (!c) continue;
                const u = (x - y + sy) * 2;
                const v = x + y + (sz - 1 - z) * 2;
                for (const [dx, dy] of [
                    [0, 0],
                    [1, 0],
                    [0, 1],
                    [1, 1],
                ])
                    pixels[(v + dy) * w + u + dx] = c;
            }
        }
    }
    return [{ width: w, height: h, pixels }, top, front, side];
}

/** A model's limbs as 3D parts, placed and animated by its .hva when there is one. */
/** Each voxel's normal as x, y, z, from its limb's table. */
function voxelNormals(l: Limb): Float32Array | undefined {
    const table = normalTable(l.normals);
    if (!table.length) return undefined;
    const out = new Float32Array(l.colors.length * 3);
    for (let i = 0; i < l.colors.length; i++) {
        const n = l.normalIndexes[i] * 3;
        if (l.colors[i] && n + 2 < table.length) out.set(table.subarray(n, n + 3), i * 3);
    }
    return out;
}

function parts(file: string, data: Uint8Array, find: ParseContext['find'], links: Links, offset?: [number, number, number]): { parts: VoxelPart[]; frames: number; animated: boolean } {
    const vxl = decodeVxl(data);
    const hvaFile = file.replace(/\.vxl$/i, '.hva');
    const found = find?.(hvaFile).find((c) => readHva(c.data)?.names.length === vxl.limbs.length);
    const hva = found ? readHva(found.data) : null;
    if (found) links.use(hvaFile, found, `Animation of ${file} (places its limbs)`);
    else if (find) links.miss(hvaFile, `Animation of ${file} (places its limbs)`);
    return {
        parts: vxl.limbs.map((l, i) => ({
            name: `${file} › ${l.name}`,
            size: l.size,
            colors: l.colors,
            normals: voxelNormals(l),
            offset,
            min: l.min,
            max: l.max,
            // The animation's translations are in the limb's own units.
            frames: hva
                ? Array.from({ length: hva.frames }, (_, f) => {
                      const m = hva.matrices.slice((f * hva.names.length + i) * 12, (f * hva.names.length + i + 1) * 12);
                      for (const t of [3, 7, 11]) m[t] *= l.scale;
                      return m;
                  })
                : [],
        })),
        frames: hva?.frames ?? 1,
        animated: hva !== null,
    };
}

/** One part's voxels: where each column of them starts and ends, then the columns. */
function limbBody(data: Uint8Array, l: Limb, body: number, tailers: number, room: number): Field[] {
    const b = new Bytes(data);
    const [sx, sy, sz] = l.size;
    const columns = sx * sy;
    const [starts, ends, spans] = [0, 4, 8].map((o) => body + b.u32(l.tailer + o));
    if (!columns || starts + columns * 4 > tailers || ends + columns * 4 > tailers || spans > tailers) return [];
    const name = (i: number) => `Column ${i % sx}, ${Math.floor(i / sx)}`;
    const table = (title: string, at: number, term: string, note: string, each: string): Field => {
        const list = new Listed('More columns', undefined, { fields: room, files: room });
        for (let i = 0; i < columns; i++) {
            const v = b.u32(at + i * 4);
            list.add(field(name(i), at + i * 4, 4, v === 0xffffffff ? 'Empty' : `Byte ${n(spans + v)}`, v === 0xffffffff ? 'There are no voxels in this column.' : each, undefined, v | 0), () => []);
        }
        return { ...field(`${l.name}: ${title}`, at, columns * 4, `${n(columns)} columns`, note, term), children: list.fields };
    };
    const used: [column: number, from: number, to: number][] = [];
    for (let i = 0; i < columns; i++) {
        const from = b.u32(starts + i * 4);
        const to = b.u32(ends + i * 4);
        if (from !== 0xffffffff && to >= from && spans + to < tailers) used.push([i, spans + from, spans + to + 1]);
    }
    used.sort((x, y) => x[1] - y[1]);
    const end = used.reduce((m, u) => Math.max(m, u[2]), spans);
    const list = new Listed('More columns', undefined, { fields: room * 4, files: room });
    for (const [i, from, to] of used)
        list.add(field(name(i), from, to - from, bytesLabel(to - from), `The voxels above one point of the part’s floor, from the bottom up. The part is ${sz} high.`), () => {
            const r = new FieldReader(data, from);
            let z = 0;
            while (r.at < to) {
                const skip = data[r.at];
                const count = data[r.at + 1] ?? 0;
                r.group(
                    'Run',
                    undefined,
                    () => {
                        r.u8('Empty', undefined, { note: 'How many empty places to leave before these voxels.' });
                        if (r.at < to) r.u8('Voxels', undefined, { note: 'How many voxels there are here.' });
                        z += skip;
                        const size = Math.min(count * 2, to - r.at);
                        r.bytes('Colors and directions', undefined, size, 'Two bytes for each voxel: its color, then which way its surface faces.');
                        if (r.at < to) r.u8('Voxels again', undefined, { note: 'The same count again. A reader going up the column skips it.' });
                        const text = count ? `${count} voxel${count === 1 ? '' : 's'}, ${z} up` : 'Empty to the top';
                        z += count;
                        return text;
                    },
                    'Empty places, then the voxels above them.'
                );
            }
            return r.fields;
        });
    return [
        table(
            'where each column starts',
            starts,
            'span_start_ofs',
            'The part is stored as upright columns, one for each point of its floor. This says where each starts.',
            'Where the column’s first byte is. It’s stored as a count from the part’s first column.'
        ),
        table('where each column ends', ends, 'span_end_ofs', 'Where the last byte of each column is.', 'Where the column’s last byte is.'),
        ...(end > spans
            ? [
                  {
                      ...field(`${l.name}: voxels`, spans, end - spans, `${n(l.count)} voxels`, 'The part’s columns, one after another.', 'span_data_ofs'),
                      children: laidOut(data, list.fields, spans, end),
                  },
              ]
            : []),
    ];
}

/** The whole file: its header, a header for each part, the voxels, and a closing record for each part. */
function structure(data: Uint8Array, vxl: Vxl): Field[] {
    const { limbs, body, bodySize, tailerCount } = vxl;
    const r = new FieldReader(data, 0);
    r.group(
        'Header',
        't_vxl_header',
        () => {
            r.fixed('Signature', 'id', 16, '“Voxel Animation”: a voxel model of Tiberian Sun or Red Alert 2.');
            r.u32('Palettes', 'one', { note: 'Always 1.' });
            r.u32('Parts', 'c_section_headers', { note: 'How many parts the model has, each a box of voxels that can move by itself.' });
            r.u32('Closing records', 'c_section_tailers', { note: 'How many records come after the voxels: one for each part.' });
            r.u32('Size of the voxels', 'size', { show: bytesLabel, note: 'How long the part of the file with the voxels is.' });
            r.u8('First owner’s color', undefined, { note: 'The palette’s first color that’s swapped for the owner’s.' });
            r.u8('Last owner’s color', undefined, { note: 'The last one.' });
            r.push(
                paletteField(
                    data,
                    r.at,
                    256,
                    'Palette',
                    'palet',
                    'The colors the artist saw. The games don’t use it: they draw with their own palette for units.',
                    data.subarray(34, 802).some((v) => v > 63)
                )
            );
            r.at += 768;
        },
        'What the model is made of.'
    );
    for (const l of limbs)
        r.group(
            `Part: ${l.name}`,
            't_vxl_section_header',
            () => {
                r.fixed('Name', 'id', 16, 'The part’s name, which the animation of the model (.hva) calls it too.');
                r.u32('Number', 'section_i', { note: 'Which part this is, counting from 0.' });
                r.u32('Unknown', 'one', { note: 'Always 1.' });
                r.u32('Unknown', 'zero', { note: 'Always 0.' });
            },
            'One part of the model, such as its body or turret.'
        );
    const room = Math.max(50, Math.floor(1500 / limbs.length));
    const tailers = body + bodySize;
    const bodies = limbs.flatMap((l) => limbBody(data, l, body, tailers, room));
    if (bodySize) r.push({ ...field('Voxels', body, bodySize, bytesLabel(bodySize), 'Every part’s voxels, column by column.'), children: laidOut(data, bodies, body, tailers) });
    r.at = tailers;
    limbs.slice(0, tailerCount).forEach((l) =>
        r.group(
            `Shape: ${l.name}`,
            't_vxl_section_tailer',
            () => {
                const place = (v: number) => `Byte ${n(body + v)}`;
                r.u32('Where its columns start', 'span_start_ofs', {
                    show: place,
                    note: 'The table saying where each column of the part starts. It’s stored as a count from the start of all the parts’ voxels.',
                });
                r.u32('Where they end', 'span_end_ofs', { show: place, note: 'The table saying where each column ends.' });
                r.u32('Where the voxels are', 'span_data_ofs', { show: place, note: 'Where the part’s first column is.' });
                r.f32('Scale', 'scale', { note: 'What the animation’s distances are multiplied by. Westwood’s models have 1/12.' });
                r.push({
                    ...field('Place', r.at, 48, '3 rows of 4 numbers', 'How the part is turned, sized and moved, in the same form as in the model’s animation (.hva).', 'transform'),
                    children: transformFields(data, r.at),
                });
                r.at += 48;
                for (const [end, term] of [
                    ['least', 'min'],
                    ['greatest', 'max'],
                ])
                    for (const axis of ['x', 'y', 'z'])
                        r.f32(`Box, ${end} ${axis.toUpperCase()}`, `${axis}_${term}_scale`, { note: `One side of the box the voxels fill. The part is stretched to fit it.` });
                r.u8('Width', 'cx', { note: 'How many voxels the part is along X.' });
                r.u8('Depth', 'cy', { note: 'How many it is along Y.' });
                r.u8('Height', 'cz', { note: 'How many it is along Z, upward.' });
                r.pick(
                    'Directions',
                    'unknown',
                    1,
                    { 2: 'Tiberian Sun’s 36', 4: 'Red Alert 2’s 244' },
                    'Which list of directions the voxels’ surfaces use. The light on each voxel comes from the way it faces.'
                );
                return l.size.join(' × ');
            },
            'How big the part is and where its voxels are.'
        )
    );
    // Records past the parts there are, which the parser warns about.
    if (tailerCount > limbs.length) r.bytes('More closing records', undefined, (tailerCount - limbs.length) * TAILER, 'Records for parts the file doesn’t have.');
    return r.fields;
}

const parser: FormatParser = {
    parse(data, context) {
        const vxl = decodeVxl(data);
        const { limbs, tailerCount } = vxl;
        const warnings: string[] = [];
        if (tailerCount !== limbs.length) warnings.push(`${limbs.length} limb headers but ${tailerCount} tailers.`);

        // This model, then its turret and barrel if they're separate files.
        const name = context.name ?? 'model.vxl';
        const links = new Links();
        const own = parts(name, data, context.find, links);
        const all = [own];
        const stem = name.replace(/\.vxl$/i, '');
        if (!/(tur|barl)$/i.test(stem)) {
            // art.ini says how far forward the turret sits (TurretOffset, in leptons: 256 to a cell).
            const artFile = context.find?.('artmd.ini')[0] ?? context.find?.('art.ini')[0];
            const turretOffset = artFile ? Number(Ini.of(artFile.data).get(stem, 'TurretOffset') ?? 0) : 0;
            const offset: [number, number, number] = [(turretOffset * VOXELS_PER_CELL) / 256, 0, 0];
            // Not every unit has these, so they're only listed when found.
            for (const [extra, role] of [
                [`${stem}tur.vxl`, 'Turret'],
                [`${stem}barl.vxl`, 'Barrel'],
            ]) {
                const found = context.find?.(extra)[0];
                if (!found) continue;
                links.use(extra, found, role);
                if (artFile && turretOffset) links.use(artFile === context.find?.('artmd.ini')[0] ? 'artmd.ini' : 'art.ini', artFile, 'Turret position (TurretOffset)');
                all.push(parts(extra, found.data, context.find, links, offset));
            }
        }

        const fields = structure(data, vxl);

        const ownPalette = vxl.palette.some((v) => v) ? vxl.palette : undefined;
        const frameCount = maxOf(all.map((p) => p.frames));
        return {
            title: 'Voxel model (TS/RA2)',
            summary: [
                ['Limbs', limbs.map((l) => `${l.name} (${l.size.join(' × ')}, ${l.count} voxels)`).join('; ')],
                [
                    'Shown with',
                    all.length > 1
                        ? all
                              .slice(1)
                              .map((p) => p.parts[0].name.split(' › ')[0])
                              .join(', ')
                        : 'Nothing else',
                ],
                ['Animation', own.animated ? `${stem}.hva, ${own.frames} frame${own.frames === 1 ? '' : 's'}` : "None found, so the limbs aren't placed"],
                ['Colors', 'Best with the unit palette (unittem.pal)'],
            ],
            fields,
            preview: {
                kind: 'stack',
                items: [
                    { title: '3D', preview: { kind: 'voxels', parts: all.flatMap((p) => p.parts), frameCount, palette: ownPalette, remap: vxl.remap[1] > vxl.remap[0] ? vxl.remap : [16, 31] } },
                    {
                        title: 'Each limb, from four sides',
                        preview: { kind: 'images', frames: limbs.flatMap(views), palette: ownPalette, transparentIndex: 0, remap: vxl.remap[1] > vxl.remap[0] ? vxl.remap : [16, 31] },
                    },
                ],
            },
            links: links.list,
            wanted: own.animated || !context.find ? undefined : `${stem.toUpperCase()}.HVA places this model's limbs and animates them. Open the archive it's in (usually the same one) to use it.`,
            warnings,
        };
    },
};

export default parser;
