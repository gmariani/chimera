import { Bytes, bytesLabel, field, fillGaps, hex } from '../core/bytes';
import type { Field } from '../core/types';

/**
 * The DOS header and stub that Windows and OS/2 programs (PE, NE, LE, LX) start with: a DOS program of their own, which
 * says they need Windows (or runs a DOS extender), and at 0x3C where their own header is. The fields are named as
 * winnt.h names IMAGE_DOS_HEADER's; see mz.ts for DOS programs themselves.
 */

const h = (v: number, digits: number) => `0x${hex(v, digits)}`;

/** Fields that cover the bytes `from` to `to`, with what none of them covers named `between`. */
function within(fields: Field[], from: number, to: number, between: string): Field[] {
    const out: Field[] = [];
    let covered = from;
    for (const f of fields.filter((f) => f.offset >= from && f.offset + f.length <= to).sort((x, y) => x.offset - y.offset)) {
        if (f.offset > covered) out.push(field(between, covered, f.offset - covered, bytesLabel(f.offset - covered)));
        out.push(f);
        covered = Math.max(covered, f.offset + f.length);
    }
    if (covered < to) out.push(field(between, covered, to - covered, bytesLabel(to - covered)));
    return out;
}

/** IMAGE_DOS_HEADER: what DOS reads to run the stub, and where the newer header (`kind`: PE, NE, LE) is. Only the fields inside `end`. */
export function dosHeader(b: Bytes, end: number, newAt: number, kind: string): Field[] {
    const w = (at: number) => h(b.u16(at), 4);
    const paragraphs = (at: number) => `${b.u16(at).toLocaleString('en-US')} paragraphs (${bytesLabel(b.u16(at) * 16)})`;
    const zeros = (at: number, n: number) => (b.data.subarray(at, at + n).every((v) => v === 0) ? 'Zeros' : 'Not zeros');
    const all = [
        field('Signature', 0, 2, '"MZ"', 'Marks a DOS program. Every Windows program starts as one, so that DOS can say it needs Windows.', 'e_magic', '0x5A4D'),
        field('Bytes in the last page', 2, 2, b.u16(2), 'How many bytes of the last 512-byte page are the DOS program’s: 0 for all of them.', 'e_cblp'),
        field('Pages', 4, 2, b.u16(4), 'How many 512-byte pages DOS loads, this header included.', 'e_cp'),
        field('Relocations', 6, 2, b.u16(6), 'How many places in the DOS program DOS changes to where it loaded it.', 'e_crlc'),
        field('Header size', 8, 2, paragraphs(8), 'The DOS header’s size, in 16-byte paragraphs: the DOS program starts after it.', 'e_cparhdr', b.u16(8)),
        field('Least extra memory', 0x0a, 2, paragraphs(0x0a), 'The memory the DOS program can’t run without beyond its own size, in 16-byte paragraphs.', 'e_minalloc', b.u16(0x0a)),
        field('Most extra memory', 0x0c, 2, paragraphs(0x0c), 'The most memory it asks for beyond its own size, in 16-byte paragraphs.', 'e_maxalloc', b.u16(0x0c)),
        field('Stack segment (SS)', 0x0e, 2, w(0x0e), 'Where the DOS program’s stack is, in paragraphs from where it’s loaded.', 'e_ss'),
        field('Stack pointer (SP)', 0x10, 2, w(0x10), 'The top of the DOS program’s stack, in its segment.', 'e_sp'),
        field('Checksum', 0x12, 2, b.u16(0x12) ? w(0x12) : 'Not set', 'Nothing checks it.', 'e_csum', w(0x12)),
        field('Instruction pointer (IP)', 0x14, 2, w(0x14), 'Where the DOS program starts running, in its code segment.', 'e_ip'),
        field('Code segment (CS)', 0x16, 2, w(0x16), 'The segment the DOS program starts running in, in paragraphs from where it’s loaded.', 'e_cs'),
        field(
            'Relocations at',
            0x18,
            2,
            b.u16(0x18),
            'Where the DOS relocations are, from the start of the file. Windows programs have it 0x40 or more, past the fields of a newer header.',
            'e_lfarlc'
        ),
        field('Overlay number', 0x1a, 2, b.u16(0x1a), '0: the program itself, not an overlay.', 'e_ovno'),
        field('Reserved', 0x1c, 8, zeros(0x1c, 8), 'Should be 0. Linkers and packers sometimes leave their mark here.', 'e_res'),
        field('OEM ID', 0x24, 2, b.u16(0x24), 'Which maker the next field is for. Nothing uses it.', 'e_oemid'),
        field('OEM information', 0x26, 2, b.u16(0x26), 'Nothing uses it.', 'e_oeminfo'),
        field('Reserved', 0x28, 20, zeros(0x28, 20), 'Should be 0.', 'e_res2'),
        field(`${kind} header at`, 0x3c, 4, newAt, `Where the program’s own header ("${kind}") is, counting from the start of the file.`, 'e_lfanew', h(newAt, 8)),
    ];
    return within(all, 0, end, `Cut short by the ${kind} header`);
}

/**
 * The DOS stub's parts, when it's the usual one: code that prints a message with DOS's print function (INT 21h, function
 * 9), which prints up to a "$", and then quits.
 */
export function dosStub(data: Uint8Array, from: number, to: number): { children?: Field[] } {
    const b = new Bytes(data);
    const text = b.ascii(from, to - from);
    const m = /This program[^$]{0,200}\$/.exec(text);
    if (!m) return {};
    const at = from + m.index;
    const message = m[0]
        .slice(0, -1)
        .replace(/[\r\n]+/g, ' ')
        .trim();
    return {
        children: fillGaps(
            data,
            [
                ...(at > from ? [field('Code', from, at - from, bytesLabel(at - from), 'Prints the message below and quits, under DOS.')] : []),
                field('Message', at, m[0].length, `"${message}"`, 'What the stub prints, ending with the "$" DOS’s print function stops at.'),
            ],
            from,
            to,
            'After the message',
            'Nothing prints or runs these: usually room left so the header after starts at a round place.'
        ),
    };
}
