import { describe, expect, it } from 'vitest';
import { receiveFile, receiveId } from './receive';

describe('a file from another page', () => {
    it('is asked for by the address', () => {
        expect(receiveId('https://example.com/chimera/#receive=0aF-_9')).toBe('0aF-_9');
        expect(receiveId('https://example.com/chimera/')).toBeNull();
        expect(receiveId('https://example.com/chimera/?receive=1')).toBeNull();
        expect(receiveId('https://example.com/chimera/#receive=')).toBeNull();
        expect(receiveId('https://example.com/chimera/#receive=a%20b')).toBeNull();
        expect(receiveId(`https://example.com/chimera/#receive=${'a'.repeat(65)}`)).toBeNull();
    });

    it('is taken from a page that answers, which is told so', async () => {
        const sender = new BroadcastChannel('chimera-open:answered');
        try {
            const told = new Promise<void>((resolve) => {
                sender.onmessage = ({ data }) => {
                    if (data.type === 'ready') {
                        // What isn't a file is passed over.
                        sender.postMessage(null);
                        sender.postMessage({ type: 'file', file: 'report.pdf' });
                        sender.postMessage({ type: 'file', file: new File([new Uint8Array([0, 255, 13, 10])], 'reçu.pdf') });
                    }
                    if (data.type === 'received') resolve();
                };
            });
            const file = await new Promise<File | null>((resolve) => receiveFile('answered', resolve));
            expect(file?.name).toBe('reçu.pdf');
            expect(new Uint8Array(await file!.arrayBuffer())).toEqual(new Uint8Array([0, 255, 13, 10]));
            await told;
        } finally {
            sender.close();
        }
    });

    it('is given up on when no page answers', async () => {
        expect(await new Promise((resolve) => receiveFile('unanswered', resolve, 20))).toBeNull();
    });
});
