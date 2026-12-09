import { describe, expect, it } from 'vitest';
import { readExif, whereTaken } from './ifd';

type Value = { ascii: string } | { rationals: number[][] } | { byte: number };

/** Big-endian EXIF data (as a JPEG's APP1 holds it, after "Exif\0\0") whose IFD0 points to a GPS IFD of these tags. */
function gps(tags: [number, Value][]): Uint8Array {
    const gpsAt = 8 + 2 + 12 + 4;
    let dataAt = gpsAt + 2 + tags.length * 12 + 4;
    const out = new Uint8Array(dataAt + 256);
    const v = new DataView(out.buffer);
    out.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8]);
    v.setUint16(8, 1);
    v.setUint16(10, 0x8825);
    v.setUint16(12, 4);
    v.setUint32(14, 1);
    v.setUint32(18, gpsAt);
    v.setUint16(gpsAt, tags.length);
    tags.forEach(([tag, value], i) => {
        const at = gpsAt + 2 + i * 12;
        v.setUint16(at, tag);
        if ('ascii' in value) {
            v.setUint16(at + 2, 2);
            v.setUint32(at + 4, value.ascii.length + 1);
            out.set(
                Array.from(value.ascii, (c) => c.charCodeAt(0)),
                value.ascii.length + 1 > 4 ? dataAt : at + 8
            );
            if (value.ascii.length + 1 > 4) {
                v.setUint32(at + 8, dataAt);
                dataAt += value.ascii.length + 1;
            }
        } else if ('byte' in value) {
            v.setUint16(at + 2, 1);
            v.setUint32(at + 4, 1);
            out[at + 8] = value.byte;
        } else {
            v.setUint16(at + 2, 5);
            v.setUint32(at + 4, value.rationals.length);
            v.setUint32(at + 8, dataAt);
            for (const [n, d] of value.rationals) {
                v.setUint32(dataAt, n);
                v.setUint32(dataAt + 4, d);
                dataAt += 8;
            }
        }
    });
    return out.subarray(0, dataAt);
}

const read = (tags: [number, Value][]) => {
    const data = gps(tags);
    return readExif(data, 0, data.length);
};

// The Eiffel Tower, as a phone writes it: 48° 51′ 29.6″ N, 2° 17′ 40.2″ E, the seconds in hundredths.
const NORTH = { ascii: 'N' };
const EAST = { ascii: 'E' };
const LATITUDE = { rationals: [[48, 1], [51, 1], [2960, 100]] }; // prettier-ignore
const LONGITUDE = { rationals: [[2, 1], [17, 1], [4020, 100]] }; // prettier-ignore

describe('GPS positions', () => {
    it('turns degrees, minutes and seconds into a position, with its side of the world', () => {
        const exif = read([[1, NORTH], [2, LATITUDE], [3, { ascii: 'W' }], [4, LONGITUDE]]); // prettier-ignore
        expect(exif.warnings).toEqual([]);
        expect(exif.position![0]).toBeCloseTo(48 + 51 / 60 + 29.6 / 3600, 9);
        expect(exif.position![1]).toBeCloseTo(-(2 + 17 / 60 + 40.2 / 3600), 9);
    });

    it('reads fractional minutes, as cameras with finer fixes write them', () => {
        const exif = read([[1, { ascii: 'S' }], [2, { rationals: [[33, 1], [513_456, 10_000], [0, 1]] }], [3, EAST], [4, LONGITUDE]]); // prettier-ignore
        expect(exif.warnings).toEqual([]);
        expect(exif.position![0]).toBeCloseTo(-(33 + 51.3456 / 60), 9);
    });

    it('gives a map of the position, with what else the GPS says', () => {
        const exif = read([[1, NORTH], [2, LATITUDE], [3, EAST], [4, LONGITUDE], [5, { byte: 0 }], [6, { rationals: [[355, 10]] }], [0x1d, { ascii: '2024:05:01' }]]); // prettier-ignore
        expect(whereTaken(exif)).toEqual({
            title: 'Where it was taken',
            preview: {
                kind: 'map',
                latitude: exif.position![0],
                longitude: exif.position![1],
                facts: [
                    ['Altitude', '35.5 m above sea level'],
                    ['Fixed on', '2024-05-01 (UTC)'],
                ],
            },
        });
    });

    it('says when the receiver marked the fix void', () => {
        const exif = read([[1, NORTH], [2, LATITUDE], [3, EAST], [4, LONGITUDE], [9, { ascii: 'V' }]]); // prettier-ignore
        expect(whereTaken(exif)?.preview).toMatchObject({ note: expect.stringContaining('void (GPSStatus “V”)') });
    });

    it('says a position of exactly 0, 0 is what a camera with no fix writes', () => {
        const zero = { rationals: [[0, 1], [0, 1], [0, 1]] }; // prettier-ignore
        expect(whereTaken(read([[1, NORTH], [2, zero], [3, EAST], [4, zero]]))?.preview).toMatchObject({ note: expect.stringContaining('no fix') }); // prettier-ignore
    });

    it('warns about a latitude past 90°, and draws no map', () => {
        const exif = read([[1, NORTH], [2, { rationals: [[95, 1], [0, 1], [0, 1]] }], [3, EAST], [4, LONGITUDE]]); // prettier-ignore
        expect(exif.warnings).toEqual([
            "The GPS latitude is 95°, past the 90° a latitude can be, so it isn't shown on a map.",
            "The GPS gives a longitude but no latitude, so there's no position to show.",
        ]);
        expect(exif.position).toBeUndefined();
        expect(whereTaken(exif)).toBeUndefined();
    });

    it('warns about a longitude that isn’t three values', () => {
        const exif = read([[1, NORTH], [2, LATITUDE], [3, EAST], [4, { rationals: [[2, 1], [17, 1]] }]]); // prettier-ignore
        expect(exif.warnings[0]).toBe("The GPS longitude has 2 values, not the 3 (degrees, minutes and seconds) EXIF gives it, so it isn't shown on a map.");
        expect(exif.position).toBeUndefined();
    });

    it('warns about 60 minutes or more, but still places it', () => {
        const exif = read([[1, NORTH], [2, { rationals: [[48, 1], [75, 1], [0, 1]] }], [3, EAST], [4, LONGITUDE]]); // prettier-ignore
        expect(exif.warnings).toEqual(['The GPS latitude has 75 minutes, more than the 59 there can be: a program that wrote it may have misplaced its parts, so the map may be wrong.']);
        expect(exif.position![0]).toBeCloseTo(49.25, 9);
    });

    it('warns when the side of the world is missing or isn’t one, and takes it as north or east', () => {
        const exif = read([[2, LATITUDE], [3, { ascii: 'X' }], [4, LONGITUDE]]); // prettier-ignore
        expect(exif.warnings).toEqual([
            "The GPS latitude has no GPSLatitudeRef saying north or south of the equator: it's taken as north, and may be on the wrong side of the world.",
            "The GPS longitude's GPSLongitudeRef is “X”, not “E” or “W”: it's taken as east, and may be on the wrong side of the world.",
        ]);
        expect(exif.position![0]).toBeGreaterThan(0);
        expect(exif.position![1]).toBeGreaterThan(0);
    });
});
