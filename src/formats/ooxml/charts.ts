import { n } from '../../core/field-reader';
import type { DocumentPicture } from '../../core/types';
import { child } from '../../core/xml';
import type { Cells } from './chart-data';
import { chartText } from './chart-data';
import { madeFrom, olderChart } from './newer-chart';
import type { Package, PackageFile } from './package';
import { SlideDrawer } from './slide';

/** The charts in a document or a workbook, each drawn as a picture among its text; a slide draws its own (slide.ts). */

/** Things drawn from all of a file's charts; the rest are named. */
const MOST_ITEMS = 200_000;
const MOST_CHARTS = 500;
/** A chart's size when nothing says: Excel's own, in pixels. */
const USUAL: [number, number] = [480, 288];

export class Charts {
    count = 0;
    /** Those with a workbook of their own inside the file, or one elsewhere. */
    private readonly workbooks = new Set<string>();
    private readonly elsewhere = new Set<string>();
    private readonly drawn = new Map<string, DocumentPicture>();
    private readonly drawer: SlideDrawer;
    private readonly theme: string;
    private items = 0;
    undrawn = 0;

    constructor(
        private readonly pkg: Package,
        main: string,
        private readonly options: { cells?: Cells; ground?: boolean } = {}
    ) {
        this.drawer = new SlideDrawer(pkg, main, 0, 0);
        this.theme = pkg.related1(main, 'theme')?.name ?? '';
    }

    /** A chart as a picture this many pixels wide and high. */
    picture(file: PackageFile, width: number, height: number): DocumentPicture {
        this.count++;
        if (![width, height].every((v) => v >= 8 && v <= 4_096)) [width, height] = USUAL;
        [width, height] = [Math.round(width), Math.round(height)];
        const key = `${width} ${height} ${file.name}`;
        const before = this.drawn.get(key);
        if (before) return before;
        const own = this.pkg.xml(file.name);
        const root = olderChart(own, this.options.cells);
        const title = chartText(child(root, 'c:chart', 'c:title') ? root : null, this.options.cells)[0] ?? '';
        const about = `A chart${title ? `: ${title.slice(0, 200)}` : ''}`;
        const data = this.pkg.relationship(file.name, madeFrom(own));
        if (data?.external) this.elsewhere.add(data.target);
        else if (data?.part) this.workbooks.add(data.part.name);
        const drawing = this.drawn.size < MOST_CHARTS && this.items < MOST_ITEMS ? this.drawer.chartAlone(file.name, width * 9_525, height * 9_525, this.theme, this.options) : null;
        this.items += drawing?.items.length ?? 0;
        if (!drawing) this.undrawn++;
        const picture: DocumentPicture = { width, height, about, hotspots: [], ...(drawing ? { drawing } : {}) };
        this.drawn.set(key, picture);
        return picture;
    }

    /** What isn't drawn as it is in Office, said once for all of them. */
    get note(): string {
        const said = new Set<string>();
        for (const { drawing } of this.drawn.values()) for (const s of drawing?.note?.replace(/^Not drawn exactly: |\.$/g, '').split('; ') ?? []) said.add(s.replace(/ \([\d,]+ times\)$/, ''));
        return said.size ? ` Not drawn exactly in its charts: ${[...said].slice(0, 12).join('; ')}.` : '';
    }

    get summary(): [string, string][] {
        if (!this.count) return [];
        const about = chartWorkbooks(this.workbooks.size, [...this.elsewhere]);
        return [['Charts', `${n(this.count)}${about ? `; ${about}` : ''}`]];
    }
}

/** What's said of the workbooks charts were made from: the whole of each is in the file, not only what the chart shows. */
export function chartWorkbooks(inside: number, elsewhere: string[]): string {
    return [
        inside
            ? `${inside === 1 ? 'the workbook one was made from is' : `the workbooks ${n(inside)} were made from are`} in the file, whole: there can be more in ${inside === 1 ? 'it' : 'them'} than the chart shows`
            : '',
        elsewhere.length ? `made from ${elsewhere.slice(0, 3).join(', ').slice(0, 600)}${elsewhere.length > 3 ? '…' : ''}, outside the file` : '',
    ]
        .filter(Boolean)
        .join('; ');
}
