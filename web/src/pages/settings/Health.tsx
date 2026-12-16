/**
 * Settings → Health (admins): the server's checks (disk space, unplayable
 * files, failed recordings, ffmpeg and the GPU), and backing up and restoring
 * its database.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type BackupSummary, type HealthCheck } from '../../api';
import { Icon } from '../../components/Icon';
import { Row, Section } from '../../components/Sheet';

const LABELS: Record<HealthCheck['status'], string> = { ok: 'OK', info: 'Note', warn: 'Check', error: 'Problem' };

function Check({ check }: { check: HealthCheck }) {
  const [open, setOpen] = useState(check.status === 'error');
  const items = check.items ?? [];
  return (
    <li className={`health-check ${check.status}`}>
      <span className="health-dot" aria-hidden="true" />
      <div>
        <strong>{check.title}</strong> <span className={`health-label ${check.status}`}>{LABELS[check.status]}</span>
        <p className="muted">{check.detail}</p>
        {items.length > 0 && (
          <>
            <button className="link-button" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : (items.length > 1 ? `Show all ${items.length}` : 'Show details')}</button>
            {open && (
              <ul className="health-items">
                {items.map((item, index) => <li key={index}><span className="mono">{item.label}</span>{item.note && <span className="muted small"> · {item.note}</span>}</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export function HealthSettings() {
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState<BackupSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api.health().then(result => { setChecks(result.checks); setPending(result.restorePending); setError(''); }, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  const restore = async (file: File) => {
    if (!confirm(`Restore Kino from ${file.name}?\n\nAfter a restart, every account, setting and watch history becomes what's in the backup. The current database is kept beside it, so this can be undone by hand.`)) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.restoreBackup(file);
      setRestoring(result.summary);
      setPending(true);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const restart = async () => {
    setRestarting(true);
    try {
      await api.restartServer();
    } catch {
      // The server may go before it answers.
    }
    // Wait for it to come back, then reload, which signs in again with the restored accounts if there were any.
    const started = Date.now();
    const poll = async () => {
      try {
        const response = await fetch('/api/status', { cache: 'no-store' });
        if (response.ok && Date.now() - started > 3000) return window.location.reload();
      } catch {
        // Still restarting.
      }
      if (Date.now() - started < 120_000) window.setTimeout(() => void poll(), 1500);
      else setError("Kino hasn't come back yet. If it runs without a restart policy, start it again by hand.");
    };
    window.setTimeout(() => void poll(), 2000);
  };

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      <Section title="Checks" aside={<button className="link-button" onClick={() => void load()}><Icon name="refresh" size={14} /> Check again</button>}>
        {!checks ? <div className="spinner" /> : <ul className="health-checks">{checks.map(check => <Check key={check.id} check={check} />)}</ul>}
      </Section>

      <Section title="Backup">
        <Row label="Back up" note="Every account, setting, watch history and library entry, as one file. Media files and the artwork cache aren't in it.">
          <button onClick={() => { window.location.href = '/api/admin/backup'; }}><Icon name="download" size={15} /> Download a backup</button>
        </Row>
        <Row label="Restore" note="Replaces everything in Kino's database with a backup, after a restart. The current database is kept beside it.">
          <span className="status-line">
            <input ref={fileInput} type="file" accept=".db,.sqlite,application/x-sqlite3" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void restore(file); }} />
            <button disabled={busy || restarting} onClick={() => fileInput.current?.click()}><Icon name="upload" size={15} /> {busy ? 'Checking…' : 'Restore from a backup…'}</button>
          </span>
        </Row>
        {pending && (
          <div className="notice">
            <p>
              <strong>A restore is ready.</strong>{' '}
              {restoring ? `The backup has ${restoring.users} account${restoring.users === 1 ? '' : 's'}, ${restoring.libraries} librar${restoring.libraries === 1 ? 'y' : 'ies'} and ${restoring.titles} titles. ` : ''}
              It takes effect when Kino restarts. Everyone, you included, signs in again with the accounts in the backup.
            </p>
            <span className="status-line">
              <button className="primary" disabled={restarting} onClick={() => void restart()}>{restarting ? 'Restarting…' : 'Restart Kino now'}</button>
              <button className="link-button" disabled={restarting} onClick={() => void api.cancelRestore().then(() => { setPending(false); setRestoring(null); })}>Cancel the restore</button>
            </span>
            <p className="muted small">Restarting needs Docker's restart policy (restart: unless-stopped), as in the example setup. Without one, start Kino again by hand.</p>
          </div>
        )}
      </Section>
    </div>
  );
}
