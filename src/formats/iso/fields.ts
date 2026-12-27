import { bytesLabel, field } from '../../core/bytes';
import { type BitPart, FieldReader, h, n, plural, quoted, type Shown } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field } from '../../core/types';
import {
    be32,
    both16,
    both32,
    type Descriptor,
    type DirectoryRecord,
    directoryRecord,
    le32,
    type PathTableRecord,
    plainName,
    recordDate,
    recordName,
    rockRidgeName,
    rootSkip,
    SECTOR,
    SYSTEM_AREA,
    systemUseAreas,
    volumeDate,
    xaAt,
} from './layout';

/**
 * An ISO 9660 image's own structures as fields, under the names ECMA-119 gives them: the volume descriptors, path tables,
 * directory records and extended attribute records. Rock Ridge's entries go by IEEE P1281's names (SUSP) and P1282's
 * (RRIP), zisofs' by libisofs' "Description of the zisofs Format", and the boot catalog's by El Torito's. The boot
 * sector a hybrid image starts with goes by the UEFI Specification's names (5.2.1, "Legacy Master Boot Record").
 * CD-ROM XA's attributes, on PlayStation discs and Video CDs, go by the names of libcdio's xa.h
 * (https://github.com/libcdio/libcdio, GPL 3), and its part of the volume descriptor by psx-spx's
 * (https://psx-spx.consoledev.net/cdromformat/): Sony and Philips' own specification isn't public.
 */

const TWICE = 'Its numbers are kept twice, little-endian then big-endian, so that every computer finds them its own way around.';

/** A FieldReader for numbers recorded both ways, and for dates. */
class IsoReader extends FieldReader {
    /** A number kept both ways (7.2.3 and 7.3.3): its little-endian copy is read, and it says when the other differs. */
    both(name: string, term: string, size: 2 | 4, { note, show = n }: Shown = {}): number {
        const { value, agrees } = size === 2 ? both16(this.data, this.at) : both32(this.data, this.at);
        this.push(field(name, this.at, size * 2, `${show(value)}${agrees ? '' : ' (its big-endian copy says otherwise)'}`, note, term, value));
        this.at += size * 2;
        return value;
    }

    /** Bits of a 2-byte big-endian number. */
    bigBits(name: string, term: string, parts: BitPart[], note: string, says: (v: number) => string): number {
        const r = new FieldReader(new Uint8Array([this.data[this.at + 1], this.data[this.at]]), 0, this.at);
        const v = r.bits(name, term, 2, parts, note, says);
        this.fields.push(...r.fields);
        this.at += 2;
        return v;
    }

    /** Text padded with spaces; Joliet's is UCS-2, big-endian. */
    padded(name: string, term: string, size: number, joliet: boolean, note?: string): string {
        const text = recordName(this.data.subarray(this.at, this.at + size), joliet).replace(/[\0 ]+$/, '');
        this.push(field(name, this.at, size, text || '(empty)', note, term, text));
        this.at += size;
        return text;
    }

    /** A 7-byte date (9.1.5). */
    shortDate(name: string, term: string, note?: string): void {
        const date = recordDate(this.data.subarray(this.at, this.at + 7));
        this.group(
            name,
            term,
            () => {
                this.u8('Year', 'Number of years since 1900', { note: 'Counted from 1900.', show: (v) => String(1900 + v) });
                this.u8('Month', 'Month of the year', { note: 'From 1 to 12.' });
                this.u8('Day', 'Day of the month', { note: 'From 1 to 31.' });
                this.u8('Hour', 'Hour of the day', { note: 'From 0 to 23.' });
                this.u8('Minute', 'Minute of the hour', { note: 'From 0 to 59.' });
                this.u8('Second', 'Second of the minute', { note: 'From 0 to 59.' });
                const v = (this.u8At(this.at) << 24) >> 24;
                this.push(
                    field(
                        'Time zone',
                        this.at++,
                        1,
                        v ? `${v < 0 ? '−' : '+'}${n(Math.abs(v) / 4)} hours from UTC` : 'UTC',
                        'Counted in quarter hours, west below zero.',
                        'Offset from Greenwich Mean Time',
                        v
                    )
                );
                return date ?? 'Not given';
            },
            note
        );
    }

    /** A 17-byte date, in digits (8.4.26.1). */
    longDate(name: string, term: string, note: string): void {
        const digits = String.fromCharCode(...this.data.subarray(this.at, this.at + 16)).replace(/\0+$/, '');
        this.push(field(name, this.at, 17, volumeDate(this.data, this.at) ?? 'Not given', note, term, digits));
        this.at += 17;
    }

    /** What's left up to `end`: said to be zeros when it is. */
    rest(end: number, name: string, term: string | undefined, note?: string): void {
        if (end <= this.at) return;
        const zeros = this.data.subarray(this.at, end).every((b) => !b);
        this.push(
            field(name, this.at, end - this.at, zeros ? 'Zeros' : bytesLabel(end - this.at), note ?? (/^(Not used|Reserved)$/.test(name) ? 'Kept free: programs don’t look at it.' : undefined), term)
        );
        this.at = end;
    }
}

const blockAt = (block: number) => (v: number) => `Block ${n(v)} (at ${n(v * block)})`;

// The system area

const PARTITION_TYPES: Record<number, string> = {
    0x00: 'Unused, or the whole image',
    0x01: 'FAT12',
    0x04: 'FAT16',
    0x06: 'FAT16',
    0x07: 'NTFS or exFAT',
    0x0b: 'FAT32',
    0x0c: 'FAT32',
    0x0e: 'FAT16',
    0x17: 'Hidden NTFS',
    0x82: 'Linux swap',
    0x83: 'Linux',
    0xcd: 'ISO 9660, as xorriso marks it',
    0xee: 'The whole disk, kept for a GPT',
    0xef: 'EFI system partition',
};

export function systemArea(data: Uint8Array): Field {
    const size = SYSTEM_AREA * SECTOR;
    const mbr = data[510] === 0x55 && data[511] === 0xaa;
    const note = 'Sectors 0 to 15, which ISO 9660 leaves to the system that uses the disc.';
    if (!mbr) return field('System area', 0, size, data.subarray(0, size).every((b) => !b) ? 'Zeros' : bytesLabel(size), note, 'System Area');
    const r = new IsoReader(data, 0);
    r.group('Boot sector', 'Legacy Master Boot Record', () => {
        r.bytes('Program', 'BootCode', 440, 'What a PC runs when it starts from this image on a USB stick.');
        r.u32('Disk’s number', 'UniqueMBRDiskSignature', { hex: true, note: 'Tells this disk from others.' });
        r.u16('Not known', 'Unknown', { hex: true });
        for (let i = 1; i <= 4; i++) {
            const at = r.at;
            const type = data[at + 4];
            const used = data.subarray(at, at + 16).some((b) => b);
            r.group(`Partition ${i}`, 'PartitionRecord', () => {
                if (!used) {
                    r.bytes('Empty', undefined, 16, 'No partition.');
                    return 'None';
                }
                r.pick('Starts the computer', 'BootIndicator', 1, { 0: 'No', 0x80: 'Yes' });
                r.bytes('First sector, as old disks count', 'StartingCHS', 3, 'By head, cylinder and sector.');
                r.u8('Kind', 'OSType', { hex: true, note: PARTITION_TYPES[type] ? `${PARTITION_TYPES[type]}.` : undefined });
                r.bytes('Last sector, as old disks count', 'EndingCHS', 3, 'By head, cylinder and sector.');
                const start = r.u32('Starts at', 'StartingLBA', { note: 'In sectors of 512 bytes, from the image’s start.' });
                const length = r.u32('Size', 'SizeInLBA', { note: 'In sectors of 512 bytes.' });
                return `${PARTITION_TYPES[type] ?? h(type, 2)}, ${bytesLabel(length * 512)} from ${n(start * 512)}`;
            });
        }
        r.u16('Mark', 'Signature', { hex: true, note: '55 AA, which makes it a boot sector.' });
    });
    const gpt = String.fromCharCode(...data.subarray(512, 520)) === 'EFI PART';
    r.rest(size, 'Rest of the system area', undefined, gpt ? 'It starts with a GUID Partition Table, the newer kind of list of partitions.' : undefined);
    return {
        ...field('System area', 0, size, 'a boot sector (MBR)', `${note} This image is a hybrid: a PC can start from it on a USB stick too, by this boot sector.`, 'System Area'),
        children: r.fields,
    };
}

// The volume descriptors

const KINDS: Record<number, string> = {
    0: 'Boot record',
    1: 'Primary volume descriptor',
    2: 'Supplementary volume descriptor',
    3: 'Volume partition descriptor',
    255: 'Terminator',
};
const KIND_TERMS: Record<number, string> = {
    0: 'Boot Record',
    1: 'Primary Volume Descriptor',
    2: 'Supplementary Volume Descriptor',
    3: 'Volume Partition Descriptor',
    255: 'Volume Descriptor Set Terminator',
};
const KIND_NOTES: Record<number, string> = {
    0: 'Lets a computer start from the disc.',
    1: `What the disc is called, how big it is, and where its files are listed. ${TWICE}`,
    2: `Another list of the same disc’s files, with names in another character set. ${TWICE}`,
    3: 'A part of the disc set aside for something else.',
    255: 'The end of the descriptors.',
};
const UDF: Record<string, [value: string, note: string]> = {
    BEA01: ['Start', 'Starts UDF’s list of what’s on the disc: it has UDF, the file system of DVDs, beside ISO 9660.'],
    NSR02: ['UDF 1.0x–1.50', 'Says which UDF the disc has.'],
    NSR03: ['UDF 2.00 and later', 'Says which UDF the disc has.'],
    TEA01: ['End', 'Ends UDF’s list.'],
};

export function descriptorField(data: Uint8Array, d: Descriptor): Field {
    const r = new IsoReader(data, d.at);
    const end = d.at + SECTOR;
    if (d.udf) {
        r.u8('Kind', 'Structure Type');
        r.fixed('Mark', 'Standard Identifier', 5, 'Says which part of UDF’s list it is.');
        r.u8('Version', 'Structure Version');
        r.rest(end, 'Not used', 'Structure Data');
        const [value, note] = UDF[d.udf] ?? [d.udf, 'Part of UDF’s list of what’s on the disc.'];
        return { ...field(`UDF: ${d.udf}`, d.at, SECTOR, value, note, 'Volume Structure Descriptor'), children: r.fields };
    }
    r.pick('Kind', 'Volume Descriptor Type', 1, KINDS, 'What the rest of the sector is.');
    r.fixed('Mark', 'Standard Identifier', 5, '“CD001”, in every ISO 9660 descriptor.');
    r.u8('Version', 'Volume Descriptor Version', { note: d.type === 2 ? '1 for a supplementary descriptor; 2 for an enhanced one, whose names have fewer limits.' : 'Always 1.' });
    let value = '';
    if (d.type === 0) {
        value = r.fixed('Boot system', 'Boot System Identifier', 32, 'The system that can start from it: “EL TORITO SPECIFICATION” for PCs.');
        if (value === 'EL TORITO SPECIFICATION') {
            r.rest(r.at + 32, 'Not used', 'Unused');
            r.u32('Boot catalog', 'Absolute pointer to first sector of Boot Catalog', { note: 'Where what can be started is listed.', show: blockAt(SECTOR) });
            r.rest(end, 'Not used', 'Unused');
        } else {
            r.padded('Boot name', 'Boot Identifier', 32, false, 'Which start-up, for that system.');
            r.rest(end, 'For the boot system', 'Boot System Use');
        }
    } else if (d.type === 1 || d.type === 2) value = volumeFields(data, r, d);
    else if (d.type === 3) {
        r.rest(r.at + 1, 'Not used', 'Unused Field');
        r.padded('System', 'System Identifier', 32, false, 'The system that can use it.');
        value = r.padded('Name', 'Volume Partition Identifier', 32, false);
        r.both('Starts at', 'Volume Partition Location', 4, { note: 'In blocks, from the image’s start.' });
        r.both('Size', 'Volume Partition Size', 4, { note: 'In blocks.' });
        r.rest(end, 'For the system', 'System Use');
    } else r.rest(end, 'Not used', d.type === 255 ? '(Reserved for future standardization)' : undefined);
    const name = d.type === 2 && d.joliet ? `Supplementary volume descriptor (Joliet, level ${d.joliet})` : (KINDS[d.type] ?? `Descriptor of type ${d.type}`);
    const note = d.joliet ? `Lists the disc’s files again, with the long names Windows shows. ${TWICE}` : KIND_NOTES[d.type];
    return { ...field(name, d.at, SECTOR, value, note, KIND_TERMS[d.type] ?? 'Volume Descriptor'), children: r.fields };
}

/** A primary or supplementary descriptor, from its 8th byte: gives the volume's name. */
function volumeFields(data: Uint8Array, r: IsoReader, d: Descriptor): string {
    const joliet = !!d.joliet;
    const block = both16(data, d.at + 128).value;
    const place = { note: 'Little-endian only.', show: blockAt(block) };
    const orNone = (v: number) => (v ? blockAt(block)(v) : 'None');
    if (d.type === 1) r.rest(r.at + 1, 'Not used', 'Unused Field');
    else r.bits('Flags', 'Volume Flags', 1, [[0, 1, 'Character set isn’t registered', 'bit 0', 'Its escape sequences aren’t all in ISO 2375’s register.']], 'About the character set below.');
    r.padded('System', 'System Identifier', 32, joliet, 'The system that can use sectors 0 to 15.');
    const name = r.padded('Name', 'Volume Identifier', 32, joliet, 'What the disc is called when it’s opened.');
    r.rest(r.at + 8, 'Not used', 'Unused Field');
    r.both('Size', 'Volume Space Size', 4, { note: 'How many blocks the disc’s contents take.', show: (v) => `${n(v)} blocks (${bytesLabel(v * block)})` });
    if (d.type === 1) r.rest(r.at + 32, 'Not used', 'Unused Field');
    else {
        const at = r.at;
        const used = data.subarray(at, at + 32).findLastIndex((b) => b) + 1;
        const codes = Array.from(data.subarray(at, at + used), (b) => h(b, 2).slice(2)).join(' ');
        r.push(
            field(
                'Character set',
                at,
                32,
                joliet ? `Joliet, level ${d.joliet}` : codes || 'None given',
                'Which character set the names are in, as ISO 2022’s codes. Joliet’s mean UCS-2, two bytes per character.',
                'Escape Sequences',
                codes
            )
        );
        r.at += 32;
    }
    r.both('Discs in the set', 'Volume Set Size', 2, { note: 'How many discs belong together.' });
    r.both('Disc’s number', 'Volume Sequence Number', 2, { note: 'Which disc of the set this is, from 1.' });
    r.both('Block size', 'Logical Block Size', 2, { note: 'What every place on the disc is counted in.', show: bytesLabel });
    r.both('Path table’s size', 'Path Table Size', 4, { note: 'The path table lists every folder, so one can be found without going through those above it.', show: bytesLabel });
    r.u32('Path table', 'Location of Occurrence of Type L Path Table', place);
    r.u32('Path table’s spare copy', 'Location of Optional Occurrence of Type L Path Table', { note: 'Little-endian only.', show: orNone });
    r.big('Big-endian path table', 'Location of Occurrence of Type M Path Table', 4, { note: 'Big-endian only, as the table itself is.', show: blockAt(block) });
    r.big('Big-endian path table’s spare copy', 'Location of Optional Occurrence of Type M Path Table', 4, { note: 'Big-endian only.', show: orNone });
    const root = directoryRecord(data, r.at, r.at + 34);
    r.push({
        ...field('Top folder', r.at, 34, root ? blockAt(block)(root.extent) : 'Damaged', 'The record of the folder everything else is in.', 'Directory Record for Root Directory'),
        ...(root ? { children: recordParts(data, root, { block, joliet, skip: null }) } : {}),
    });
    r.at += 34;
    r.padded('Set’s name', 'Volume Set Identifier', 128, joliet, 'What the set of discs is called.');
    const orFile = 'In words, or, starting with “_”, as the name of a file in the top folder that says.';
    r.padded('Publisher', 'Publisher Identifier', 128, joliet, `Who published it. ${orFile}`);
    r.padded('Prepared by', 'Data Preparer Identifier', 128, joliet, `Who put its contents together. ${orFile}`);
    r.padded('Made with', 'Application Identifier', 128, joliet, `What the contents are for; programs that make discs put their own name here. ${orFile}`);
    r.padded('Copyright file', 'Copyright File Identifier', 37, joliet, 'The file in the top folder with the copyright notice.');
    r.padded('Abstract file', 'Abstract File Identifier', 37, joliet, 'The file in the top folder that says what the disc is about.');
    r.padded('Bibliography file', 'Bibliographic File Identifier', 37, joliet, 'The file in the top folder with its bibliography.');
    r.longDate('Made', 'Volume Creation Date and Time', 'Kept in digits, then the time zone.');
    r.longDate('Changed', 'Volume Modification Date and Time', 'When its contents were last changed.');
    r.longDate('Out of date from', 'Volume Expiration Date and Time', 'When what’s on it is no longer good.');
    r.longDate('Good from', 'Volume Effective Date and Time', 'When it may first be used.');
    r.u8('Layout’s version', 'File Structure Version', { note: 'Which version of the directory records and path table: 1, or 2 for an enhanced descriptor’s.' });
    r.rest(r.at + 1, 'Reserved', '(Reserved for future standardization)');
    const use = data.subarray(r.at, r.at + 512);
    const xa = String.fromCharCode(...use.subarray(141, 149)) === 'CD-XA001';
    const blank = use.every((b) => !b || b === 0x20);
    if (xa)
        r.group(
            'For the program that made it',
            'Application Use',
            () => {
                const after = r.at + 512;
                r.rest(r.at + 141, 'Not used', 'Application Use Area', 'Free for any use.');
                r.fixed('Mark', 'CD-XA Identifying Signature', 8, 'Says that this is a CD-ROM XA disc, as PlayStation’s and Video CDs are.');
                r.rest(r.at + 2, 'Flags', 'CD-XA Flags', 'What they mean isn’t known. Real discs have zeros.');
                r.rest(r.at + 8, 'Startup folder', 'CD-XA Startup Directory', 'Real discs leave it empty.');
                r.rest(r.at + 8, 'Reserved', 'CD-XA Reserved');
                r.rest(after, 'Not used', 'Application Use Area', 'Free for any use.');
                return 'CD-ROM XA’s mark';
            },
            'Free for any use. CD-ROM XA puts its mark here.'
        );
    else {
        r.push(field('For the program that made it', r.at, 512, blank ? 'Empty' : 'Used', 'Free for any use.', 'Application Use'));
        r.at += 512;
    }
    r.rest(d.at + SECTOR, 'Reserved', '(Reserved for future standardization)');
    return name || '(no name)';
}

// Directories

/** How a directory's records are read: its block size, whether its names are Joliet's, and the bytes SUSP's entries start after (null: no Rock Ridge). */
export interface RecordContext {
    block: number;
    joliet: boolean;
    skip: number | null;
}

const RECORD_FLAGS: BitPart[] = [
    [0, 1, 'Hidden', 'Existence', 'The person needn’t be shown it.'],
    [1, 1, 'Folder', 'Directory', 'It’s a folder, not a file.'],
    [2, 1, 'Goes with another file', 'Associated File', 'As a Mac file’s second half, its resource fork, does.'],
    [3, 1, 'Has records', 'Record', 'Its extended attributes say how its contents are divided into records.'],
    [4, 1, 'Protected', 'Protection', 'Its extended attributes say who may read it.'],
    [5, 2, 'Reserved', 'Reserved'],
    [7, 1, 'Goes on', 'Multi-Extent', 'More of the file follows, in the next record.'],
];

const XA_ATTRIBUTES: BitPart[] = [
    [0, 1, 'Its owner can read it', 'XA_PERM_RUSR'],
    [2, 1, 'Its owner can run it', 'XA_PERM_XUSR'],
    [4, 1, 'Its group can read it', 'XA_PERM_RGRP'],
    [6, 1, 'Its group can run it', 'XA_PERM_XGRP'],
    [8, 1, 'Everyone can read it', 'XA_PERM_ROTH'],
    [10, 1, 'Everyone can run it', 'XA_PERM_XOTH'],
    [11, 1, 'In data sectors', 'XA_ATTR_MODE2FORM1', 'Mode 2, form 1: 2,048 bytes per sector, with codes that correct errors.'],
    [12, 1, 'In streaming sectors', 'XA_ATTR_MODE2FORM2', 'Mode 2, form 2: 2,324 bytes per sector, for sound and video, with nothing to correct errors.'],
    [13, 1, 'Interleaved', 'XA_ATTR_INTERLEAVED', 'Its sectors alternate between streams, such as a video and its sound, so that they play together.'],
    [14, 1, 'CD audio', 'XA_ATTR_CDDA', 'It’s one of the disc’s audio tracks, which an image of the data track doesn’t have.'],
    [15, 1, 'Folder', 'XA_ATTR_DIRECTORY', 'It’s a folder, not a file.'],
];

/** What kind of file its XA attributes say it is. */
function xaKind(v: number): string {
    const kinds = [
        [0x8000, 'folder'],
        [0x4000, 'CD audio'],
        [0x2000, 'interleaved'],
        [0x1000, 'streaming sectors'],
        [0x0800, 'data sectors'],
    ] as const;
    const text = kinds
        .filter(([bit]) => v & bit)
        .map(([, name]) => name)
        .join(', ');
    return text ? text[0].toUpperCase() + text.slice(1) : 'No kind given';
}

function xaAttributes(r: IsoReader): void {
    r.group(
        'CD-ROM XA attributes',
        'iso9660_xa_t',
        () => {
            r.big('Group', 'group_id', 2, { note: 'The number of the group it belongs to. Big-endian, as the others here are.' });
            r.big('Owner', 'user_id', 2, { note: 'The number of the user it belongs to.' });
            const attributes = r.bigBits('Kind and permissions', 'attributes', XA_ATTRIBUTES, 'Who may use it, and which kind of sectors it’s in.', xaKind);
            r.fixed('Mark', 'signature', 2, 'Always “XA”.');
            r.u8('File number', 'filenum', { note: 'Its sectors carry the same number, which tells them from another file’s they alternate with. 0 when they don’t alternate.' });
            r.rest(r.at + 5, 'Reserved', 'reserved');
            return xaKind(attributes);
        },
        'What CD-ROM XA adds about a file, on PlayStation discs and Video CDs.'
    );
}

function recordParts(data: Uint8Array, d: DirectoryRecord, { block, joliet, skip }: RecordContext): Field[] {
    const r = new IsoReader(data, d.at);
    const end = d.at + d.length;
    r.u8('Record’s size', 'Length of Directory Record (LEN_DR)', { note: 'Where the next record starts. 0 would mean the rest of the sector is empty.', show: bytesLabel });
    r.u8('Extended attributes’ size', 'Extended Attribute Record Length', {
        note: 'How many blocks before its contents say who may read it, and more.',
        show: (v) => (v ? plural(v, 'block') : 'None'),
    });
    r.both('Starts at', 'Location of Extent', 4, { note: 'The block its contents start in.', show: blockAt(block) });
    r.both('Size', 'Data Length', 4, { note: 'How big its contents are; for a folder, its records and the empty rest of their sectors.', show: bytesLabel });
    r.shortDate('Recorded', 'Recording Date and Time', 'When it was put on the disc; programs that make discs mostly give the file’s own date.');
    r.bits('Flags', 'File Flags', 1, RECORD_FLAGS, 'What kind of record it is.');
    r.u8('Unit’s size', 'File Unit Size', { note: 'For a file recorded in pieces with others’ between them: how many blocks each piece takes. 0 for a file in one piece.' });
    r.u8('Gap’s size', 'Interleave Gap Size', { note: 'How many blocks are between those pieces.' });
    r.both('Disc’s number', 'Volume Sequence Number', 2, { note: 'Which disc of the set it’s on.' });
    const size = r.u8('Name’s size', 'Length of File Identifier (LEN_FI)', { note: 'How many bytes the name takes.', show: bytesLabel });
    const raw = recordName(d.rawName, joliet);
    if (size)
        r.push(
            field(
                'Name',
                r.at,
                size,
                raw === '.' ? 'The folder itself' : raw === '..' ? 'The folder above it' : raw,
                size === 1 && d.rawName[0] < 2
                    ? 'Every folder starts with these two: 0 for itself, 1 for the one it’s in.'
                    : `${joliet ? 'Two bytes per character, big-endian. ' : ''}A file’s ends in “;” and its version.`,
                'File Identifier',
                size === 1 && d.rawName[0] < 2 ? d.rawName[0] : raw
            )
        );
    r.at += size;
    if (size % 2 === 0) r.rest(Math.min(r.at + 1, end), 'Padding', 'Padding Field', 'Makes the record an even number of bytes.');
    if (r.at >= end) return r.fields;
    if (skip === null) {
        if (xaAt(data, r.at, end)) xaAttributes(r);
        r.rest(end, 'For the system', 'System Use', 'Free for the system that made the disc.');
        return r.fields;
    }
    const entries = Math.min(end, r.at + skip);
    if (xaAt(data, r.at, entries)) xaAttributes(r);
    if (skip) r.rest(entries, 'Skipped', 'System Use', 'The disc says to skip these bytes in every record: another system’s.');
    r.fields.push(...systemUseEntries(data, r.at, end, block));
    return r.fields;
}

/** The name a record goes by: Rock Ridge's when it has one. */
function nameOf(data: Uint8Array, d: DirectoryRecord, { block, joliet, skip }: RecordContext): string {
    const raw = recordName(d.rawName, joliet);
    if (raw === '.') return '. (this folder)';
    if (raw === '..') return '.. (the folder above)';
    const own = skip === null ? null : rockRidgeName(systemUseAreas(data, d.systemUse, skip, block).areas);
    return own ?? plainName(raw);
}

/** A directory, its records and what's between them: `records` is what the list of them may still use, given back in `spare`. */
export function directoryField(
    data: Uint8Array,
    dir: { path: string; extent: number; size: number },
    context: RecordContext,
    kind: string,
    most: { fields: number; files: number }
): { field: Field; spare: { fields: number; files: number } } {
    const start = dir.extent * context.block;
    const end = Math.min(start + dir.size, data.length);
    const listed = new Listed('More records', 'Directory Record', most);
    let records = 0;
    for (let at = start; at < end;) {
        const sectorEnd = Math.min(end, (Math.floor((at - start) / SECTOR) + 1) * SECTOR + start);
        const d = data[at] ? directoryRecord(data, at, sectorEnd) : null;
        if (!d) {
            const zeros = data.subarray(at, sectorEnd).every((b) => !b);
            listed.add(
                field(
                    zeros ? 'Rest of the sector' : 'Not read',
                    at,
                    sectorEnd - at,
                    zeros ? 'Zeros' : bytesLabel(sectorEnd - at),
                    zeros ? 'A record never crosses from one sector into the next.' : 'Not a record that fits its sector.'
                ),
                () => []
            );
            at = sectorEnd;
            continue;
        }
        // The top folder's own record says how many bytes to skip: it's read from its start, or after CD-ROM XA's attributes.
        const own = !dir.path && at === start && context.skip !== null ? { ...context, skip: rootSkip(d.systemUse) } : context;
        const folder = d.flags & 2;
        records++;
        listed.add(
            field(
                nameOf(data, d, own),
                at,
                d.length,
                folder ? 'Folder' : bytesLabel(d.size),
                folder ? 'Where a folder’s records are.' : 'Where a file is, and what’s known about it.',
                'Directory Record'
            ),
            () => recordParts(data, d, own)
        );
        at += d.length;
    }
    const whole = field(
        `Directory ${dir.path || '/'}${kind}`,
        start,
        end - start,
        plural(records, 'record'),
        `What’s in the folder: a record for each file and folder, starting with itself and the one it’s in. ${TWICE}`,
        'Directory'
    );
    return { field: { ...whole, children: listed.fields }, spare: listed.spare };
}

/** A path table, record by record: `at` its place, and `records` what pathTable read there (null when they don't fit). */
export function pathTableField(
    name: string,
    at: number,
    size: number,
    records: PathTableRecord[] | null,
    { block, joliet }: RecordContext,
    bigEndian: boolean,
    most: { fields: number; files: number },
    data: Uint8Array
): { field: Field; spare: { fields: number; files: number } } {
    const listed = new Listed('More folders', 'Path Table Record', most);
    const end = at + size;
    let next = at;
    for (const [i, t] of (records ?? []).entries()) {
        const label = i ? recordName(t.name, joliet) : '/ (the top folder)';
        const length = Math.min(t.length, end - t.at);
        listed.add(field(label, t.at, length, `Number ${n(i + 1)}`, 'A folder, and the number others call it by.', 'Path Table Record'), () => {
            const r = new IsoReader(data, t.at);
            r.u8('Name’s size', 'Length of Directory Identifier (LEN_DI)', { note: 'How many bytes the name takes.', show: bytesLabel });
            r.u8('Extended attributes’ size', 'Extended Attribute Record Length', {
                note: 'How many blocks before its records say who may read it, and more.',
                show: (v) => (v ? plural(v, 'block') : 'None'),
            });
            const place = { note: 'The block its records start in.', show: blockAt(block) };
            const parent = { note: 'The number of the folder it’s in, in this table, counted from 1. The top folder is in itself.' };
            if (bigEndian) {
                r.big('Starts at', 'Location of Extent', 4, place);
                r.big('In folder', 'Parent Directory Number', 2, parent);
            } else {
                r.u32('Starts at', 'Location of Extent', place);
                r.u16('In folder', 'Parent Directory Number', parent);
            }
            r.push(
                field(
                    'Name',
                    r.at,
                    t.name.length,
                    i ? label : 'The top folder',
                    i ? 'The folder’s own name, without those it’s in.' : 'A single 0: the top folder has no name.',
                    'Directory Identifier',
                    i ? label : t.name[0]
                )
            );
            r.at += t.name.length;
            r.rest(t.at + length, 'Padding', 'Padding Field', 'Makes the record an even number of bytes.');
            return r.fields;
        });
        next = t.at + length;
    }
    if (records && next < end) listed.add(field('Not used', next, end - next, bytesLabel(end - next), 'After the last record.'), () => []);
    const note = `Every folder on the disc in one list, each with the number of the one it’s in, for finding one without going through those above it. ${bigEndian ? 'Big-endian' : 'Little-endian'}; the disc has it the other way around too.`;
    const whole = field(name, at, size, records ? plural(records.length, 'folder') : 'Not read', note, bigEndian ? 'Type M Path Table' : 'Type L Path Table');
    return { field: { ...whole, ...(listed.fields.length ? { children: listed.fields } : {}) }, spare: listed.spare };
}

const PERMISSIONS: BitPart[] = (
    [
        ['The system’s own', 0],
        ['Its owner', 4],
        ['Its group', 8],
        ['Anyone', 12],
    ] as const
).flatMap(([who, bit]): BitPart[] => [
    [bit, 1, `${who} can read it`, `Bit ${bit}`, undefined, { 0: 'Yes', 1: 'No' }],
    [bit + 1, 1, 'Reserved', `Bit ${bit + 1}`, 'Always 1.', { 0: '0', 1: '1' }],
    [bit + 2, 1, `${who} can run it`, `Bit ${bit + 2}`, undefined, { 0: 'Yes', 1: 'No' }],
    [bit + 3, 1, 'Reserved', `Bit ${bit + 3}`, 'Always 1.', { 0: '0', 1: '1' }],
]);

/** The extended attribute record before a file's or a directory's contents (9.5). */
export function extendedAttributes(data: Uint8Array, at: number, size: number, path: string): Field {
    const r = new IsoReader(data, at);
    const end = at + size;
    if (size >= 250) {
        r.both('Owner', 'Owner Identification', 2, { note: 'The owner’s number; 0 when it isn’t given.' });
        r.both('Group', 'Group Identification', 2, { note: 'The number of the owner’s group.' });
        // The permissions are kept big-endian (7.2.2).
        r.bigBits('Who may use it', 'Permissions', PERMISSIONS, 'Each bit is a no when it’s set. Big-endian.', (v) => (v & 0x5555 ? 'Not everyone' : 'Everyone'));
        r.longDate('Made', 'File Creation Date and Time', 'Kept in digits, then the time zone.');
        r.longDate('Changed', 'File Modification Date and Time', 'When it was last changed.');
        r.longDate('Out of date from', 'File Expiration Date and Time', 'When it’s no longer good.');
        r.longDate('Good from', 'File Effective Date and Time', 'When it may first be used.');
        r.pick(
            'Records',
            'Record Format',
            1,
            { 0: 'None given', 1: 'All one size', 2: 'Of any size, each after its size (little-endian)', 3: 'Of any size, each after its size (big-endian)' },
            'How its contents are divided.'
        );
        r.pick(
            'Records’ line ends',
            'Record Attributes',
            1,
            { 0: 'Each a line of its own', 1: 'The first byte says how many', 2: 'In the records themselves' },
            'What to do between records when it’s printed.'
        );
        r.both('Record’s size', 'Record Length', 2, { note: 'How long each of the file’s records is, or the longest can be.', show: bytesLabel });
        r.padded('System', 'System Identifier', 32, false, 'The system that can use the next field.');
        r.rest(r.at + 64, 'For the system', 'System Use', 'Free for that system to use.');
        r.u8('Version', 'Extended Attribute Record Version', { note: 'Always 1.' });
        const escapes = r.u8('Character sets’ size', 'Length of Escape Sequences (LEN_ESC)', { note: 'Of the codes at the end that name the file’s character sets.', show: bytesLabel });
        r.rest(r.at + 64, 'Reserved', '(Reserved for future standardization)');
        const use = r.both('Program’s part’s size', 'Length of Application Use (LEN_AU)', 2, { note: 'Of what follows for the program that uses the file.', show: bytesLabel });
        r.rest(Math.min(end, r.at + use), 'For the program', 'Application Use');
        r.rest(Math.min(end, r.at + escapes), 'Character sets', 'Escape Sequences', 'Which character sets its contents are in, as ISO 2022’s codes.');
    }
    r.rest(end, 'Rest of its blocks', undefined, 'The file starts at the next one.');
    return { ...field(`${path} (extended attributes)`, at, size, bytesLabel(size), 'Who may use it, and when, before its contents.', 'Extended Attribute Record'), children: r.fields };
}

// Rock Ridge

const MODE_KINDS: Record<number, [string, string]> = {
    1: ['p', 'Pipe'],
    2: ['c', 'Character device'],
    4: ['d', 'Folder'],
    6: ['b', 'Block device'],
    8: ['-', 'File'],
    10: ['l', 'Symbolic link'],
    12: ['s', 'Socket'],
};
/** A POSIX file mode as "ls -l" shows it. */
export function modeText(mode: number): string {
    const three = (v: number, special: number, on: string) => `${v & 4 ? 'r' : '-'}${v & 2 ? 'w' : '-'}${special ? (v & 1 ? on : on.toUpperCase()) : v & 1 ? 'x' : '-'}`;
    return `${MODE_KINDS[mode >>> 12]?.[0] ?? '?'}${three(mode >> 6, mode & 0o4000, 's')}${three(mode >> 3, mode & 0o2000, 's')}${three(mode, mode & 0o1000, 't')}`;
}
const MODE_BITS: BitPart[] = [
    [12, 4, 'Kind', 'S_IFMT', 'A file, a folder, a link, or something else.', Object.fromEntries(Object.entries(MODE_KINDS).map(([k, v]) => [k, v[1]]))],
    [11, 1, 'Runs as its owner', 'S_ISUID'],
    [10, 1, 'Runs as its group', 'S_ISGID'],
    [9, 1, 'Sticky', 'S_ISVTX', 'In a folder, only a file’s owner can delete it.'],
    [8, 1, 'Its owner can read it', 'S_IRUSR'],
    [7, 1, 'Its owner can write to it', 'S_IWUSR'],
    [6, 1, 'Its owner can run it', 'S_IXUSR'],
    [5, 1, 'Its group can read it', 'S_IRGRP'],
    [4, 1, 'Its group can write to it', 'S_IWGRP'],
    [3, 1, 'Its group can run it', 'S_IXGRP'],
    [2, 1, 'Anyone can read it', 'S_IROTH'],
    [1, 1, 'Anyone can write to it', 'S_IWOTH'],
    [0, 1, 'Anyone can run it', 'S_IXOTH'],
];
const STAMPS: [name: string, term: string][] = [
    ['Made', 'CREATION'],
    ['Changed', 'MODIFY'],
    ['Last read', 'ACCESS'],
    ['Attributes changed', 'ATTRIBUTES'],
    ['Backed up', 'BACKUP'],
    ['Out of date from', 'EXPIRATION'],
    ['Good from', 'EFFECTIVE'],
];

type EntryReader = (r: IsoReader, end: number, block: number) => string | void;
const ENTRIES: Record<string, [name: string, note: string, read: EntryReader]> = {
    SP: [
        'Rock Ridge is used',
        'In the top folder’s own record: says entries like this one are used across the disc.',
        (r) => {
            r.u16('Check', 'Check Bytes', { hex: true, note: 'BE EF, to be sure it’s this and not another system’s bytes.' });
            r.u8('Bytes to skip', 'Bytes Skipped (LEN_SKP)', { note: 'How many bytes of another system’s come before the entries in every other record.' });
        },
    ],
    CE: [
        'Goes on elsewhere',
        'Where the rest of this record’s entries are: a record holds 255 bytes at most.',
        (r, _end, block) => {
            const at = r.both('Block', 'Block Location of Continuation Area', 4, { note: 'The block they’re in.' });
            const offset = r.both('Place in the block', 'Offset to Start of Continuation Area', 4, { note: 'In bytes.' });
            const size = r.both('Size', 'Length of the Continuation Area', 4, { note: 'How many bytes they take.', show: bytesLabel });
            return `${bytesLabel(size)} at ${n(at * block + offset)}`;
        },
    ],
    PD: ['Padding', 'Bytes to be ignored.', (r, end) => r.rest(end, 'Padding', 'Padding Area')],
    ST: ['End of the entries', 'Nothing after it is an entry.', () => {}],
    ER: [
        'Which extension is used',
        'Names what the entries follow, so a program knows whether it understands them.',
        (r, end) => {
            const sizes = (['Name’s size', 'Description’s size', 'Source’s size'] as const).map((name, i) =>
                r.u8(name, ['Identifier Length (LEN_ID)', 'Descriptor Length (LEN_DES)', 'Source Length (LEN_SRC)'][i], { note: 'How many bytes it takes.', show: bytesLabel })
            );
            r.u8('Extension’s version', 'Extension Version (EXT_VER)', { note: 'Which version of it.' });
            const [id] = (
                [
                    ['Name', 'Extension Identifier (EXT_ID)', '“RRIP_1991A” or “IEEE_P1282” for Rock Ridge.'],
                    ['Description', 'Extension Descriptor (EXT_DES)', 'What it’s for, in words.'],
                    ['Source', 'Extension Specification Source (EXT_SRC)', 'Where its specification can be had.'],
                ] as const
            ).map(([name, term, note], i) => {
                const size = Math.min(sizes[i], end - r.at);
                return size > 0 ? r.fixed(name, term, size, note) : '';
            });
            return id;
        },
    ],
    ES: ['Which extension’s entries follow', 'For a disc that uses several.', (r) => void r.u8('Extension', 'Extension Sequence', { note: 'Its place among the “ER” entries, from 0.' })],
    PX: [
        'Unix attributes',
        'What kind of file it is, whose, and who may do what with it.',
        (r, end) => {
            const mode = r.u32At(r.at);
            // The number is kept both ways; its bits are shown from the little-endian copy.
            r.bits('Kind and permissions', 'POSIX File Mode', 4, MODE_BITS, 'As “ls -l” shows them.', modeText);
            const whole = r.fields.at(-1);
            if (whole) whole.length = 8;
            r.at += 4;
            r.both('Names', 'POSIX File Links', 4, { note: 'How many names the file has: links to it, or a folder’s own.' });
            const user = r.both('Owner', 'POSIX File User ID', 4, { note: 'The owner’s number; 0 is root.' });
            const group = r.both('Group', 'POSIX File Group ID', 4, { note: 'The group’s number.' });
            if (end - r.at >= 8) r.both('File’s number', 'POSIX File Serial Number', 4, { note: 'Its inode: records with the same one are the same file.' });
            return `${modeText(mode)}, owner ${user}, group ${group}`;
        },
    ],
    PN: [
        'Device',
        'For a device: which one.',
        (r) => {
            r.both('Number, high half', 'Dev_t High', 4, { note: 'The kind of device, on most systems.' });
            r.both('Number, low half', 'Dev_t Low', 4, { note: 'Which one of that kind.' });
        },
    ],
    SL: [
        'Where the link goes',
        'The path a symbolic link stands for, a piece at a time.',
        (r, end) => {
            r.bits('Flags', 'Flags', 1, [[0, 1, 'Goes on', 'CONTINUE', 'In the next “SL” entry.']], 'Whether this is all of it.');
            let path = '';
            let joined = true;
            while (r.at + 2 <= end) {
                r.group(
                    'Piece',
                    'Component Record',
                    () => {
                        const flags = r.bits(
                            'Flags',
                            'Component Flags',
                            1,
                            [
                                [0, 1, 'Goes on', 'CONTINUE', 'In the next piece.'],
                                [1, 1, 'This folder', 'CURRENT', '“.”'],
                                [2, 1, 'The folder above', 'PARENT', '“..”'],
                                [3, 1, 'The top folder', 'ROOT', '“/”'],
                            ],
                            'Whether it’s a name, or one of the folders that go by a sign.'
                        );
                        const size = r.u8('Size', 'Component Length (LEN_CP)', { note: 'How many bytes the name takes.', show: bytesLabel });
                        const fits = Math.min(size, end - r.at);
                        const text = flags & 2 ? '.' : flags & 4 ? '..' : flags & 8 ? '/' : fits > 0 ? r.fixed('Name', 'Component Content', fits, 'A folder’s or file’s name.') : '';
                        path += `${joined || path.endsWith('/') ? '' : '/'}${text}`;
                        joined = !!(flags & 1);
                        return text;
                    },
                    'One step of the path.'
                );
            }
            return path;
        },
    ],
    NM: [
        'Name',
        'The file’s name as Unix has it, any length and case.',
        (r, end) => {
            const flags = r.bits(
                'Flags',
                'Flags',
                1,
                [
                    [0, 1, 'Goes on', 'CONTINUE', 'In the next “NM” entry.'],
                    [1, 1, 'This folder', 'CURRENT', 'The name is “.”.'],
                    [2, 1, 'The folder above', 'PARENT', 'The name is “..”.'],
                ],
                'Whether this is all of it, or a sign for a folder.'
            );
            if (r.at >= end) return flags & 2 ? '.' : flags & 4 ? '..' : '';
            const text = new TextDecoder().decode(r.data.subarray(r.at, end));
            r.push(field('Name', r.at, end - r.at, text, 'In UTF-8, mostly: the disc doesn’t say.', 'Name Content', text));
            r.at = end;
            return text;
        },
    ],
    CL: [
        'Moved folder',
        'Not a file: a folder that was here, moved up because ISO 9660 allows only 8 levels.',
        (r, _end, block) => void r.both('It’s at', 'Location of Child Directory', 4, { note: 'The block its records start in.', show: blockAt(block) }),
    ],
    PL: [
        'Where the folder was',
        'In a moved folder: the one it belongs in.',
        (r, _end, block) => void r.both('Belongs in', 'Location of Parent Directory', 4, { note: 'The block that folder’s records start in.', show: blockAt(block) }),
    ],
    RE: ['A moved folder', 'It belongs elsewhere: programs don’t show it here.', () => {}],
    TF: [
        'Dates',
        'When it was made, changed and read, one after another for each bit set.',
        (r, end) => {
            const flags = r.bits(
                'Which dates',
                'Flags',
                1,
                [...STAMPS.map(([name, term], i): BitPart => [i, 1, name, term]), [7, 1, 'In digits', 'LONG_FORM', 'Each takes 17 bytes, in digits; else 7, in numbers.']],
                'A bit for each date that follows.'
            );
            const size = flags & 0x80 ? 17 : 7;
            const names: string[] = [];
            for (const [i, [name]] of STAMPS.entries()) {
                if (!(flags & (1 << i)) || r.at + size > end) continue;
                if (size === 17) r.longDate(name, 'Time Stamp', 'Kept in digits, then the time zone.');
                else r.shortDate(name, 'Time Stamp', 'As a record’s date is kept.');
                names.push(name);
            }
            return names.join(', ');
        },
    ],
    SF: [
        'Sparse file',
        'Its stretches of zeros were left out.',
        (r, end) => {
            r.both('Full size, high half', 'Virtual File Size High', 4);
            if (end - r.at >= 8) r.both('Full size, low half', 'Virtual File Size Low', 4);
            if (end > r.at) r.u8('Index’s depth', 'Table Depth', { note: 'How many levels its index has.' });
        },
    ],
    RR: [
        'Which entries it has',
        'From Rock Ridge’s first versions; no longer used.',
        (r) =>
            void r.bits(
                'Entries',
                'RR',
                1,
                ['PX', 'PN', 'SL', 'NM', 'CL', 'PL', 'RE', 'TF'].map((s, i): BitPart => [i, 1, s, `bit ${i}`])
            ),
    ],
    ZF: [
        'Compressed file (zisofs)',
        'Its contents are compressed with zlib, block by block: Linux unpacks it as it reads. It’s listed here still compressed.',
        (r) => {
            r.fixed('Method', 'Algorithm', 2, '“pz”: zlib, in blocks.');
            r.u8('Header’s size', 'Header Size Div 4', { show: (v) => bytesLabel(v * 4) });
            r.u8('Block size', 'Log2 of Block Size', { note: 'Kept as a power of 2.', show: (v) => (v < 32 ? bytesLabel(2 ** v) : `2 to the ${v}`) });
            return `${bytesLabel(r.both('Unpacked size', 'Uncompressed Size', 4, { show: bytesLabel }))} unpacked`;
        },
    ],
    AA: ['Apple’s attributes', 'A Mac file’s type and creator, or its ProDOS type.', () => {}],
};
/** The bytes of its own each needs, past the 4 every entry has, to be broken down. */
const LEAST: Record<string, number> = { SP: 3, CE: 24, ER: 4, ES: 1, PX: 32, PN: 16, SL: 1, NM: 1, CL: 8, PL: 8, TF: 1, SF: 8, RR: 1, ZF: 12 };

/** The entries of a record's system use area, or of a continuation area, up to `end`. */
export function systemUseEntries(data: Uint8Array, from: number, end: number, block: number): Field[] {
    const out: Field[] = [];
    let at = from;
    while (at + 4 <= end) {
        const length = data[at + 2];
        if (length < 4 || at + length > end || !data[at]) break;
        const sign = String.fromCharCode(data[at], data[at + 1]);
        const known = ENTRIES[sign];
        const r = new IsoReader(data, at);
        r.push(field('Kind', at, 2, quoted(sign), 'Two letters that say which entry it is.', 'Signature Word', sign));
        r.at += 2;
        r.u8('Size', 'Length', { note: 'The whole entry’s, these bytes included.', show: bytesLabel });
        r.u8('Version', 'System Use Entry Version', { note: 'The version of this kind of entry.' });
        const value = known && length - 4 >= (LEAST[sign] ?? 0) ? known[2](r, at + length, block) : undefined;
        r.rest(at + length, known ? 'Its data' : 'Not known', 'Data');
        out.push({
            ...field(known?.[0] ?? `Entry ${quoted(sign)}`, at, length, value || undefined, known?.[1] ?? 'Not a kind of entry this app knows.', `“${sign}” System Use Entry`),
            children: r.fields,
        });
        at += length;
        if (sign === 'ST') break;
    }
    if (at < end) {
        const zeros = data.subarray(at, end).every((b) => !b);
        out.push(field(zeros ? 'Padding' : 'Not known', at, end - at, zeros ? 'Zeros' : bytesLabel(end - at), zeros ? 'After the last entry.' : 'Not an entry.'));
    }
    return out;
}

// El Torito

const PLATFORMS: Record<number, string> = { 0: 'x86 (BIOS)', 1: 'PowerPC', 2: 'Mac', 0xef: 'EFI' };
export const platformName = (v: number): string => PLATFORMS[v] ?? `platform ${v}`;
const MEDIA: Record<number, { name: string; size?: number }> = {
    0: { name: 'no emulation' },
    1: { name: '1.2 MB floppy', size: 1_228_800 },
    2: { name: '1.44 MB floppy', size: 1_474_560 },
    3: { name: '2.88 MB floppy', size: 2_949_120 },
    4: { name: 'hard disk' },
};
const CATALOG_NOTE = 'The boot catalog’s';

export interface BootImage {
    label: string;
    at: number;
    size: number;
    media: string;
}

/** The boot catalog's entries (32 bytes each), and the images they name. `limit` is where reading stops. */
export function bootCatalog(data: Uint8Array, catalog: number, limit: number): { fields: Field[]; images: BootImage[]; end: number } {
    const r = new IsoReader(data, catalog);
    const images: BootImage[] = [];
    r.group(
        'Validation entry',
        'Validation Entry',
        () => {
            r.u8('Mark', 'Header ID', { note: 'Always 1.' });
            const platform = r.u8('For', 'Platform ID', { show: platformName, note: 'The computers it starts.' });
            r.rest(r.at + 2, 'Reserved', 'Reserved');
            r.fixed('Maker', 'ID string', 24, 'Who made the disc.');
            r.u16('Checksum', 'Checksum Word', { hex: true, note: 'Makes the entry’s 16-bit numbers add up to 0.' });
            r.u16('End mark', 'Key byte', { hex: true, note: '55 AA, as a boot sector ends in.' });
            return platformName(platform);
        },
        `${CATALOG_NOTE} first entry: which computers it’s for, and a check that it is one.`
    );
    const bootEntry = (label: string, section: boolean) =>
        r.group(
            label,
            section ? 'Section Entry' : 'Initial/Default Entry',
            () => {
                const bootable = r.pick('Can be started', 'Boot Indicator', 1, { 0x88: 'Yes', 0: 'No' }, 'Whether the computer may start from it.') === 0x88;
                const kind = r.bits(
                    'Acts as',
                    'Boot media type',
                    1,
                    [
                        [0, 4, 'Kind', 'bits 0 to 3', 'No emulation, a floppy or a hard disk.', (v) => MEDIA[v]?.name ?? `media ${v}`],
                        ...(section
                            ? ([
                                  [5, 1, 'More about it follows', 'bit 5', 'In an extension entry.'],
                                  [6, 1, 'Has an ATAPI driver', 'bit 6', 'For a drive on an IDE cable.'],
                                  [7, 1, 'Has SCSI drivers', 'bit 7', 'For SCSI drives.'],
                              ] as BitPart[])
                            : []),
                    ],
                    'The disk the image is taken for; with no emulation, it’s just loaded and run.',
                    (v) => MEDIA[v & 15]?.name ?? `media ${v & 15}`
                );
                const media = MEDIA[kind & 15] ?? { name: `media ${kind & 15}` };
                r.u16('Loaded at', 'Load Segment', { hex: true, note: 'The memory segment it’s loaded into; 0 means the usual one, 0x07C0.' });
                r.u8('Partition’s kind', 'System Type', { hex: true, note: 'A copy of the image’s own partition type, for a hard disk.' });
                r.rest(r.at + 1, 'Not used', 'Unused');
                const sectors = r.u16('Sectors loaded', 'Sector Count', { note: 'How many sectors of 512 bytes the computer loads before running it.' });
                const rba = r.u32('Starts at', 'Load RBA', { note: 'In sectors of 2,048 bytes.', show: blockAt(SECTOR) });
                if (section) {
                    r.pick('Chosen by', 'Selection criteria type', 1, { 0: 'Nothing', 1: 'Language and version (IBM)' }, 'What the computer goes by to pick this entry.');
                    r.rest(r.at + 19, 'What to choose by', 'Vendor unique selection criteria', 'In its maker’s own form.');
                } else r.rest(r.at + 20, 'Not used', 'Unused');
                images.push({ label, at: rba * SECTOR, size: media.size ?? sectors * 512, media: media.name });
                return `${bootable ? 'bootable' : 'not bootable'}, ${media.name}, block ${n(rba)}`;
            },
            'An image the computer can start from.'
        );
    bootEntry('Default entry', false);
    for (let section = 1; section <= 32 && r.at + 32 <= limit; section++) {
        const kind = data[r.at];
        if (kind !== 0x90 && kind !== 0x91) break;
        let count = 0;
        r.group(
            `Section ${section}`,
            'Section Header Entry',
            () => {
                r.pick('Kind', 'Header Indicator', 1, { 0x90: 'More sections follow', 0x91: 'The last section' }, 'Whether another section follows this one’s entries.');
                const platform = r.u8('For', 'Platform ID', { show: platformName, note: 'The computers it starts.' });
                count = r.u16('Entries', 'Number of section entries following this header', { note: 'How many of the next entries are this section’s.' });
                r.fixed('Name', 'ID string', 28, 'What the computer can pick the section by.');
                return `${plural(count, 'entry')}, ${platformName(platform)}`;
            },
            'Entries for another kind of computer.'
        );
        for (let e = 0; e < count && e < 64 && r.at + 32 <= limit; e++) {
            bootEntry(`Section ${section} entry ${e + 1}`, true);
            while (data[r.at] === 0x44 && r.at + 32 <= limit)
                r.group('More about that entry', 'Section Entry Extension', () => {
                    r.u8('Mark', 'Extension Indicator', { hex: true, note: 'Always 44.' });
                    r.bits('Flags', 'Bits', 1, [[5, 1, 'Another follows', 'bit 5']]);
                    r.rest(r.at + 30, 'What to choose by', 'Vendor unique selection criteria', 'In its maker’s own form.');
                });
        }
        if (kind === 0x91) break;
    }
    return { fields: r.fields, images, end: r.at };
}

/** Where the L and M path tables a descriptor points to are, the optional copies too. */
export function pathTablePlaces(data: Uint8Array, d: Descriptor, block: number): { at: number; bigEndian: boolean; spare: boolean }[] {
    return [
        { at: le32(data, d.at + 140) * block, bigEndian: false, spare: false },
        { at: le32(data, d.at + 144) * block, bigEndian: false, spare: true },
        { at: be32(data, d.at + 148) * block, bigEndian: true, spare: false },
        { at: be32(data, d.at + 152) * block, bigEndian: true, spare: true },
    ].filter((p) => p.at);
}
