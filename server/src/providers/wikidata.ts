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
import { type Candidate, collectionName, type Details, type ExternalIds, getJson, isoDate, type Kind, type KnownFor, normalizeTitle, type PersonDetails, type Provider, str, yearOf } from './types.ts';
import { youtubeId } from '../trailers.ts';

const WIKIDATA = 'https://www.wikidata.org';
const WIKIPEDIA = 'https://en.wikipedia.org/api/rest_v1/page/summary/';
const SPARQL = 'https://query.wikidata.org/sparql';

/** Runs a SPARQL query on the Wikidata Query Service and returns its result rows. */
async function sparql(query: string): Promise<Record<string, { value?: string }>[]> {
  const data = (await getJson(`${SPARQL}?format=json&query=${encodeURIComponent(query)}`, { Accept: 'application/sparql-results+json' })) as { results?: { bindings?: Record<string, { value?: string }>[] } } | null;
  return data?.results?.bindings ?? [];
}

/** A Commons file URL from the query service, as a sized HTTPS thumbnail URL. Widths are Wikimedia's standard thumbnail steps (330, 500, 960), which it serves from cache. */
function commonsThumb(url: string | undefined, width: number): string | null {
  if (!url || !/^https?:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\//.test(url)) return null;
  return `${url.replace(/^http:/, 'https:')}?width=${width}`;
}

interface WikipediaSummary {
  extract?: string;
  thumbnail?: { source?: string; width?: number };
  originalimage?: { source?: string; width?: number };
}

/**
 * An article's lead image at about `width` pixels. Wikimedia limits automated
 * downloads of full-size originals far more than resized thumbnails, so a
 * large original is fetched as a thumbnail of a standard width instead.
 */
export function articleImage(summary: WikipediaSummary, width: 500 | 960): string | null {
  const original = str(summary.originalimage?.source, 500);
  const thumbnail = str(summary.thumbnail?.source, 500);
  if (original && (summary.originalimage?.width ?? Infinity) <= width) return original;
  if (thumbnail && /\/\d+px-[^/]+$/.test(thumbnail)) return thumbnail.replace(/\/\d+px-([^/]+)$/, `/${width}px-$1`);
  return original ?? thumbnail;
}

/** Portrait photos for a set of people, by Wikidata id. */
async function photos(ids: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const valid = ids.filter(id => /^Q\d{1,12}$/.test(id));
  if (!valid.length) return result;
  for (const row of await sparql(`SELECT ?p ?img WHERE { VALUES ?p { ${valid.map(id => `wd:${id}`).join(' ')} } ?p wdt:P18 ?img }`)) {
    const id = row.p?.value?.split('/').pop();
    const thumb = commonsThumb(row.img?.value, 330);
    if (id && thumb && !result.has(id)) result.set(id, thumb);
  }
  return result;
}

const PERFORMER = /\b(actor|actress|comedian|presenter|host|singer|performer|voice|filmmaker|director|screenwriter|model|musician|rapper|writer|dancer|stunt)/i;

/**
 * The Wikidata person behind a name credited elsewhere (TVmaze has no
 * biographies). A wrong bio is worse than none: the label must match the name
 * exactly and the description must be a performer's; with a known birth date
 * the dates must agree, and without one only a single such person is accepted.
 */
export async function findPerson(name: string, birthDate: string | null): Promise<string | null> {
  const data = (await getJson(`${WIKIDATA}/w/api.php?action=wbsearchentities&format=json&language=en&uselang=en&type=item&limit=10&search=${encodeURIComponent(name)}`)) as { search?: { id?: string; label?: string; description?: string }[] } | null;
  const target = normalizeTitle(name);
  const matches = (data?.search ?? []).filter(result => typeof result.id === 'string' && /^Q\d+$/.test(result.id) && normalizeTitle(result.label ?? '') === target && PERFORMER.test(result.description ?? ''));
  if (!matches.length) return null;
  if (!birthDate) return matches.length === 1 ? matches[0]!.id! : null;
  const rows = await sparql(`SELECT ?p ?born WHERE { VALUES ?p { ${matches.map(match => `wd:${match.id}`).join(' ')} } ?p wdt:P569 ?born }`);
  const agreeing = rows.filter(row => isoDate(row.born?.value) === birthDate).map(row => row.p?.value?.split('/').pop());
  return agreeing.length === 1 ? agreeing[0]! : null;
}

/** A person's details from Wikidata and their English Wikipedia article. */
export async function wikidataPerson(id: string): Promise<PersonDetails | null> {
  if (!/^Q\d{1,12}$/.test(id)) return null;
  const data = (await getJson(`${WIKIDATA}/wiki/Special:EntityData/${id}.json`)) as { entities?: Record<string, Entity> } | null;
  const entity = data?.entities?.[id] ?? Object.values(data?.entities ?? {})[0];
  if (!entity) return null;
  const value = (property: string) => claims(entity, property)[0]?.mainsnak?.datavalue?.value;
  const placeId = itemId(value('P19'));
  const places = placeId ? await labels([placeId]) : new Map<string, string>();
  let bio: string | null = null;
  let photoUrl: string | null = null;
  const article = entity.sitelinks?.enwiki?.title;
  if (article) {
    const summary = (await getJson(WIKIPEDIA + encodeURIComponent(article.replace(/ /g, '_')))) as WikipediaSummary | null;
    bio = str(summary?.extract, 3000);
    photoUrl = summary ? articleImage(summary, 500) : null;
  }
  const commonsFile = typeof value('P18') === 'string' ? (value('P18') as string) : null;
  if (!photoUrl && commonsFile) photoUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(commonsFile)}?width=500`;

  // Films and series they were cast in, newest first.
  const rows = await sparql(`SELECT ?work ?workLabel ?date ?type WHERE {
    ?work wdt:P161|wdt:P725 wd:${id} . ?work wdt:P31 ?type . VALUES ?type { wd:Q11424 wd:Q5398426 }
    OPTIONAL { ?work wdt:P577 ?date }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
  } ORDER BY DESC(?date) LIMIT 80`);
  const seen = new Set<string>();
  const knownFor: KnownFor[] = [];
  for (const row of rows) {
    const work = row.work?.value ?? '';
    const title = str(row.workLabel?.value, 200);
    if (!title || seen.has(work) || /^Q\d+$/.test(title)) continue;
    seen.add(work);
    knownFor.push({ title, year: yearOf(row.date?.value), kind: row.type?.value?.endsWith('Q5398426') ? 'show' : 'movie' });
    if (knownFor.length >= 20) break;
  }
  return {
    name: str(labelOf(entity), 120),
    birthDate: isoDate((value('P569') as { time?: string } | undefined)?.time),
    deathDate: isoDate((value('P570') as { time?: string } | undefined)?.time),
    birthplace: placeId ? places.get(placeId) ?? null : null,
    bio,
    bioSource: bio ? 'Wikipedia' : null,
    photoUrl,
    knownFor,
  };
}

interface Claim {
  mainsnak?: { datavalue?: { value?: unknown } };
  qualifiers?: Record<string, { datavalue?: { value?: unknown } }[]>;
  rank?: string;
}

export interface Entity {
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

/** A YouTube video id (P1651) the item marks as its trailer (object has role P3831: trailer Q622550); never the full film. */
export function wikidataTrailer(entity: Entity): string | null {
  for (const claim of claims(entity, 'P1651')) {
    const roles = (claim.qualifiers?.P3831 ?? []).map(qualifier => itemId(qualifier.datavalue?.value));
    if (roles.includes('Q622550')) {
      const id = youtubeId(claim.mainsnak?.datavalue?.value);
      if (id) return id;
    }
  }
  return null;
}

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

const FILM_SERIES = 'Q24856';
const LIST_ARTICLE = 'Q13406463';

/**
 * Which "part of the series" statement is the film series. Films are often
 * also filed under list articles ("list of Pixar films"), which are not
 * collections, so those are skipped and a real film series is preferred.
 */
export async function filmSeries(ids: string[]): Promise<string | null> {
  const unique = [...new Set(ids)].filter(id => /^Q\d{1,12}$/.test(id)).slice(0, 10);
  if (!unique.length) return null;
  const types = new Map<string, Set<string>>(unique.map(id => [id, new Set<string>()]));
  for (const row of await sparql(`SELECT ?s ?t WHERE { VALUES ?s { ${unique.map(id => `wd:${id}`).join(' ')} } ?s wdt:P31 ?t }`)) {
    const series = row.s?.value?.split('/').pop();
    const type = row.t?.value?.split('/').pop();
    if (series && type) types.get(series)?.add(type);
  }
  const usable = unique.filter(id => !types.get(id)!.has(LIST_ARTICLE));
  return usable.find(id => types.get(id)!.has(FILM_SERIES)) ?? usable[0] ?? null;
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

    async lookup(kind: Kind, ids: ExternalIds): Promise<string | null> {
      if (kind !== 'movie') return null;
      if (ids.wikidata) return ids.wikidata;
      // IMDb ids (P345) and TMDB movie ids (P4947) are recorded on Wikidata's film items.
      for (const [property, value] of [['P345', ids.imdb], ['P4947', ids.tmdb]] as const) {
        if (!value) continue;
        const data = (await getJson(`${WIKIDATA}/w/api.php?action=query&format=json&list=search&srlimit=1&srsearch=${encodeURIComponent(`haswbstatement:${property}=${value}`)}`)) as { query?: { search?: { title?: string }[] } } | null;
        const id = data?.query?.search?.[0]?.title;
        if (id && /^Q\d{1,12}$/.test(id)) return id;
      }
      return null;
    },

    async details(kind: Kind, id: string): Promise<Details | null> {
      if (kind !== 'movie' || !/^Q\d{1,12}$/.test(id)) return null;
      const data = (await getJson(`${WIKIDATA}/wiki/Special:EntityData/${id}.json`)) as { entities?: Record<string, Entity> } | null;
      const entity = data?.entities?.[id] ?? Object.values(data?.entities ?? {})[0];
      if (!entity) return null;

      const genreIds = claims(entity, 'P136').map(claim => itemId(claim.mainsnak?.datavalue?.value)).filter((value): value is string => !!value);
      const ratingIds = claims(entity, 'P1657').map(claim => itemId(claim.mainsnak?.datavalue?.value)).filter((value): value is string => !!value);
      // Animated films credit their cast as voice actors (P725) rather than cast members (P161).
      const castClaims = (claims(entity, 'P161').length ? claims(entity, 'P161') : claims(entity, 'P725')).slice(0, 12);
      const castIds = castClaims.map(claim => itemId(claim.mainsnak?.datavalue?.value));
      const roleIds = castClaims.map(claim => itemId(claim.qualifiers?.P453?.[0]?.datavalue?.value));
      const seriesId = await filmSeries(
        [...claims(entity, 'P179')].sort((a, b) => Number(b.rank === 'preferred') - Number(a.rank === 'preferred')).map(claim => itemId(claim.mainsnak?.datavalue?.value)).filter((value): value is string => !!value),
      );
      const names = await labels([...genreIds, ...ratingIds, ...castIds, ...roleIds, seriesId].filter((value): value is string => !!value));
      const seriesLabel = seriesId ? names.get(seriesId) ?? '' : '';
      const seriesName = /^list of\b/i.test(seriesLabel) ? null : collectionName(seriesLabel);

      const dates = claims(entity, 'P577').map(claim => (claim.mainsnak?.datavalue?.value as { time?: string } | undefined)?.time).filter((time): time is string => !!time).sort();
      const genres = [...new Set(genreIds.map(genre => names.get(genre)).filter((label): label is string => !!label).map(genreName).filter((name): name is string => !!name))].slice(0, 6);
      const contentRating = ratingIds.map(rating => mpaa(names.get(rating) ?? '')).find(Boolean) ?? null;
      const portraits = await photos(castIds.filter((castId): castId is string => !!castId));
      const cast = castIds.flatMap((castId, index) => {
        const name = castId ? names.get(castId) : undefined;
        const role = roleIds[index] ? names.get(roleIds[index]!) : undefined;
        return name ? [{ name: name.slice(0, 80), character: role?.slice(0, 80) ?? null, personId: castId!, photoUrl: portraits.get(castId!) ?? null }] : [];
      });

      // The English article gives the description and usually the poster.
      let overview: string | null = null;
      let posterUrl: string | null = null;
      const article = entity.sitelinks?.enwiki?.title;
      if (article) {
        const summary = (await getJson(WIKIPEDIA + encodeURIComponent(article.replace(/ /g, '_')))) as WikipediaSummary | null;
        overview = str(summary?.extract, 2000);
        posterUrl = summary ? articleImage(summary, 960) : null;
      }
      const commonsFile = claims(entity, 'P18').map(claim => claim.mainsnak?.datavalue?.value).find((value): value is string => typeof value === 'string');
      if (!posterUrl && commonsFile) posterUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(commonsFile)}?width=960`;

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
        collection: seriesId && seriesName ? { id: seriesId, name: seriesName } : null,
        trailer: wikidataTrailer(entity),
      };
    },

    person: wikidataPerson,
  };
}
