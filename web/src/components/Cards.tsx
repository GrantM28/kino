/**
 * Poster cards for movies and shows, wide cards for episodes and in-progress
 * items, and the horizontally scrolling row that holds them.
 */
import type { ReactNode } from 'react';
import { episodeCode, type Item } from '../api';
import { Link } from '../router';
import { Icon } from './Icon';

function progressPercent(item: Item): number | null {
  const position = item.progress?.position ?? 0;
  const duration = item.progress?.duration ?? item.duration;
  if (!position || !duration || item.progress?.watched) return null;
  return Math.min(100, (position / duration) * 100);
}

function Placeholder({ title }: { title: string }) {
  return <div className="placeholder"><span>{title}</span></div>;
}

/** A poster with the title and, under it, the year, or `sub` when given ("Added 3 days ago"). */
export function PosterCard({ item, sub }: { item: Item; sub?: string }) {
  const percent = progressPercent(item);
  const watched = item.kind === 'show' ? item.unwatched === 0 && (item.episodeCount ?? 0) > 0 : item.progress?.watched;
  return (
    <Link to={`/item/${item.id}`} className="poster-card">
      <div className="poster">
        {item.poster ? <img src={item.poster} alt="" loading="lazy" /> : <Placeholder title={item.title} />}
        {watched && <span className="badge watched" title="Watched"><Icon name="check" size={13} /></span>}
        {item.kind === 'show' && !!item.unwatched && !watched && <span className="badge count" title="Unwatched episodes">{item.unwatched}</span>}
        {!!item.newEpisodes && <span className="new-dot" title="New episodes" />}
        {percent !== null && <div className="progress"><div style={{ width: `${percent}%` }} /></div>}
      </div>
      <div className="card-title">{item.title}</div>
      <div className="card-sub">{sub ?? item.year ?? ''}</div>
    </Link>
  );
}

/** A 16:9 card that starts playback directly; used for continue watching. */
export function WideCard({ item }: { item: Item }) {
  const percent = progressPercent(item);
  const image = item.kind === 'episode' ? item.poster ?? item.backdrop : item.backdrop ?? item.poster;
  return (
    <Link to={`/watch/${item.id}`} className="wide-card">
      <div className="still">
        {image ? <img src={image} alt="" loading="lazy" /> : <Placeholder title={item.showTitle ?? item.title} />}
        <span className="play-overlay"><Icon name="play" size={22} /></span>
        {percent !== null && <div className="progress"><div style={{ width: `${percent}%` }} /></div>}
      </div>
      <div className="card-title">{item.kind === 'episode' ? item.showTitle : item.title}</div>
      <div className="card-sub">{item.kind === 'episode' ? `${episodeCode(item)} · ${item.title}` : item.year ?? ''}</div>
    </Link>
  );
}

export function Row({ title, note, link, children }: { title: string; note?: string; link?: { to: string; label: string }; children: ReactNode }) {
  return (
    <section className="row">
      <h2>{title}{note && <span className="row-note">{note}</span>}{link && <Link to={link.to} className="row-link">{link.label}</Link>}</h2>
      <div className="row-scroll">{children}</div>
    </section>
  );
}
