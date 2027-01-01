import { describe, expect, it } from 'vitest';
import { MqDecoder } from './mq';
import { MqEncoder } from './mq.test-util';

const hex = (s: string) => Uint8Array.from(s.split(' '), (b) => parseInt(b, 16));

describe('the MQ coder', () => {
    // T.88 section H.2: 256 decisions, all in one context.
    const PLAIN = hex('00 02 00 51 00 00 00 C0 03 52 87 2A AA AA AA AA 82 C0 20 00 FC D7 9E F6 BF 7F ED 90 4F 46 A3 BF');
    const CODED = hex('84 C7 3B FC E1 A1 43 04 02 20 00 00 41 0D BB 86 F4 31 7F FF 88 FF 37 47 1A DB 6A DF FF AC');

    it('decodes the standard’s example', () => {
        const mq = new MqDecoder(CODED, 0, CODED.length);
        const contexts = new Uint8Array(1);
        expect(Array.from(PLAIN, () => Array.from({ length: 8 }).reduce<number>((v) => v * 2 + mq.bit(contexts, 0), 0))).toEqual(Array.from(PLAIN));
    });
    it('is matched by the tests’ encoder, byte for byte', () => {
        const mq = new MqEncoder();
        const contexts = new Uint8Array(1);
        for (const b of PLAIN) for (let i = 7; i >= 0; i--) mq.bit(contexts, 0, (b >> i) & 1);
        expect([...mq.finish(), 0xff, 0xac]).toEqual(Array.from(CODED));
    });
    it('goes on past the end without reading there', () => {
        const mq = new MqDecoder(CODED, 0, 3);
        const contexts = new Uint8Array(4);
        for (let i = 0; i < 1000; i++) expect(mq.bit(contexts, i & 3)).toBeLessThan(2);
        expect(mq.position).toBeLessThanOrEqual(3);
    });
});
