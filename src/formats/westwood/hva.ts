import { Bytes, field } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { hvaLayout } from './sniff';
import { transformFields } from './voxel-data';

/**
 * TS and RA2 voxel animations (.hva), which move the limbs of the voxel model
 * of the same name: a name, the frame and section (limb) counts, each
 * section's name, then for each frame a 3 × 4 transform per section.
 *
 * The layout is as OpenRA's reader has it
 * (OpenRA.Mods.Cnc/FileFormats/HvaReader.cs, GPL 3:
 * https://github.com/OpenRA/OpenRA), with what the transforms mean from
 * ModEnc's page (https://modenc.renegadeprojects.com/HVA); checked against TS's
 * and RA2's files. The header fields' terms are XCC's names for them
 * (misc/cc_structures.h, GPL 3: https://github.com/OlafvdSpek/xcc).
 */
const parser: FormatParser = {
    parse(data) {
        const layout = hvaLayout(data);
        if (!layout) throw new Error("The counts don't match the size of the file.");
        const b = new Bytes(data);
        const { frames, sections } = layout;
        const names = Array.from({ length: sections }, (_, i) => b.asciiz(24 + i * 16).text.slice(0, 16));
        const matrices = 24 + sections * 16;
        const r = new FieldReader(data, 0);
        r.fixed('Name', 'id', 16, 'Where the file was on the artist’s computer. The game doesn’t use it.');
        r.u32('Frames', 'c_frames', { note: 'How many steps the animation has.' });
        r.u32('Parts', 'c_sections', { note: 'How many parts of the model it moves.' });
        const steps = new Listed('More frames');
        for (let f = 0; sections && f < frames; f++) {
            const at = matrices + f * sections * 48;
            steps.add(field(`Frame ${f}`, at, sections * 48, `${sections} part${sections === 1 ? '' : 's'}`, 'Where each part of the model is, and which way it’s turned, at this step.'), () =>
                names.map((name, s) => ({
                    ...field(name || `Part ${s}`, at + s * 48, 48, '3 rows of 4 numbers', 'How the part is turned, sized and moved.', 't_hva_transform_matrix'),
                    children: transformFields(data, at + s * 48),
                }))
            );
        }

        return {
            title: 'Voxel animation (HVA)',
            summary: [
                ['Frames', String(frames)],
                ['Sections', names.join(', ')],
            ],
            fields: [
                ...r.fields,
                ...(sections
                    ? [
                          {
                              ...field('Names of the parts', 24, sections * 16, `${sections} name${sections === 1 ? '' : 's'}`, 'The model’s parts, as the voxel model with the same name calls them.'),
                              children: names.map((name, i) => field(`Part ${i}`, 24 + i * 16, 16, name || '(empty)', 'Sixteen characters at most, zeros after a shorter name.')),
                          },
                      ]
                    : []),
                ...steps.fields,
            ],
            warnings: [],
        };
    },
};

export default parser;
