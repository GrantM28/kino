/**
 * A person's page: portrait, age, birth date and place, a short biography
 * (credited to its source), the titles in this library they appear in, and
 * other work they're known for.
 */
import { useEffect, useState } from 'react';
import { api, type Person } from '../api';
import { PosterCard, Row } from '../components/Cards';
import { Icon } from '../components/Icon';

const formatDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

/** Whole years between two dates. */
export function ageBetween(from: string, to: Date): number {
  const born = new Date(`${from}T00:00:00`);
  let age = to.getFullYear() - born.getFullYear();
  if (to.getMonth() < born.getMonth() || (to.getMonth() === born.getMonth() && to.getDate() < born.getDate())) age--;
  return age;
}

export function PersonPage({ id }: { id: number }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    api.person(id).then(setPerson, caught => setError((caught as Error).message));
  }, [id]);

  if (error) return <p className="error">{error}</p>;
  if (!person) return <div className="spinner" />;

  const age = person.birthDate ? ageBetween(person.birthDate, person.deathDate ? new Date(`${person.deathDate}T00:00:00`) : new Date()) : null;
  const longBio = (person.bio?.length ?? 0) > 700;

  return (
    <div className="person">
      <div className="person-main">
        <div className="person-photo">
          {person.photo ? <img src={person.photo} alt="" /> : <div className="placeholder"><span>{person.name}</span></div>}
        </div>
        <div className="person-info">
          <span className="eyebrow">Cast</span>
          <h1>{person.name}</h1>
          <dl className="facts">
            {person.birthDate && (
              <div>
                <dt>Born</dt>
                <dd>{formatDate(person.birthDate)}{!person.deathDate && age !== null && <span className="muted"> · age {age}</span>}</dd>
              </div>
            )}
            {person.birthplace && (
              <div>
                <dt>From</dt>
                <dd>{person.birthplace}</dd>
              </div>
            )}
            {person.deathDate && (
              <div>
                <dt>Died</dt>
                <dd>{formatDate(person.deathDate)}{age !== null && <span className="muted"> · aged {age}</span>}</dd>
              </div>
            )}
          </dl>
          {person.bio ? (
            <div className="bio">
              <p className={longBio && !expanded ? 'clamped' : ''}>{person.bio}</p>
              {longBio && <button className="link-button" onClick={() => setExpanded(!expanded)}>{expanded ? 'Less' : 'More'}</button>}
              {person.bioSource && <p className="small muted">Biography from {person.bioSource}.</p>}
            </div>
          ) : (
            <p className="muted">No biography found for this person.</p>
          )}
        </div>
      </div>

      {person.inLibrary.length > 0 && (
        <Row title="In your library">
          {person.inLibrary.map(item => (
            <div key={item.id} className="credit">
              <PosterCard item={item} />
              {item.character && <div className="card-sub">as {item.character}</div>}
            </div>
          ))}
        </Row>
      )}

      {person.knownFor.length > 0 && (
        <section className="known-for">
          <h2>Also known for</h2>
          <ul>
            {person.knownFor.map(work => (
              <li key={`${work.title}-${work.year}`}>
                <Icon name={work.kind === 'show' ? 'tv' : 'film'} size={15} />
                <span>{work.title}</span>
                <span className="muted mono">{work.year ?? '—'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
