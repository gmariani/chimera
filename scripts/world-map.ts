/**
 * Writes src/lib/world-map.json, the world map a photo's GPS position is shown on, from Natural Earth's public-domain
 * data (https://www.naturalearthdata.com/), so the map is drawn with nothing fetched from anywhere. Natural Earth isn't
 * committed: download its GeoJSON files into a folder and run
 *
 *     node scripts/world-map.ts <folder>
 *
 * with, from https://github.com/nvkelso/natural-earth-vector/tree/master/geojson:
 *
 * - ne_50m_admin_0_countries.geojson: every country's outline, at 1:50 million.
 * - ne_10m_populated_places_simple.geojson: 7,000-odd towns and cities, with their region and country.
 *
 * What it writes, every angle in hundredths of a degree (about a kilometer, finer than the outlines are):
 *
 * - `countries`: [name, rings], each ring a list of longitude and latitude pairs, the first as it is and each after it
 *   as the difference from the one before (which keeps the file small).
 * - `places`: [name, region, country, latitude, longitude, rank], rank Natural Earth's scalerank: 0 for the places to
 *   name on a map of the world, up to 10 for ones to name only close in.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from '../src/testing/game-data.ts';

interface Feature {
    properties: Record<string, string | number | null>;
    geometry: { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiPolygon'; coordinates: number[][][][] } | { type: 'Point'; coordinates: number[] };
}

const folder = process.argv[2];
if (!folder) throw new Error('Give the folder Natural Earth’s GeoJSON files are in.');
const read = (name: string): Feature[] => (JSON.parse(readFileSync(join(folder, name), 'utf8')) as { features: Feature[] }).features;
const q = (degrees: number) => Math.round(degrees * 100);

const countries = read('ne_50m_admin_0_countries.geojson').map((f) => {
    const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
    const rings: number[][] = [];
    for (const polygon of polygons)
        for (const ring of polygon) {
            const out: number[] = [];
            let [x0, y0] = [0, 0];
            for (const [lon, lat] of ring) {
                const [x, y] = [q(lon), q(lat)];
                if (out.length && x === x0 && y === y0) continue;
                out.push(x - x0, y - y0);
                [x0, y0] = [x, y];
            }
            if (out.length >= 6) rings.push(out);
        }
    return [String(f.properties.NAME_EN ?? f.properties.NAME), rings];
});

const places = read('ne_10m_populated_places_simple.geojson').map((f) => {
    const p = f.properties;
    return [String(p.name), String(p.adm1name ?? ''), String(p.adm0name ?? ''), q(Number(p.latitude)), q(Number(p.longitude)), Number(p.scalerank)];
});

const out = join(REPO, 'src/lib/world-map.json');
writeFileSync(out, JSON.stringify({ about: 'Made with Natural Earth (naturalearthdata.com), public domain. Written by scripts/world-map.ts.', countries, places }));
console.log(`${countries.length} countries, ${places.length} places: ${out}`);
