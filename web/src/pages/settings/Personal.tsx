/** Appearance and playback preferences, saved per user on the server as soon as they change. */
import { useState } from 'react';
import type { HomeRow, Preferences, Quality, Theme } from '../../api';
import { Row, Section, Switch } from '../../components/Sheet';
import { ACCENTS, DEFAULT_PREFERENCES, usePreferences } from '../../prefs';
import { isTvBrowser, setTvSetting, type TvSetting, tvApp, tvSetting } from '../../remote';

const THEMES: { id: Theme; name: string; colors: [string, string, string] }[] = [
  { id: 'midnight', name: 'Midnight', colors: ['#0b0b0c', '#1b1b1e', '#f4f4f5'] },
  { id: 'oled', name: 'OLED black', colors: ['#000000', '#121212', '#f5f5f5'] },
  { id: 'slate', name: 'Slate', colors: ['#12161c', '#1f252e', '#eef1f5'] },
  { id: 'light', name: 'Daylight', colors: ['#f3f2ee', '#ffffff', '#111111'] },
];

const ROW_NAMES: Record<HomeRow, string> = {
  continue: 'Continue watching',
  newEpisodes: 'New episodes',
  because: 'Because you watched…',
  recommended: 'Recommended for you',
  seasonal: 'Seasonal picks',
  favorites: 'Favorites',
  mylist: 'My List',
  recentMovies: 'Recently added movies',
  recentShows: 'Recently updated shows',
  listening: 'Continue listening',
  liveNow: 'On now in Live TV',
  recentMusic: 'Recently added music',
  genres: 'Browse by genre',
};

function Choice<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <button key={option.value} role="radio" aria-checked={value === option.value} className={value === option.value ? 'active' : ''} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function AppearanceSettings() {
  const { preferences, update } = usePreferences();
  const set = (changes: Partial<Preferences>) => void update(changes).catch(() => {});
  const allRows = Object.keys(ROW_NAMES) as HomeRow[];
  const rows = [...preferences.homeRows, ...allRows.filter(row => !preferences.homeRows.includes(row))];

  const moveRow = (row: HomeRow, direction: -1 | 1) => {
    const order = [...preferences.homeRows];
    const index = order.indexOf(row);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target]!, order[index]!];
    set({ homeRows: order });
  };

  return (
    <>
      <Section title="Appearance">
        <Row label="Theme">
          <div className="option-list" role="radiogroup" aria-label="Theme">
            {THEMES.map(theme => (
              <button key={theme.id} role="radio" aria-checked={preferences.theme === theme.id} className={preferences.theme === theme.id ? 'option active' : 'option'} onClick={() => set({ theme: theme.id })}>
                <span className="theme-chips" aria-hidden="true">
                  {theme.colors.map(color => <i key={color} style={{ background: color }} />)}
                </span>
                {theme.name}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Accent" note={<span className="mono">{preferences.accent.toUpperCase()}</span>}>
          <div className="swatches">
            {ACCENTS.map(color => (
              <button key={color} className={preferences.accent === color ? 'swatch active' : 'swatch'} style={{ background: color }} onClick={() => set({ accent: color })} aria-label={`Accent ${color}`} aria-pressed={preferences.accent === color} />
            ))}
            <label className="swatch custom" title="Pick any color">
              <input type="color" value={preferences.accent} onChange={event => set({ accent: event.target.value })} aria-label="Custom accent color" />
              …
            </label>
          </div>
        </Row>
        <Row label="Poster size">
          <Choice label="Poster size" value={preferences.cardSize} onChange={cardSize => set({ cardSize })} options={[{ value: 'small', label: 'S' }, { value: 'medium', label: 'M' }, { value: 'large', label: 'L' }]} />
        </Row>
        <Row label="Featured banner" note="Rotating backdrop at the top of Home.">
          <Switch label="Featured banner" checked={preferences.showHero} onChange={showHero => set({ showHero })} />
        </Row>
        <Row label="Reduce motion" note="No rotation or transitions.">
          <Switch label="Reduce motion" checked={preferences.reduceMotion} onChange={reduceMotion => set({ reduceMotion })} />
        </Row>
        <TvModeRow />
        <TvAppRow />
      </Section>

      <Section title="Home" aside={<button className="link-button" onClick={() => set({ homeRows: DEFAULT_PREFERENCES.homeRows })}>Reset order</button>}>
        <table className="data">
          <thead><tr><th style={{ width: 40 }}>#</th><th>Row</th><th style={{ width: 90 }}>Shown</th><th style={{ width: 90 }} /></tr></thead>
          <tbody>
            {rows.map(row => {
              const index = preferences.homeRows.indexOf(row);
              const enabled = index >= 0;
              return (
                <tr key={row} className={enabled ? '' : 'dim'}>
                  <td className="mono muted">{enabled ? String(index + 1).padStart(2, '0') : '—'}</td>
                  <td>{ROW_NAMES[row]}</td>
                  <td><Switch label={`Show ${ROW_NAMES[row]}`} checked={enabled} onChange={on => set({ homeRows: on ? [...preferences.homeRows, row] : preferences.homeRows.filter(r => r !== row) })} /></td>
                  <td className="nudge">
                    <button className="link-button" disabled={!enabled || index === 0} onClick={() => moveRow(row, -1)} aria-label={`Move ${ROW_NAMES[row]} up`}>↑</button>
                    <button className="link-button" disabled={!enabled || index === preferences.homeRows.length - 1} onClick={() => moveRow(row, 1)} aria-label={`Move ${ROW_NAMES[row]} down`}>↓</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>
    </>
  );
}

export function PlaybackSettings() {
  const { preferences, update } = usePreferences();
  const set = (changes: Partial<Preferences>) => void update(changes).catch(() => {});
  const languages = ['', 'en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'no', 'fi', 'pl', 'ru', 'ja', 'ko', 'zh', 'ar', 'hi', 'tr'];
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  return (
    <Section title="Playback">
      <Row label="Quality" note="Auto sends the original file when this device can play it." htmlFor="quality">
        <select id="quality" value={preferences.quality} onChange={event => set({ quality: event.target.value as Quality })}>
          <option value="auto">Auto</option>
          <option value="original">Original</option>
          <option value="1080p">1080p</option>
          <option value="720p">720p</option>
          <option value="480p">480p</option>
        </select>
      </Row>
      <Row label="Skip intros automatically" note="Otherwise a Skip intro button appears while one plays.">
        <Switch label="Skip intros automatically" checked={preferences.skipIntros} onChange={skipIntros => set({ skipIntros })} />
      </Row>
      <Row label="Autoplay next episode" note="Ten-second countdown when the credits start, or at the end of an episode.">
        <Switch label="Autoplay next episode" checked={preferences.autoplayNext} onChange={autoplayNext => set({ autoplayNext })} />
      </Row>
      <Row label="Audio language" note="Used when a file has several audio tracks. Choosing one in the player sets this too." htmlFor="audio-language">
        <select id="audio-language" value={preferences.audioLanguage} onChange={event => set({ audioLanguage: event.target.value })}>
          {languages.map(code => <option key={code} value={code}>{code ? names.of(code) : "The file's default"}</option>)}
        </select>
      </Row>
      <Row label="Subtitles" note="On when a track in this language exists. Forced subtitles always show." htmlFor="subtitle-language">
        <select id="subtitle-language" value={preferences.subtitleLanguage} onChange={event => set({ subtitleLanguage: event.target.value })}>
          {languages.map(code => <option key={code} value={code}>{code ? names.of(code) : 'Off'}</option>)}
        </select>
      </Row>
      <Row label="Subtitle size">
        <Choice label="Subtitle size" value={preferences.subtitleSize} onChange={subtitleSize => set({ subtitleSize })} options={[{ value: 'small', label: 'S' }, { value: 'medium', label: 'M' }, { value: 'large', label: 'L' }, { value: 'xlarge', label: 'XL' }]} />
      </Row>
    </Section>
  );
}

/** TV mode belongs to this device, not the profile: a TV and a phone want different things. */
function TvModeRow() {
  const [setting, setSetting] = useState<TvSetting>(tvSetting);
  const detected = isTvBrowser();
  return (
    <Row label="TV mode (this device)" htmlFor="tv-mode" note={`For a remote control: the arrow keys move between items, OK selects and Back goes back. ${detected ? 'This device looks like a TV, so Automatic turns it on.' : "This device doesn't look like a TV, so Automatic leaves it off."}`}>
      <select id="tv-mode" value={setting} onChange={event => { const next = event.target.value as TvSetting; setTvSetting(next); setSetting(next); }}>
        <option value="auto">Automatic ({detected ? 'on' : 'off'})</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </Row>
  );
}

/** In the Kino app for Android TV: which server it connects to, and a way to pick another. */
function TvAppRow() {
  const app = tvApp();
  if (!app) return null;
  return (
    <Row label="Kino for Android TV" note={`Version ${app.version()}, connected to ${app.server()}.`}>
      <button onClick={() => app.changeServer()}>Change server</button>
    </Row>
  );
}
