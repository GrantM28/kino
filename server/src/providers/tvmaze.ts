/**
 * TVmaze (https://www.tvmaze.com/api): free, no key, licensed CC BY-SA.
 * Shows only: details, genres, rating, cast, poster, backdrop, and per-episode
 * titles, descriptions and stills.
 *
 * TVmaze allows about 20 calls per 10 seconds per address, so calls are
 * spaced at least {@link SPACING_MS} apart.
 */
import { type Candidate, type Details, type EpisodeDetails, type ExternalIds, getJson, type ImageOption, isoDate, type Kind, type PersonDetails, type Provider, str, stripHtml, yearOf } from './types.ts';

const API = 'https://api.tvmaze.com';
const SPACING_MS = 550;

interface Show {
  id: number;
  name?: string;
  premiered?: string;
  genres?: string[];
  rating?: { average?: number | null };
  summary?: string;
  image?: { medium?: string; original?: string } | null;
  _embedded?: {
    cast?: { person?: { id?: number; name?: string; image?: { medium?: string; original?: string } | null }; character?: { name?: string } }[];
    images?: { type?: string; main?: boolean; resolutions?: { original?: { url?: string } } }[];
  };
}

interface Episode {
  season?: number;
  number?: number | null;
  name?: string;
  summary?: string;
  image?: { medium?: string; original?: string } | null;
}

let lastCall = 0;
async function call(path: string): Promise<unknown> {
  const wait = lastCall + SPACING_MS - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  lastCall = Date.now();
  return getJson(API + path);
}

export function tvmazeProvider(): Provider {
  return {
    name: 'tvmaze',
    label: 'TVmaze',
    kinds: ['show'],

    async search(kind: Kind, title: string): Promise<Candidate[]> {
      if (kind !== 'show') return [];
      const results = (await call(`/search/shows?q=${encodeURIComponent(title)}`)) as { show?: Show }[] | null;
      return (Array.isArray(results) ? results : [])
        .map(result => result.show)
        .filter((show): show is Show => !!show && Number.isSafeInteger(show.id))
        .slice(0, 12)
        .map(show => ({ source: 'tvmaze', id: String(show.id), title: str(show.name, 200) ?? '', year: yearOf(show.premiered), overview: (stripHtml(show.summary) ?? '').slice(0, 300) }));
    },

    async lookup(kind: Kind, ids: ExternalIds): Promise<string | null> {
      if (kind !== 'show') return null;
      if (ids.tvmaze) return ids.tvmaze;
      // /lookup redirects to the show, so the answer is the show itself.
      for (const [source, value] of [['imdb', ids.imdb], ['thetvdb', ids.tvdb]] as const) {
        if (!value) continue;
        const show = (await call(`/lookup/shows?${source}=${value}`)) as Show | null;
        if (show && Number.isSafeInteger(show.id)) return String(show.id);
      }
      return null;
    },

    async images(kind: Kind, id: string): Promise<ImageOption[]> {
      if (kind !== 'show' || !/^\d{1,9}$/.test(id)) return [];
      const images = (await call(`/shows/${id}/images`)) as { type?: string; resolutions?: { original?: { url?: string; width?: number; height?: number }; medium?: { url?: string } } }[] | null;
      return (Array.isArray(images) ? images : []).flatMap(image => {
        const type = image.type === 'poster' ? 'poster' : image.type === 'background' ? 'backdrop' : null;
        const url = str(image.resolutions?.original?.url, 500);
        if (!type || !url) return [];
        const { width, height } = image.resolutions?.original ?? {};
        return [{ type, url, preview: str(image.resolutions?.medium?.url, 500) ?? url, width: Number.isSafeInteger(width) ? width! : null, height: Number.isSafeInteger(height) ? height! : null, language: null }];
      });
    },

    async details(kind: Kind, id: string): Promise<Details | null> {
      if (kind !== 'show' || !/^\d{1,9}$/.test(id)) return null;
      const show = (await call(`/shows/${id}?embed[]=cast&embed[]=images`)) as Show | null;
      if (!show) return null;
      const images = show._embedded?.images ?? [];
      const background = images.find(image => image.type === 'background' && image.main) ?? images.find(image => image.type === 'background');
      const rating = Number(show.rating?.average);
      return {
        source: 'tvmaze',
        id,
        title: str(show.name, 200),
        year: yearOf(show.premiered),
        overview: stripHtml(show.summary),
        tagline: null,
        genres: (show.genres ?? []).filter((genre): genre is string => typeof genre === 'string').slice(0, 8),
        rating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 10) / 10 : null,
        // TVmaze has no age ratings; parental limits treat the show as unrated.
        contentRating: null,
        cast: (show._embedded?.cast ?? []).slice(0, 12).flatMap(member => {
          const name = str(member.person?.name, 80);
          return name ? [{
            name,
            character: str(member.character?.name, 80),
            personId: Number.isSafeInteger(member.person?.id) ? String(member.person!.id) : undefined,
            photoUrl: str(member.person?.image?.medium, 500),
          }] : [];
        }),
        posterUrl: str(show.image?.original, 500) ?? str(show.image?.medium, 500),
        backdropUrl: str(background?.resolutions?.original?.url, 500),
        collection: null,
        trailer: null,
      };
    },

    async person(id: string): Promise<PersonDetails | null> {
      if (!/^\d{1,9}$/.test(id)) return null;
      const person = (await call(`/people/${id}`)) as { name?: string; birthday?: string | null; deathday?: string | null; country?: { name?: string } | null; image?: { medium?: string; original?: string } | null } | null;
      if (!person) return null;
      const credits = (await call(`/people/${id}/castcredits?embed=show`)) as { _embedded?: { show?: { name?: string; premiered?: string } } }[] | null;
      const seen = new Set<string>();
      const knownFor = (Array.isArray(credits) ? credits : []).flatMap(credit => {
        const title = str(credit._embedded?.show?.name, 200);
        if (!title || seen.has(title)) return [];
        seen.add(title);
        return [{ title, year: yearOf(credit._embedded?.show?.premiered), kind: 'show' as const }];
      }).slice(0, 20);
      return {
        name: str(person.name, 120),
        birthDate: isoDate(person.birthday),
        deathDate: isoDate(person.deathday),
        // TVmaze knows only the country; Wikipedia, when matched, gives the town.
        birthplace: str(person.country?.name, 200),
        bio: null,
        bioSource: null,
        photoUrl: str(person.image?.original, 500) ?? str(person.image?.medium, 500),
        knownFor,
      };
    },

    async episodes(id: string, seasons: number[]): Promise<EpisodeDetails[]> {
      if (!/^\d{1,9}$/.test(id)) return [];
      const wanted = new Set(seasons);
      const list = (await call(`/shows/${id}/episodes?specials=1`)) as Episode[] | null;
      return (Array.isArray(list) ? list : [])
        .filter(episode => Number.isInteger(episode.season) && Number.isInteger(episode.number) && wanted.has(episode.season!))
        .map(episode => ({
          season: episode.season!,
          episode: episode.number!,
          title: str(episode.name, 200),
          overview: stripHtml(episode.summary),
          stillUrl: str(episode.image?.original, 500) ?? str(episode.image?.medium, 500),
        }));
    },

    async seasonSizes(id: string): Promise<Record<number, number>> {
      if (!/^\d{1,9}$/.test(id)) return {};
      const list = (await call(`/shows/${id}/episodes`)) as Episode[] | null;
      const sizes: Record<number, number> = {};
      for (const episode of Array.isArray(list) ? list : []) {
        if (Number.isInteger(episode.season) && episode.season! > 0 && Number.isInteger(episode.number)) sizes[episode.season!] = Math.max(sizes[episode.season!] ?? 0, episode.number!);
      }
      return sizes;
    },
  };
}

