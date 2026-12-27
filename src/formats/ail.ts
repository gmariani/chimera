import { bytesLabel, field } from '../core/bytes';
import { FieldReader, n, plural, quoted } from '../core/field-reader';
import type { Field, FormatParser } from '../core/types';
import { ailLayout } from './ail-sniff';

/**
 * Sound drivers for Miles Design's Audio Interface Library (AIL) 2, from 1991
 * and 1992: what DOS games such as Dune II, Kyrandia and Ultima Underworld
 * load to play music and sound on the player's card (MT32MPU.ADV for a Roland,
 * SBDIG.ADV for a Sound Blaster's digital sound...).
 *
 * A driver is 16-bit x86 code, loaded at the start of a segment, so offsets
 * in it count from the start of the file:
 *
 * - The first word is where the function table is. Before it is a line of
 *   text ending in 0x1A, the end of a DOS text file, so typing the driver at
 *   a DOS prompt shows only the copyright.
 * - The function table: a function number and where its code is, for each
 *   call the driver takes, ending with 0xFFFF. AIL looks a call up there by
 *   number, taking the first match.
 * - The description table that function 100 hands back: the AIL version it
 *   needs, whether it plays music (XMIDI) or digital sound, its usual I/O
 *   port, IRQ and DMA channel, how often it must be called, and where the
 *   names of the devices it drives are. Miles's drivers keep it right after
 *   the function table, and the device names right after it.
 * - The code and its data.
 *
 * Nothing here runs the code. This follows the AIL 2 source John Miles released
 * in 2000 (AIL.INC for the function numbers, AIL.H for the description table,
 * DMASOUND.ASM and MT32.INC for how a driver is laid out):
 * https://github.com/Tronix286/AIL2. The fields' terms are its names, for the
 * functions (AIL.INC) and the description (AIL.H's drvr_desc).
 */

/** Each call AIL 2 makes to a driver, by number: what it does, and its name in AIL.INC. */
const FUNCTIONS: Record<number, [name: string, term: string]> = {
    100: ['Describe the driver', 'AIL_DESC_DRVR'],
    101: ['Detect the device', 'AIL_DET_DEV'],
    102: ['Start the driver', 'AIL_INIT_DRVR'],
    103: ['Service the driver (called on a timer)', 'AIL_SERVE_DRVR'],
    104: ['Shut the driver down', 'AIL_SHUTDOWN_DRVR'],
    120: ['Find a block in a VOC file', 'AIL_INDEX_VOC_BLK'],
    121: ['Register a sound buffer', 'AIL_REG_SND_BUFF'],
    122: ['A sound buffer’s status', 'AIL_SND_BUFF_STAT'],
    123: ['Play a VOC file', 'AIL_P_VOC_FILE'],
    124: ['VOC playback status', 'AIL_VOC_PB_STAT'],
    125: ['Start digital playback', 'AIL_START_D_PB'],
    126: ['Stop digital playback', 'AIL_STOP_D_PB'],
    127: ['Pause digital playback', 'AIL_PAUSE_D_PB'],
    128: ['Resume digital playback', 'AIL_RESUME_D_PB'],
    129: ['Set the digital volume', 'AIL_SET_D_PB_VOL'],
    130: ['The digital volume', 'AIL_D_PB_VOL'],
    131: ['Set the digital panning', 'AIL_SET_D_PB_PAN'],
    132: ['The digital panning', 'AIL_D_PB_PAN'],
    133: ['Convert a VOC file for the card', 'AIL_F_VOC_FILE'],
    134: ['Convert a sound buffer for the card', 'AIL_F_SND_BUFF'],
    150: ['How much memory a sequence needs', 'AIL_STATE_TAB_SIZE'],
    151: ['Register a sequence', 'AIL_REG_SEQ'],
    152: ['Release a sequence', 'AIL_REL_SEQ_HND'],
    153: ['The usual timbre cache size', 'AIL_T_CACHE_SIZE'],
    154: ['Set up the timbre cache', 'AIL_DEFINE_T_CACHE'],
    155: ['Which timbre a sequence needs next', 'AIL_T_REQ'],
    156: ['Install a timbre', 'AIL_INSTALL_T'],
    157: ['Protect a timbre', 'AIL_PROTECT_T'],
    158: ['Unprotect a timbre', 'AIL_UNPROTECT_T'],
    159: ['A timbre’s status', 'AIL_T_STATUS'],
    170: ['Start a sequence', 'AIL_START_SEQ'],
    171: ['Stop a sequence', 'AIL_STOP_SEQ'],
    173: ['Resume a sequence', 'AIL_RESUME_SEQ'],
    174: ['A sequence’s status', 'AIL_SEQ_STAT'],
    175: ['A sequence’s volume', 'AIL_REL_VOL'],
    176: ['A sequence’s tempo', 'AIL_REL_TEMPO'],
    177: ['Set a sequence’s volume', 'AIL_SET_REL_VOL'],
    178: ['Set a sequence’s tempo', 'AIL_SET_REL_TEMPO'],
    179: ['The beat count', 'AIL_BEAT_CNT'],
    180: ['The measure count', 'AIL_BAR_CNT'],
    181: ['Branch to a marker', 'AIL_BRA_INDEX'],
    182: ['A controller’s value', 'AIL_CON_VAL'],
    183: ['Set a controller’s value', 'AIL_SET_CON_VAL'],
    185: ['The notes playing on a channel', 'AIL_CHAN_NOTES'],
    186: ['Send a MIDI channel message', 'AIL_SEND_CV_MSG'],
    187: ['Send a MIDI System Exclusive message', 'AIL_SEND_SYSEX_MSG'],
    188: ['Write to the synthesizer’s display', 'AIL_WRITE_DISP'],
    189: ['Install a callback', 'AIL_INSTALL_CB'],
    190: ['Cancel the callback', 'AIL_CANCEL_CB'],
    191: ['Lock a channel', 'AIL_LOCK_CHAN'],
    192: ['Map a sequence’s channel', 'AIL_MAP_SEQ_CHAN'],
    193: ['Release a channel', 'AIL_RELEASE_CHAN'],
    194: ['The channel a sequence’s channel really plays on', 'AIL_TRUE_SEQ_CHAN'],
};

/** drvr_type (AIL.H). */
const TYPES: Record<number, string> = { 2: 'Digital sound (in the Sound Blaster’s way)', 3: 'Music (XMIDI)' };
const DESCRIPTION_SIZE = 24;
const hex = (v: number) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;

const parser: FormatParser = {
    parse(data) {
        const layout = ailLayout(data);
        if (typeof layout === 'string') throw new Error(`This isn't a Miles sound driver (AIL 2). ${layout}`);
        const { table, functions, tableEnd } = layout;
        const word = (i: number) => data[i] | (data[i + 1] << 8);
        const warnings: string[] = [];
        const latin1 = new TextDecoder('latin1');
        const text = latin1.decode(data.subarray(2, table - 1));

        // The description table, where Miles's drivers keep it: right after the function table, pointing at the device names.
        const d = tableEnd;
        const namesAt = d + DESCRIPTION_SIZE <= data.length ? word(d + 8) : -1;
        const hasDescription = namesAt >= d + DESCRIPTION_SIZE && namesAt < data.length;
        // The device names: each ending in a NUL, the list ending with an empty one.
        const names: { at: number; text: string }[] = [];
        let namesEnd = namesAt;
        if (hasDescription) {
            let ended = false;
            while (namesEnd < data.length) {
                if (!data[namesEnd]) {
                    ended = true;
                    namesEnd++;
                    break;
                }
                const nul = data.indexOf(0, namesEnd);
                const stop = nul < 0 ? data.length : nul;
                names.push({ at: namesEnd, text: latin1.decode(data.subarray(namesEnd, stop)) });
                namesEnd = nul < 0 ? data.length : nul + 1;
            }
            if (!ended) warnings.push('The list of device names runs to the end of the file without the empty name that ends it.');
        }
        const type = hasDescription ? word(d + 2) : -1;
        const api = hasDescription ? word(d) : 0;
        if (hasDescription && !(type in TYPES)) warnings.push(`The driver says it's of type ${type}; AIL 2 knows only 2 (digital sound) and 3 (music).`);
        /** Whether an offset is in the tables rather than the code. */
        const inTables = (at: number) => at < (hasDescription ? d + DESCRIPTION_SIZE : tableEnd) || (hasDescription && at >= namesAt && at < namesEnd);

        // The functions: each one AIL can call, and where its code is.
        const seen = new Set<number>();
        const functionFields: Field[] = functions.map((f, i) => {
            const at = table + i * 4;
            const [name, term] = FUNCTIONS[f.number] ?? [];
            let note = name ? 'Something AIL can ask of the driver, and where the code that does it is.' : 'Not a call AIL 2 makes, so it’s never used.';
            if (!name) warnings.push(`Function ${f.number} isn't one AIL 2 calls, so it's never used.`);
            if (seen.has(f.number)) {
                warnings.push(`Function ${f.number} is listed twice; AIL uses the first.`);
                note = 'This number is listed before, and AIL uses the first.';
            }
            seen.add(f.number);
            if (f.at >= data.length)
                warnings.push(`Function ${f.number} (${name ?? 'unknown'}) is at ${hex(f.at)}, past the end of the file: calling it would run whatever is in memory after the driver.`);
            else if (inTables(f.at)) warnings.push(`Function ${f.number} (${name ?? 'unknown'}) is at ${hex(f.at)}, inside the driver's tables: calling it would run them as code.`);
            return {
                name: `${f.number}: ${name ?? 'Unknown'}`,
                offset: at,
                length: 4,
                value: `code at ${hex(f.at)}`,
                note,
                term,
                children: [
                    field('Function', at, 2, f.number, 'The number AIL asks for it by.'),
                    field('Code at', at + 2, 2, hex(f.at), 'Where its code starts, from the start of the file.', undefined, f.at),
                ],
            };
        });
        if (!seen.has(100)) warnings.push("There's no function 100 (Describe the driver), which AIL calls first: it would refuse to load the driver.");
        const music = functions.some((f) => f.number >= 150);
        const digital = functions.some((f) => f.number >= 120 && f.number < 150);

        const fields: Field[] = [
            field('Function table at', 0, 2, hex(table), 'Where the list of what the driver can do starts, from the start of the file.', undefined, table),
            {
                name: 'Copyright',
                offset: 2,
                length: table - 2,
                value: quoted(text),
                note: 'Who made the driver, which DOS shows when someone types the file.',
                children: [
                    field('Text', 2, table - 3, text, 'The line that shows.'),
                    field('End of text', table - 1, 1, '0x1A', 'Where DOS stops typing a file, so that only this line shows.', undefined, 0x1a),
                ],
            },
            {
                name: 'Function table',
                offset: table,
                length: tableEnd - table,
                value: plural(functions.length, 'function'),
                note: 'What AIL can ask of the driver, each by number.',
                children: [...functionFields, field('End', tableEnd - 2, 2, '0xFFFF', 'A number no function has, which ends the table.', undefined, 0xffff)],
            },
        ];
        if (hasDescription) {
            const port = (v: number) => (v === 0xffff ? 'None set: the driver finds it when it starts' : hex(v));
            const setting = (v: number) => (v === 0xffff ? 'None' : n(v));
            const r = new FieldReader(data, d);
            r.group(
                'Description',
                'drvr_desc',
                () => {
                    r.u16('Needs AIL', 'min_API_version', { show: (v) => `${(v / 100).toFixed(2)} or later`, note: 'The oldest version of Miles’s library the driver works with, stored times 100.' });
                    r.u16('Kind', 'drvr_type', { show: (v) => TYPES[v] ?? `Unknown (${v})`, note: 'What the driver plays.' });
                    r.fixed('File suffix', 'data_suffix', 4, 'What the names of the files it reads itself end in: VOC sound, or its own banks of instruments (AD, OPL, MT).');
                    r.u16('Device names at', 'dev_name_table', { show: hex, note: 'Where the list of the devices it drives is, from the start of the file.' });
                    r.u16('Device names’ segment', 'dev_name_table', { note: 'The other half of that address, filled in when the driver is loaded.' });
                    r.u16('I/O port', 'default_IO', { show: port, note: 'Where the card usually is: the address the computer talks to it at.' });
                    r.u16('IRQ', 'default_IRQ', { show: setting, note: 'Which line the card usually interrupts the computer on, to say that it needs more.' });
                    r.u16('DMA channel', 'default_DMA', { show: setting, note: 'Which channel usually carries sound to the card while the computer does something else.' });
                    r.u16('DRQ', 'default_DRQ', { show: setting, note: 'Which line the card usually asks for that sound on.' });
                    r.u16('Calls per second', 'service_rate', {
                        show: (v) => (v === 0xffff ? 'None: it needn’t be called on a timer' : n(v)),
                        note: 'How often AIL calls function 103, to keep the music going.',
                    });
                    r.u16('Display', 'display_size', {
                        show: (v) => (v ? plural(v, 'character') : 'None'),
                        note: 'How much text fits on the synthesizer’s own screen. Roland’s MT-32 has 20 characters.',
                    });
                    return TYPES[type] ?? `type ${type}`;
                },
                'What the driver is and how its card is usually set up, which function 100 hands back.'
            );
            fields.push(...r.fields, {
                name: 'Device names',
                offset: namesAt,
                length: namesEnd - namesAt,
                value: plural(names.length, 'name'),
                note: 'What the driver plays on. Each name ends in a 0, and an empty one ends the list.',
                children: [
                    ...names.map((x, i) => field(`Device ${i + 1}`, x.at, Math.min(x.text.length + 1, data.length - x.at), x.text, 'A device the driver works with.')),
                    ...(namesEnd > namesAt + names.reduce((sum, x) => sum + Math.min(x.text.length + 1, data.length - x.at), 0)
                        ? [field('End', namesEnd - 1, 1, '0', 'An empty name, which ends the list.')]
                        : []),
                ],
            });
        }

        // Everything else is the code and its data.
        fields.sort((a, b) => a.offset - b.offset);
        const placed: Field[] = [];
        let covered = 0;
        const code = (from: number, to: number) =>
            field('Code and data', from, to - from, bytesLabel(to - from), 'What the driver does, as instructions for the computer’s processor (16-bit x86), and what they work with.');
        for (const f of fields) {
            if (f.offset > covered) placed.push(code(covered, f.offset));
            placed.push(f);
            covered = Math.max(covered, f.offset + f.length);
        }
        if (covered < data.length) placed.push(code(covered, data.length));

        const sound = music && digital ? 'Music and digital sound' : music ? 'Music (XMIDI)' : digital ? 'Digital sound' : 'Neither music nor digital sound';
        return {
            title: 'Sound driver (Miles AIL 2)',
            summary: [
                ['For', names.length ? names.map((x) => x.text).join('; ') : '(its description isn’t where Miles’s drivers keep it)'],
                ['Plays', hasDescription && TYPES[type] ? TYPES[type] : sound],
                ['Functions', `${functions.length} (${functions.filter((f) => FUNCTIONS[f.number]).length} that AIL 2 calls)`],
                ...(hasDescription ? [['Needs', `AIL ${(api / 100).toFixed(2)} or later`] as [string, string]] : []),
                ['Copyright', text],
            ],
            fields: placed,
            // The code runs to the end of the file: there's nothing after it to mark.
            end: data.length,
            warnings,
        };
    },
};

export default parser;
