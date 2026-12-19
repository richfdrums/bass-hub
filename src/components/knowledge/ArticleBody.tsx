import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { clock } from '../../core/kb/captions';
import type { KbPoint, KbSource } from '../../shared/kb';

interface Props {
    markdown: string;
    points: KbPoint[];
    sources: KbSource[];
    onCite: (point: KbPoint, source: KbSource) => void;
    /** Number each chip by its source, to match a numbered source list. */
    numbered?: boolean;
    /** Web pages the text may link to. Any other link is drawn as plain text. */
    links?: string[];
}

const CITE = '#cite-';

/** One cited point, or a run of them: p12, or p12–p14 (models sometimes shorten lists that way). */
const CITED_ITEM = String.raw`p\d+(?:\s*[–—-]\s*p?\d+)?`;
const CITATION = new RegExp(String.raw`\s*\[(${CITED_ITEM}(?:\s*[,;]\s*${CITED_ITEM})*)\]`, 'g');
/** The longest run expanded, so a typo can't make thousands of chips. */
const MAX_RUN = 30;

const citedIds = (list: string): number[] =>
    list.split(/\s*[,;]\s*/).flatMap((item) => {
        const [from, to] = item.split(/\s*[–—-]\s*/).map((n) => Number(n.replace(/^p/, '')));
        if (to === undefined || to < from || to - from > MAX_RUN) return [from];
        return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    });

/** Turns [p12, p14] or [p12–p14] into a link the renderer below draws as a footnote. */
const markCitations = (markdown: string) =>
    markdown.replace(CITATION, (_, list: string) => `[cite](${CITE}${citedIds(list).join('-')})`);

const PANEL_WIDTH = 380;

interface FootnoteProps {
    cited: KbPoint[];
    sourceById: Map<number, KbSource>;
    numberOf: Map<number, number>;
    several: boolean;
    onCite: (point: KbPoint, source: KbSource) => void;
}

/** A small number after a statement: how many moments back it. Clicking it lists them to play. */
const Footnote = ({ cited, sourceById, numberOf, several, onCite }: FootnoteProps) => {
    const [open, setOpen] = useState(false);
    const [alignRight, setAlignRight] = useState(false);
    const ref = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (!open) return;
        const close = (event: MouseEvent) => {
            if (!ref.current?.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    const toggle = () => {
        const left = ref.current?.getBoundingClientRect().left ?? 0;
        setAlignRight(left + PANEL_WIDTH > window.innerWidth - 24);
        setOpen((o) => !o);
    };

    const moments = cited.flatMap((point) => {
        const source = sourceById.get(point.sourceId);
        return source ? [{ point, source }] : [];
    });
    if (moments.length === 0) return null;

    return (
        <span className="kb-fn" ref={ref}>
            <button
                type="button"
                className="kb-fn-mark"
                aria-expanded={open}
                aria-label={`${moments.length} ${moments.length === 1 ? 'source moment' : 'source moments'}`}
                onClick={toggle}
            >
                {moments.length}
            </button>
            {open && (
                <span className={`kb-fn-panel ${alignRight ? 'align-right' : ''}`} role="dialog">
                    {moments.map(({ point, source }) => {
                        const label = point.startS !== null ? clock(point.startS) : source.type === 'article' ? 'web' : 'desc';
                        return (
                            <button
                                key={point.id}
                                type="button"
                                className="kb-fn-row"
                                title={`${source.title}${point.verified ? '' : ' (quote not found in the source, so this may be off)'}`}
                                onClick={() => {
                                    setOpen(false);
                                    onCite(point, source);
                                }}
                            >
                                <span className={`kb-cite ${point.verified ? '' : 'unverified'}`}>
                                    {several && <span className="kb-cite-source">{numberOf.get(source.id)}</span>}
                                    {label}
                                    {!point.verified && '?'}
                                </span>
                                <span className="kb-fn-text">{point.text}</span>
                            </button>
                        );
                    })}
                </span>
            )}
        </span>
    );
};

/**
 * A topic article. Raw HTML in the Markdown is ignored, and the only links
 * drawn are citations: the text came from a model reading web content.
 */
const ArticleBody = ({ markdown, points, sources, onCite, numbered = true, links }: Props) => {
    const pointById = useMemo(() => new Map(points.map((p) => [p.id, p])), [points]);
    const sourceById = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);
    const numberOf = useMemo(() => new Map(sources.map((s, i) => [s.id, i + 1])), [sources]);
    const several = numbered && sources.length > 1;

    const components: Components = useMemo(
        () => ({
            a: ({ href, children }) => {
                if (href && !href.startsWith(CITE)) {
                    const allowed = links?.some((url) => url.replace(/\/$/, '') === href.replace(/\/$/, ''));
                    if (!allowed) return <span>{children}</span>;
                    return (
                        <a
                            href={href}
                            className="kb-web-link"
                            title={href}
                            onClick={(event) => {
                                event.preventDefault();
                                window.open(href, '_blank', 'noopener');
                            }}
                        >
                            {children}
                        </a>
                    );
                }
                if (!href) return <span>{children}</span>;
                const cited = href
                    .slice(CITE.length)
                    .split('-')
                    .map((id) => pointById.get(Number(id)))
                    .filter((p): p is KbPoint => Boolean(p));
                return <Footnote cited={cited} sourceById={sourceById} numberOf={numberOf} several={several} onCite={onCite} />;
            },
            img: () => null,
        }),
        [pointById, sourceById, numberOf, several, onCite, links]
    );

    return (
        <div className="kb-article-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                {markCitations(markdown)}
            </ReactMarkdown>
        </div>
    );
};

export default ArticleBody;
