/**
 * A slowly drifting wall of posters from the library, behind the sign-in
 * screen and the profile picker. The server only offers posters to a device
 * where someone has signed in before, so a new visitor sees the plain design.
 */
import { useEffect, useState } from 'react';

export function PosterWall({ className }: { className: string }) {
  const [posters, setPosters] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/profiles/art', { credentials: 'same-origin' })
      .then(response => (response.ok ? (response.json() as Promise<string[]>) : []))
      .then(urls => !cancelled && setPosters(Array.isArray(urls) ? urls : []))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (posters.length < 6) return null;
  // Repeat the posters to fill the wall at any size; the columns drift in turns.
  const filled = Array.from({ length: 48 }, (_, index) => posters[index % posters.length]!);
  return (
    <div className={`poster-wall ${className}`} aria-hidden="true">
      <div className="poster-wall-grid">
        {filled.map((url, index) => <img key={index} src={url} alt="" loading="lazy" decoding="async" onError={event => (event.currentTarget.style.visibility = 'hidden')} />)}
      </div>
    </div>
  );
}
