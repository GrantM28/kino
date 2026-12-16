/**
 * Watch history and stats for a profile: time watched today, this week and
 * this month, the last two weeks day by day, the most-watched titles, and
 * everything watched, newest first. An admin can open anyone's
 * (/settings/history?user=ID), with their screen-time limits.
 */
import { useEffect, useState } from 'react';
import { api, type HistoryEntry, type User, type WatchStats } from '../../api';
import { Section } from '../../components/Sheet';
import { Link, usePath } from '../../router';

function hours(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const whole = Math.floor(minutes / 60);
  return minutes % 60 ? `${whole}h ${minutes % 60}m` : `${whole}h`;
}

function when(time: number): string {
  const date = new Date(time);
  const today = new Date();
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return `Today, ${clock}`;
  if (days === 1) return `Yesterday, ${clock}`;
  return date.toLocaleDateString(undefined, { weekday: days < 7 ? 'long' : undefined, month: 'short', day: 'numeric', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

const weekday = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' });

export function HistorySettings({ me }: { me: User }) {
  const path = usePath();
  const asked = Number(new URLSearchParams(path.split('?')[1] ?? '').get('user')) || undefined;
  const userId = me.isAdmin && asked !== me.id ? asked : undefined;
  const [name, setName] = useState<string | null>(null);
  const [stats, setStats] = useState<WatchStats | null>(null);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setStats(null);
    setEntries([]);
    api.watchStats(userId).then(setStats, caught => setError((caught as Error).message));
    api.watchHistory(userId).then(list => { setEntries(list); setMore(list.length >= 50); }, caught => setError((caught as Error).message));
    if (userId) api.users().then(list => setName(list.find(user => user.id === userId)?.username ?? null), () => {});
  }, [userId]);

  const loadMore = () => {
    const last = entries.at(-1);
    if (!last) return;
    api.watchHistory(userId, last.watchedAt).then(list => { setEntries([...entries, ...list]); setMore(list.length >= 50); }, caught => setError((caught as Error).message));
  };

  if (error) return <p className="error">{error}</p>;
  if (!stats) return <div className="spinner" />;
  const peak = Math.max(1, ...stats.days.map(day => day.seconds));
  const time = stats.screenTime;

  return (
    <div className="stack">
      {userId && (
        <p className="muted">
          {name ? <><strong>{name}</strong>'s history.</> : 'Their history.'}{' '}
          {time && (time.dailyMinutes || time.bedtime)
            ? `Screen time: ${[time.dailyMinutes ? `${time.usedMinutes} of ${time.dailyMinutes} minutes today` : null, time.bedtime ? `bedtime ${time.bedtime.replace('-', '–')}` : null].filter(Boolean).join(', ')}.`
            : 'No screen-time limits.'}{' '}
          <Link to="/settings/users" className="text-link">Back to users</Link>
        </p>
      )}
      <dl className="dash-figures history-figures">
        {([['Today', stats.todaySeconds], ['This week', stats.weekSeconds], ['This month', stats.monthSeconds]] as const).map(([label, seconds]) => (
          <div key={label} className="dash-figure"><dd>{hours(seconds)}</dd><dt>{label}</dt></div>
        ))}
      </dl>

      <Section title="The last two weeks">
        <div className="history-bars" role="img" aria-label={stats.days.map(day => `${day.day}: ${hours(day.seconds)}`).join(', ')}>
          {stats.days.map(day => (
            <div key={day.day} className="history-bar" title={`${new Date(`${day.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}: ${hours(day.seconds)}`}>
              <span style={{ height: `${(day.seconds / peak) * 100}%` }} />
              <small>{weekday(day.day)}</small>
            </div>
          ))}
        </div>
      </Section>

      {stats.top.length > 0 && (
        <Section title="Most watched this month">
          <ol className="history-top">
            {stats.top.map(entry => (
              <li key={entry.id}>
                <Link to={`/item/${entry.id}`}>
                  {entry.poster ? <img src={entry.poster} alt="" loading="lazy" /> : <span className="history-noposter" />}
                  <span><strong>{entry.title}</strong><span className="muted small">{hours(entry.seconds)}</span></span>
                </Link>
              </li>
            ))}
          </ol>
        </Section>
      )}

      <Section title="Watched">
        {!entries.length && <p className="muted">Nothing yet.</p>}
        <ul className="history-list">
          {entries.map(entry => (
            <li key={`${entry.itemId}-${entry.watchedAt}`}>
              <Link to={`/item/${entry.item.kind === 'episode' && entry.item.showId ? entry.item.showId : entry.item.id}`}>
                <strong>{entry.item.kind === 'episode' ? entry.item.showTitle : entry.item.title}</strong>
                {entry.item.kind === 'episode' && <span className="muted"> · S{entry.item.season} E{entry.item.episode} {entry.item.title}</span>}
              </Link>
              <span className="muted small">
                {entry.watched ? 'Finished' : entry.duration ? `${Math.round((entry.position / entry.duration) * 100)}%` : ''} · {when(entry.watchedAt)}
              </span>
            </li>
          ))}
        </ul>
        {more && <button className="link-button" onClick={loadMore}>Show more</button>}
      </Section>
    </div>
  );
}
