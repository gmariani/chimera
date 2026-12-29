import { describe, expect, it } from 'vitest';
import type { Parsed } from '../core/types';
import { expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { pixelBenderKernel } from '../testing/samples';
import { detect } from './index';
import parser from './pbj';

const parse = (data: Uint8Array) => parser.parse(data, { name: null, names: [] }) as Parsed;

/** The kernel in a real Flash movie is read in swf/swf.test.ts. */
describe('Pixel Bender kernels', () => {
    it('reads what a kernel says about itself, and its instructions', () => {
        const data = pixelBenderKernel();
        expect(detect(data, null).id).toBe('pbj');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(r.summary).toEqual([
            ['Name', 'Brighten'],
            ['Bytecode version', '1'],
            ['Vendor', 'Chimera'],
            ['Inputs', '1'],
            ['Parameters', '3'],
            ['Instructions', '4'],
        ]);
        expect(says(fieldAt(r.fields, 'Texture'))).toMatchObject({ Number: '0', Channels: '4', Name: 'source' });
        expect(says(fieldAt(r.fields, 'Parameter metadata'))).toMatchObject({ Type: 'float: a number', Key: 'minValue', Value: '0.5' });
        expect(fieldAt(r.fields, 'Code').children!.map((f) => f.value)).toEqual(['f1.xyzw = sampleNearest(texture 0, f0.xy)', 'f2.x = 1.5', 'f2.x = mul(f2.x, f0.z)', 'f1.xyz = mul(f1.xyz, f2.xxx)']);
        expect(says(fieldAt(r.fields, 'Code', '4: mul'))).toEqual({ Instruction: 'mul', Destination: 'f1', 'Parts and size': 'xyz', Source: 'f2', 'Source’s parts': 'xxx', Unused: '1 byte' });
    });

    it('says what doesn’t fit, and refuses what isn’t one', () => {
        const data = pixelBenderKernel();
        const code = fieldAt(parse(data).fields, 'Code').offset;
        const odd = data.slice();
        odd[code] = 0x7f;
        expect(parse(odd).warnings).toEqual(['It has instructions numbered 0x7F, which Pixel Bender doesn’t define.']);
        expect(parse(data.subarray(0, data.length - 3)).warnings).toEqual(['5 bytes after the last instruction are too few for another.']);
        // Cut inside a record: what's there is kept.
        const cut = data.subarray(0, code - 2);
        expect(parse(cut).warnings).toEqual([expect.stringMatching(/^The kernel’s description breaks off at/)]);
        expectTiled(parse(cut).fields, 0, cut.length);
        expect(() => parse(new Uint8Array(20))).toThrow('This isn’t a Pixel Bender kernel');
    });
});
