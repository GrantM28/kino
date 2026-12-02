/** Appearance and playback preferences, saved per user on the server as soon as they change. */
import type { HomeRow, Preferences, Quality, Theme } from '../../api';
import { Icon } from '../../components/Icon';
import { ACCENTS, DEFAULT_PREFERENCES, usePreferences } from '../../prefs';

const THEMES: { id: Theme; name: string; colors: [string, string, string] }[] = [
  { id: 'midnight', name: 'Midnight', colors: ['#0d0f14', '#161a22', '#eef1f6'] },
  { id: 'oled', name: 'OLED black', colors: ['#000000', '#0c0c0e', '#f2f2f2'] },
  { id: 'slate', name: 'Slate', colors: ['#1b2230', '#252e3f', '#e8edf5'] },
  { id: 'light', name: 'Daylight', colors: ['#f4f5f8', '#ffffff', '#151a23'] },
];

const ROW_NAMES: Record<HomeRow, string> = {
  continue: 'Continue watching',
  mylist: 'My List',
  recentMovies: 'Recently added movies',
  recentShows: 'Recently updated shows',
  genres: 'Browse by genre',
};

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span>
        <span className="toggle-label">{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={event => onChange(event.target.checked)} />
    </label>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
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
      <section className="panel">
        <h2>Theme</h2>
        <div className="theme-grid">
          {THEMES.map(theme => (
            <button key={theme.id} className={preferences.theme === theme.id ? 'theme-card active' : 'theme-card'} onClick={() => set({ theme: theme.id })} aria-pressed={preferences.theme === theme.id}>
              <span className="theme-preview" style={{ background: theme.colors[0] }}>
                <span style={{ background: theme.colors[1] }} />
                <span style={{ background: preferences.accent }} />
                <span style={{ background: theme.colors[2] }} />
              </span>
              <span>{theme.name}</span>
            </button>
          ))}
        </div>
        <h3>Accent color</h3>
        <div className="swatches">
          {ACCENTS.map(color => (
            <button key={color} className={preferences.accent === color ? 'swatch active' : 'swatch'} style={{ background: color }} onClick={() => set({ accent: color })} aria-label={`Accent ${color}`} aria-pressed={preferences.accent === color}>
              {preferences.accent === color && <Icon name="check" size={16} />}
            </button>
          ))}
          <label className="swatch custom" title="Custom color">
            <input type="color" value={preferences.accent} onChange={event => set({ accent: event.target.value })} aria-label="Custom accent color" />
            <Icon name="plus" size={16} />
          </label>
        </div>
      </section>

      <section className="panel">
        <h2>Layout</h2>
        <div className="field-row">
          <span className="toggle-label">Poster size</span>
          <Segmented label="Poster size" value={preferences.cardSize} onChange={cardSize => set({ cardSize })} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} />
        </div>
        <Toggle label="Featured banner on Home" hint="The large rotating backdrop at the top of the home screen." checked={preferences.showHero} onChange={showHero => set({ showHero })} />
        <Toggle label="Reduce motion" hint="Turns off the banner rotation and animations." checked={preferences.reduceMotion} onChange={reduceMotion => set({ reduceMotion })} />
      </section>

      <section className="panel">
        <h2>Home rows</h2>
        <p className="muted small">Choose which rows appear on Home and in what order.</p>
        <ul className="row-list">
          {rows.map(row => {
            const enabled = preferences.homeRows.includes(row);
            const index = preferences.homeRows.indexOf(row);
            return (
              <li key={row} className={enabled ? '' : 'disabled'}>
                <input type="checkbox" checked={enabled} aria-label={`Show ${ROW_NAMES[row]}`}
                  onChange={event => set({ homeRows: event.target.checked ? [...preferences.homeRows, row] : preferences.homeRows.filter(r => r !== row) })} />
                <span>{ROW_NAMES[row]}</span>
                <div className="spacer" />
                <button className="icon-button small" disabled={!enabled || index === 0} onClick={() => moveRow(row, -1)} aria-label="Move up"><Icon name="back" size={16} className="rotate-90" /></button>
                <button className="icon-button small" disabled={!enabled || index === preferences.homeRows.length - 1} onClick={() => moveRow(row, 1)} aria-label="Move down"><Icon name="forward" size={16} className="rotate-90" /></button>
              </li>
            );
          })}
        </ul>
        <button className="ghost" onClick={() => set({ ...DEFAULT_PREFERENCES })}>Reset appearance to defaults</button>
      </section>
    </>
  );
}

export function PlaybackSettings() {
  const { preferences, update } = usePreferences();
  const set = (changes: Partial<Preferences>) => void update(changes).catch(() => {});
  const languages = ['', 'en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'no', 'fi', 'pl', 'ru', 'ja', 'ko', 'zh', 'ar', 'hi', 'tr'];
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  return (
    <section className="panel">
      <h2>Playback</h2>
      <div className="field-row">
        <span>
          <span className="toggle-label">Default quality</span>
          <span className="hint">Auto plays the original file whenever this device can; lower settings save bandwidth away from home.</span>
        </span>
        <select value={preferences.quality} onChange={event => set({ quality: event.target.value as Quality })} aria-label="Default quality">
          <option value="auto">Auto</option>
          <option value="original">Original</option>
          <option value="1080p">1080p</option>
          <option value="720p">720p</option>
          <option value="480p">480p</option>
        </select>
      </div>
      <Toggle label="Play the next episode automatically" hint="Counts down ten seconds at the end of an episode." checked={preferences.autoplayNext} onChange={autoplayNext => set({ autoplayNext })} />
      <div className="field-row">
        <span>
          <span className="toggle-label">Subtitles</span>
          <span className="hint">Turned on automatically when a track in this language exists. Forced subtitles always show.</span>
        </span>
        <select value={preferences.subtitleLanguage} onChange={event => set({ subtitleLanguage: event.target.value })} aria-label="Subtitle language">
          {languages.map(code => <option key={code} value={code}>{code ? names.of(code) : 'Off'}</option>)}
        </select>
      </div>
      <div className="field-row">
        <span className="toggle-label">Subtitle size</span>
        <Segmented label="Subtitle size" value={preferences.subtitleSize} onChange={subtitleSize => set({ subtitleSize })} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} />
      </div>
    </section>
  );
}
