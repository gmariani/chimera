import { describe, expect, it } from 'vitest';
import data from './world-map.json';
import { countryAt, distanceLabel, nearestCountry, dms, kilometers, latitudeAt, MAX_LATITUDE, nearestPlace, openStreetMapUrl, placeName, project, readWorldMap, type WorldMapData } from './world-map';

const map = readWorldMap(data as unknown as WorldMapData);

describe('the world map', () => {
    it('projects as Web Mercator, as OpenStreetMap does', () => {
        expect(project(0, 0)).toEqual([180, 180]);
        expect(project(MAX_LATITUDE, -180)[1]).toBeCloseTo(0, 6);
        expect(project(-MAX_LATITUDE, 180)).toEqual([360, expect.closeTo(360, 6)]);
        // OSM's tile math: at zoom 0, latitude 45° is 0.3597 of the way down its one tile.
        expect(project(45, 0)[1] / 360).toBeCloseTo(0.359725, 6);
        for (const lat of [-80, -33.5, 0, 12.25, 66.6]) expect(latitudeAt(project(lat, 0)[1])).toBeCloseTo(lat, 9);
    });

    it('finds the country a point is in, holes and the date line included', () => {
        expect(countryAt(map, 48.8584, 2.2945)?.name).toBe('France'); // the Eiffel Tower
        expect(countryAt(map, -29.31, 27.48)?.name).toBe('Lesotho'); // Maseru, in a hole in South Africa
        expect(countryAt(map, -26.2, 28.05)?.name).toBe('South Africa'); // Johannesburg
        expect(countryAt(map, -17.8, 178)?.name).toBe('Fiji');
        expect(countryAt(map, 66, -175)?.name).toBe('Russia'); // Chukotka, east of 180°
        expect(countryAt(map, 30, -40)).toBeUndefined(); // the middle of the Atlantic
    });

    it('finds the coast nearest a point outside every outline', () => {
        // Land's End, which the 1:50m outline of Great Britain cuts off.
        expect(countryAt(map, 50.0662, -5.7148)).toBeUndefined();
        const coast = nearestCountry(map, 50.0662, -5.7148, 200)!;
        expect(coast.country.name).toBe('United Kingdom');
        expect(coast.km).toBeLessThan(10);
        expect(nearestCountry(map, 30, -40, 200)).toBeUndefined();
    });

    it('names the nearest town, and how far it is', () => {
        const near = nearestPlace(map, 48.8584, 2.2945)!;
        expect(placeName(near.place)).toBe('Paris, Île-de-France, France');
        // The Eiffel Tower is about 4 km from the center of Paris.
        expect(near.km).toBeGreaterThan(2);
        expect(near.km).toBeLessThan(6);
    });

    it('measures along the ground', () => {
        // On a sphere of the Earth's mean radius, 6,371.0088 km (IUGG): a degree of a meridian is 2πR / 360, and the
        // way to the other side of the world πR, whichever way it's measured.
        expect(kilometers(0, 0, 1, 0)).toBeCloseTo(111.195, 3);
        expect(kilometers(10, 20, 11, 20)).toBeCloseTo(111.195, 3);
        expect(kilometers(0, 0, 0, 180)).toBeCloseTo(20_015.115, 2);
        expect(kilometers(90, 0, -90, 0)).toBeCloseTo(20_015.115, 2);
        expect(distanceLabel(0.4321)).toBe('432 m');
        expect(distanceLabel(4.26)).toBe('4.3 km');
        expect(distanceLabel(1234.4)).toBe('1,234 km');
    });

    it('writes degrees, minutes and seconds as exiftool does, without a 60th second', () => {
        // exiftool: 54 deg 59' 22.80" N, 1 deg 54' 51.00" W for the test JPEG's 54.989667, -1.914167.
        expect(dms(54.989667, 'N', 'S')).toBe('54° 59′ 22.8″ N');
        expect(dms(-1.914167, 'E', 'W')).toBe('1° 54′ 51.0″ W');
        expect(dms(10.99999999, 'N', 'S')).toBe('11° 0′ 0.0″ N');
    });

    it('links to the position on OpenStreetMap', () => {
        expect(openStreetMapUrl(48.8584, -2.2945)).toBe('https://www.openstreetmap.org/?mlat=48.858400&mlon=-2.294500#map=15/48.858400/-2.294500');
    });
});
