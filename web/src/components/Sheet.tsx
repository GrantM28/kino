/**
 * Settings layout primitives: a titled section of ruled rows, each row a name
 * (with an optional one-line note) beside its control. Plain, dense, and
 * aligned, like a preferences sheet rather than a stack of cards.
 */
import type { ReactNode } from 'react';

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="sheet">
      <div className="sheet-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Row({ label, note, children, htmlFor }: { label: string; note?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="sheet-row">
      <div className="sheet-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {note && <p>{note}</p>}
      </div>
      <div className="sheet-control">{children}</div>
    </div>
  );
}

/** Text actions separated by thin rules, for tables where a row of bordered buttons would be noise. */
export function Actions({ children }: { children: ReactNode }) {
  return <span className="text-actions">{children}</span>;
}

/** An on/off switch; disabled when the server fixes the setting. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} aria-label={label} />;
}
