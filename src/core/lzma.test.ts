import { describe, expect, it } from 'vitest';
import { lzmaProperties, unlzma } from './lzma';

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
/** The text the streams below were made from: 300 lines, 3,741 bytes. */
const TEXT = Array.from({ length: 300 }, (_, i) => `Line ${i}: ${(i * i) % 97}\n`).join('');

/** TEXT, as liblzma (xz 5, Python's lzma module) compresses it to a .lzma file: its defaults, size not given, an end marker. */
const DEFAULTS = hex(
    '5d00008000ffffffffffffffff00261a49c667413b6c89fd226b8e7c44beca0f1cd465a8f5aa926b5c248c77d2d663bbdb980c11dd5b5b32d2550e6a389da4b5ea30c3f5c6873862f59b44ec07b93905' +
        '1c02037729f39a7378653014be4246c3b1ab8669026a148bd0d3c218fbd6d9ce9f67099822f0de1343e48ab9fcb0962797dcea7f46f6391b16f4c6cc748b7ce4c7c2f8b630041ec044bc6214b53f41d4' +
        '96bfdf66b1f1de9a8d2f90aef099fe5f3bc77765d87ad9d82370a9083183d13996c921a69af94502a1a23daca8e24fe1d20199136b1200d4b04d4fb22eb816c82519e8e4a6e99e76cf736c8634e5756e' +
        'a120ab9512aa34e837a2c2d3aea571bab2aca0a2bd423783058d8aafb71d8f40e05e3479f3718a4c70b9c033c5c61daf05475a2175274d129773dc426509cf9dff5225d26cdf4634e1a75b5040f2e477' +
        '2e57918e8c318052ab9056644ec610b6885f3b8c63d042e4425595eb380f8eaaea06b46e8dc4a2ea22374628067f191abfdf520326e8be3b5aa30ce4589668de1ce9dcdade1077a83f3dc3bbe38aaf42' +
        '08f1e562c5602558517209f31e87bffda444713ce6cf2a8b015ecbe92a03ee35b4da6645853211897e91e9f8cb3b0e46d2f0bd545aa4f2f901a0e8a77b2329e3d2ce99cb1c51aac7511b48900cfb0f1b' +
        '437c72f717d8411b56294405bbed662b3cbc95b435ce247020d23beb5bed71df987ebd2aaf5a6df37c53d413feffd8ef4de31ecece55db37280201e4e180987d833272c90816ca8455cdc530df1b7a94' +
        'c092199258832fd9683a2b3b17a6c779e7982dc68b74af1b5777c27e5040d1319059a90f32be912a725fd6ed293eaeae699ab9a4299384d3c84c93d4db8b47848f897e5413b292517caf47170defa6f1' +
        'cdf20fd53301d0a30f9b2c50f618c80f038daf30d851e83be207a367bc9e9dffe92300307c3162fb8cfe794d332b20533fd4f69154b7c7cedf3866c07db29381dde7def8a12eebcd7a387e239ff5b5ef' +
        'e9173273229b6696384687acf484599c1d65b7151d67770ae8ee0a80fa72b3e2ad80bf6c0abbc73eea57c50225b5a1b0efee07bf3d3736c31fceb0d82ec364cfb796ac5a6c6a4366c27efbc3cbfbb837' +
        '1b36144151e594a3dd216d7ad8098f2c436eece1f945ffff8e8a36a5'
);
/** The same, with lc 0, lp 2, pb 0 and a 64 KB dictionary. */
const OTHERS = hex(
    '1200000100ffffffffffffffff00261b1d14df11e661c4e74b7d78843b4db51573a6e50d3bd9ec376276c415f47ab50bdc8750ec64ba2c0a0cfb65a22a073cddac0e8678018a00bbd69b01bc6e73e06d' +
        'd41bd8af626161256a3df0b7e0482fbb5fd1ee8dae6f9fa87a926800ce8abf974d62800c0d521814a0c7570542bd60125587f65325d7cde4ea3bc822d35ecffb0fd6b1ac15062b995501c031ffd758f9' +
        '2522300979df196aecb672b57048c969a9507d37dd4ecfeaefed515d9b786bf6036ae1863968a16e2e050a84a5804cc33ef78dca507de90e29d83c30ae5dbffa3a6c07d4b6f828d1578278e56d88eca0' +
        '63045acf51a400f71389018f6cd3d0250cde135e2bf8d4a4c18c62da8b1d617928682faa8ac872de775938dd072281a7f10d94fe9a6c6a98b0bebcc5eebfa8e644e62240875bc639539746228b3479a6' +
        'ac11c3d7cb3ed896b7d903d80897fc7428e2128561ac3429859d8e99aee02160ddc9d3753f60210934335d37c9d8e03bd5757967dc5898561d2b70ebd156939fdbf752f79088713fe11cf1dee877a620' +
        '59d47b31ad4a339221fbec0f65e73d696446e1223b7aef4d6ebc493da87e6c93c7eefe1da2dc547c38b9cb9ecc0237dc2537341e79b3b8123a422c80740ccfc081c0a0e3728880ef3c8e85d37ecb5e12' +
        '4a44aa8e3003d5f8fbd3ebf337a530a738642d9e8a934144a38786649c6abc9cb2bf2e1eca7163133fe2625775886d2e4827f34ded8f9cf489c994c77eb3a9a7d4ff3b798a4bd6a3a8a378f29bb6edd3' +
        'c019a9d77d3046a04dcbf18721239c8b867e632e062d06c093216298ea952b3429f53441b766a8f4a9b4bfbe4a9dd64551ca11d384370481bd10042280a31cb501be14b281b20328fb7e5966bcdab471' +
        'be4e90bfaf1005861bb26b9f0e355413a13609d898ed63cbd8a72e0edde2867628d15bf6a08dca1182c3cc0d4e691dee7f98571130fa0150b533a3fe97aa9c0adbfb4123fdfe00da4bbba8c0e2a01072' +
        '53c7a6de58bd16f104f40537f42f1663127f2037ea19a2c8bbe124fc7c9e20ba0bb71e0d098d04c6d6eb6662339071e6bd32af6716948909b499558b3e480c3eb22089936f3dfd2936f7e1ebacb21d27' +
        '6f290b37016fefe3de4b4dfe71f1d6ecdfe6dff7992e1f5764d34bea6788a1d9a6b2a13e1fbab682ebcf60a6fc0eb661bd8a5d9b443fbe412d06410e613fefe551e6c1660b7c99781e302b25730c5340' +
        '76dd6ebd402a3abaf8fc84947390cf7c048dd4bd7869b5ba100eddc726bc26b1a7859a0c68cc0d77e55c5ddbfbbff8453f2ad0c12815f2eaf7c257ffe72acc9f'
);
/** What Flash Player 11 wrote for ByteArray.compress("lzma") of writeUTF("Hello World!"), from .minerva's AS3-Demo.sol: the size given, no end marker. */
const FLASH = hex('5d00001000' + '0e00000000000000' + '000003788ec0a1e5061958186676852a667980');

/** A .lzma file's size: null when it's all ones. */
const sizeOf = (d: Uint8Array) => {
    const v = new DataView(d.buffer, d.byteOffset);
    const low = v.getUint32(5, true);
    const high = v.getUint32(9, true);
    return high === 0xffffffff && low === 0xffffffff ? null : high * 2 ** 32 + low;
};
const decode = (d: Uint8Array) => unlzma(lzmaProperties(d), d.subarray(13), sizeOf(d));

describe('unlzma', () => {
    it('decodes what liblzma made, to the end marker, with any lc, lp and pb', () => {
        for (const [d, props] of [
            [DEFAULTS, { lc: 3, lp: 0, pb: 2, dictionary: 1 << 23 }],
            [OTHERS, { lc: 0, lp: 2, pb: 0, dictionary: 1 << 16 }],
        ] as const) {
            expect(lzmaProperties(d)).toEqual(props);
            const r = decode(d);
            expect(new TextDecoder().decode(r.data)).toBe(TEXT);
            expect(r.marker).toBe(true);
            expect(r.read).toBe(d.length - 13);
        }
    });

    it('decodes what Flash Player wrote, to its size, with no end marker', () => {
        const r = decode(FLASH);
        expect(Array.from(r.data)).toEqual([0, 12, ...new TextEncoder().encode('Hello World!')]);
        expect(r.marker).toBe(false);
    });

    it('refuses properties that can’t be', () => {
        expect(() => lzmaProperties(Uint8Array.of(225, 0, 0, 1, 0))).toThrow('The LZMA properties byte is 225: it’s at most 224');
        expect(() => lzmaProperties(Uint8Array.of(0x5d, 0))).toThrow('The LZMA properties are cut short');
    });

    it('refuses data whose range coder doesn’t start with 0', () => {
        const d = FLASH.slice();
        d[13] = 1;
        expect(() => decode(d)).toThrow('starts with 1, not the 0 its range coder always does');
    });

    it('refuses data cut short', () => {
        expect(() => decode(DEFAULTS.subarray(0, 400))).toThrow('The LZMA data ends early.');
    });

    it('refuses a stream whose end marker comes before its size', () => {
        const d = DEFAULTS.slice();
        d.set([0xa0, 0x0e, 0, 0, 0, 0, 0, 0], 5);
        expect(() => decode(d)).toThrow('The LZMA data ends after 3,741 bytes, short of the 3,744 it was given.');
    });

    it('refuses a stream that goes on past its size', () => {
        const d = DEFAULTS.slice();
        d.set([100, 0, 0, 0, 0, 0, 0, 0], 5);
        expect(() => decode(d)).toThrow('The LZMA data goes on past the size it was given.');
    });

    it('refuses a size past what the app allows, before decoding', () => {
        expect(() => unlzma(lzmaProperties(FLASH), FLASH.subarray(13), 2 ** 40)).toThrow('more than the 536,870,912 the app allows');
    });

    it('refuses a match that reaches back past what it has decoded', () => {
        // Damaged data decodes to other matches: the first byte whose damage sends one too far back.
        const d = OTHERS;
        let found = '';
        for (let i = 13 + 5; i < d.length && !found; i++) {
            const bad = d.slice();
            bad[i] ^= 0xff;
            try {
                decode(bad);
            } catch (e) {
                if (/reaches back/.test(String(e))) found = String(e);
            }
        }
        expect(found).toMatch(/The LZMA data reaches back [\d,]+ bytes, (before the start of what’s been decoded|past its [\d,]+-byte dictionary)/);
    });
});
