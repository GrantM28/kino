/**
 * Wikidata + Wikipedia: free, no key. Movies only.
 *
 * Wikidata supplies the structured facts (release date, genres, MPAA rating,
 * cast and their characters); the English Wikipedia article supplies the
 * description and, usually, the poster (its lead image). A film's Commons
 * image is the fallback poster. Labels are read in English, falling back to
 * Wikidata's language-neutral `mul` label, which many names and titles now use. Wikimedia asks automated clients for a
 * descriptive User-Agent, which {@link getJson} sends.
 */
import { type Candidate, type Details, getJson, type Kind, type Provider, str, yearOf } from './types.ts';

const WIKIDATA = 'https://www.wikidata.org';
const WIKIPEDIA = 'https://en.wikipedia.org/api/rest_v1/page/summary/';

interface Claim {
  mainsnak?: { datavalue?: { value?: unknown } };
  qualifiers?: Record<string, { datavalue?: { value?: unknown } }[]>;
  rank?: string;
}

interface Entity {
  labels?: { en?: { value?: string }; mul?: { value?: string } };
  claims?: Record<string, Claim[]>;
  sitelinks?: { enwiki?: { title?: string } };
}

/** The English label, or the language-neutral one Wikidata now uses for many names and titles. */
const labelOf = (entity: Entity): string | undefined => entity.labels?.en?.value ?? entity.labels?.mul?.value;

const itemId = (value: unknown): string | null => {
  const id = (value as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' && /^Q\d{1,12}$/.test(id) ? id : null;
};

const claims = (entity: Entity, property: string): Claim[] => (entity.claims?.[property] ?? []).filter(claim => claim.rank !== 'deprecated');

/** English labels for a set of items, fetched 50 at a time. */
async function labels(ids: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const unique = [...new Set(ids)];
  for (let start = 0; start < unique.length; start += 50) {
    const batch = unique.slice(start, start + 50);
    const data = (await getJson(`${WIKIDATA}/w/api.php?action=wbgetentities&format=json&props=labels&languages=en|mul&ids=${batch.join('|')}`)) as { entities?: Record<string, Entity> } | null;
    for (const [id, entity] of Object.entries(data?.entities ?? {})) {
      const label = labelOf(entity);
      if (label) result.set(id, label);
    }
  }
  return result;
}

/** "science fiction film" → "Science Fiction"; non-genre labels are dropped. */
export function genreName(label: string): string | null {
  const cleaned = label.replace(/\s+(film|movie|cinema)$/i, '').replace(/^film\s+/i, '').trim();
  if (!cleaned || /^(feature|live-action|color|black-and-white|sound|3D)$/i.test(cleaned)) return null;
  return cleaned.replace(/\b\p{L}/gu, char => char.toUpperCase());
}

/** The MPAA rating from a label such as "R" or "PG-13 rating". */
export function mpaa(label: string): string | null {
  return /\b(NC-17|PG-13|PG|G|R)\b/.exec(label.toUpperCase())?.[1] ?? null;
}

export function wikidataProvider(): Provider {
  return {
    name: 'wikidata',
    label: 'Wikipedia',
    kinds: ['movie'],

    async search(kind: Kind, title: string): Promise<Candidate[]> {
      if (kind !== 'movie') return [];
      const url = `${WIKIDATA}/w/api.php?action=wbsearchentities&format=json&language=en&uselang=en&type=item&limit=20&search=${encodeURIComponent(title)}`;
      const data = (await getJson(url)) as { search?: { id?: string; label?: string; description?: string }[] } | null;
      return (data?.search ?? [])
        // Only films: Wikidata's short descriptions read like "1999 film by the Wachowskis".
        .filter(result => typeof result.id === 'string' && /^Q\d+$/.test(result.id) && /\b(film|movie)\b/i.test(result.description ?? '') && !/\bfilm series\b/i.test(result.description ?? ''))
        .slice(0, 12)
        .map(result => ({
          source: 'wikidata',
          id: result.id!,
          title: str(result.label, 200) ?? '',
          year: yearOf(/\b(1[89]\d\d|20\d\d)\b/.exec(result.description ?? '')?.[1]),
          overview: str(result.description, 300) ?? '',
        }));
    },

    async details(kind: Kind, id: string): Promise<Details | null> {
      if (kind !== 'movie' || !/^Q\d{1,12}$/.test(id)) return null;
      const data = (await getJson(`${WIKIDATA}/wiki/Special:EntityData/${id}.json`)) as { entities?: Record<string, Entity> } | null;
      const entity = data?.entities?.[id] ?? Object.values(data?.entities ?? {})[0];
      if (!entity) return null;

      const genreIds = claims(entity, 'P136').map(claim => itemId(claim.mainsnak?.datavalue?.value)).filter((value): value is string => !!value);
      const ratingIds = claims(entity, 'P1657').map(claim => itemId(claim.mainsnak?.datavalue?.value)).filter((value): value is string => !!value);
      const castClaims = claims(entity, 'P161').slice(0, 12);
      const castIds = castClaims.map(claim => itemId(claim.mainsnak?.datavalue?.value));
      const roleIds = castClaims.map(claim => itemId(claim.qualifiers?.P453?.[0]?.datavalue?.value));
      const names = await labels([...genreIds, ...ratingIds, ...castIds, ...roleIds].filter((value): value is string => !!value));

      const dates = claims(entity, 'P577').map(claim => (claim.mainsnak?.datavalue?.value as { time?: string } | undefined)?.time).filter((time): time is string => !!time).sort();
      const genres = [...new Set(genreIds.map(genre => names.get(genre)).filter((label): label is string => !!label).map(genreName).filter((name): name is string => !!name))].slice(0, 6);
      const contentRating = ratingIds.map(rating => mpaa(names.get(rating) ?? '')).find(Boolean) ?? null;
      const cast = castIds.flatMap((castId, index) => {
        const name = castId ? names.get(castId) : undefined;
        const role = roleIds[index] ? names.get(roleIds[index]!) : undefined;
        return name ? [{ name: name.slice(0, 80), character: role?.slice(0, 80) ?? null }] : [];
      });

      // The English article gives the description and usually the poster.
      let overview: string | null = null;
      let posterUrl: string | null = null;
      const article = entity.sitelinks?.enwiki?.title;
      if (article) {
        const summary = (await getJson(WIKIPEDIA + encodeURIComponent(article.replace(/ /g, '_')))) as { extract?: string; originalimage?: { source?: string }; thumbnail?: { source?: string } } | null;
        overview = str(summary?.extract, 2000);
        posterUrl = str(summary?.originalimage?.source, 500) ?? str(summary?.thumbnail?.source, 500);
      }
      const commonsFile = claims(entity, 'P18').map(claim => claim.mainsnak?.datavalue?.value).find((value): value is string => typeof value === 'string');
      if (!posterUrl && commonsFile) posterUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(commonsFile)}?width=780`;

      return {
        source: 'wikidata',
        id,
        title: str(labelOf(entity), 200),
        year: yearOf(dates[0]),
        overview,
        tagline: null,
        genres,
        rating: null,
        contentRating,
        cast,
        posterUrl,
        backdropUrl: null,
      };
    },
  };
}
