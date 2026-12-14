/**
 * Orders Fix match results from every source by how likely each is the
 * title wanted, and folds the same title found by several sources into one.
 *
 * Each source already orders its own results by relevance, so its order
 * counts too, but less than how closely the title and year match what was
 * searched for.
 */
import type { MatchCandidate } from './metadata.ts';

export type RankedCandidate = MatchCandidate & {
  /** The same title on other sources, best first; choosing the row picks the candidate itself. */
  alsoOn: { source: string; id: string; sourceLabel: string }[];
};

/** Lower case, accents and punctuation gone, `&` as `and`, a leading article dropped. */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}

function words(text: string): Set<string> {
  return new Set(text.split(' ').filter(Boolean));
}

/** 1 for the same title, less the further apart: whole-title containment, then shared words. */
export function titleSimilarity(query: string, title: string): number {
  const a = normalizeTitle(query);
  const b = normalizeTitle(title);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aw = words(a);
  const bw = words(b);
  const shared = [...aw].filter(word => bw.has(word)).length;
  const overlap = shared / new Set([...aw, ...bw]).size;
  // "All American" inside "All American: Homecoming" is close, but not as close as the title itself.
  const contained = b.startsWith(`${a} `) || a.startsWith(`${b} `) ? 0.75 : b.includes(a) || a.includes(b) ? 0.6 : 0;
  return Math.max(overlap * 0.9, contained);
}

function yearScore(wanted: number | null, year: number | null): number {
  if (!wanted || !year) return 0;
  const apart = Math.abs(wanted - year);
  if (apart === 0) return 0.5;
  if (apart === 1) return 0.3;
  if (apart <= 3) return 0;
  return -0.15;
}

/**
 * Scores and merges. `lists` holds each source's results in its own order,
 * sources in the server's order of preference (which breaks ties).
 */
export function rankCandidates(query: string, year: number | null, lists: MatchCandidate[][]): RankedCandidate[] {
  const scored = lists.flatMap((list, sourceIndex) =>
    list.map((candidate, position) => ({
      candidate,
      sourceIndex,
      score: titleSimilarity(query, candidate.title) * 3 + yearScore(year, candidate.year) + 0.3 * (1 - position / Math.max(list.length, 1)),
    })),
  );
  scored.sort((a, b) => b.score - a.score || a.sourceIndex - b.sourceIndex);
  const sources: (string | undefined)[] = lists.map(list => list[0]?.source);
  const order = (source: string) => sources.indexOf(source);

  const merged: (RankedCandidate & { key: string; sourceIndex: number })[] = [];
  for (const { candidate, sourceIndex } of scored) {
    const key = `${normalizeTitle(candidate.title)}|${candidate.year ?? ''}`;
    const same = merged.find(entry => entry.key === key && entry.source !== candidate.source && !entry.alsoOn.some(other => other.source === candidate.source));
    if (!same) {
      merged.push({ ...candidate, alsoOn: [], key, sourceIndex });
      continue;
    }
    const other = { source: candidate.source, id: candidate.id, sourceLabel: candidate.sourceLabel };
    if (sourceIndex < same.sourceIndex) {
      // The row picks the most preferred source that has the title; the rest are listed.
      same.alsoOn.unshift({ source: same.source, id: same.id, sourceLabel: same.sourceLabel });
      Object.assign(same, { source: candidate.source, id: candidate.id, sourceLabel: candidate.sourceLabel, title: candidate.title, sourceIndex });
      if (candidate.overview) same.overview = candidate.overview;
    } else {
      same.alsoOn.push(other);
      if (!same.overview && candidate.overview) same.overview = candidate.overview;
    }
  }
  return merged.map(({ key: _key, sourceIndex: _index, ...entry }) => ({ ...entry, alsoOn: entry.alsoOn.sort((a, b) => order(a.source) - order(b.source)) }));
}
