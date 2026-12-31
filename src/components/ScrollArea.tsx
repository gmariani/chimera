import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';

/**
 * A table that can be wider than the page. Its scrollbar is always there when it's needed, the edges fade where there's
 * more, and it says how many columns are out of view, with a button to go on to them. A `sheet` is a spreadsheet's
 * cells: a box of its own, no taller than the window so its scrollbar is in reach, with its headings and row numbers
 * staying put.
 */
export function ScrollArea({ label, sheet = false, children }: { label: string; sheet?: boolean; children: ReactNode }) {
    const area = useRef<HTMLElement>(null);
    const [hidden, setHidden] = useState({ left: 0, right: 0 });

    const measure = useCallback(() => {
        const box = area.current;
        if (!box) return;
        // The fades stop short of the scrollbars.
        box.parentElement?.style.setProperty('--bar-right', `${box.offsetWidth - box.clientWidth}px`);
        box.parentElement?.style.setProperty('--bar-bottom', `${box.offsetHeight - box.clientHeight}px`);
        const { left, right: to } = box.getBoundingClientRect();
        // A sheet's row numbers stay put, over what's scrolled past.
        const from = (sheet && box.querySelector('thead th')?.getBoundingClientRect().right) || left;
        let [before, after] = [0, 0];
        // A column counts as out of view when more than half of it is.
        if (box.scrollWidth > box.clientWidth + 1)
            for (const th of box.querySelectorAll('thead th')) {
                const r = th.getBoundingClientRect();
                const middle = (r.left + r.right) / 2;
                if (middle > to) after++;
                else if (th !== box.querySelector('thead th') && middle < from) before++;
            }
        setHidden((h) => (h.left === before && h.right === after ? h : { left: before, right: after }));
    }, [sheet]);

    // Its contents change as it's filtered, sorted, and shown further.
    useEffect(() => {
        const box = area.current!;
        const watch = new ResizeObserver(measure);
        watch.observe(box);
        if (box.firstElementChild) watch.observe(box.firstElementChild);
        return () => watch.disconnect();
    }, [measure]);

    const go = (way: 1 | -1) => area.current?.scrollBy({ left: way * area.current.clientWidth * 0.8, behavior: 'smooth' });
    const more = (count: number, where: string) => `${count.toLocaleString('en-US')} more ${count === 1 ? 'column' : 'columns'} to the ${where}`;
    return (
        <div className={`scroll-area ${sheet ? 'scroll-area--sheet' : ''} ${hidden.left ? 'has-left' : ''} ${hidden.right ? 'has-right' : ''}`}>
            {(hidden.left > 0 || hidden.right > 0) && (
                <div className='d-flex justify-content-between mb-1'>
                    <Button size='sm' variant='link' className={`p-0 ${hidden.left ? '' : 'invisible'}`} onClick={() => go(-1)}>
                        <i className='bi bi-arrow-left me-1' aria-hidden='true' />
                        {more(hidden.left, 'left')}
                    </Button>
                    <Button size='sm' variant='link' className={`p-0 ${hidden.right ? '' : 'invisible'}`} onClick={() => go(1)}>
                        {more(hidden.right, 'right')}
                        <i className='bi bi-arrow-right ms-1' aria-hidden='true' />
                    </Button>
                </div>
            )}
            <div className='scroll-area-frame'>
                <section ref={area} className='scroll-area-box' onScroll={measure} aria-label={label}>
                    {children}
                </section>
            </div>
        </div>
    );
}
