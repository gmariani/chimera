import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { engine } from '../engine';
import type { TypedEntry } from '../lib/inspect';

/** Files bigger than this aren't read to play from a list: reading them takes too long. */
const MOST_BYTES = 64 << 20;

/** Sounds read already, by the bytes they're of. */
const read = new WeakMap<Uint8Array, Promise<{ wav: Uint8Array; mime?: string } | null>>();

/** The one sound playing from a list, and how to tell its button it stopped: starting another stops it. */
let playing: { audio: HTMLAudioElement; url: string; stopped: () => void } | null = null;

function stop() {
    if (!playing) return;
    playing.audio.pause();
    URL.revokeObjectURL(playing.url);
    playing.stopped();
    playing = null;
}

/** Whether a file is one a play button is shown for. */
export const hasSound = (t: TypedEntry) => !!t.format.sound && t.entry.size <= MOST_BYTES;

type State = 'idle' | 'reading' | 'playing' | 'silent';

/** Plays a file's sound, and pauses it; the sound is read (or rendered, for music) on the first press. */
export function PlayButton({ entry }: { entry: TypedEntry }) {
    const [state, setState] = useState<State>('idle');
    /** How this button's own sound tells it it stopped, while it's the one playing. */
    const mine = useRef<(() => void) | null>(null);
    // Leaving the list stops what it was playing.
    useEffect(
        () => () => {
            if (playing && playing.stopped === mine.current) stop();
        },
        []
    );

    const press = async () => {
        if (state === 'playing') {
            stop();
            return;
        }
        if (state === 'reading' || state === 'silent') return;
        stop();
        setState('reading');
        let clip = read.get(entry.entry.data);
        if (!clip) {
            clip = engine.sound(entry.entry.data, entry.fileName, entry.format.id).catch(() => null);
            read.set(entry.entry.data, clip);
        }
        const found = await clip;
        if (!found) {
            setState('silent');
            return;
        }
        const url = URL.createObjectURL(new Blob([found.wav as Uint8Array<ArrayBuffer>], { type: found.mime ?? 'audio/wav' }));
        const audio = new Audio(url);
        const stopped = () => setState('idle');
        playing = { audio, url, stopped };
        mine.current = stopped;
        audio.onended = () => playing?.audio === audio && stop();
        try {
            await audio.play();
            setState('playing');
        } catch {
            if (playing?.audio === audio) stop();
            setState('silent');
        }
    };

    const label = state === 'playing' ? `Pause ${entry.fileName}` : state === 'silent' ? `${entry.fileName} has no sound that plays here` : `Play ${entry.fileName}`;
    return (
        <button type='button' className='btn btn-sm btn-icon entry-play' onClick={() => void press()} aria-label={label} title={label} disabled={state === 'silent'}>
            {state === 'reading' ? <Spinner animation='border' size='sm' /> : <i className={`bi ${state === 'playing' ? 'bi-pause-fill' : state === 'silent' ? 'bi-volume-mute' : 'bi-play-fill'}`} />}
        </button>
    );
}
