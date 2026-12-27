import { bytesLabel } from '../../core/bytes';
import type { FormatParser } from '../../core/types';

/** RA2's sound banks (audio.bag): raw sound, one after another, with no headers. The .idx of the same name says where each sound is. */
const parser: FormatParser = {
    parse(data, context) {
        const index = `${(context.name ?? 'audio.bag').replace(/\.[^.]+$/, '')}.idx`;
        return {
            title: 'Sound bank data (RA2)',
            summary: [
                ['Size', bytesLabel(data.length)],
                ['Sounds', `Listed in ${index}`],
            ],
            fields: [
                {
                    name: 'Sounds',
                    offset: 0,
                    length: data.length,
                    value: bytesLabel(data.length),
                    note: `The sounds, one after another, with nothing between to say where one ends. ${index} has each one's name, place and kind.`,
                },
            ],
            wanted: `Open ${index.toUpperCase()}, next to this file, to play and save the sounds by name.`,
            warnings: [],
        };
    },
};

export default parser;
