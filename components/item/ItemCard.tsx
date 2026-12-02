import Link from 'next/link';
import type { PublicItem } from '@/lib/items/repo';
import { cardHref } from '@/lib/items/card-href';
import type { World } from '@/lib/public/worlds';
import { readImage } from '@/lib/public/body';
import { bandChipLabel } from '@/lib/age-bands';
import WorldIcon from '@/components/WorldIcon';

const KIND_LABEL: Record<string, string> = { article: 'Read', quiz: 'Quiz', game: 'Game' };

// Card layouts, assigned per surface (owner picks, Nov 15, 2026) so the audience can
// react to each where it lives:
// - rows (A): world tile + title + summary — homepage latest, article "more like this".
// - strip (C): the item's own hero image as a small thumb + title + summary — world
//   pages and the quiz archive (blog-style lists).
// - text (D): text only, divider rows — topics, search, contributors, saved items.
// The full-width share image no longer renders in listings; it stays in og:image only.
export type CardVariant = 'rows' | 'strip' | 'text';

// headingLevel is 2 when the card sits directly under the page's h1, 3 (default) under an h2.
export default function ItemCard({ item, world, headingLevel = 3, variant = 'rows' }: { item: PublicItem; world?: World; headingLevel?: 2 | 3; variant?: CardVariant }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  // The destination comes from the shared cardHref rule (lib/items/card-href.ts): a printable
  // links to its sheet page, an article to its page, a quiz/game to its page's play panel —
  // and a not-yet-due item (its page does not exist yet) gets no link at all rather than a
  // dead one; its title renders as plain text until its date arrives.
  const href = cardHref(item);
  const printable = item.topics.includes('printables');
  const meta = (
    <div className="card-meta">
      <span className={`brand-label ${world?.color ?? 'gold'}`}>{world?.name ?? item.world}</span>
      <span>{printable ? 'Printable' : (KIND_LABEL[item.kind] ?? 'Read')}</span>
      {bandChipLabel(item.ageBands) && <span className="band-chip">{bandChipLabel(item.ageBands)}</span>}
    </div>
  );
  const heading = (
    <Heading>
      {href ? <Link href={href}>{item.title}</Link> : item.title}
    </Heading>
  );
  if (variant === 'text') {
    return (
      <article className="content-card text-card" data-bands={item.ageBands.join(',')}>
        {meta}
        {heading}
        <p>{item.summary}</p>
      </article>
    );
  }
  if (variant === 'strip') {
    const image = readImage(item.image);
    return (
      <article className="content-card strip-card" data-bands={item.ageBands.join(',')}>
        {image.src && href ? (
          <Link className="strip-thumb" href={href} tabIndex={-1} aria-hidden="true">
            <img src={image.src} alt="" width={208} height={156} loading="lazy" />
          </Link>
        ) : image.src ? (
          <span className="strip-thumb" aria-hidden="true">
            <img src={image.src} alt="" width={208} height={156} loading="lazy" />
          </span>
        ) : (
          <span className={`card-tile ${world?.color ?? 'gold'}`} aria-hidden="true"><WorldIcon slug={world?.slug} fallback={world?.icon ?? '✦'} /></span>
        )}
        <div className="card-body">
          {meta}
          {heading}
          <p>{item.summary}</p>
        </div>
      </article>
    );
  }
  return (
    <article className="content-card" data-bands={item.ageBands.join(',')}>
      <span className={`card-tile ${world?.color ?? 'gold'}`} aria-hidden="true"><WorldIcon slug={world?.slug} fallback={world?.icon ?? '✦'} /></span>
      <div className="card-body">
        {meta}
        {heading}
        <p>{item.summary}</p>
      </div>
    </article>
  );
}
