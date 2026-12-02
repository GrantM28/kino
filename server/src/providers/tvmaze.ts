/**
 * TVmaze (https://www.tvmaze.com/api): free, no key, licensed CC BY-SA.
 * Shows only: details, genres, rating, cast, poster, backdrop, and per-episode
 * titles, descriptions and stills.
 *
 * TVmaze allows about 20 calls per 10 seconds per address, so calls are
 * spaced at least {@link SPACING_MS} apart.
 */
import { type Candidate, type Details, type EpisodeDetails, getJson, type Kind, type Provider, str, stripHtml, yearOf } from './types.ts';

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
    cast?: { person?: { name?: string }; character?: { name?: string } }[];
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
          return name ? [{ name, character: str(member.character?.name, 80) }] : [];
        }),
        posterUrl: str(show.image?.original, 500) ?? str(show.image?.medium, 500),
        backdropUrl: str(background?.resolutions?.original?.url, 500),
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
  };
}

