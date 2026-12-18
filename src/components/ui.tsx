import { useState, type ReactElement, type ReactNode } from 'react';
import { OverlayTrigger, Tooltip } from 'react-bootstrap';
import { MOST_PIECES, xmlPieces } from '../lib/highlight';

export function Tip({ label, children }: { label: ReactNode; children: ReactElement }) {
    if (label === null || label === undefined || label === '') return children;
    return (
        <OverlayTrigger placement='top' overlay={<Tooltip className='tip-multiline'>{label}</Tooltip>}>
            {children}
        </OverlayTrigger>
    );
}

export function CopyButton({ text }: { text: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <button
            type='button'
            className='btn btn-clipboard'
            title={copied ? 'Copied!' : 'Copy to clipboard'}
            aria-label={copied ? 'Copied' : 'Copy to clipboard'}
            onClick={() => {
                navigator.clipboard.writeText(text).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                });
            }}>
            <i className={`bi ${copied ? 'bi-check2' : 'bi-clipboard'}`} />
        </button>
    );
}

/** Label/value rows in the email analyzer's two-column layout. */
export function Dl({ rows, labelCols = 3, className = '' }: { rows: [ReactNode, ReactNode][]; labelCols?: number; className?: string }) {
    return (
        <dl className={`row ${className}`}>
            {rows.map(([label, value], i) => (
                <DlRow key={i} label={label} labelCols={labelCols}>
                    {value}
                </DlRow>
            ))}
        </dl>
    );
}

function DlRow({ label, children, labelCols }: { label: ReactNode; children: ReactNode; labelCols: number }) {
    return (
        <>
            <dt className={`col-sm-${labelCols}`}>{label}</dt>
            <dd className={`col-sm-${12 - labelCols}`}>{children}</dd>
        </>
    );
}

export function SectionTitle({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <h2 className={`display-6 bd-group-title ${className}`}>{children}</h2>;
}

/** XML or HTML, colored piece by piece (up to MOST_PIECES; the rest plain); other text as it is. */
export function Highlighted({ text, language }: { text: string; language?: 'xml' | 'html' }) {
    const pieces = language ? xmlPieces(text, { html: language === 'html' }) : null;
    if (!pieces) return <>{text}</>;
    const plainFrom = pieces.length > MOST_PIECES ? pieces.slice(0, MOST_PIECES).reduce((n, [, s]) => n + s.length, 0) : text.length;
    return (
        <>
            {pieces.slice(0, MOST_PIECES).map(([kind, piece], i) => (
                <span key={i} className={`syntax-${kind}`}>
                    {piece}
                </span>
            ))}
            {text.slice(plainFrom)}
        </>
    );
}

/** Preformatted text; with `maxLines`, that many lines show and the rest scroll inside. */
export function CodeBlock({ children, copy, maxLines, language }: { children: string; copy?: boolean; maxLines?: number; language?: 'xml' | 'html' }) {
    return (
        <div className='bd-code-snippet'>
            <div className='highlight'>
                {copy && (
                    <div className='code-copy'>
                        <CopyButton text={children} />
                    </div>
                )}
                <pre className={maxLines ? 'code-short' : undefined} style={maxLines ? { maxHeight: `${maxLines}lh` } : undefined}>
                    <Highlighted text={children} language={language} />
                </pre>
            </div>
        </div>
    );
}

export function Muted({ children }: { children: ReactNode }) {
    return <span className='text-body-secondary'>{children}</span>;
}

/**
 * A section's header bar, as on a drawing: its number and name on the left,
 * a note or controls on the right, between thin rules.
 */
export function SectionBar({ index, title, children }: { index?: string; title: ReactNode; children?: ReactNode }) {
    return (
        <div className='section-bar'>
            <span className='section-title'>
                {index && <span className='section-index'>{index} /</span>} {title}
            </span>
            {children && <div className='section-aside'>{children}</div>}
        </div>
    );
}
