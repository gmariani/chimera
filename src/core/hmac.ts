/**
 * HMAC (RFC 2104): a hash of a message that only someone with the key can make, so a change to the message shows.
 * `block` is the size of the blocks the hash works in: 64 bytes for MD5, SHA-1 and SHA-256, 128 for SHA-384 and SHA-512.
 */
export function hmac(hash: (data: Uint8Array) => Uint8Array, block: number, key: Uint8Array, message: Uint8Array): Uint8Array {
    const short = key.length > block ? hash(key) : key;
    const pass = (fill: number, data: Uint8Array) => {
        const bytes = new Uint8Array(block + data.length).fill(fill, 0, block);
        for (let i = 0; i < short.length; i++) bytes[i] ^= short[i];
        bytes.set(data, block);
        return hash(bytes);
    };
    return pass(0x5c, pass(0x36, message));
}
