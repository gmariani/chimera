import { lazy, Suspense, useState } from 'react';
import { SUPPORT_URL } from '../lib/support';

// The license texts and sources are only loaded when someone asks for them.
const CreditsModal = lazy(() => import('./Credits').then((m) => ({ default: m.CreditsModal })));

/** The bar at the foot of every page, in the frame: who made it, when this copy was built, and the credits. */
export function Footer() {
    const [credits, setCredits] = useState(false);
    return (
        <footer className='frame frame-footer'>
            <span>© {__BUILD_YEAR__} Gabriel Mariani</span>
            <span className='footer-links'>
                <button type='button' className='btn btn-link p-0 footer-link' onClick={() => setCredits(true)}>
                    Credits and licenses
                </button>
                {SUPPORT_URL && (
                    <a className='footer-link' href={SUPPORT_URL} target='_blank' rel='noopener noreferrer'>
                        <i className='bi bi-heart me-1' />
                        Support .chimera
                    </a>
                )}
            </span>
            <span>Last built on: {__BUILD_DATE__}</span>
            {credits && (
                <Suspense fallback={null}>
                    <CreditsModal show={credits} onHide={() => setCredits(false)} />
                </Suspense>
            )}
        </footer>
    );
}
