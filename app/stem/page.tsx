import Link from 'next/link';
import ItemCard from '@/components/item/ItemCard';
import BandLead from '@/components/BandLead';
import Breadcrumb from '@/components/Breadcrumb';
import { currentScope } from '@/lib/accounts/scope-next';
import { clusterBySlug, topicBySlug, topicsInCluster, type TopicDef } from '@/lib/topics-hub/data';
import { hubWorlds, matchTopicItems, topicCount, type HubItem } from '@/lib/topics-hub/match';
import { metadata as seo } from '@/lib/seo';

export const dynamic = 'force-dynamic';
export const metadata = seo(
  'STEM',
  'SparkKindly STEM: how-things-work explainers and posters, science topics, early maths, and the games and quizzes where children ask how the world works — and check.',
  '/stem/',
);

// The STEM front door (Family Hub Phase 2.6): a public page that packages the library's
// existing STEM strength — the How Things Work shelf, the science and early-maths topic
// clusters, the poster printables and the matched games and quizzes. It curates only:
// every count and item comes from the topic-hub matcher over the live library, the scope
// handling is the master hub's, and no content or topic data lives here.

const byNewest = (a: HubItem, b: HubItem): number =>
  b.pub.publishedAt.getTime() - a.pub.publishedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function ItemCards({ items }: { items: HubItem[] }) {
  return (
    <BandLead className="card-list">
      {items.map((i) => (
        <ItemCard item={i.pub} world={hubWorlds.get(i.pub.world)} key={i.id} headingLevel={3} variant="text" />
      ))}
    </BandLead>
  );
}

function ClusterBand({ clusterSlug, scope }: { clusterSlug: string; scope: Parameters<typeof topicCount>[1] }) {
  const cluster = clusterBySlug(clusterSlug);
  if (!cluster) return null;
  const topics = topicsInCluster(clusterSlug).map((t) => ({ def: t, count: topicCount(t, scope) }));
  return (
    <section className="hub-cluster">
      <p className="eyebrow">TOPIC CLUSTER</p>
      <h2><Link href={`/topics/${cluster.slug}/`}>{cluster.name}</Link></h2>
      <p className="intro-text">{cluster.intro}</p>
      <div className="hub-topic-cards">
        {topics.map(({ def, count }: { def: TopicDef; count: number }) => (
          <article key={def.slug} className="hub-topic-card">
            <h3><Link href={`/topics/${def.slug}/`}>{def.title}</Link></h3>
            <p className="hub-count-line">{count} {count === 1 ? 'item' : 'items'}</p>
            <p>{def.intro}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

export default async function StemPage() {
  const scope = await currentScope();

  const htw = topicBySlug('how-things-work');
  const htwItems = htw ? matchTopicItems(htw, scope) : [];
  const posters = htwItems.filter((i) => i.type === 'printable');

  // Play & test yourself: the games and quizzes matched by the science and maths topics,
  // gathered across both clusters, each item once, newest first.
  const playTopics = [...topicsInCluster('science-for-kids'), ...topicsInCluster('numbers-and-early-math')];
  const seen = new Set<string>();
  const playItems: HubItem[] = [];
  for (const t of playTopics) {
    for (const i of matchTopicItems(t, scope)) {
      if (seen.has(i.id)) continue;
      seen.add(i.id);
      if (i.rawKind === 'game' || i.rawKind === 'quiz') playItems.push(i);
    }
  }
  playItems.sort(byNewest);
  const games = playItems.filter((i) => i.rawKind === 'game');
  const quizzes = playItems.filter((i) => i.rawKind === 'quiz');

  return (
    <div className="container section">
      <Breadcrumb trail={[{ name: 'Home', href: '/' }, { name: 'STEM' }]} />
      <p className="eyebrow">STEM</p>
      <h1>Ask how it works. Then check.</h1>
      <p className="intro-text">
        STEM on SparkKindly is a habit, not a subject: ask how the world works, make a guess,
        and check. This page gathers the shelves where that habit lives — the How Things Work
        explainers and posters, our science and early-maths topics, and the games and quizzes
        where children test what they think they know.
      </p>

      {htw && htwItems.length > 0 && (
        <section className="hub-group">
          <h2><Link href="/topics/how-things-work/">How Things Work</Link></h2>
          <p className="hub-count-line">
            {htwItems.length} {htwItems.length === 1 ? 'item' : 'items'} — the newest:
          </p>
          <ItemCards items={htwItems.slice(0, 6)} />
          <p><Link className="underlined" href="/topics/how-things-work/">See the whole How Things Work shelf →</Link></p>
        </section>
      )}

      <ClusterBand clusterSlug="science-for-kids" scope={scope} />
      <ClusterBand clusterSlug="numbers-and-early-math" scope={scope} />

      {posters.length > 0 && (
        <section className="hub-group">
          <h2>Posters &amp; printables</h2>
          <p className="hub-count-line">
            {posters.length} How Things Work {posters.length === 1 ? 'poster' : 'posters'} to print — the newest:
          </p>
          <ItemCards items={posters.slice(0, 8)} />
          <p>
            <Link className="underlined" href="/topics/how-things-work/?section=printables">All How Things Work posters →</Link>
            {' · '}
            <Link className="underlined" href="/printables/">Browse every printable →</Link>
          </p>
        </section>
      )}

      {(games.length > 0 || quizzes.length > 0) && (
        <section className="hub-group">
          <h2>Play &amp; test yourself</h2>
          {games.length > 0 && (
            <>
              <h3>Games ({games.length})</h3>
              <ItemCards items={games.slice(0, 6)} />
            </>
          )}
          {quizzes.length > 0 && (
            <>
              <h3>Quizzes ({quizzes.length})</h3>
              <ItemCards items={quizzes.slice(0, 6)} />
            </>
          )}
        </section>
      )}

      <p className="hub-note">
        Looking for a different subject? Every topic shelf lives on the{' '}
        <Link href="/topics/">topics hub</Link> — or start from a world: <Link href="/kids/">Kids</Link>,{' '}
        <Link href="/discover/">Discover</Link>, <Link href="/play/">Play</Link>.
      </p>
    </div>
  );
}
