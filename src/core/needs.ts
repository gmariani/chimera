/**
 * Thrown by a parser that finds, once it's reading the file, that it needs something of the app's own that isn't loaded
 * yet (large tables few files use): load it, then read the file again. `load` never fails; when it couldn't get them,
 * the parser does without.
 */
export class NeedsFirst extends Error {
    constructor(
        what: string,
        readonly load: () => Promise<void>
    ) {
        super(`It needs ${what}, which aren’t loaded yet.`);
    }
}
