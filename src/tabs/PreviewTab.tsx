import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Button, ButtonGroup, Form, Spinner } from 'react-bootstrap';
import type { AudioClip, DrawingPreview as Drawing, IndexedImage, VideoFrame } from '../core/types';
import { engine, type UiPreview } from '../engine';
import { CodeBlock, Muted, SectionTitle, Tip } from '../components/ui';
import { download, safeName } from '../lib/download';
import { drawDrawing } from '../lib/draw';
import { PaletteSelect, usePalettes } from '../lib/palettes';
import { zip } from '../lib/zip';
import { DialogPreview } from './DialogPreview';
import { DocumentPreview } from './DocumentPreview';
import { FlashPreview } from './FlashPreview';
import { MapPreview } from './MapPreview';
import { SlidesPreview } from './SlidesPreview';
import { TablePreview } from './TablePreview';
import { VoxelViewer } from './VoxelViewer';
import { TeamColorSelect, useTeamColor } from '../components/TeamColor';
import { maxOf } from '../core/math';

const stem = (name: string) => name.replace(/\.[^.]+$/, '');

/**
 * The other way of drawing a preview (its switch off), asked of the parsing
 * worker the first time it's wanted, then kept.
 */
function useOff<T>(toggle: { off(): Promise<T> } | undefined, on: boolean): { other: T | null; waiting: boolean; error: string | null } {
    const [got, setGot] = useState<{ toggle: unknown; other: T | null; error: string | null } | null>(null);
    const asked = useRef<unknown>(null);
    useEffect(() => {
        if (on || !toggle || asked.current === toggle) return;
        asked.current = toggle;
        toggle.off().then(
            (other) => setGot({ toggle, other, error: null }),
            (e: unknown) => setGot({ toggle, other: null, error: e instanceof Error ? e.message : String(e) })
        );
    }, [on, toggle]);
    const mine = got?.toggle === toggle ? got : null;
    return { other: mine?.other ?? null, waiting: !on && !!toggle && !mine, error: mine?.error ?? null };
}

/** A note beside a preview's switch while the other view is on its way, or why it couldn't be drawn. */
function OffNote({ waiting, error }: { waiting: boolean; error: string | null }) {
    if (waiting)
        return (
            <p className='small mb-3'>
                <Spinner as='span' animation='border' size='sm' className='me-1' /> Drawing…
            </p>
        );
    if (error) return <p className='small text-danger mb-3'>Couldn't draw it that way: {error}</p>;
    return null;
}

export function PreviewTab({
    preview,
    fileName,
    data,
    onOpenName,
    onShowPlace,
}: {
    preview: UiPreview;
    fileName: string;
    /** The file's bytes: what a Flash movie's preview plays. */
    data: Uint8Array;
    /** Opens the first of these files found among the files in use; false if none is. */ onOpenName?: (names: string[]) => Promise<boolean>;
    /** Shows these bytes in the Structure view. */
    onShowPlace?: (place: { offset: number; length: number }) => void;
}) {
    switch (preview.kind) {
        case 'images':
            return (
                <ImagesPreview
                    frames={preview.frames}
                    ownPalette={preview.palette}
                    paletteName={preview.paletteName}
                    transparentIndex={preview.transparentIndex}
                    shadowIndex={preview.shadowIndex}
                    columns={preview.columns}
                    legend={preview.legend}
                    remap={preview.remap}
                    toggle={preview.toggle}
                    fileName={fileName}
                />
            );
        case 'palette':
            return <PalettePreview colors={preview.colors} fileName={fileName} />;
        case 'picture':
            return <PicturePreview width={preview.width} height={preview.height} rgba={preview.rgba} toggle={preview.toggle} fileName={fileName} />;
        case 'drawing':
            return <DrawingPreview drawing={preview} fileName={fileName} />;
        case 'slides':
            return <SlidesPreview preview={preview} fileName={fileName} />;
        case 'audio':
            return <AudioPreview clip={preview} fileName={fileName} />;
        case 'music':
            return <MusicPreview preview={preview} fileName={fileName} />;
        case 'video':
            return <VideoPreview preview={preview} fileName={fileName} />;
        case 'flash':
            return <FlashPreview width={preview.width} height={preview.height} data={data} />;
        case 'table':
            return <TablePreview columns={preview.columns} groups={preview.groups} rows={preview.rows} sheet={preview.sheet} note={preview.note} onOpenName={onOpenName} onShowPlace={onShowPlace} />;
        case 'dialog':
            return <DialogPreview preview={preview} />;
        case 'document':
            return <DocumentPreview preview={preview} />;
        case 'map':
            return <MapPreview latitude={preview.latitude} longitude={preview.longitude} facts={preview.facts} note={preview.note} />;
        case 'voxels':
            return <VoxelViewer parts={preview.parts} frameCount={preview.frameCount} ownPalette={preview.palette} remap={preview.remap} fileName={fileName} />;
        case 'text':
            return (
                <CodeBlock copy maxLines={preview.maxLines} language={preview.language}>
                    {preview.text.length > 500_000 ? `${preview.text.slice(0, 500_000)}\n… (${preview.text.length - 500_000} more characters)` : preview.text}
                </CodeBlock>
            );
        case 'stack':
            return (
                <>
                    {preview.items.map((item, i) => (
                        <section key={i} className='mb-5'>
                            <SectionTitle className='mb-3'>{item.title}</SectionTitle>
                            <PreviewTab preview={item.preview} fileName={fileName} data={data} onOpenName={onOpenName} onShowPlace={onShowPlace} />
                        </section>
                    ))}
                </>
            );
    }
}

/** How to turn palette indexes into colors. */
interface Paint {
    palette: Uint8Array;
    transparentIndex?: number;
    shadowIndex?: number;
}

/** Paints indexed pixels through a palette. */
function toImageData(image: IndexedImage, { palette, transparentIndex, shadowIndex }: Paint): ImageData {
    const out = new ImageData(image.width, image.height);
    const rgba = out.data;
    for (let i = 0; i < image.pixels.length; i++) {
        const p = image.pixels[i];
        if (p === transparentIndex) continue;
        if (p === shadowIndex) {
            rgba[i * 4 + 3] = 128;
            continue;
        }
        rgba[i * 4] = palette[p * 3];
        rgba[i * 4 + 1] = palette[p * 3 + 1];
        rgba[i * 4 + 2] = palette[p * 3 + 2];
        rgba[i * 4 + 3] = 255;
    }
    return out;
}

/** How many frames to a row on a sheet: as given, or as square as possible. */
const sheetColumns = (frames: IndexedImage[], columns?: number) => columns ?? Math.ceil(Math.sqrt(frames.length));

/** How big a picture is drawn: fitted to the stage, or a whole multiple of its pixels. */
type Zoom = number | 'fit';
const ZOOMS: Zoom[] = ['fit', 1, 2, 3, 4, 6];

/** Big pictures (whole maps) start fitted to the page; small ones (a unit's sprite) enlarged. */
const initialZoom = (width: number): Zoom => (width > 900 ? 'fit' : width <= 64 ? 4 : width <= 160 ? 2 : 1);

/** Fit shows the whole picture at 1:1, or smaller if that's what fits the stage (its height less its padding); it never enlarges. */
const zoomStyle = (zoom: Zoom, width: number, height: number): React.CSSProperties =>
    zoom === 'fit'
        ? { width: `min(${width}px, 100%${height ? `, calc((var(--stage-height) - 2rem) * ${width / height})` : ''})` }
        : { width: `calc(${zoom} * var(--w))`, ['--w' as string]: `${width}px` };

/** The same zoom choices for every picture: maps of any game, sprites, tiles. */
function ZoomButtons({ zoom, onChange }: { zoom: Zoom; onChange: (zoom: Zoom) => void }) {
    return (
        <Form.Group className='mb-3'>
            <Form.Label className='small text-body-secondary mb-1'>Zoom</Form.Label>
            <ButtonGroup size='sm' className='d-flex'>
                {ZOOMS.map((z) => (
                    <Button key={z} variant={zoom === z ? 'primary' : 'outline-light'} onClick={() => onChange(z)}>
                        {z === 'fit' ? 'Fit' : `${z}×`}
                    </Button>
                ))}
            </ButtonGroup>
        </Form.Group>
    );
}

/** All frames in a grid, as one canvas. */
function sheet(frames: IndexedImage[], paint: Paint, columnsWanted?: number): HTMLCanvasElement {
    const columns = sheetColumns(frames, columnsWanted);
    const w = maxOf(frames.map((f) => f.width));
    const h = maxOf(frames.map((f) => f.height));
    const canvas = document.createElement('canvas');
    canvas.width = columns * w;
    canvas.height = Math.ceil(frames.length / columns) * h;
    const ctx = canvas.getContext('2d')!;
    frames.forEach((f, i) => ctx.putImageData(toImageData(f, paint), (i % columns) * w, Math.floor(i / columns) * h));
    return canvas;
}

function frameCanvas(frame: IndexedImage, paint: Paint): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    canvas.getContext('2d')!.putImageData(toImageData(frame, paint), 0, 0);
    return canvas;
}

const png = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make a PNG.'))), 'image/png'));

function ImagesPreview({
    frames: framesOn,
    ownPalette,
    paletteName,
    transparentIndex,
    shadowIndex,
    columns,
    legend,
    remap,
    toggle,
    fileName,
}: {
    frames: IndexedImage[];
    toggle?: { label: string; off(): Promise<IndexedImage[]>; startsOff?: boolean; legend?: { label: string; index: number }[] };
    ownPalette?: Uint8Array;
    paletteName?: string;
    transparentIndex?: number;
    shadowIndex?: number;
    columns?: number;
    legend?: { label: string; index: number }[];
    remap?: [number, number];
    fileName: string;
}) {
    // With the switch off, the pictures without what it draws (made the first time, then kept).
    const [on, setOn] = useState(!toggle?.startsOff);
    const off = useOff(toggle, on);
    const frames = on || !toggle || !off.other ? framesOn : off.other;
    // The picture's own key, and the switch's while it's on.
    const keys = [...(legend ?? []), ...(on && toggle?.legend ? toggle.legend : [])];
    const { current, add } = usePalettes();
    const [useOwn, setUseOwn] = useState(true);
    const team = useTeamColor(ownPalette && useOwn ? ownPalette : current.colors, remap);
    const palette = team.palette;
    const paint = useMemo(() => ({ palette, transparentIndex, shadowIndex }), [palette, transparentIndex, shadowIndex]);
    const [picked, setFrame] = useState(0);
    // The switch can change how many there are (a sprite's shadows, under its pictures or by themselves).
    const frame = Math.min(picked, frames.length - 1);
    const [playing, setPlaying] = useState(false);
    const [view, setView] = useState<'frame' | 'sheet'>(frames.length > 1 ? 'sheet' : 'frame');
    const width = maxOf(frames.map((f) => f.width));
    const [zoom, setZoom] = useState<Zoom>(initialZoom(width));
    const pan = useDragPan<HTMLDivElement>();
    const [busy, setBusy] = useState(false);
    const [noPalettesIn, setNoPalettesIn] = useState<string | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const paletteInput = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!playing) return;
        const timer = setInterval(() => setFrame((f) => (f + 1) % frames.length), 1000 / 15);
        return () => clearInterval(timer);
    }, [playing, frames.length]);

    const sheetCanvas = useMemo(() => (view === 'sheet' ? sheet(frames, paint, columns) : null), [view, frames, paint, columns]);

    useEffect(() => {
        const el = canvas.current;
        if (!el) return;
        const source = view === 'sheet' ? sheetCanvas! : frameCanvas(frames[frame], paint);
        el.width = source.width;
        el.height = source.height;
        el.getContext('2d')!.drawImage(source, 0, 0);
    }, [view, sheetCanvas, frames, frame, paint]);

    const clickSheet = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (view !== 'sheet') return;
        const rect = e.currentTarget.getBoundingClientRect();
        const across = sheetColumns(frames, columns);
        const h = maxOf(frames.map((f) => f.height));
        const x = Math.floor(((e.clientX - rect.left) / rect.width) * across);
        const y = Math.floor((((e.clientY - rect.top) / rect.height) * e.currentTarget.height) / h);
        const index = y * across + x;
        if (index < frames.length) {
            setFrame(index);
            setView('frame');
        }
    };

    const saveAll = async () => {
        setBusy(true);
        try {
            const files = await Promise.all(
                frames.map(async (f, i) => ({ name: `${stem(fileName)}-${String(i).padStart(4, '0')}.png`, data: new Uint8Array(await (await png(frameCanvas(f, paint))).arrayBuffer()) }))
            );
            download(zip(files), `${safeName(stem(fileName))}-frames.zip`);
        } finally {
            setBusy(false);
        }
    };

    const loadPalette = async (file: File | undefined) => {
        if (!file) return;
        const found = await engine.palettes(file.name, await engine.read(file)).catch(() => []);
        add(found, true);
        setUseOwn(false);
        setNoPalettesIn(found.length ? null : file.name);
    };

    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <div className={`image-stage ${zoom === 'fit' ? '' : 'image-stage--pannable'}`} {...pan} onPointerCancel={pan.onPointerUp}>
                    <canvas
                        ref={canvas}
                        className={`image-canvas ${view === 'sheet' ? 'image-canvas--sheet' : ''}`}
                        style={zoomStyle(zoom, (view === 'sheet' ? sheetCanvas?.width : frames[frame].width) ?? 0, (view === 'sheet' ? sheetCanvas?.height : frames[frame].height) ?? 0)}
                        onClick={clickSheet}
                    />
                </div>
            </div>
            <div className='cell cell--side'>
                {frames.length > 1 && (
                    <div className='mb-3'>
                        <ButtonGroup size='sm' className='mb-2 d-flex'>
                            <Button variant={view === 'sheet' ? 'primary' : 'outline-light'} onClick={() => setView('sheet')}>
                                {columns ? 'Assembled' : 'All frames'}
                            </Button>
                            <Button variant={view === 'frame' ? 'primary' : 'outline-light'} onClick={() => setView('frame')}>
                                {columns ? 'One tile' : 'One frame'}
                            </Button>
                        </ButtonGroup>
                        {view === 'frame' && (
                            <div className='d-flex align-items-center gap-2'>
                                <Button size='sm' variant='outline-light' onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Play'}>
                                    <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
                                </Button>
                                <Form.Range min={0} max={frames.length - 1} value={frame} onChange={(e) => setFrame(Number(e.target.value))} aria-label='Frame' />
                                <span className='text-nowrap small'>
                                    {frame + 1} / {frames.length}
                                </span>
                            </div>
                        )}
                        {view === 'sheet' && (
                            <div className='small'>
                                <Muted>Click a frame to look at it on its own.</Muted>
                            </div>
                        )}
                    </div>
                )}

                <ZoomButtons zoom={zoom} onChange={setZoom} />
                {toggle && <Form.Check type='switch' id='images-toggle' className='mb-3' label={toggle.label} checked={on} onChange={(e) => setOn(e.target.checked)} />}
                <OffNote waiting={off.waiting} error={off.error} />

                {keys.length > 0 && (
                    <ul className='list-unstyled small mb-3 legend'>
                        {keys.map(({ label, index }) => (
                            <li key={`${index}-${label}`} className='d-flex align-items-center gap-2'>
                                <span className='legend-swatch' style={{ background: `rgb(${palette[index * 3]}, ${palette[index * 3 + 1]}, ${palette[index * 3 + 2]})` }} />
                                {label}
                            </li>
                        ))}
                    </ul>
                )}

                {remap && <TeamColorSelect team={team.team} onChange={team.setTeam} range={remap} />}

                <Form.Group className='mb-3'>
                    <Form.Label className='small text-body-secondary mb-1'>Palette</Form.Label>
                    {ownPalette && (
                        <Form.Check
                            type='switch'
                            id='own-palette'
                            label={paletteName ? `Use ${paletteName}, as the game does` : 'Use the palette in this file'}
                            checked={useOwn}
                            onChange={(e) => setUseOwn(e.target.checked)}
                            className='mb-2'
                        />
                    )}
                    {!(ownPalette && useOwn) && <PaletteSelect />}
                    <div className='small mt-1'>
                        <Tip label="A .pal file, or a MIX that has palettes in it (TEMPERAT.MIX, or Red Alert's REDALERT.MIX). Palettes in any archive you open are picked up too.">
                            <button type='button' className='btn btn-link btn-sm p-0' onClick={() => paletteInput.current?.click()}>
                                Load a palette…
                            </button>
                        </Tip>
                        {noPalettesIn && <div className='text-warning'>No palettes found in {noPalettesIn}.</div>}
                    </div>
                    <input ref={paletteInput} type='file' hidden onChange={(e) => void loadPalette(e.target.files?.[0]).finally(() => (e.target.value = ''))} />
                </Form.Group>

                <div className='d-flex flex-wrap gap-2'>
                    <Button
                        size='sm'
                        variant='outline-light'
                        onClick={async () => download(await png(frameCanvas(frames[frame], paint)), `${safeName(stem(fileName))}${frames.length > 1 ? `-${String(frame).padStart(4, '0')}` : ''}.png`)}>
                        <i className='bi bi-image me-1' /> {frames.length > 1 ? 'This frame' : 'Save'} PNG
                    </Button>
                    {frames.length > 1 && (
                        <>
                            <Button size='sm' variant='outline-light' onClick={async () => download(await png(sheet(frames, paint, columns)), `${safeName(stem(fileName))}-sheet.png`)}>
                                <i className='bi bi-grid-3x3 me-1' /> {columns ? 'Assembled' : 'Sheet'} PNG
                            </Button>
                            <Button size='sm' variant='outline-light' disabled={busy} onClick={() => void saveAll()}>
                                {busy ? <Spinner animation='border' size='sm' className='me-1' /> : <i className='bi bi-file-zip me-1' />} Every frame
                            </Button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

/**
 * Dragging with the left button scrolls the element: grab and pan a picture bigger than its stage.
 * It pans once the pointer has moved a few pixels, so a plain click still reaches what's under it
 * (a frame in a sheet), and the click that ends a drag is swallowed.
 */
function useDragPan<T extends HTMLElement>() {
    const drag = useRef<{ x: number; y: number; left: number; top: number; moving: boolean } | null>(null);
    const dragged = useRef(false);
    return {
        onPointerDown: (e: React.PointerEvent<T>) => {
            const el = e.currentTarget;
            dragged.current = false;
            if (e.button !== 0 || (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)) return;
            drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moving: false };
            e.preventDefault();
        },
        onPointerMove: (e: React.PointerEvent<T>) => {
            const d = drag.current;
            if (!d) return;
            if (!d.moving) {
                if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
                d.moving = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                e.currentTarget.classList.add('is-panning');
            }
            e.currentTarget.scrollLeft = d.left - (e.clientX - d.x);
            e.currentTarget.scrollTop = d.top - (e.clientY - d.y);
        },
        onPointerUp: (e: React.PointerEvent<T>) => {
            dragged.current = !!drag.current?.moving;
            drag.current = null;
            e.currentTarget.classList.remove('is-panning');
        },
        onClickCapture: (e: React.MouseEvent<T>) => {
            if (!dragged.current) return;
            dragged.current = false;
            e.stopPropagation();
        },
    };
}

function PicturePreview({ width, height, rgba, toggle, fileName }: { width: number; height: number; rgba: Uint8Array; toggle?: { label: string; off(): Promise<Uint8Array> }; fileName: string }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const pan = useDragPan<HTMLDivElement>();
    // Big pictures (whole maps) start fitted to the page.
    const [zoom, setZoom] = useState<Zoom>(initialZoom(width));
    const [on, setOn] = useState(true);
    // The picture with the switch off is drawn the first time it's wanted, then kept.
    const off = useOff(toggle, on);
    const shown = on || !toggle || !off.other ? rgba : off.other;

    useEffect(() => {
        const el = canvas.current;
        if (!el) return;
        el.width = width;
        el.height = height;
        // A view of the same pixels, not a copy: a whole map can be hundreds of megabytes.
        el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(shown.buffer as ArrayBuffer, shown.byteOffset, width * height * 4), width, height), 0, 0);
    }, [width, height, shown]);

    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <div className={`image-stage ${zoom === 'fit' ? '' : 'image-stage--pannable'}`} {...pan} onPointerCancel={pan.onPointerUp}>
                    <canvas ref={canvas} className='image-canvas' style={zoomStyle(zoom, width, height)} />
                </div>
            </div>
            <div className='cell cell--side'>
                <ZoomButtons zoom={zoom} onChange={setZoom} />
                {toggle && <Form.Check type='switch' id='picture-toggle' className='mb-3' label={toggle.label} checked={on} onChange={(e) => setOn(e.target.checked)} />}
                <OffNote waiting={off.waiting} error={off.error} />
                <Button size='sm' variant='outline-light' onClick={async () => canvas.current && download(await png(canvas.current), `${safeName(stem(fileName))}.png`)}>
                    <i className='bi bi-image me-1' /> Save PNG
                </Button>
            </div>
        </div>
    );
}

/** A drawing made of shapes, drawn again at each zoom so it stays sharp. */
function DrawingPreview({ drawing, fileName }: { drawing: Drawing; fileName: string }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const pan = useDragPan<HTMLDivElement>();
    const { width, height } = drawing;
    const [zoom, setZoom] = useState<Zoom>(initialZoom(width));

    useEffect(() => {
        const el = canvas.current;
        if (!el) return;
        const density = window.devicePixelRatio || 1;
        // Fitted, it's as big as the page has made it.
        const shown = zoom === 'fit' ? el.getBoundingClientRect().width / width || 1 : zoom;
        drawDrawing(el, drawing, shown * density, density);
    }, [drawing, zoom, width]);

    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <div className={`image-stage ${zoom === 'fit' ? '' : 'image-stage--pannable'}`} {...pan} onPointerCancel={pan.onPointerUp}>
                    <canvas ref={canvas} className='image-canvas image-canvas--smooth' style={{ ...zoomStyle(zoom, width, height), aspectRatio: `${width} / ${height}` }} />
                </div>
            </div>
            <div className='cell cell--side'>
                <ZoomButtons zoom={zoom} onChange={setZoom} />
                <Button size='sm' variant='outline-light' onClick={async () => canvas.current && download(await png(canvas.current), `${safeName(stem(fileName))}.png`)}>
                    <i className='bi bi-image me-1' /> Save PNG
                </Button>
                {drawing.note && (
                    <p className='small mt-3 mb-0'>
                        <Muted>{drawing.note}</Muted>
                    </p>
                )}
            </div>
        </div>
    );
}

function PalettePreview({ colors, fileName }: { colors: Uint8Array; fileName: string }) {
    const { add, current } = usePalettes();
    const id = `opened:${fileName}:${colors.slice(0, 12).join(',')}`;
    return (
        <>
            <div className='palette-grid'>
                {Array.from({ length: 256 }, (_, i) => {
                    const rgb = `#${[colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
                    return (
                        <Tip key={i} label={`${i} (0x${i.toString(16).toUpperCase().padStart(2, '0')})\n${rgb}`}>
                            <span className='palette-swatch' style={{ background: rgb }} />
                        </Tip>
                    );
                })}
            </div>
            <Button className='mt-3' variant={current.id === id ? 'success' : 'outline-light'} onClick={() => add([{ id, label: fileName, colors }], true)}>
                <i className={`bi ${current.id === id ? 'bi-check2' : 'bi-palette'} me-1`} /> {current.id === id ? 'Used for sprites' : 'Use for sprites'}
            </Button>
        </>
    );
}

/** A blob URL for a WAV, made and revoked by the same effect, so it lives exactly as long as it's shown (seeking re-reads it). */
function useWavUrl(wav: Uint8Array | undefined, mime = 'audio/wav'): string | undefined {
    // The URL is something outside React (the browser's blob store), so an effect makes and revokes it. Made during render
    // instead, StrictMode's second mount would be left holding a URL already revoked.
    const [made, setMade] = useState<{ wav: Uint8Array; url: string }>();
    useEffect(() => {
        if (!wav) return;
        const url = URL.createObjectURL(new Blob([wav as Uint8Array<ArrayBuffer>], { type: mime }));
        // oxlint-disable-next-line react/set-state-in-effect -- handing over what the effect made, as above
        setMade({ wav, url });
        return () => URL.revokeObjectURL(url);
    }, [wav, mime]);
    // Only the URL for this sound: never one left from the sound before, or from none.
    return made && made.wav === wav ? made.url : undefined;
}

const channelsLabel = (channels: number) => (channels === 1 ? 'mono' : channels === 2 ? 'stereo' : `${channels} channels`);
const clipLabel = (clip: AudioClip) => `${clip.seconds.toFixed(2)} s · ${clip.sampleRate} Hz · ${clip.bits ? `${clip.bits}-bit ` : ''}${channelsLabel(clip.channels)}`;

/** The extension to save a clip under, for the files the browser plays as they are. */
const CLIP_EXTENSIONS: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg' };

function AudioPreview({ clip, fileName }: { clip: AudioClip; fileName: string }) {
    const url = useWavUrl(clip.wav, clip.mime);
    const extension = (clip.mime && CLIP_EXTENSIONS[clip.mime]) || 'wav';
    return (
        <div className='d-flex flex-wrap gap-3 align-items-center'>
            {/* A game's sound has no captions to offer: there's no track to give it. */}
            {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
            <audio controls src={url} className='audio-player' />
            <Button variant='outline-light' onClick={() => download(clip.wav, `${safeName(stem(fileName))}.${extension}`, clip.mime ?? 'audio/wav')}>
                <i className='bi bi-file-earmark-music me-1' /> Save as {extension.toUpperCase()}
            </Button>
            <Muted>{clipLabel(clip)}</Muted>
        </div>
    );
}

/**
 * Plays a movie by decoding frames as they're needed. With sound, the sound is
 * the clock and the picture follows it.
 */
function VideoPreview({ preview, fileName }: { preview: Extract<UiPreview, { kind: 'video' }>; fileName: string }) {
    const { width, height, frameCount, fps, otherAudio, transparent } = preview;
    // The sound track to play along, when there's a choice (Bink 2's movies have up to three).
    const tracks = preview.audio ? [{ title: preview.audioTitle ?? 'Sound', clip: preview.audio }, ...(otherAudio ?? [])] : [];
    const [track, setTrack] = useState(0);
    const audio = tracks[track]?.clip;
    const [frame, setFrame] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [zoom, setZoom] = useState<Zoom>(initialZoom(width));
    const pan = useDragPan<HTMLDivElement>();
    const [busy, setBusy] = useState<string | null>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const sound = useRef<HTMLAudioElement>(null);
    const url = useWavUrl(audio?.wav);
    const shown = useRef(-1);

    const [error, setError] = useState<string | null>(null);
    // The frame's own buffer, handed over by the worker, so no copy is made of it.
    const image = (f: VideoFrame) =>
        'rgba' in f
            ? new ImageData(new Uint8ClampedArray(f.rgba.buffer as ArrayBuffer, f.rgba.byteOffset, f.rgba.byteLength), f.width ?? width, f.height ?? height)
            : toImageData({ width, height, pixels: f.pixels }, { palette: f.palette });
    /** Draws a frame; a smaller one (a large movie, while it plays) is scaled up to fill the canvas. */
    // A movie's alpha can be shown, over the checkerboard, or ignored, as Bink's own player does (it draws every movie
    // opaque): to see the picture under a fade, say.
    const [showAlpha, setShowAlpha] = useState(true);
    const alphaShown = useRef(true);
    const paint = async (c: HTMLCanvasElement, f: VideoFrame) => {
        if (transparent && !alphaShown.current && 'rgba' in f) for (let i = 3; i < f.rgba.length; i += 4) f.rgba[i] = 255;
        const picture = image(f);
        const context = c.getContext('2d')!;
        if (picture.width === width && picture.height === height) return context.putImageData(picture, 0, 0);
        const bitmap = await createImageBitmap(picture);
        context.clearRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
    };

    // Frames are decoded in the parsing worker: one at a time, the latest wanted, so playing never queues up behind itself.
    const wanted = useRef(0);
    const playingNow = useRef(false);
    // Paused, the frame on screen is drawn again in full when it was drawn small while playing; and again when the alpha
    // switch changes. (A saved frame is drawn the same way, with or without its alpha, as on screen.)
    useEffect(() => {
        playingNow.current = playing;
        alphaShown.current = showAlpha;
        if (!playing) shown.current = -1;
    }, [playing, showAlpha]);
    const drawing = useRef(false);
    const draw = () => {
        if (drawing.current || !canvas.current || shown.current === wanted.current) return;
        const index = wanted.current;
        drawing.current = true;
        preview
            .frame(index, playingNow.current)
            .then(
                (f) => canvas.current && paint(canvas.current, f),
                (e: unknown) => {
                    setError(`Frame ${index + 1} couldn't be decoded: ${e instanceof Error ? e.message : String(e)}`);
                    setPlaying(false);
                }
            )
            .finally(() => {
                shown.current = index;
                drawing.current = false;
                draw();
            });
    };
    useEffect(() => {
        wanted.current = frame;
        draw();
    });

    // Where play starts: the frame on screen when it's pressed, read without making every frame restart the clock.
    const startFrame = useEffectEvent(() => frame);
    useEffect(() => {
        if (!playing) return;
        // The sound is the clock when there is one; it's one element whatever the track, so a switch doesn't lose it.
        const el = sound.current?.src ? sound.current : null;
        if (el) {
            if (el.currentTime >= el.duration - 0.05) el.currentTime = 0;
            void el.play();
        }
        const start = performance.now() - (startFrame() / fps) * 1000;
        let request = 0;
        const tick = () => {
            // While a newly picked track loads, the clock hasn't moved: stay on this frame.
            if (el && el.readyState < HTMLMediaElement.HAVE_METADATA) {
                request = requestAnimationFrame(tick);
                return;
            }
            const seconds = el ? el.currentTime : (performance.now() - start) / 1000;
            const next = Math.floor(seconds * fps);
            if (next >= frameCount || (el && el.ended)) {
                setFrame(frameCount - 1);
                setPlaying(false);
                return;
            }
            setFrame(next);
            request = requestAnimationFrame(tick);
        };
        request = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(request);
            el?.pause();
        };
    }, [playing, fps, frameCount]);

    const seek = (index: number) => {
        setFrame(index);
        if (sound.current) sound.current.currentTime = index / fps;
    };

    const framePng = async (index: number) => {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        await paint(c, await preview.frame(index));
        return png(c);
    };

    const saveAll = async () => {
        const files: { name: string; data: Uint8Array }[] = [];
        try {
            for (let i = 0; i < frameCount; i++) {
                if (i % 50 === 0) {
                    setBusy(`${i} / ${frameCount}`);
                    await new Promise((r) => setTimeout(r, 0));
                }
                files.push({ name: `${stem(fileName)}-${String(i).padStart(4, '0')}.png`, data: new Uint8Array(await (await framePng(i)).arrayBuffer()) });
            }
            download(zip(files), `${safeName(stem(fileName))}-frames.zip`);
        } finally {
            setBusy(null);
            shown.current = -1;
        }
    };

    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <div className={`image-stage ${zoom === 'fit' ? '' : 'image-stage--pannable'}`} {...pan} onPointerCancel={pan.onPointerUp}>
                    <canvas ref={canvas} width={width} height={height} className='image-canvas' style={zoomStyle(zoom, width, height)} />
                </div>
            </div>
            <div className='cell cell--side'>
                <div className='d-flex align-items-center gap-2 mb-3'>
                    <Button size='sm' variant='outline-light' onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Play'}>
                        <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
                    </Button>
                    <Form.Range min={0} max={frameCount - 1} value={frame} onChange={(e) => seek(Number(e.target.value))} aria-label='Frame' />
                    <span className='text-nowrap small'>
                        {frame + 1} / {frameCount}
                    </span>
                </div>
                {/* The movie's own sound, played along with it; there are no captions to give it. */}
                {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
                <audio
                    ref={sound}
                    src={url}
                    preload='auto'
                    // A new track (picked, or the first one loaded) starts where the movie is, and keeps playing if it was.
                    onLoadedMetadata={(e) => {
                        e.currentTarget.currentTime = frame / fps;
                        if (playing) void e.currentTarget.play();
                    }}
                />
                {error && <p className='small text-danger'>{error}</p>}

                {transparent && (
                    <Form.Check
                        type='switch'
                        id='video-alpha'
                        className='mb-3'
                        label='Show the alpha plane'
                        checked={showAlpha}
                        onChange={(e) => {
                            setShowAlpha(e.target.checked);
                            shown.current = -1;
                        }}
                    />
                )}
                <ZoomButtons zoom={zoom} onChange={setZoom} />

                <p className='small mb-3'>
                    <Muted>
                        {width} × {height}
                        {transparent ? ' with alpha' : ''} · {+fps.toFixed(3)} fps · {(frameCount / fps).toFixed(1)} s{audio ? ` · sound: ${clipLabel(audio)}` : ' · no sound'}
                    </Muted>
                </p>

                {tracks.length > 1 && (
                    <Form.Group className='mb-3'>
                        <Form.Label className='small text-body-secondary mb-1'>Sound track</Form.Label>
                        <Form.Select size='sm' value={track} onChange={(e) => setTrack(Number(e.target.value))}>
                            {tracks.map((t, i) => (
                                <option key={t.title} value={i}>
                                    {t.title}
                                </option>
                            ))}
                        </Form.Select>
                    </Form.Group>
                )}

                <div className='d-flex flex-wrap gap-2'>
                    <Button size='sm' variant='outline-light' onClick={async () => download(await framePng(frame), `${safeName(stem(fileName))}-${String(frame).padStart(4, '0')}.png`)}>
                        <i className='bi bi-image me-1' /> This frame PNG
                    </Button>
                    <Button size='sm' variant='outline-light' disabled={busy !== null || playing} onClick={() => void saveAll()}>
                        {busy !== null ? <Spinner animation='border' size='sm' className='me-1' /> : <i className='bi bi-file-zip me-1' />} {busy ?? 'Every frame'}
                    </Button>
                    {audio && (
                        // The sound as it is: a WAV file, or what the browser plays as it is (an FLV's MP3 or AAC).
                        <Button size='sm' variant='outline-light' onClick={() => download(audio.wav, `${safeName(stem(fileName))}.${soundExtension(audio.mime)}`, audio.mime ?? 'audio/wav')}>
                            <i className='bi bi-file-earmark-music me-1' /> Sound as {soundExtension(audio.mime).toUpperCase()}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}

/** A color for each MIDI channel's notes; channel 10, the drums, in gray. */
const CHANNEL_COLORS = ['#7fd4ff', '#ffb347', '#9be56b', '#ff7a8a', '#c99bff', '#5fe0c8', '#ffe066', '#ff9ad5', '#8fb4ff', '#b8c4d6', '#e89b6c', '#6cc68f', '#d67f7f', '#9fd0e8', '#e0c08f', '#b0e070'];
/** Pixels a second on the timeline, when that keeps it narrower than a canvas can be. */
const MUSIC_PER_SECOND = 32;
const MUSIC_MAX_WIDTH = 30_000;
/** The ruler of seconds along the top. */
const RULER = 18;

const clock = (s: number) => {
    const whole = Math.floor(s);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/**
 * Music as a timeline: its notes, a row for each pitch and a color for each
 * channel, under a ruler of seconds. A line marks where it's playing; click or
 * drag on the timeline to go there. Wider than the page, it scrolls to keep
 * the line in view while it plays.
 */
function MusicPreview({ preview, fileName }: { preview: Extract<UiPreview, { kind: 'music' }>; fileName: string }) {
    const { notes, length, audio, note } = preview;
    const url = useWavUrl(audio?.wav);
    const sound = useRef<HTMLAudioElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [time, setTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const playable = audio ? Math.min(audio.seconds, length || audio.seconds) : 0;

    // The layout: the pitches the music uses (two rows spare either side), and the seconds across.
    const layout = useMemo(() => {
        let low = 127;
        let high = 0;
        for (const n of notes) {
            low = Math.min(low, n.note);
            high = Math.max(high, n.note);
        }
        if (low > high) [low, high] = [60, 72];
        low = Math.max(0, low - 2);
        high = Math.min(127, high + 2);
        const rows = high - low + 1;
        const row = Math.max(3, Math.min(8, Math.floor(320 / rows)));
        const seconds = Math.max(length, 1);
        const perSecond = Math.min(MUSIC_PER_SECOND, MUSIC_MAX_WIDTH / seconds);
        return { low, high, row, perSecond, width: Math.ceil(seconds * perSecond) + 1, height: RULER + rows * row };
    }, [notes, length]);

    // The notes, drawn once: the ruler, a line at each C and each second, then the notes over them.
    useEffect(() => {
        const c = canvas.current;
        if (!c) return;
        const { low, high, row, perSecond, width, height } = layout;
        const scale = window.devicePixelRatio || 1;
        c.width = Math.round(width * scale);
        c.height = Math.round(height * scale);
        const g = c.getContext('2d');
        if (!g) return;
        g.scale(scale, scale);
        const css = getComputedStyle(c);
        const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
        g.fillStyle = color('--bp-deep', '#081f3a');
        g.fillRect(0, 0, width, height);
        g.fillStyle = color('--bp-rule', 'rgba(207, 227, 247, 0.26)');
        for (let n = low; n <= high; n++) if (n % 12 === 0) g.fillRect(0, RULER + (high - n) * row + row - 1, width, 1);
        // A line each second, stronger and labeled every 10 (every 30 when the seconds are squeezed).
        const labelEvery = perSecond < 8 ? 30 : 10;
        g.font = `10px ${color('--bs-font-monospace', 'monospace')}`;
        g.textBaseline = 'middle';
        for (let s = 0; s * perSecond < width; s++) {
            const x = Math.round(s * perSecond);
            const strong = s % labelEvery === 0;
            if (!strong && perSecond < 4) continue;
            g.fillStyle = color(strong ? '--bp-rule-strong' : '--bp-rule', 'rgba(207, 227, 247, 0.4)');
            g.fillRect(x, strong ? 0 : RULER - 4, 1, strong ? height : 4);
            if (strong) {
                g.fillStyle = color('--bs-secondary-color', 'rgba(207, 227, 247, 0.68)');
                g.fillText(clock(s), x + 4, RULER / 2);
            }
        }
        g.fillStyle = color('--bp-rule', 'rgba(207, 227, 247, 0.26)');
        g.fillRect(0, RULER - 1, width, 1);
        for (const n of notes) {
            g.fillStyle = CHANNEL_COLORS[n.channel] ?? CHANNEL_COLORS[0];
            const x = n.start * perSecond;
            g.fillRect(x, RULER + (high - n.note) * row, Math.max(1, (n.end - n.start) * perSecond - 0.5), Math.max(1, row - 1));
        }
    }, [layout, notes]);

    // Playing: the sound is the clock, and the line (and the scroll) follow it.
    useEffect(() => {
        const el = sound.current;
        if (!playing || !el) return;
        if (el.currentTime >= playable - 0.05) el.currentTime = 0;
        void el.play();
        let request = 0;
        const tick = () => {
            const now = el.currentTime;
            setTime(now);
            const box = scroller.current;
            if (box) {
                const x = now * layout.perSecond;
                if (x > box.scrollLeft + box.clientWidth * 0.8 || x < box.scrollLeft) box.scrollLeft = x - box.clientWidth * 0.2;
            }
            if (el.ended || now >= playable) {
                el.pause();
                setPlaying(false);
                return;
            }
            request = requestAnimationFrame(tick);
        };
        request = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(request);
            el.pause();
        };
    }, [playing, playable, layout.perSecond]);

    const seek = (seconds: number) => {
        const t = Math.max(0, Math.min(length, seconds));
        setTime(t);
        if (sound.current) sound.current.currentTime = Math.min(t, playable);
    };

    return (
        <div className='music'>
            <div className='music-timeline' ref={scroller}>
                <div className='music-track' style={{ width: layout.width, height: layout.height }}>
                    <canvas ref={canvas} className='music-canvas' style={{ width: layout.width, height: layout.height }} />
                    <div className='music-playhead' style={{ left: time * layout.perSecond }} />
                    {/* Over the whole timeline, unseen: click or drag anywhere to go there, or the arrow keys, 5 seconds at a time. */}
                    <input
                        type='range'
                        className='music-scrub'
                        min={0}
                        max={length}
                        step='any'
                        value={time}
                        aria-label='Where it plays from'
                        aria-valuetext={`${clock(time)} of ${clock(Math.round(length))}`}
                        onChange={(e) => seek(Number(e.target.value))}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                                e.preventDefault();
                                seek(time + (e.key === 'ArrowLeft' ? -5 : 5));
                            } else if (e.key === ' ' && audio) {
                                e.preventDefault();
                                setPlaying((p) => !p);
                            }
                        }}
                    />
                </div>
            </div>
            {/* Its own sound, played along with the timeline; there are no captions to give it. */}
            {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
            {url && <audio ref={sound} src={url} preload='auto' />}
            <div className='d-flex flex-wrap align-items-center gap-3 mt-3'>
                <Button variant='outline-light' disabled={!audio} onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Play'}>
                    <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
                </Button>
                <span className='music-clock'>
                    {clock(time)} / {clock(Math.round(length))}
                </span>
                {audio && (
                    <Button size='sm' variant='outline-light' className='ms-auto' onClick={() => download(audio.wav, `${safeName(stem(fileName))}.wav`, 'audio/wav')}>
                        <i className='bi bi-file-earmark-music me-1' /> Save as WAV
                    </Button>
                )}
            </div>
            <p className='small mt-2 mb-0'>
                <Muted>{note}</Muted>
            </p>
        </div>
    );
}

/** The extension for sound of a type: a WAV file unless it says otherwise. */
function soundExtension(mime: string | undefined): string {
    return mime === 'audio/mpeg' ? 'mp3' : mime === 'audio/aac' ? 'aac' : mime?.startsWith('audio/ogg') ? 'ogg' : 'wav';
}
