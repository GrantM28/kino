/**
 * TMDB (https://www.themoviedb.org): optional, needs `TMDB_API_KEY` (a v3 key
 * or a v4 read access token). Movies and shows, with backdrops, ratings and
 * episode stills. Used before the keyless sources when configured.
 */
import { type Candidate, type ChartEntry, type ChartName, collectionName, type CollectionRef, type Details, type EpisodeDetails, type ExternalIds, getJson, type ImageOption, isoDate, type Kind, type KnownFor, type PersonDetails, type Provider, str, yearOf } from './types.ts';
import { youtubeId } from '../trailers.ts';
import { SettingError } from '../settings.ts';

const API = 'https://api.themoviedb.org/3';
const IMAGES = 'https://image.tmdb.org/t/p';

interface Result {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
}

interface TmdbImage {
  file_path?: string;
  width?: number;
  height?: number;
  iso_639_1?: string | null;
}

interface TmdbDetails extends Result {
  tagline?: string;
  vote_average?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genres?: { name: string }[];
  belongs_to_collection?: { id?: number; name?: string } | null;
  credits?: { cast?: { id?: number; name: string; character?: string; profile_path?: string | null }[] };
  aggregate_credits?: { cast?: { id?: number; name: string; profile_path?: string | null; roles?: { character?: string }[] }[] };
  release_dates?: { results?: { iso_3166_1: string; release_dates?: { certification?: string }[] }[] };
  content_ratings?: { results?: { iso_3166_1: string; rating?: string }[] };
  videos?: { results?: TmdbVideo[] };
}

interface TmdbVideo {
  site?: string;
  type?: string;
  key?: string;
  official?: boolean;
  iso_639_1?: string;
}

/** The best YouTube trailer: official English trailers first, then any trailer, then a teaser. */
export function tmdbTrailer(videos: TmdbVideo[] | undefined): string | null {
  const score = (video: TmdbVideo) => (video.type === 'Trailer' ? 4 : 0) + (video.official ? 2 : 0) + (video.iso_639_1 === 'en' ? 1 : 0);
  const usable = (videos ?? []).filter(video => video.site === 'YouTube' && (video.type === 'Trailer' || video.type === 'Teaser') && youtubeId(video.key));
  return usable.sort((a, b) => score(b) - score(a)).map(video => youtubeId(video.key))[0] ?? null;
}

function tmdbCollection(value: TmdbDetails['belongs_to_collection']): CollectionRef | null {
  const name = typeof value?.name === 'string' ? collectionName(value.name) : null;
  return value && Number.isSafeInteger(value.id) && name ? { id: String(value.id), name } : null;
}

/** TMDB image paths look like `/abc123.jpg`; anything else is ignored rather than put into a URL. */
export function safeImagePath(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\/[\w-]{1,100}\.(jpg|jpeg|png|webp)$/i.test(value);
}

/** The US age rating (PG-13, TV-MA), falling back to the first rating listed. */
function certification(details: TmdbDetails): string | null {
  const movie = details.release_dates?.results ?? [];
  const movieRating = (movie.find(entry => entry.iso_3166_1 === 'US') ?? movie[0])?.release_dates?.find(date => date.certification)?.certification;
  const tv = details.content_ratings?.results ?? [];
  const tvRating = (tv.find(entry => entry.iso_3166_1 === 'US') ?? tv[0])?.rating;
  const value = (movieRating || tvRating || '').trim();
  return value && value.length <= 12 ? value : null;
}

/** Asks TMDB whether a key works, with its cheapest call; throws a message for the admin if not. */
export async function checkTmdbKey(key: string): Promise<void> {
  const bearer = key.startsWith('eyJ');
  const url = new URL(`${API}/configuration`);
  if (!bearer) url.searchParams.set('api_key', key);
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json', ...(bearer ? { Authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new SettingError(502, "Couldn't reach TMDB to check the key. Check the server's internet connection and try again.");
  }
  if (response.status === 401) throw new SettingError(400, 'TMDB rejected this key. Copy the "API Key" or "API Read Access Token" from themoviedb.org → Settings → API.');
  if (!response.ok) throw new SettingError(502, `TMDB answered HTTP ${response.status}. Try again in a minute.`);
}

export function tmdbProvider(key: string): Provider {
  // A v4 read access token is a JWT; a v3 key is a short hex string.
  const bearer = key.startsWith('eyJ');
  const request = async (path: string, params: Record<string, string> = {}): Promise<unknown> => {
    const url = new URL(API + path);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    if (!bearer) url.searchParams.set('api_key', key);
    try {
      return await getJson(url, bearer ? { Authorization: `Bearer ${key}` } : {});
    } catch (error) {
      if (/HTTP 401/.test((error as Error).message)) throw new Error('TMDB rejected the API key. Check TMDB_API_KEY.');
      throw error;
    }
  };

  return {
    name: 'tmdb',
    label: 'TMDB',
    kinds: ['movie', 'show'],

    async chart(kind: Kind, chart: ChartName, pages: number): Promise<ChartEntry[]> {
      const type = kind === 'movie' ? 'movie' : 'tv';
      const path = chart === 'trending' ? `/trending/${type}/week` : chart === 'popular' ? `/${type}/popular` : `/${type}/top_rated`;
      const entries: ChartEntry[] = [];
      for (let page = 1; page <= pages; page++) {
        const data = (await request(path, { page: String(page) })) as { results?: Result[]; total_pages?: number } | null;
        for (const result of data?.results ?? []) {
          if (!Number.isSafeInteger(result.id)) continue;
          const title = str(result.title ?? result.name, 200);
          if (!title) continue;
          entries.push({ id: String(result.id), title, originalTitle: str(result.original_title ?? result.original_name, 200), year: yearOf(result.release_date ?? result.first_air_date) });
        }
        if (!data?.total_pages || page >= data.total_pages) break;
      }
      return entries;
    },

    async search(kind: Kind, title: string, year: number | null): Promise<Candidate[]> {
      const type = kind === 'movie' ? 'movie' : 'tv';
      const params: Record<string, string> = { query: title, include_adult: 'false' };
      if (year) params[kind === 'movie' ? 'year' : 'first_air_date_year'] = String(year);
      let data = (await request(`/search/${type}`, params)) as { results?: Result[] } | null;
      if (!data?.results?.length && year) {
        delete params.year;
        delete params.first_air_date_year;
        data = (await request(`/search/${type}`, params)) as { results?: Result[] } | null;
      }
      return (data?.results ?? []).filter(result => Number.isSafeInteger(result.id)).slice(0, 12).map(result => ({
        source: 'tmdb',
        id: String(result.id),
        title: str(result.title ?? result.name, 200) ?? '',
        year: yearOf(result.release_date ?? result.first_air_date),
        overview: str(result.overview, 300) ?? '',
      }));
    },

    async images(kind: Kind, id: string): Promise<ImageOption[]> {
      if (!/^\d{1,12}$/.test(id)) return [];
      // English and textless artwork first; TMDB lists the rest by votes.
      const data = (await request(`/${kind === 'movie' ? 'movie' : 'tv'}/${id}/images`, { include_image_language: 'en,null' })) as
        { posters?: TmdbImage[]; backdrops?: TmdbImage[]; logos?: TmdbImage[] } | null;
      const list = (entries: TmdbImage[] | undefined, type: ImageOption['type'], full: string, preview: string): ImageOption[] =>
        (entries ?? []).filter(entry => safeImagePath(entry.file_path)).slice(0, 40).map(entry => ({
          type,
          url: `${IMAGES}/${full}${entry.file_path}`,
          preview: `${IMAGES}/${preview}${entry.file_path}`,
          width: Number.isSafeInteger(entry.width) ? entry.width! : null,
          height: Number.isSafeInteger(entry.height) ? entry.height! : null,
          language: typeof entry.iso_639_1 === 'string' && /^[a-z]{2}$/.test(entry.iso_639_1) ? entry.iso_639_1 : null,
        }));
      return [...list(data?.posters, 'poster', 'w780', 'w185'), ...list(data?.backdrops, 'backdrop', 'w1280', 'w300'), ...list(data?.logos, 'logo', 'w500', 'w185')];
    },

    async details(kind: Kind, id: string): Promise<Details | null> {
      if (!/^\d{1,12}$/.test(id)) return null;
      const details = (await request(
        kind === 'movie' ? `/movie/${id}` : `/tv/${id}`,
        { append_to_response: kind === 'movie' ? 'credits,release_dates,videos' : 'aggregate_credits,content_ratings,videos' },
      )) as TmdbDetails | null;
      if (!details) return null;
      const credits = details.credits?.cast ?? details.aggregate_credits?.cast?.map(member => ({ ...member, character: member.roles?.[0]?.character })) ?? [];
      const rating = Number(details.vote_average);
      return {
        source: 'tmdb',
        id,
        title: str(details.title ?? details.name, 200),
        year: yearOf(details.release_date ?? details.first_air_date),
        overview: str(details.overview, 4000),
        tagline: str(details.tagline, 300),
        genres: (details.genres ?? []).map(genre => String(genre.name)).slice(0, 8),
        rating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 10) / 10 : null,
        contentRating: certification(details),
        cast: credits.slice(0, 12).map(member => ({
          name: String(member.name).slice(0, 80),
          character: member.character ? String(member.character).slice(0, 80) : null,
          personId: Number.isSafeInteger(member.id) ? String(member.id) : undefined,
          photoUrl: safeImagePath(member.profile_path) ? `${IMAGES}/w185${member.profile_path}` : null,
        })),
        posterUrl: safeImagePath(details.poster_path) ? `${IMAGES}/w500${details.poster_path}` : null,
        backdropUrl: safeImagePath(details.backdrop_path) ? `${IMAGES}/w1280${details.backdrop_path}` : null,
        collection: kind === 'movie' ? tmdbCollection(details.belongs_to_collection) : null,
        trailer: tmdbTrailer(details.videos?.results),
      };
    },

    async lookup(kind: Kind, ids: ExternalIds): Promise<string | null> {
      if (ids.tmdb) return ids.tmdb;
      for (const [source, value] of [['imdb_id', ids.imdb], ['tvdb_id', ids.tvdb]] as const) {
        if (!value) continue;
        const found = (await request(`/find/${value}`, { external_source: source })) as { movie_results?: { id?: number }[]; tv_results?: { id?: number }[] } | null;
        const id = (kind === 'movie' ? found?.movie_results : found?.tv_results)?.[0]?.id;
        if (Number.isSafeInteger(id)) return String(id);
      }
      return null;
    },

    async person(id: string): Promise<PersonDetails | null> {
      if (!/^\d{1,12}$/.test(id)) return null;
      const person = (await request(`/person/${id}`, { append_to_response: 'combined_credits' })) as {
        name?: string; birthday?: string | null; deathday?: string | null; place_of_birth?: string | null; biography?: string; profile_path?: string | null;
        combined_credits?: { cast?: { media_type?: string; title?: string; name?: string; release_date?: string; first_air_date?: string; vote_count?: number; character?: string }[] };
      } | null;
      if (!person) return null;
      const seen = new Set<string>();
      const knownFor: KnownFor[] = [];
      for (const credit of [...(person.combined_credits?.cast ?? [])].sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0))) {
        const title = str(credit.title ?? credit.name, 200);
        // Talk-show and award appearances as "Self" aren't roles.
        if (!title || /^(self|himself|herself|themselves)\b/i.test(credit.character ?? '') || seen.has(title)) continue;
        seen.add(title);
        knownFor.push({ title, year: yearOf(credit.release_date ?? credit.first_air_date), kind: credit.media_type === 'tv' ? 'show' : 'movie' });
        if (knownFor.length >= 20) break;
      }
      return {
        name: str(person.name, 120),
        birthDate: isoDate(person.birthday),
        deathDate: isoDate(person.deathday),
        birthplace: str(person.place_of_birth, 200),
        bio: str(person.biography, 4000),
        bioSource: person.biography ? 'TMDB' : null,
        photoUrl: safeImagePath(person.profile_path) ? `${IMAGES}/h632${person.profile_path}` : null,
        knownFor,
      };
    },

    async episodes(id: string, seasons: number[]): Promise<EpisodeDetails[]> {
      if (!/^\d{1,12}$/.test(id)) return [];
      const result: EpisodeDetails[] = [];
      for (const season of seasons) {
        const data = (await request(`/tv/${id}/season/${season}`)) as { episodes?: { episode_number: number; name?: string; overview?: string; still_path?: string | null }[] } | null;
        for (const episode of data?.episodes ?? []) {
          result.push({
            season,
            episode: episode.episode_number,
            title: str(episode.name, 200),
            overview: str(episode.overview, 2000),
            stillUrl: safeImagePath(episode.still_path) ? `${IMAGES}/w300${episode.still_path}` : null,
          });
        }
      }
      return result;
    },

    async seasonSizes(id: string): Promise<Record<number, number>> {
      if (!/^\d{1,12}$/.test(id)) return {};
      const data = (await request(`/tv/${id}`)) as { seasons?: { season_number?: number; episode_count?: number }[] } | null;
      const sizes: Record<number, number> = {};
      for (const season of data?.seasons ?? []) {
        if (Number.isInteger(season.season_number) && season.season_number! > 0 && Number.isInteger(season.episode_count) && season.episode_count! > 0) sizes[season.season_number!] = season.episode_count!;
      }
      return sizes;
    },
  };
}
