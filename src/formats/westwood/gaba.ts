import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Entry, FormatParser } from '../../core/types';
import { imaWav, wav } from './adpcm';
import { checkCount } from '../../core/limits';

/**
 * RA2's sound bank index (audio.idx, "GABA"). Each entry names a sound and
 * says where it is in audio.bag (the file of the same name beside it), its
 * sample rate, how it's stored, and for IMA ADPCM the size of each block. The
 * .bag is raw sound with no headers, so with it the sounds come out as WAVs.
 *
 * The layout is as XCC's structures give it (t_audio_idx_header and
 * t_audio_idx_entry in misc/cc_structures.h, Olaf van der Spek, GPL 3:
 * https://github.com/OlafvdSpek/xcc), with version 2's 36-byte entry; checked
 * against RA2's audio.idx and audio.bag. The fields' terms are XCC's names.
 */

const FLAG_STEREO = 1;
const FLAG_16BIT = 4;
const FLAG_IMA = 8;

const parser: FormatParser = {
    parse(data, context) {
        const b = new Bytes(data);
        const [version, count] = [b.u32(4), b.u32(8)];
        const size = version === 2 ? 36 : 32;
        checkCount(count, size, data.length - 12, 'The number of sounds');
        const bagName = `${(context.name ?? 'audio.idx').replace(/\.[^.]+$/, '')}.bag`;
        const bagFile = context.find?.(bagName)[0];
        const bag = bagFile?.data;
        const link = bagFile ? { name: bagName, role: 'Sound data', source: bagFile.source } : { name: bagName, role: 'Sound data (next to this file)' };
        const warnings: string[] = [];

        const sounds = Array.from({ length: count }, (_, i) => {
            const at = 12 + i * size;
            return {
                at,
                name: b.asciiz(at).text.slice(0, 16),
                offset: b.u32(at + 16),
                length: b.u32(at + 20),
                rate: b.u32(at + 24),
                flags: b.u32(at + 28),
                chunk: version === 2 ? b.u32(at + 32) : 0,
            };
        });

        let entries: Entry[] | undefined;
        if (bag) {
            let beyond = 0;
            entries = sounds.map((s) => {
                const raw = bag.subarray(s.offset, s.offset + s.length);
                if (s.offset + s.length > bag.length) beyond++;
                const channels = s.flags & FLAG_STEREO ? 2 : 1;
                const file =
                    s.flags & FLAG_IMA && s.chunk
                        ? imaWav(raw, s.rate, channels, s.chunk)
                        : wav(s.flags & FLAG_16BIT ? new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1))) : raw, s.rate, channels);
                return { name: `${s.name}.wav`, label: `${s.name}.wav`, offset: s.offset, size: s.length, data: file, meta: { Rate: `${s.rate} Hz`, Kind: s.flags & FLAG_IMA ? 'IMA ADPCM' : 'PCM' } };
            });
            if (beyond) warnings.push(`${beyond} sounds run past the end of ${bagName}.`);
        }

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            't_audio_idx_header',
            () => {
                r.fixed('Signature', 'id', 4, 'GABA: ABAG backwards.');
                r.u32('Version', 'two', { note: 'Which layout the entries have: 2 in Red Alert 2’s own.' });
                r.u32('Sounds', 'c_sounds', { note: 'How many sounds are listed.' });
            },
            'What the file is, and how many sounds it lists.'
        );
        const list = new Listed('More sounds', undefined, { fields: 35_000, files: 5_000 });
        for (const s of sounds)
            list.add(field(s.name || '(no name)', s.at, size, `${bytesLabel(s.length)} at byte ${n(s.offset)}`, `One sound, and where it is in ${bagName}.`, 't_audio_idx_entry'), () => {
                const e = new FieldReader(data, s.at);
                e.fixed('Name', 'fname', 16, 'What the game’s rules call the sound.');
                e.u32('Place', 'offset', { show: (v) => `Byte ${n(v)}`, note: `Where it starts in ${bagName}.` });
                e.u32('Size', 'size', { show: bytesLabel, note: 'How long it is there.' });
                e.u32('Samples per second', 'samplerate', { note: 'How often the sound was measured.' });
                e.bits(
                    'Options',
                    'flags',
                    4,
                    [
                        [0, 1, 'Stereo', 'flags', 'Two channels.'],
                        [2, 1, '16-bit', 'flags', 'Each sample is 16 bits; 8 without this.'],
                        [3, 1, 'IMA ADPCM', 'flags', 'Packed to 4 bits per sample; as it is without this.'],
                    ],
                    'What the samples are.'
                );
                if (version === 2)
                    e.u32('Block size', 'chunk_size', {
                        show: (v) => (v ? bytesLabel(v) : 'Not packed'),
                        note: 'IMA ADPCM starts afresh every so often. This is how many bytes each such block takes.',
                    });
                return e.fields;
            });
        return {
            title: 'Sound bank index (GABA)',
            summary: [
                ['Sounds', String(count)],
                ['Sound data', bag ? `${bagName}, ${bytesLabel(bag.length)}` : `In ${bagName}, not opened`],
            ],
            fields: [...r.fields, ...list.fields],
            entries,
            links: context.find ? [link] : undefined,
            wanted: bag ? undefined : `The sounds themselves are in ${bagName.toUpperCase()}, next to this file. Open the archive it's in (or the file) to play and save them.`,
            warnings,
        };
    },
};

export default parser;
