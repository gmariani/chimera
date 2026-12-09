import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { Button, ButtonGroup, Form, Spinner } from 'react-bootstrap';
import { Dl } from '../components/ui';
import {
    countryAt,
    decimal,
    distanceLabel,
    dms,
    latitudeAt,
    nearestCountry,
    nearestPlace,
    openStreetMapUrl,
    placeName,
    project,
    readWorldMap,
    WORLD,
    type WorldMap,
    type WorldMapData,
} from '../lib/world-map';

/** The map's data, loaded the first time a map is shown (it's most of a megabyte), then kept. */
let loading: Promise<WorldMap> | null = null;
const loadWorldMap = () => (loading ??= import('../lib/world-map.json').then((m) => readWorldMap(m.default as unknown as WorldMapData)));

/** How close in the buttons go: 1 shows the world's width. */
const ZOOMS = [1, 4, 16, 64, 256] as const;
const ZOOM_NAMES: Record<number, string> = { 1: 'World' };
const MAX_ZOOM = 256;
/** Width to height. */
const ASPECT = 16 / 9;
/** How far off a country's outline a point can be and still be taken as in it: the outlines are coarse, a few kilometers between points. */
const NEAR_KM = 10;
/** How far out to look for a coast to measure from. */
const COAST_KM = 200;
/** Towns named at once, at most: the highest ranked in view. */
const LABELS = 40;

/** Which towns are named, by how close in the map is. */
const rankShown = (zoom: number) => (zoom < 2 ? 1 : zoom < 6 ? 3 : zoom < 20 ? 4 : zoom < 80 ? 7 : 10);

/** Graticule spacing in degrees: about eight lines across. */
const gridStep = (spanDegrees: number) => [30, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05].find((s) => spanDegrees / s >= 4) ?? 0.05;

interface View {
    /** The center, in projected units. */
    x: number;
    y: number;
    zoom: number;
}

/** Keeps the view on the map: across, it wraps (the world is drawn three times side by side); up and down, it stops at the square's edge. */
function clamp(v: View): View {
    const zoom = Math.max(1, Math.min(MAX_ZOOM, v.zoom));
    const h = WORLD / zoom / ASPECT;
    return { zoom, x: ((v.x % WORLD) + WORLD) % WORLD, y: Math.max(h / 2, Math.min(WORLD - h / 2, v.y)) };
}

/**
 * Where a photo was taken, on a world map drawn here from Natural Earth's outlines: the position never leaves the page
 * unless the link out to OpenStreetMap is followed.
 */
export function MapPreview({ latitude, longitude, facts, note }: { latitude: number; longitude: number; facts: [string, string][]; note?: string }) {
    const [map, setMap] = useState<WorldMap | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    useEffect(() => {
        loadWorldMap().then(setMap, (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
    }, []);

    const [px, py] = project(latitude, longitude);
    const home: View = useMemo(() => clamp({ x: px, y: py, zoom: 16 }), [px, py]);
    const [view, setView] = useState<View>(home);
    // Another file's position starts centered on it.
    const [shownFor, setShownFor] = useState(home);
    if (shownFor !== home) {
        setShownFor(home);
        setView(home);
    }

    const svg = useRef<SVGSVGElement>(null);
    const [pixels, setPixels] = useState(800);
    useEffect(() => {
        const el = svg.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setPixels(el.clientWidth || 800));
        observer.observe(el);
        return () => observer.disconnect();
    }, [map]);

    const w = WORLD / view.zoom;
    const h = w / ASPECT;
    const left = view.x - w / 2;
    const top = view.y - h / 2;
    /** Projected units per screen pixel. */
    const unit = w / pixels;

    // The wheel zooms about the pointer; it has to be a listener of the page's own to stop the page scrolling.
    const onWheel = useEffectEvent((e: WheelEvent, box: DOMRect) => {
        e.preventDefault();
        const [fx, fy] = [(e.clientX - box.left) / box.width - 0.5, (e.clientY - box.top) / box.height - 0.5];
        const zoom = Math.max(1, Math.min(MAX_ZOOM, view.zoom * 2 ** (-e.deltaY / 300)));
        const nw = WORLD / zoom;
        // The point under the pointer stays under it.
        setView(clamp({ zoom, x: view.x + fx * (w - nw), y: view.y + fy * (h - nw / ASPECT) }));
    });
    useEffect(() => {
        const el = svg.current;
        if (!el) return;
        const listener = (e: WheelEvent) => onWheel(e, el.getBoundingClientRect());
        el.addEventListener('wheel', listener, { passive: false });
        return () => el.removeEventListener('wheel', listener);
    }, [map]);

    const drag = useRef<{ x: number; y: number; view: View } | null>(null);
    const pan = {
        onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => {
            if (e.button !== 0) return;
            drag.current = { x: e.clientX, y: e.clientY, view };
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.classList.add('is-panning');
        },
        onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => {
            const d = drag.current;
            if (!d) return;
            const u = WORLD / d.view.zoom / e.currentTarget.getBoundingClientRect().width;
            setView(clamp({ ...d.view, x: d.view.x - (e.clientX - d.x) * u, y: d.view.y - (e.clientY - d.y) * u }));
        },
        onPointerUp: (e: React.PointerEvent<SVGSVGElement>) => {
            drag.current = null;
            e.currentTarget.classList.remove('is-panning');
        },
    };

    const where = useMemo(
        () =>
            map && {
                country: countryAt(map, latitude, longitude),
                coast: nearestCountry(map, latitude, longitude, COAST_KM),
                nearest: nearestPlace(map, latitude, longitude),
            },
        [map, latitude, longitude]
    );
    const land = useId();

    // The graticule: meridians and parallels at a round spacing for the zoom.
    const grid = useMemo(() => {
        const step = gridStep(w);
        const lines: string[] = [];
        for (let lon = Math.ceil((left - 180) / step) * step; lon <= left + w - 180; lon += step) lines.push(`M${(lon + 180).toFixed(4)} ${top}V${top + h}`);
        const [north, south] = [latitudeAt(top), latitudeAt(top + h)];
        for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
            const y = project(lat, 0)[1];
            lines.push(`M${left} ${y.toFixed(4)}H${left + w}`);
        }
        return lines.join('');
    }, [left, top, w, h]);

    const labels = useMemo(() => {
        if (!map) return [];
        const most = rankShown(view.zoom);
        const shown = [];
        for (const p of map.places) {
            if (p.rank > most) continue;
            let [x, y] = project(p.latitude, p.longitude);
            // The copy of the world it's in view in.
            if (x < left) x += WORLD;
            else if (x > left + w) x -= WORLD;
            if (x >= left && x <= left + w && y >= top && y <= top + h) shown.push({ p, x, y });
        }
        // Highest ranked first; a name that would overlap one already placed is left out. Boxes in screen pixels, the
        // monospace font's 11px taken as 6.6px a character.
        const placed: [number, number, number, number][] = [];
        const out: typeof shown = [];
        for (const s of shown.sort((a, b) => a.p.rank - b.p.rank)) {
            const [x, y] = [(s.x - left) / unit, (s.y - top) / unit];
            const box: [number, number, number, number] = [x - 3, y - 8, x + 8 + s.p.name.length * 6.6, y + 8];
            if (placed.some((b) => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) continue;
            placed.push(box);
            out.push(s);
            if (out.length === LABELS) break;
        }
        return out;
    }, [map, view.zoom, left, top, w, h, unit]);

    if (failed) return <p className='text-danger'>The map couldn't be loaded: {failed}</p>;
    if (!map || !where)
        return (
            <p className='small'>
                <Spinner as='span' animation='border' size='sm' className='me-1' /> Loading the map…
            </p>
        );

    const text = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
    const nearest = where.nearest;
    const rows: [string, string][] = [
        ['Latitude', `${decimal(latitude, 'N', 'S')} (${dms(latitude, 'N', 'S')})`],
        ['Longitude', `${decimal(longitude, 'E', 'W')} (${dms(longitude, 'E', 'W')})`],
        [
            'Country',
            where.country
                ? where.country.name
                : where.coast && where.coast.km <= NEAR_KM
                  ? `${where.coast.country.name}, most likely: ${distanceLabel(where.coast.km)} off its coast as this map draws it, which is coarse`
                  : where.coast
                    ? `None: at sea, ${distanceLabel(where.coast.km)} off the coast of ${where.coast.country.name}`
                    : `None: at sea, more than ${COAST_KM} km from any coast`,
        ],
        ...(nearest ? [['Nearest town', `${placeName(nearest.place)}, ${distanceLabel(nearest.km)} away`] as [string, string]] : []),
        ...facts,
    ];
    const pins = [px - WORLD, px, px + WORLD];
    return (
        <div className='cell-row cell-row--boxed'>
            <div className='cell cell--stage'>
                <svg ref={svg} className='world-map' viewBox={`${left} ${top} ${w} ${h}`} {...pan} onPointerCancel={pan.onPointerUp}>
                    <title>{`A map of where it was taken: ${text}`}</title>
                    <rect className='world-map-sea' x={left} y={top} width={w} height={h} />
                    <path className='world-map-grid' d={grid} />
                    <defs>
                        <path id={land} className='world-map-outline' d={map.path} />
                    </defs>
                    {[-WORLD, 0, WORLD].map((dx) => (
                        <use key={dx} href={`#${land}`} className='world-map-land' x={dx} />
                    ))}
                    {labels.map(({ p, x, y }) => (
                        <g key={`${p.name}:${p.latitude}:${p.longitude}`} className='world-map-place'>
                            <circle cx={x} cy={y} r={2 * unit} />
                            <text x={x + 5 * unit} y={y + 4 * unit} fontSize={11 * unit}>
                                {p.name}
                            </text>
                        </g>
                    ))}
                    <g className='world-map-pin'>
                        <path d={`M${left} ${py}H${left + w}${pins.map((x) => `M${x} ${top}V${top + h}`).join('')}`} />
                        {pins.map((x) => (
                            <circle key={x} cx={x} cy={py} r={7 * unit} />
                        ))}
                    </g>
                </svg>
            </div>
            <div className='cell cell--side'>
                <Form.Group className='mb-3'>
                    <Form.Label className='small text-body-secondary mb-1'>Zoom</Form.Label>
                    <ButtonGroup size='sm' className='d-flex'>
                        {ZOOMS.map((z) => (
                            <Button key={z} variant={Math.abs(view.zoom - z) < 0.01 ? 'primary' : 'outline-light'} onClick={() => setView(clamp({ x: px, y: py, zoom: z }))}>
                                {ZOOM_NAMES[z] ?? `${z}×`}
                            </Button>
                        ))}
                    </ButtonGroup>
                </Form.Group>
                <Dl rows={rows} labelCols={4} className='facts small' />
                {note && <p className='small text-warning'>{note}</p>}
                <div className='d-flex flex-wrap gap-2 mb-2'>
                    <Button size='sm' variant='outline-light' onClick={() => setView(clamp({ ...view, x: px, y: py }))}>
                        <i className='bi bi-crosshair me-1' /> Back to the pin
                    </Button>
                    <Button size='sm' variant='outline-light' onClick={() => void navigator.clipboard.writeText(text)}>
                        <i className='bi bi-clipboard me-1' /> Copy position
                    </Button>
                    <a className='btn btn-sm btn-outline-light' href={openStreetMapUrl(latitude, longitude)} target='_blank' rel='noreferrer'>
                        <i className='bi bi-box-arrow-up-right me-1' /> Open in OpenStreetMap
                    </a>
                </div>
                <p className='small text-body-secondary mb-0'>
                    The map is drawn here, from Natural Earth's public-domain outlines; nothing about the position leaves .chimera. OpenStreetMap opens in a new tab, and is sent the position. Drag to
                    move the map, and scroll to zoom.
                </p>
            </div>
        </div>
    );
}
