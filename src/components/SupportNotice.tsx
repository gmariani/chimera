import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import type { OpenFile } from '../lib/inspect';
import { afterOpen, loadSupport, saveSupport, SUPPORT_URL } from '../lib/support';

/** How long after a file opens the notice comes: once the file is on screen, not while it's loading. */
const DELAY = 4000;

/**
 * Now and then, a small card in the corner asking people to chip in for the server (see lib/support.ts for how
 * often). It covers nothing that matters, closes with one click, and can be told never to come back.
 */
export function SupportNotice({ opened }: { opened: OpenFile | undefined }) {
    const [show, setShow] = useState(false);
    const last = useRef<OpenFile | undefined>(undefined);

    useEffect(() => {
        if (!opened || opened === last.current) return;
        last.current = opened;
        const { state, ask } = afterOpen(loadSupport(), Date.now());
        saveSupport(state);
        // Not canceled when another file opens before it: it's been counted as shown, so it's shown.
        if (ask) setTimeout(() => setShow(true), DELAY);
    }, [opened]);

    if (!show || !SUPPORT_URL) return null;
    const never = () => {
        saveSupport({ ...loadSupport(), never: true });
        setShow(false);
    };
    return (
        <aside className='support-notice' aria-label='Support .chimera'>
            <div className='support-notice-head'>
                <span>
                    <i className='bi bi-heart me-2' />
                    Support .chimera
                </span>
                <button type='button' className='btn-close btn-close-white' aria-label='Close' onClick={() => setShow(false)} />
            </div>
            <p>.chimera is free, and stays free. If it’s been useful to you, consider chipping in for the server that hosts it.</p>
            <div className='d-flex flex-wrap gap-2 align-items-center'>
                <Button size='sm' variant='primary' href={SUPPORT_URL} target='_blank' rel='noopener noreferrer' onClick={() => setShow(false)}>
                    Chip in on Ko-fi
                </Button>
                <Button size='sm' variant='outline-light' onClick={() => setShow(false)}>
                    Not now
                </Button>
                <button type='button' className='btn btn-link btn-sm p-0 ms-auto text-body-secondary' onClick={never}>
                    Don’t ask again
                </button>
            </div>
        </aside>
    );
}
