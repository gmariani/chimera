import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, ButtonGroup } from 'react-bootstrap';
import type { DrawingPreview } from '../core/types';
import type { UiPreview } from '../engine';
import { download, safeName } from '../lib/download';
import { drawDrawing } from '../lib/draw';

/**
 * A presentation's slides (or a document's pages), one at a time, with a list of them to pick from and the speaker's notes beneath. Each is
 * asked of the parsing worker when it's looked at; the one before stays up until it comes.
 */
export function SlidesPreview({ preview, fileName }: { preview: Extract<UiPreview, { kind: 'slides' }>; fileName: string }) {
    const { slides } = preview;
    const one = preview.of ?? 'slide';
    const One = one === 'page' ? 'Page' : 'Slide';
    const [at, setAt] = useState(0);
    const [drawn, setDrawn] = useState<{ preview: unknown; at: number; drawing: DrawingPreview | null; error?: string } | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const list = useRef<HTMLOListElement>(null);
    // Another file's slides start over.
    const [shown, setShown] = useState(preview);
    if (shown !== preview) {
        setShown(preview);
        setAt(0);
    }

    useEffect(() => {
        let gone = false;
        preview.draw(at).then(
            (drawing) => !gone && setDrawn({ preview, at, drawing }),
            (e: unknown) => !gone && setDrawn({ preview, at, drawing: null, error: e instanceof Error ? e.message : String(e) })
        );
        return () => {
            gone = true;
        };
    }, [preview, at]);
    const mine = drawn?.preview === preview ? drawn : null;
    const drawing = mine?.drawing;
    // The last one's shape stays until the next is drawn.
    const { width, height } = drawing ?? preview;

    useEffect(() => {
        const el = canvas.current;
        if (!el || !drawing) return;
        const draw = () => {
            const density = window.devicePixelRatio || 1;
            drawDrawing(el, drawing, ((el.getBoundingClientRect().width || drawing.width) / drawing.width) * density, density);
        };
        draw();
        // Drawn again when the page gives it more room or less, so it stays sharp.
        const watch = new ResizeObserver(draw);
        watch.observe(el);
        return () => watch.disconnect();
    }, [drawing]);

    const go = (to: number) => setAt(Math.max(0, Math.min(slides.length - 1, to)));
    const keys = (e: KeyboardEvent) => {
        const to = { ArrowRight: at + 1, ArrowDown: at + 1, PageDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, PageUp: at - 1, Home: 0, End: slides.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        go(to);
        list.current?.querySelectorAll('button')[Math.max(0, Math.min(slides.length - 1, to))]?.focus();
    };
    const save = async () => {
        if (!drawing) return;
        const c = document.createElement('canvas');
        drawDrawing(c, drawing, 2);
        const blob = await new Promise<Blob | null>((done) => c.toBlob(done, 'image/png'));
        if (blob) download(blob, `${safeName(fileName.replace(/\.[^.]+$/, ''))} ${one} ${at + 1}.png`);
    };
    const slide = slides[at];

    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <div className='slide-stage'>
                    <canvas
                        ref={canvas}
                        className={`slide-canvas${mine && mine.at !== at ? ' is-waiting' : ''}`}
                        style={{ aspectRatio: `${width} / ${height}`, maxWidth: `calc(75vh * ${width / height})` }}>
                        {`${One} ${at + 1}${slide?.title ? `: ${slide.title}` : ''}`}
                    </canvas>
                    {mine?.error && (
                        <p className='small text-danger mt-3 mb-0'>
                            This {one} couldn’t be drawn: {mine.error}
                        </p>
                    )}
                </div>
                {slide?.notes && (
                    <div className='slide-notes'>
                        <div className='slide-notes-title'>Speaker’s notes</div>
                        <p className='mb-0'>{slide.notes}</p>
                    </div>
                )}
            </div>
            <div className='cell cell--side'>
                <div className='d-flex align-items-center gap-3 mb-3'>
                    <ButtonGroup size='sm'>
                        <Button variant='outline-light' disabled={at === 0} onClick={() => go(at - 1)} aria-label={`${One} before`}>
                            <i className='bi bi-chevron-left' />
                        </Button>
                        <Button variant='outline-light' disabled={at >= slides.length - 1} onClick={() => go(at + 1)} aria-label={`Next ${one}`}>
                            <i className='bi bi-chevron-right' />
                        </Button>
                    </ButtonGroup>
                    <span className='small'>
                        {One} {(at + 1).toLocaleString('en-US')} of {slides.length.toLocaleString('en-US')}
                    </span>
                    <Button size='sm' variant='outline-light' className='ms-auto' onClick={save} disabled={!drawing}>
                        <i className='bi bi-image me-1' /> Save PNG
                    </Button>
                </div>
                {slides.length > 1 && (
                    <ol className='slide-list' ref={list}>
                        {slides.map((s, i) => (
                            <li key={i}>
                                <button type='button' className={i === at ? 'is-current' : ''} aria-current={i === at} onClick={() => go(i)} onKeyDown={keys}>
                                    <span className='slide-list-number'>{(i + 1).toLocaleString('en-US')}</span>
                                    <span className='slide-list-title'>{s.title || (one === 'page' ? 'No text' : 'No title')}</span>
                                    {s.notes && <i className='bi bi-chat-left-text' title='Has notes' />}
                                    {s.hidden && <i className='bi bi-eye-slash' title='Hidden in the show' />}
                                </button>
                            </li>
                        ))}
                    </ol>
                )}
                {drawing?.note && mine?.at === at && <p className='small text-body-secondary mb-2'>{drawing.note}</p>}
                {preview.note && <p className='small text-body-secondary mb-0'>{preview.note}</p>}
            </div>
        </div>
    );
}
