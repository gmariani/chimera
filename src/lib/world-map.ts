/**
 * The world map a photo's GPS position is shown on: country outlines and towns from Natural Earth (public domain,
 * https://www.naturalearthdata.com/), turned by scripts/world-map.ts into world-map.json, which comes with the app.
 * Nothing about a position is sent anywhere to draw it.
 *
 * Drawn in the Web Mercator projection, as OpenStreetMap is, so the map out to it looks the same: the world is a
 * square 360 units across, longitude −180° at x = 0, and latitude ±85.05° (where Mercator's square ends) at y = 0 and
 * y = 360, north up.
 */

/** As world-map.json holds it: see scripts/world-map.ts. */
export interface WorldMapData {
    countries: [string, number[][]][];
    places: [string, string, string, number, number, number][];
}

export interface Place {
    name: string;
    region: string;
    country: string;
    latitude: number;
    longitude: number;
    /** 0 for a place to name on a map of the world, up to 10 for one to name only close in. */
    rank: number;
}

export interface Country {
    name: string;
    /** Each outline as longitude and latitude pairs, in degrees. */
    rings: Float64Array[];
    /** West, south, east and north edges, to pass over most countries quickly. */
    box: [number, number, number, number];
}

export interface WorldMap {
    countries: Country[];
    places: Place[];
    /** Every outline, projected, as an SVG path. */
    path: string;
}

/** The Mercator square's edge, in degrees of latitude. */
export const MAX_LATITUDE = 85.0511287798;
/** How wide (and high) the world is drawn. */
export const WORLD = 360;

export function project(latitude: number, longitude: number): [number, number] {
    const φ = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * Math.PI) / 180;
    return [longitude + 180, 180 - (Math.log(Math.tan(Math.PI / 4 + φ / 2)) * 180) / Math.PI];
}

/** The latitude at height y: the inverse of `project`'s y. */
export function latitudeAt(y: number): number {
    return (Math.atan(Math.sinh(((180 - y) * Math.PI) / 180)) * 180) / Math.PI;
}

export function readWorldMap(data: WorldMapData): WorldMap {
    const parts: string[] = [];
    const countries = data.countries.map(([name, encoded]) => {
        const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
        const rings = encoded.map((deltas) => {
            const ring = new Float64Array(deltas.length);
            let [x, y] = [0, 0];
            const d: string[] = [];
            for (let i = 0; i + 1 < deltas.length; i += 2) {
                x += deltas[i];
                y += deltas[i + 1];
                const [lon, lat] = [x / 100, y / 100];
                ring[i] = lon;
                ring[i + 1] = lat;
                box[0] = Math.min(box[0], lon);
                box[1] = Math.min(box[1], lat);
                box[2] = Math.max(box[2], lon);
                box[3] = Math.max(box[3], lat);
                const [px, py] = project(lat, lon);
                d.push(`${px.toFixed(3)} ${py.toFixed(3)}`);
            }
            parts.push(`M${d.join('L')}Z`);
            return ring;
        });
        return { name, rings, box };
    });
    const places = data.places.map(([name, region, country, latitude, longitude, rank]) => ({ name, region, country, latitude: latitude / 100, longitude: longitude / 100, rank }));
    return { countries, places, path: parts.join('') };
}

/** The country whose outline the point is inside, if any (counting crossings, so a hole, a lake or an enclave, is outside). */
export function countryAt(map: WorldMap, latitude: number, longitude: number): Country | undefined {
    return map.countries.find((c) => {
        const [w, s, e, n] = c.box;
        if (longitude < w || longitude > e || latitude < s || latitude > n) return false;
        let inside = false;
        for (const ring of c.rings)
            for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
                const [xi, yi, xj, yj] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
                if (yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) inside = !inside;
            }
        return inside;
    });
}

/**
 * The country whose outline comes nearest the point, and how near (to the nearest of its outline's points, which at
 * 1:50 million are a few kilometers apart): for a point outside every outline, a photo from a beach or a boat, or from
 * a coast the outlines draw coarsely. Only outlines within `withinKm` are looked at.
 */
export function nearestCountry(map: WorldMap, latitude: number, longitude: number, withinKm: number): { country: Country; km: number } | undefined {
    // A degree of latitude is 111 km; a degree of longitude is less, away from the equator.
    const dLat = withinKm / 111;
    const dLon = Math.min(180, withinKm / (111 * Math.max(0.01, Math.cos((latitude * Math.PI) / 180))));
    let best: { country: Country; km: number } | undefined;
    for (const country of map.countries) {
        const [w, s, e, n] = country.box;
        if (longitude < w - dLon || longitude > e + dLon || latitude < s - dLat || latitude > n + dLat) continue;
        for (const ring of country.rings)
            for (let i = 0; i < ring.length; i += 2) {
                if (Math.abs(ring[i + 1] - latitude) > dLat || Math.abs(ring[i] - longitude) > dLon) continue;
                const km = kilometers(latitude, longitude, ring[i + 1], ring[i]);
                if (km <= withinKm && (!best || km < best.km)) best = { country, km };
            }
    }
    return best;
}

const EARTH_RADIUS_KM = 6371.0088;

/** The distance along the ground between two points, in kilometers (as on a sphere the Earth's mean size). */
export function kilometers(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const r = Math.PI / 180;
    const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The place nearest the point, and how far it is. */
export function nearestPlace(map: WorldMap, latitude: number, longitude: number): { place: Place; km: number } | undefined {
    let best: { place: Place; km: number } | undefined;
    for (const place of map.places) {
        const km = kilometers(latitude, longitude, place.latitude, place.longitude);
        if (!best || km < best.km) best = { place, km };
    }
    return best;
}

/** A place's name, its region and its country, leaving out what repeats ("Singapore, Singapore"). */
export function placeName(place: Place): string {
    const parts = [place.name];
    for (const p of [place.region, place.country]) if (p && !parts.includes(p)) parts.push(p);
    return parts.join(', ');
}

/** A distance, rounded as far as it's worth reading. */
export function distanceLabel(km: number): string {
    if (km < 1) return `${Math.round(km * 1000).toLocaleString('en-US')} m`;
    return `${(km < 10 ? +km.toFixed(1) : Math.round(km)).toLocaleString('en-US')} km`;
}

/** An angle in degrees, minutes and seconds, with its side of the world: 48° 51′ 30.1″ N. */
export function dms(degrees: number, positive: string, negative: string): string {
    const tenths = Math.round(Math.abs(degrees) * 36000);
    const d = Math.floor(tenths / 36000);
    const m = Math.floor((tenths % 36000) / 600);
    const s = (tenths % 600) / 10;
    return `${d}° ${m}′ ${s.toFixed(1)}″ ${degrees < 0 ? negative : positive}`;
}

/** An angle in decimal degrees with its side, to six places (about 10 cm): 48.858370° N. */
export function decimal(degrees: number, positive: string, negative: string): string {
    return `${Math.abs(degrees).toFixed(6)}° ${degrees < 0 ? negative : positive}`;
}

/** The position on openstreetmap.org, with a marker, close in. */
export function openStreetMapUrl(latitude: number, longitude: number): string {
    const [lat, lon] = [latitude.toFixed(6), longitude.toFixed(6)];
    return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
}
