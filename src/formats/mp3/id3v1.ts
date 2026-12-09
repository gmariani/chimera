import { field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { GENRES } from './genres';

/**
 * ID3v1: 128 bytes at the very end of the file, "TAG" then fixed fields of ISO-8859-1 padded with zeros (or spaces):
 * title, artist and album (30 bytes each), year (4), comment (30) and a genre number. ID3v1.1 (Michael Mutschler's)
 * takes the comment's last two bytes for a zero and a track number. As id3.org's ID3v1 page lays it out.
 */

export interface Id3v1 {
    field: Field;
    texts: Map<string, string>;
}

export function readId3v1(data: Uint8Array, at: number): Id3v1 {
    const latin1 = new TextDecoder('latin1');
    const text = (o: number, length: number) =>
        latin1
            .decode(data.subarray(at + o, at + o + length))
            .replace(/\0.*$/s, '')
            .trim();
    const track = data[at + 125] === 0 && data[at + 126] !== 0 ? data[at + 126] : undefined;
    const genre = data[at + 127];
    const texts = new Map<string, string>();
    const kids: Field[] = [field('Identifier', at, 3, 'TAG', 'Says an ID3v1 tag starts here, 128 bytes from the end.', 'TAG', 'TAG')];
    for (const [name, o, length, key, term] of [
        ['Title', 3, 30, 'TIT2', 'Song title'],
        ['Artist', 33, 30, 'TPE1', 'Artist'],
        ['Album', 63, 30, 'TALB', 'Album'],
        ['Year', 93, 4, 'TYER', 'Year'],
    ] as const) {
        const v = text(o, length);
        if (v) texts.set(key, v);
        kids.push(field(name, at + o, length, v || 'Empty', `${length} bytes of ISO-8859-1, padded with zeros or spaces.`, term));
    }
    const comment = text(97, track === undefined ? 30 : 28);
    if (comment) texts.set('COMM', comment);
    if (track === undefined) kids.push(field('Comment', at + 97, 30, comment || 'Empty', '30 bytes of ISO-8859-1, padded with zeros or spaces.', 'Comment'));
    else {
        texts.set('TRCK', String(track));
        kids.push(field('Comment', at + 97, 28, comment || 'Empty', '28 bytes of ISO-8859-1: ID3v1.1 takes the last two for the track number.', 'Comment'));
        kids.push(field('Zero', at + 125, 1, 0, 'A zero, which says the next byte is a track number (ID3v1.1).', 'Zero-byte', 0));
        kids.push(field('Track', at + 126, 1, track, 'The track’s number on its album (ID3v1.1).', 'Track', track));
    }
    const genreName = genre === 255 ? 'None' : (GENRES[genre] ?? `${genre} (not in the list)`);
    if (genre !== 255 && GENRES[genre]) texts.set('TCON', GENRES[genre]);
    kids.push(field('Genre', at + 127, 1, genreName, 'A number from ID3v1’s list of genres, which Winamp and others extended; 255 is none.', 'Genre', genre));
    return {
        field: { name: 'ID3v1 tag', offset: at, length: 128, value: text(3, 30) || 'Untitled', note: 'The tag at the end of the file: older players read only this one.', children: kids },
        texts,
    };
}
