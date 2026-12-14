/**
 * The ⋯ menu on a title page, and the dialogs it opens:
 * - My List, and Media info for a movie or episode, for everyone.
 * - For admins: Subtitles (add a file, find one online, remove added ones),
 *   Edit metadata, Images, Refresh metadata, and Fix match.
 * Details and artwork changed by hand are kept through later refreshes.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, type ArtworkType, type Editable, type ImageOption, type Item, type MetadataFields, type SubtitleTrack } from '../api';
import { Icon, type IconName } from './Icon';
import { SubtitleSearch } from './SubtitleSearch';

export type TitleAction = 'info' | 'subtitles' | 'metadata' | 'images' | 'fixMatch';

interface MenuEntry {
  label: string;
  icon: IconName;
  run: () => void;
}

export function TitleMenu({ item, isAdmin, onAction, onListChanged, onRefreshed }: {
  item: Item;
  isAdmin: boolean;
  onAction: (action: TitleAction) => void;
  onListChanged: () => void;
  onRefreshed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const pick = (run: () => void) => () => {
    setOpen(false);
    run();
  };

  const refresh = () => {
    setNote('Looking it up again…');
    api.refreshItem(item.id).then(() => {
      setNote('');
      onRefreshed();
    }, caught => setNote((caught as Error).message));
  };

  const entries: (MenuEntry | 'rule')[] = [];
  if (item.kind !== 'episode') {
    entries.push({ label: item.inList ? 'Remove from My List' : 'Add to My List', icon: item.inList ? 'check' : 'plus', run: () => void api.setInList(item.id, !item.inList).then(onListChanged) });
  }
  if (item.kind !== 'show') entries.push({ label: 'Media info', icon: 'info', run: () => onAction('info') });
  if (isAdmin) {
    entries.push('rule');
    if (item.kind !== 'show') entries.push({ label: 'Subtitles', icon: 'subtitles', run: () => onAction('subtitles') });
    entries.push({ label: 'Edit metadata', icon: 'pencil', run: () => onAction('metadata') });
    entries.push({ label: 'Images', icon: 'image', run: () => onAction('images') });
    entries.push({ label: 'Refresh metadata', icon: 'refresh', run: refresh });
    if (item.kind !== 'episode') entries.push({ label: 'Fix match', icon: 'search', run: () => onAction('fixMatch') });
  }

  return (
    <div className="title-menu" ref={box}>
      <button className="glass icon-only" aria-label="More" aria-haspopup="menu" aria-expanded={open} title="More" onClick={() => setOpen(!open)}>
        <Icon name="more-vertical" size={20} />
      </button>
      {open && (
        <div className="menu" role="menu">
          {entries.map((entry, index) =>
            entry === 'rule' ? <div key={`rule${index}`} className="menu-rule" /> : (
              <button key={entry.label} role="menuitem" onClick={pick(entry.run)}><Icon name={entry.icon} size={17} /> {entry.label}</button>
            ),
          )}
        </div>
      )}
      {note && <span className="muted small title-menu-note" role="status">{note}</span>}
    </div>
  );
}

/** A dialog's frame: a title, a close button, Escape to close. */
export function Dialog({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className={wide ? 'modal wide' : 'modal'} role="dialog" aria-modal="true" aria-label={title}>
        <div className="panel-head">
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Short fields share a row: title, then year, rating and age rating, then the longer ones. */
const FIELD_ORDER: (keyof MetadataFields)[] = ['title', 'year', 'rating', 'contentRating', 'tagline', 'overview', 'genres'];

const FIELD_LABELS: Record<keyof MetadataFields, string> = {
  title: 'Title', year: 'Year', overview: 'Description', tagline: 'Tagline', genres: 'Genres', rating: 'Rating (0–10)', contentRating: 'Age rating',
};

/** Changing a title's details by hand. Saved values win over every later refresh until reverted. */
export function MetadataEditor({ itemId, onClose, onSaved }: { itemId: number; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<Editable | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const fill = (next: Editable) => {
    setData(next);
    const { fields } = next;
    setForm({
      title: fields.title, year: fields.year ? String(fields.year) : '', overview: fields.overview ?? '', tagline: fields.tagline ?? '',
      genres: fields.genres.join(', '), rating: fields.rating !== null ? String(fields.rating) : '', contentRating: fields.contentRating ?? '',
    });
  };
  useEffect(() => {
    api.editable(itemId).then(fill, caught => setError((caught as Error).message));
  }, [itemId]);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!data) return;
    // Only what changed is sent, so untouched fields keep following the sources.
    const changes: Partial<MetadataFields> = {};
    const original = data.fields;
    for (const key of data.editable) {
      const value = form[key] ?? '';
      if (key === 'genres') {
        const genres = value.split(',').map(genre => genre.trim()).filter(Boolean);
        if (genres.join('\n') !== original.genres.join('\n')) changes.genres = genres;
      } else if (key === 'year' || key === 'rating') {
        const number = value.trim() === '' ? null : Number(value);
        if (number !== original[key]) changes[key] = number;
      } else if (value.trim() !== (original[key] ?? '')) {
        (changes as Record<string, string | null>)[key] = value.trim() || null;
      }
    }
    if (!Object.keys(changes).length) return onClose();
    setBusy(true);
    setError('');
    api.saveMetadata(itemId, changes).then(() => {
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
    api.revertMetadata(itemId).then(next => {
      fill(next);
      setBusy(false);
      onSaved();
    }, caught => {
      setError((caught as Error).message);
      setBusy(false);
    });
  };

  const editedFields = data?.edited.filter(key => key in FIELD_LABELS) ?? [];
  return (
    <Dialog title="Edit metadata" onClose={onClose}>
      {!data && !error && <div className="spinner" />}
      {data && (
        <form className="metadata-form" onSubmit={save}>
          <p className="muted small">Your changes are kept when Kino looks this title up again. Fields marked <span className="pill">edited</span> no longer follow {data.source ? 'the metadata source' : 'lookups'}.</p>
          {FIELD_ORDER.filter(key => data.editable.includes(key)).map(key => {
            const label = <>{FIELD_LABELS[key]} {data.edited.includes(key) && <span className="pill">edited</span>}</>;
            const common = { value: form[key] ?? '', onChange: (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value }) };
            if (key === 'overview') return <label key={key} className="full">{label}<textarea rows={6} maxLength={4000} {...common} /></label>;
            if (key === 'year') return <label key={key}>{label}<input inputMode="numeric" maxLength={4} {...common} /></label>;
            if (key === 'rating') return <label key={key}>{label}<input inputMode="decimal" maxLength={4} {...common} /></label>;
            if (key === 'contentRating') return <label key={key}>{label}<input maxLength={12} placeholder="PG-13, TV-MA…" {...common} /></label>;
            if (key === 'genres') return <label key={key} className="full">{label}<input placeholder="Drama, Thriller" {...common} /><span className="muted small">Separate genres with commas.</span></label>;
            return <label key={key} className="full">{label}<input maxLength={key === 'title' ? 200 : 300} required={key === 'title'} {...common} /></label>;
          })}
          {error && <p className="error full">{error}</p>}
          <div className="actions full">
            <button className="primary" disabled={busy}>Save</button>
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
            {editedFields.length > 0 && (
              <button type="button" className="ghost push-right" disabled={busy} onClick={revert} title="Forget the details you set and look the title up again">
                <Icon name="refresh" size={16} /> Revert to source
              </button>
            )}
          </div>
        </form>
      )}
      {error && !data && <p className="error">{error}</p>}
    </Dialog>
  );
}

const ARTWORK: Record<ArtworkType, { label: string; hint: string }> = {
  poster: { label: 'Poster', hint: 'Tall artwork for cards and the title page.' },
  backdrop: { label: 'Backdrop', hint: 'Wide artwork behind the title page and the Home banner.' },
  logo: { label: 'Logo', hint: 'The name as artwork, shown in place of the title text.' },
};

/** Another site's picture, fetched through Kino: pages may only load images from Kino itself. */
export const previewUrl = (url: string) => `/api/image-preview?url=${encodeURIComponent(url)}`;

export const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.readAsDataURL(file);
  });

/** A full-screen overlay for a title's artwork: see it, choose from the sources, upload, remove. */
export function ImagesEditor({ itemId, onClose, onChanged }: { itemId: number; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<Editable | null>(null);
  const [type, setType] = useState<ArtworkType>('poster');
  const [options, setOptions] = useState<ImageOption[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.editable(itemId).then(setData, caught => setError((caught as Error).message));
    api.imageOptions(itemId).then(setOptions, () => setOptions([]));
  }, [itemId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = (label: string, action: () => Promise<Editable>) => {
    setBusy(label);
    setError('');
    action().then(next => {
      setData(next);
      setBusy(null);
      onChanged();
    }, caught => {
      setError((caught as Error).message);
      setBusy(null);
    });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) return setError('Images can be up to 15 MB.');
    try {
      const data = await readBase64(file);
      run('upload', () => api.setImage(itemId, type, { data }));
    } catch (caught) {
      setError((caught as Error).message);
    }
  };

  const types = data ? (Object.keys(data.images) as ArtworkType[]) : [];
  const labelFor = (entry: ArtworkType) => (data?.kind === 'episode' && entry === 'poster' ? 'Thumbnail' : ARTWORK[entry].label);
  const current = data?.images[type] ?? null;
  const edited = data?.edited.includes(type) ?? false;
  const choices = (options ?? []).filter(option => option.type === type);

  return (
    <div className="image-editor" role="dialog" aria-modal="true" aria-label="Images">
      <header className="image-editor-head">
        <h2>Images</h2>
        <nav className="library-tabs" aria-label="Image types">
          {types.map(entry => (
            <button key={entry} className={entry === type ? 'chip active' : 'chip'} onClick={() => setType(entry)}>{labelFor(entry)}</button>
          ))}
        </nav>
        <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </header>
      {!data && !error && <div className="spinner" />}
      {data && (
        <div className="image-editor-body">
          <section className="image-current">
            <div className={`image-frame ${type}${data.kind === 'episode' ? ' thumb' : ''}`}>
              {current ? <img src={current} alt={`Current ${labelFor(type).toLowerCase()}`} /> : <span className="muted">No {labelFor(type).toLowerCase()}</span>}
            </div>
            <div className="image-current-info">
              <h3>{labelFor(type)} {edited && <span className="pill">chosen by you</span>}</h3>
              <p className="muted small">{data.kind === 'episode' ? 'The still shown for this episode.' : ARTWORK[type].hint} JPEG, PNG or WebP, up to 15 MB.</p>
              <div className="actions">
                <button className="primary" disabled={!!busy} onClick={() => upload.current?.click()}><Icon name="upload" size={16} /> {busy === 'upload' ? 'Uploading…' : 'Upload'}</button>
                {current && <button className="ghost" disabled={!!busy} onClick={() => run('remove', () => api.removeImage(itemId, type))}><Icon name="trash" size={16} /> Remove</button>}
                {edited && (
                  <button className="ghost" disabled={!!busy} onClick={() => run('reset', () => api.resetImage(itemId, type))} title="Forget your choice and use what the sources have">
                    <Icon name="refresh" size={16} /> {busy === 'reset' ? 'Looking up…' : 'Use automatic'}
                  </button>
                )}
              </div>
              <input ref={upload} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => { void onFile(event.target.files?.[0]); event.target.value = ''; }} />
              {error && <p className="error">{error}</p>}
            </div>
          </section>
          <section>
            <h3 className="image-choices-title">From the metadata sources</h3>
            {options === null ? <div className="spinner" /> : choices.length === 0 ? (
              <p className="muted small">
                {data.kind === 'episode' ? 'Sources offer no choices for episodes; upload one instead.' : `No ${labelFor(type).toLowerCase()}s found. A TMDB key in Settings → Metadata gives the most choices; you can always upload your own.`}
              </p>
            ) : (
              <ul className={`image-choices ${type}`}>
                {choices.map(option => (
                  <li key={option.url}>
                    <button disabled={!!busy} onClick={() => run(option.url, () => api.setImage(itemId, type, { url: option.url }))} aria-label={`Use this ${labelFor(type).toLowerCase()}`}>
                      <img src={previewUrl(option.preview)} alt="" loading="lazy" />
                      <span className="image-choice-meta">
                        {option.width && option.height ? `${option.width}×${option.height}` : ''} {option.language && <span className="pill">{option.language.toUpperCase()}</span>} <span className="muted">{option.source}</span>
                      </span>
                      {busy === option.url && <span className="image-choice-busy"><span className="spinner small" /></span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** A movie's or episode's subtitles: the tracks it has, adding a file, finding one online. */
export function SubtitlesDialog({ itemId, tracks, language, onClose, onChanged }: { itemId: number; tracks: SubtitleTrack[]; language: string; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState(tracks);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const add = async (picked: File | undefined) => {
    if (!picked) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.addSubtitles(itemId, picked.name, await readBase64(picked));
      setList(result.subtitles);
      onChanged();
    } catch (caught) {
      setError((caught as Error).message);
    }
    setBusy(false);
  };
  const remove = (track: SubtitleTrack) => {
    api.removeSubtitles(Number(track.id)).then(result => {
      setList(result.subtitles);
      onChanged();
    }, caught => setError((caught as Error).message));
  };

  return (
    <Dialog title="Subtitles" onClose={onClose}>
      {searching ? (
        <div className="subtitle-search-inline">
          <SubtitleSearch itemId={itemId} language={language} onBack={() => setSearching(false)} onAdded={subtitles => { setList(subtitles); setSearching(false); onChanged(); }} />
        </div>
      ) : (
        <>
          {list.length ? (
            <ul className="subtitle-list">
              {list.map(track => (
                <li key={track.id}>
                  <span><strong>{track.label}</strong>{track.forced && <span className="pill">Forced</span>}{track.hearingImpaired && <span className="pill">SDH</span>}</span>
                  {track.removable && <button className="icon-button small" onClick={() => remove(track)} aria-label={`Remove ${track.label}`} title="Remove"><Icon name="trash" size={16} /></button>}
                </li>
              ))}
            </ul>
          ) : <p className="muted">No subtitles yet.</p>}
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button className="primary" onClick={() => setSearching(true)}><Icon name="search" size={16} /> Find online</button>
            <button className="ghost" disabled={busy} onClick={() => file.current?.click()}><Icon name="upload" size={16} /> {busy ? 'Adding…' : 'Add a file'}</button>
            <input ref={file} type="file" accept=".srt,.vtt,.ass,.ssa,.sub" hidden onChange={event => { void add(event.target.files?.[0]); event.target.value = ''; }} />
          </div>
          <p className="muted small">Files beside the video and tracks inside it are listed too; only subtitles added in Kino can be removed here.</p>
        </>
      )}
    </Dialog>
  );
}
