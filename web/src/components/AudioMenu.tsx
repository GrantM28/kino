/**
 * The ⋯ menu on an album or audiobook page, for admins: Fix match (look it up
 * on MusicBrainz, or Audible and Open Library), Edit details, and Change
 * cover. Whatever is set here is kept when the files are scanned again, until
 * "Use the files' details" forgets it.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, type AudioCandidate, type AudioEditable, type AudioFields, type AudioKind } from '../api';
import { Icon } from './Icon';
import { Dialog, previewUrl, readBase64 } from './TitleMenu';

type Open = 'match' | 'edit' | null;

export function AudioMenu({ kind, id, title, by, onChanged }: { kind: AudioKind; id: number; title: string; by: string | null; onChanged: () => void }) {
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [note, setNote] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > 15 * 1024 * 1024) return setNote('Covers can be up to 15 MB.');
    setNote('Saving the cover…');
    try {
      await api.uploadAudioCover(kind, id, await readBase64(picked));
      setNote('');
      onChanged();
    } catch (caught) {
      setNote((caught as Error).message);
    }
  };

  const pick = (run: () => void) => () => {
    setMenu(false);
    run();
  };

  return (
    <div className="title-menu" ref={box}>
      <button className="icon-only" aria-label="More" aria-haspopup="menu" aria-expanded={menu} title="More" onClick={() => setMenu(!menu)}>
        <Icon name="more-vertical" size={20} />
      </button>
      {menu && (
        <div className="menu" role="menu">
          <button role="menuitem" onClick={pick(() => setOpen('match'))}><Icon name="search" size={17} /> Fix match</button>
          <button role="menuitem" onClick={pick(() => setOpen('edit'))}><Icon name="pencil" size={17} /> Edit details</button>
          <button role="menuitem" onClick={pick(() => file.current?.click())}><Icon name="image" size={17} /> Change cover</button>
        </div>
      )}
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} />
      {note && <span className="muted small title-menu-note" role="status">{note}</span>}
      {open === 'match' && <AudioFixMatch kind={kind} id={id} title={title} by={by ?? ''} onClose={() => setOpen(null)} onMatched={() => { setOpen(null); onChanged(); }} />}
      {open === 'edit' && <AudioEditor kind={kind} id={id} onClose={() => setOpen(null)} onSaved={onChanged} />}
    </div>
  );
}

/** Edition labels taggers add, which no catalog has in its titles; the server drops the same ones. */
const searchTitleOf = (title: string) => title.replace(/\s*[([](?:(?:un)?abridged(?: edition)?|dramati[sz]ed(?: adaptation)?|retail|audio ?book|audible (?:original|edition)|digital audio)[)\]]/gi, '').trim() || title;


function AudioFixMatch({ kind, id, title, by, onClose, onMatched }: { kind: AudioKind; id: number; title: string; by: string; onClose: () => void; onMatched: () => void }) {
  const [query, setQuery] = useState(title);
  const [byline, setByline] = useState(by);
  const [results, setResults] = useState<AudioCandidate[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const search = (event?: FormEvent) => {
    event?.preventDefault();
    setError('');
    setResults(null);
    api.audioCandidates(kind, id, query, byline).then(found => setResults(found.results), caught => setError((caught as Error).message));
  };
  // The first search lets the server pick the words (edition labels such as "(Unabridged)" left out) and shows them.
  useEffect(() => {
    api.audioCandidates(kind, id, searchTitleOf(title), by).then(found => {
      setQuery(found.title);
      setResults(found.results);
    }, caught => setError((caught as Error).message));
  }, []);

  const choose = (candidate: AudioCandidate) => {
    const key = `${candidate.source}:${candidate.id}`;
    setBusy(key);
    setError('');
    api.setAudioMatch(kind, id, candidate.source, candidate.id).then(onMatched, caught => {
      setError((caught as Error).message);
      setBusy(null);
    });
  };

  const album = kind === 'album';
  return (
    <Dialog title="Fix match" wide onClose={onClose}>
      <p className="muted small">
        {album
          ? 'Pick the right album on MusicBrainz. Kino takes its year, genres and cover, and keeps them when your files are scanned again. The title and artist stay as your tags have them.'
          : 'Pick the right book on Audible or Open Library. Kino takes its title, author, narrator, year, description, genres and cover, and keeps them when your files are scanned again.'}
      </p>
      <form className="form-row" onSubmit={search}>
        <label className="grow">{album ? 'Album' : 'Title'}<input value={query} onChange={event => setQuery(event.target.value)} required maxLength={200} /></label>
        <label className="grow">{album ? 'Artist' : 'Author'}<input value={byline} onChange={event => setByline(event.target.value)} maxLength={200} /></label>
        <button className="primary"><Icon name="search" size={16} /> Search</button>
      </form>
      {error && <p className="error">{error}</p>}
      {!results && !error && <div className="spinner" />}
      {results?.length === 0 && <p className="muted">No matches. Try a shorter title, or leave the {album ? 'artist' : 'author'} empty.</p>}
      <ul className="match-list audio-match-list">
        {results?.map(candidate => {
          const key = `${candidate.source}:${candidate.id}`;
          return (
            <li key={key}>
              <button disabled={!!busy} onClick={() => choose(candidate)}>
                <span className={album ? 'match-cover' : 'match-cover book'}>
                  {candidate.cover && <img src={previewUrl(candidate.cover)} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = 'hidden'; }} />}
                </span>
                <span className="match-text">
                  <span><strong>{candidate.title}</strong> {candidate.year && <span className="muted">({candidate.year})</span>} <span className="pill">{candidate.sourceLabel}</span></span>
                  {candidate.byline && <span className="small">{candidate.byline}</span>}
                  {candidate.overview && <span className="muted small">{candidate.overview}</span>}
                </span>
                {busy === key && <span className="spinner small" />}
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}

const LABELS: Record<keyof AudioFields, string> = { title: 'Title', author: 'Author', narrator: 'Narrator', year: 'Year', overview: 'Description', genres: 'Genres' };
const ORDER: (keyof AudioFields)[] = ['title', 'author', 'narrator', 'year', 'genres', 'overview'];

function AudioEditor({ kind, id, onClose, onSaved }: { kind: AudioKind; id: number; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<AudioEditable | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const fill = (next: AudioEditable) => {
    setData(next);
    const { fields } = next;
    setForm({ title: fields.title, author: fields.author ?? '', narrator: fields.narrator ?? '', year: fields.year ? String(fields.year) : '', overview: fields.overview ?? '', genres: fields.genres.join(', ') });
  };
  useEffect(() => {
    api.audioEditable(kind, id).then(fill, caught => setError((caught as Error).message));
  }, [kind, id]);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!data) return;
    const changes: Partial<AudioFields> = {};
    for (const key of data.editable) {
      const value = (form[key] ?? '').trim();
      if (key === 'genres') {
        const genres = value.split(',').map(genre => genre.trim()).filter(Boolean);
        if (genres.join('\n') !== data.fields.genres.join('\n')) changes.genres = genres;
      } else if (key === 'year') {
        const year = value === '' ? null : Number(value);
        if (year !== data.fields.year) changes.year = year;
      } else if (value !== (data.fields[key] ?? '')) {
        (changes as Record<string, string | null>)[key] = value || null;
      }
    }
    if (!Object.keys(changes).length) return onClose();
    setBusy(true);
    setError('');
    api.saveAudio(kind, id, changes).then(() => {
      onSaved();
      onClose();
    }, caught => {
      setError((caught as Error).message);
      setBusy(false);
    });
  };

  const revert = () => {
    setBusy(true);
    setError('');
    api.revertAudio(kind, id).then(next => {
      fill(next);
      setBusy(false);
      onSaved();
    }, caught => {
      setError((caught as Error).message);
      setBusy(false);
    });
  };

  return (
    <Dialog title="Edit details" onClose={onClose}>
      {!data && !error && <div className="spinner" />}
      {data && (
        <form className="metadata-form" onSubmit={save}>
          <p className="muted small">
            {kind === 'album'
              ? 'Kept when your files are scanned again. The album title and artist come from your tags; change them there.'
              : 'Kept when your files are scanned again. Fields marked edited no longer follow your tags.'}
          </p>
          {ORDER.filter(key => data.editable.includes(key)).map(key => {
            const label = <>{LABELS[key]} {data.edited.includes(key) && <span className="pill">edited</span>}</>;
            const common = { value: form[key] ?? '', onChange: (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value }) };
            if (key === 'overview') return <label key={key} className="full">{label}<textarea rows={6} maxLength={4000} {...common} /></label>;
            if (key === 'year') return <label key={key}>{label}<input inputMode="numeric" maxLength={4} {...common} /></label>;
            if (key === 'genres') return <label key={key} className="full">{label}<input placeholder={kind === 'album' ? 'Rock, Indie' : 'Fantasy, Romance'} {...common} /><span className="muted small">Separate genres with commas.</span></label>;
            return <label key={key} className="full">{label}<input maxLength={300} required={key === 'title'} {...common} /></label>;
          })}
          {error && <p className="error full">{error}</p>}
          <div className="actions full">
            <button className="primary" disabled={busy}>Save</button>
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
            {(data.edited.length > 0 || data.match) && (
              <button type="button" className="ghost push-right" disabled={busy} onClick={revert} title="Forget the match and every change made here, and read the files again">
                <Icon name="refresh" size={16} /> Use the files' details
              </button>
            )}
          </div>
        </form>
      )}
      {error && !data && <p className="error">{error}</p>}
    </Dialog>
  );
}
