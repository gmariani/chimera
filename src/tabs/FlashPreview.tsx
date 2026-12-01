import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';

/**
 * A Flash movie, played in Ruffle on request. Playing it runs its ActionScript, which a hostile movie is made of, so
 * nothing runs until it's asked for, and then only in .chimera's Flash player frame (flash/index.html, built from
 * src/flash): sandboxed, with an origin of its own, no network and a policy of its own. The movie goes to it as bytes,
 * a copy of the file's, once the frame says it's ready.
 */
export function FlashPreview({ width, height, data }: { width: number; height: number; data: Uint8Array }) {
    // The bytes it was started for: another file opened in its place starts stopped.
    const [started, setStarted] = useState<Uint8Array | null>(null);
    const playing = started === data;
    const frame = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        if (!playing) return;
        const onMessage = (event: MessageEvent) => {
            const target = frame.current?.contentWindow;
            if (!target || event.source !== target || (event.data as { flashPlayer?: string } | null)?.flashPlayer !== 'ready') return;
            const movie = data.slice().buffer;
            // The frame's origin is opaque, so it has no name to send to: it's the frame's window, checked above.
            target.postMessage({ movie }, '*', [movie]);
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [playing, data]);

    // The stage's shape; a movie that gives none (0 × 0) gets Flash Player's default, 550 × 400.
    const [w, h] = width > 0 && height > 0 ? [width, height] : [550, 400];
    return (
        <div className='flash'>
            {playing ? (
                <>
                    <iframe
                        ref={frame}
                        className='flash-frame'
                        src='flash/index.html'
                        title='Flash movie, playing in Ruffle'
                        sandbox='allow-scripts'
                        allow='autoplay'
                        referrerPolicy='no-referrer'
                        style={{ maxWidth: `${w}px`, aspectRatio: `${w} / ${h}` }}
                    />
                    <p className='small mt-2 mb-0'>
                        <Button size='sm' variant='outline-light' onClick={() => setStarted(null)}>
                            <i className='bi bi-stop-fill me-1' />
                            Stop
                        </Button>
                    </p>
                </>
            ) : (
                <div className='flash-start' style={{ maxWidth: `${w}px`, aspectRatio: `${w} / ${h}` }}>
                    <Button variant='outline-light' onClick={() => setStarted(data)}>
                        <i className='bi bi-play-fill me-1' />
                        Play in Ruffle
                    </Button>
                    <p className='small mb-0'>
                        Playing it runs the movie’s scripts. They run in Ruffle, walled off from .chimera and from the network: they can’t reach your files, this page or anywhere else. A movie that
                        loads others, or anything from the web, plays without them.
                    </p>
                </div>
            )}
        </div>
    );
}
