/**
 * The player's subtitle panel: which track shows, its timing for this title,
 * and how subtitles look (kept in the user's preferences, applied live), plus
 * ways to get subtitles a video doesn't have yet.
 */
import type { Preferences, SubtitleTrack } from '../api';
import { Icon } from './Icon';

type Look = Pick<Preferences, 'subtitleSize' | 'subtitleColor' | 'subtitleBackground' | 'subtitlePosition'>;

const SIZES: { value: Look['subtitleSize']; label: string }[] = [
  { value: 'small', label: 'S' },
  { value: 'medium', label: 'M' },
  { value: 'large', label: 'L' },
  { value: 'xlarge', label: 'XL' },
];
const COLORS: { value: Look['subtitleColor']; label: string; swatch: string }[] = [
  { value: 'white', label: 'White', swatch: '#ffffff' },
  { value: 'yellow', label: 'Yellow', swatch: '#ffe14d' },
  { value: 'cyan', label: 'Cyan', swatch: '#6ff0ff' },
  { value: 'green', label: 'Green', swatch: '#7dff8a' },
];
const BACKGROUNDS: { value: Look['subtitleBackground']; label: string }[] = [
  { value: 'none', label: 'Outline' },
  { value: 'translucent', label: 'Shaded' },
  { value: 'solid', label: 'Solid' },
];
const POSITIONS: { value: Look['subtitlePosition']; label: string }[] = [
  { value: 'bottom', label: 'Bottom' },
  { value: 'raised', label: 'Raised' },
];

/** "+0.3 s later", "0.5 s earlier", or "In sync". */
export function describeOffset(offset: number): string {
  if (Math.abs(offset) < 0.05) return 'In sync';
  return `${Math.abs(offset).toFixed(1)} s ${offset > 0 ? 'later' : 'earlier'}`;
}

function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; swatch?: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="subtitle-row">
      <span className="subtitle-row-label">{label}</span>
      <div className="subtitle-segments" role="radiogroup" aria-label={label}>
        {options.map(option => (
          <button key={option.value} role="radio" aria-checked={value === option.value} className={value === option.value ? 'active' : ''} onClick={() => onChange(option.value)} title={option.label}>
            {option.swatch ? <span className="swatch" style={{ background: option.swatch }} aria-label={option.label} /> : option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SubtitleMenu(props: {
  tracks: SubtitleTrack[];
  selected: string;
  onSelect: (value: string) => void;
  offset: number;
  onOffset: (offset: number) => void;
  look: Look;
  onLook: (change: Partial<Look>) => void;
  onAddFile: (() => void) | null;
  /** Removes subtitles added in Kino; null when this user may not. */
  onRemove: ((id: number) => void) | null;
  onSearch: (() => void) | null;
}) {
  const { tracks, selected, offset, look } = props;
  const nudge = (by: number) => props.onOffset(Math.round((offset + by) * 10) / 10);
  return (
    <div className="popover subtitle-menu" role="menu" onKeyDown={event => event.stopPropagation()}>
      <div className="popover-title">Subtitles</div>
      <button role="menuitemradio" aria-checked={selected === 'off'} onClick={() => props.onSelect('off')}>{selected === 'off' && <Icon name="check" size={16} />} Off</button>
      {tracks.map(track => (
        <div key={track.id} className="subtitle-track">
          <button role="menuitemradio" aria-checked={selected === String(track.id)} onClick={() => props.onSelect(String(track.id))}>
            {selected === String(track.id) && <Icon name="check" size={16} />} {track.label}
          </button>
          {track.removable && typeof track.id === 'number' && props.onRemove && (
            <button className="subtitle-remove" onClick={() => props.onRemove!(track.id as number)} aria-label={`Remove ${track.label}`} title="Remove"><Icon name="trash" size={15} /></button>
          )}
        </div>
      ))}
      {!tracks.length && <p className="popover-note">This video has no subtitles yet.</p>}
      {(props.onAddFile || props.onSearch) && (
        <div className="subtitle-actions">
          {props.onSearch && <button className="subtitle-action" onClick={props.onSearch}><Icon name="search" size={16} /> Search online</button>}
          {props.onAddFile && <button className="subtitle-action" onClick={props.onAddFile}><Icon name="plus" size={16} /> Add a file</button>}
        </div>
      )}

      <div className="popover-title">Timing</div>
      <div className="subtitle-row">
        <span className="subtitle-row-label" aria-live="polite">{describeOffset(offset)}</span>
        <div className="subtitle-segments">
          <button onClick={() => nudge(-0.5)} aria-label="Show subtitles half a second earlier">−0.5</button>
          <button onClick={() => nudge(-0.1)} aria-label="Show subtitles a tenth of a second earlier">−0.1</button>
          <button onClick={() => nudge(0.1)} aria-label="Show subtitles a tenth of a second later">+0.1</button>
          <button onClick={() => nudge(0.5)} aria-label="Show subtitles half a second later">+0.5</button>
          <button onClick={() => props.onOffset(0)} disabled={offset === 0} aria-label="Reset subtitle timing">Reset</button>
        </div>
      </div>
      <p className="popover-note">Keys: G earlier, H later.</p>

      <div className="popover-title">Look</div>
      <Segments label="Size" value={look.subtitleSize} options={SIZES} onChange={subtitleSize => props.onLook({ subtitleSize })} />
      <Segments label="Color" value={look.subtitleColor} options={COLORS} onChange={subtitleColor => props.onLook({ subtitleColor })} />
      <Segments label="Background" value={look.subtitleBackground} options={BACKGROUNDS} onChange={subtitleBackground => props.onLook({ subtitleBackground })} />
      <Segments label="Position" value={look.subtitlePosition} options={POSITIONS} onChange={subtitlePosition => props.onLook({ subtitlePosition })} />
    </div>
  );
}
