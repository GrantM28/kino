/**
 * Finding subtitles for the playing title on OpenSubtitles (admins only):
 * pick a language, see what exists, download one into Kino.
 */
import { useEffect, useState } from 'react';
import { api, type OnlineSubtitle, type SubtitleTrack } from '../api';
import { Icon } from './Icon';

const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'no', 'fi', 'pl', 'cs', 'hu', 'ro', 'el', 'tr', 'ru', 'uk', 'ar', 'he', 'hi', 'ja', 'ko', 'zh', 'th', 'vi', 'id'];
const names = new Intl.DisplayNames(undefined, { type: 'language' });

export function SubtitleSearch(props: {
  itemId: number;
  /** The language to start with: the viewer's preferred one, else their browser's. */
  language: string;
  onBack: () => void;
  onAdded: (subtitles: SubtitleTrack[], id: number, remaining: number | null) => void;
}) {
  const start = props.language.split('-')[0]!.toLowerCase();
  const [language, setLanguage] = useState(LANGUAGES.includes(start) ? start : 'en');
  const [results, setResults] = useState<OnlineSubtitle[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    setResults(null);
    setError('');
    api.searchSubtitles(props.itemId, language).then(
      found => current && setResults(found),
      caught => current && setError((caught as Error).message),
    );
    return () => {
      current = false;
    };
  }, [props.itemId, language]);

  const download = (result: OnlineSubtitle) => {
    setBusy(result.fileId);
    setError('');
    api.downloadSubtitles(props.itemId, result.fileId, language).then(
      added => props.onAdded(added.subtitles, added.id, added.remaining),
      caught => {
        setBusy(null);
        setError((caught as Error).message);
      },
    );
  };

  return (
    <div className="popover subtitle-menu subtitle-search" role="dialog" aria-label="Search OpenSubtitles" onKeyDown={event => event.stopPropagation()}>
      <div className="subtitle-search-head">
        <button className="icon-button" onClick={props.onBack} aria-label="Back to subtitles"><Icon name="back" size={18} /></button>
        <span className="popover-title">OpenSubtitles</span>
        <select value={language} onChange={event => setLanguage(event.target.value)} aria-label="Language">
          {LANGUAGES.map(code => <option key={code} value={code}>{names.of(code) ?? code}</option>)}
        </select>
      </div>
      {error && <p className="popover-note error">{error}</p>}
      {!results && !error && <p className="popover-note">Searching…</p>}
      {results && !results.length && <p className="popover-note">Nothing found in {names.of(language) ?? language}.</p>}
      <div className="subtitle-results">
        {results?.map(result => (
          <button key={result.fileId} className="subtitle-result" onClick={() => download(result)} disabled={busy !== null}>
            <span className="subtitle-result-name">{result.release || 'Untitled release'}</span>
            <span className="subtitle-result-meta">
              {result.exactMatch && <span className="tag good">Matches this file</span>}
              {result.trusted && <span className="tag">Trusted</span>}
              {result.hearingImpaired && <span className="tag">SDH</span>}
              {result.foreignPartsOnly && <span className="tag">Foreign parts</span>}
              {result.machine && <span className="tag warn">Machine-made</span>}
              <span>{result.downloads.toLocaleString()} downloads</span>
            </span>
            {busy === result.fileId && <span className="subtitle-result-busy">Downloading…</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
