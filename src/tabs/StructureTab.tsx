import { Fragment, useMemo, useState } from 'react';
import { Button, ButtonGroup } from 'react-bootstrap';
import { bytesLabel, hex } from '../core/bytes';
import type { Field, Parsed } from '../core/types';
import { HexView } from '../components/HexView';
import { StructureTree, type Naming } from '../components/StructureTree';
import { Highlighted, Muted } from '../components/ui';
import { download, safeName } from '../lib/download';
import { fieldAt, leaves, pathAt, pathKey, pathOf, type FieldPath } from '../lib/fields';

// How the tree names a file's parts, kept between visits.
const NAMING_KEY = 'chimera:structure-naming';

function storedNaming(): Naming {
    try {
        return localStorage.getItem(NAMING_KEY) === 'format' ? 'format' : 'words';
    } catch {
        return 'words';
    }
}

function storeNaming(naming: Naming) {
    try {
        localStorage.setItem(NAMING_KEY, naming);
    } catch {
        // Private mode or storage full: it lasts until the tab closes.
    }
}

/** The structure tree beside the hex dump: pick a field to see its bytes, or a byte to see its field. */
export function StructureTab({
    data,
    parsed,
    fileName,
    place,
}: {
    data: Uint8Array;
    parsed: Pick<Parsed, 'fields' | 'overlays'>;
    fileName: string;
    /** Bytes to show, asked for from elsewhere (a preview's table): the field that is them is picked and opened. */
    place?: { offset: number; length: number; n: number } | null;
}) {
    const [selected, setSelected] = useState<FieldPath | null>(null);
    const [hovered, setHovered] = useState<Field | null>(null);
    const [naming, setNaming] = useState<Naming>(storedNaming);
    const name = (n: Naming) => {
        setNaming(n);
        storeNaming(n);
    };
    // The switch only means something when some of its parts have the format's own names.
    const hasTerms = useMemo(() => {
        const any = (fs: Field[]): boolean => fs.some((f) => f.term !== undefined || (f.children !== undefined && any(f.children)));
        return any(parsed.fields);
    }, [parsed.fields]);
    // Open the top level when it's short enough to take in at a glance.
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set(parsed.fields.length <= 6 ? parsed.fields.map((_, i) => String(i)) : []));
    const leafList = useMemo(() => leaves(parsed.fields), [parsed.fields]);
    const field = selected ? fieldAt(parsed.fields, selected) : null;

    const toggle = (path: FieldPath) =>
        setExpanded((set) => {
            const next = new Set(set);
            const key = pathKey(path);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });

    // A request to show some bytes, taken once when it arrives: their field picked, and it and what it's in opened.
    const [placed, setPlaced] = useState<typeof place>(null);
    if (place && place !== placed) {
        setPlaced(place);
        const path = pathOf(parsed.fields, place.offset, place.length);
        if (path) {
            const next = new Set(expanded);
            for (let i = 1; i <= path.length; i++) next.add(pathKey(path.slice(0, i)));
            setExpanded(next);
            setSelected(path);
        }
    }

    const pick = (offset: number) => {
        const path = pathAt(parsed.fields, offset);
        if (!path) return setSelected(null);
        setExpanded((set) => {
            const next = new Set(set);
            for (let i = 1; i < path.length; i++) next.add(pathKey(path.slice(0, i)));
            return next;
        });
        setSelected(path);
    };

    return (
        // Two cells of the frame: the fields on the left; what's picked, over its bytes, on the right.
        <div className='cell-row cell-row--structure'>
            <div className='cell cell--tree'>
                {hasTerms && (
                    <div className='tree-naming'>
                        <span className='small text-body-secondary'>Names</span>
                        <ButtonGroup size='sm' aria-label='How the parts are named'>
                            <Button variant={naming === 'words' ? 'light' : 'outline-light'} onClick={() => name('words')} aria-pressed={naming === 'words'}>
                                In words
                            </Button>
                            <Button variant={naming === 'format' ? 'light' : 'outline-light'} onClick={() => name('format')} aria-pressed={naming === 'format'}>
                                As the format names them
                            </Button>
                        </ButtonGroup>
                    </div>
                )}
                <StructureTree fields={parsed.fields} selected={selected} expanded={expanded} onSelect={setSelected} onToggle={toggle} onHover={setHovered} naming={hasTerms ? naming : 'words'} />
            </div>
            <div className='cell cell--bytes'>
                <FieldDetails field={field} data={data} fileName={fileName} />
                <HexView data={data} leaves={leafList} overlays={parsed.overlays} selected={field} hovered={hovered} onPick={pick} />
            </div>
        </div>
    );
}

function FieldDetails({ field, data, fileName }: { field: Field | null; data: Uint8Array; fileName: string }) {
    if (!field) {
        return (
            <div className='field-details'>
                <Muted>Pick a field on the left, or click a byte below, to see what it is.</Muted>
            </div>
        );
    }
    const end = field.offset + field.length;
    return (
        <div className='field-details'>
            <div className='d-flex align-items-start gap-2'>
                <dl className='field-facts flex-grow-1'>
                    <dt>Name</dt>
                    <dd>
                        <h3 className='field-name'>{field.name}</h3>
                        {field.term && field.term !== field.name && (
                            <span className='field-term' title='What the format’s specification calls it'>
                                {field.term}
                            </span>
                        )}
                    </dd>
                    {field.value !== undefined && field.value !== '' && (
                        <>
                            <dt>Value</dt>
                            <dd className='field-value'>
                                <Highlighted text={field.value} language={field.language} />
                            </dd>
                        </>
                    )}
                    {/* The value as stored, when the value in words doesn't already start with it. */}
                    {field.raw !== undefined && field.raw !== '' && !field.value?.startsWith(field.raw) && (
                        <>
                            <dt>As stored</dt>
                            <dd className='field-value'>{field.raw}</dd>
                        </>
                    )}
                    {field.facts?.map(([name, value], i) => (
                        <Fragment key={i}>
                            <dt>{name}</dt>
                            <dd className='field-value'>{value}</dd>
                        </Fragment>
                    ))}
                </dl>
                {field.length > 0 && (
                    <Button
                        size='sm'
                        variant='outline-light'
                        title='Save just these bytes'
                        onClick={() => download(data.subarray(field.offset, end), safeName(`${fileName}.${hex(field.offset, 8)}-${field.name}.bin`))}>
                        <i className='bi bi-download' />
                    </Button>
                )}
            </div>
            {field.note && (
                // About the format, not this value: marked as such.
                <p className='field-note'>
                    <i className='bi bi-book' aria-label='About the format' />
                    <span>{field.note}</span>
                </p>
            )}
            <div className='field-where'>
                Offset 0x{hex(field.offset, 8)} ({field.offset.toLocaleString('en-US')}) · {bytesLabel(field.length)}
                {field.length > 1 && ` · ends at 0x${hex(end - 1, 8)}`}
            </div>
        </div>
    );
}
