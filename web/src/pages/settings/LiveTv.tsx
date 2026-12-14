/** Settings › Live TV: tuners (an HDHomeRun or an IPTV playlist), their guides, and which channels show. */
import { type FormEvent, Fragment, useCallback, useEffect, useState } from 'react';
import { ago, api, type LiveChannel, type LiveTuner } from '../../api';
import { LIBRARIES_CHANGED } from '../../components/NavBar';
import { Actions, Row, Section } from '../../components/Sheet';

export function LiveTvSettings() {
  const [tuners, setTuners] = useState<LiveTuner[] | null>(null);
  const [channels, setChannels] = useState<LiveChannel[]>([]);
  const [kind, setKind] = useState<'hdhomerun' | 'm3u'>('hdhomerun');
  const [url, setUrl] = useState('');
  const [guideUrl, setGuideUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [editGuide, setEditGuide] = useState('');

  const load = useCallback(async () => {
    const [nextTuners, nextChannels] = await Promise.all([api.liveTuners(), api.liveChannels(true)]);
    setTuners(nextTuners);
    setChannels(nextChannels);
  }, []);
  useEffect(() => {
    load().catch(caught => setError((caught as Error).message));
  }, [load]);

  const act = async (label: string, work: () => Promise<unknown>) => {
    setBusy(label);
    setError('');
    try {
      await work();
      await load();
      window.dispatchEvent(new Event(LIBRARIES_CHANGED));
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    void act('add', async () => {
      await api.addLiveTuner({ kind, url, guideUrl, name });
      setUrl('');
      setGuideUrl('');
      setName('');
    });
  };

  return (
    <>
      <Section title="Tuners">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Name</th><th>Source</th><th className="num">Channels</th><th>In use</th><th>Guide updated</th><th /></tr></thead>
            <tbody>
              {tuners?.length === 0 && <tr><td colSpan={6} className="muted">No tuners yet. Add one below to watch and record live TV.</td></tr>}
              {tuners?.map(tuner => (
                <Fragment key={tuner.id}>
                  <tr>
                    <td><strong>{tuner.name}</strong><div className="muted small">{tuner.kind === 'hdhomerun' ? 'HDHomeRun' : 'M3U playlist'}</div></td>
                    <td className="mono small">{tuner.url}{tuner.guideUrl && <div className="muted">Guide: {tuner.guideUrl}</div>}</td>
                    <td className="num">{tuner.channelCount}</td>
                    <td>{tuner.tunerCount ? `${tuner.inUse} of ${tuner.tunerCount}` : tuner.inUse}</td>
                    <td>{tuner.guideRefreshedAt ? ago(tuner.guideRefreshedAt) : '—'}</td>
                    <td className="right">
                      <Actions>
                        <button className="link-button" disabled={!!busy} onClick={() => act(`refresh-${tuner.id}`, () => api.refreshLiveTuner(tuner.id))}>{busy === `refresh-${tuner.id}` ? 'Refreshing…' : 'Refresh'}</button>
                        <button className="link-button" onClick={() => { setEditing(editing === tuner.id ? null : tuner.id); setEditGuide(tuner.guideUrl ?? ''); }}>Guide</button>
                        <button className="link-button danger" disabled={!!busy} onClick={() => confirm(`Remove ${tuner.name}? Its channels and guide go; recordings already made stay.`) && act('remove', () => api.removeLiveTuner(tuner.id))}>Remove</button>
                      </Actions>
                    </td>
                  </tr>
                  {tuner.error && <tr className="detail-row"><td colSpan={6}><span className="error">{tuner.error}</span></td></tr>}
                  {editing === tuner.id && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        <form className="status-line" onSubmit={event => { event.preventDefault(); void act('guide', async () => { await api.updateLiveTuner(tuner.id, { guideUrl: editGuide }); await api.refreshLiveTuner(tuner.id); setEditing(null); }); }}>
                          <input className="mono" value={editGuide} onChange={event => setEditGuide(event.target.value)} placeholder={tuner.kind === 'hdhomerun' ? "Empty: SiliconDust's guide (needs a guide subscription)" : 'Empty: the playlist’s own guide'} style={{ minWidth: 380 }} aria-label="XMLTV guide address" />
                          <button className="primary" disabled={!!busy}>Save and refresh</button>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Add tuner">
        <form onSubmit={add}>
          <Row label="Type" htmlFor="tuner-kind">
            <select id="tuner-kind" value={kind} onChange={event => setKind(event.target.value as 'hdhomerun' | 'm3u')}>
              <option value="hdhomerun">HDHomeRun</option>
              <option value="m3u">M3U playlist (IPTV)</option>
            </select>
          </Row>
          <Row label={kind === 'hdhomerun' ? 'Address' : 'Playlist'} htmlFor="tuner-url" note={kind === 'hdhomerun' ? 'The tuner’s IP address on your network. Run a channel scan on it first.' : 'An address of an .m3u or .m3u8 playlist.'}>
            <input id="tuner-url" className="mono" value={url} onChange={event => setUrl(event.target.value)} placeholder={kind === 'hdhomerun' ? '192.168.1.20' : 'https://example.com/playlist.m3u'} required />
          </Row>
          <Row label="Guide" htmlFor="tuner-guide" note={kind === 'hdhomerun' ? "An XMLTV address, optional. Without one Kino uses SiliconDust's guide, which needs their DVR subscription." : 'An XMLTV address, optional when the playlist names one.'}>
            <input id="tuner-guide" className="mono" value={guideUrl} onChange={event => setGuideUrl(event.target.value)} placeholder="https://example.com/guide.xml.gz" />
          </Row>
          <Row label="Name" htmlFor="tuner-name"><input id="tuner-name" value={name} onChange={event => setName(event.target.value)} placeholder={kind === 'hdhomerun' ? 'HDHomeRun' : 'IPTV'} maxLength={64} /></Row>
          <Row label=""><button className="primary" disabled={!!busy}>{busy === 'add' ? 'Reading channels…' : 'Add tuner'}</button></Row>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </Section>

      {!!channels.length && (
        <Section title="Channels" aside={<span className="muted">{channels.filter(channel => !channel.hidden).length} of {channels.length} shown</span>}>
          <p className="muted small">Hidden channels stay out of the guide for everyone.</p>
          <div className="channel-list">
            {channels.map(channel => (
              <label key={channel.id} className="check">
                <input type="checkbox" checked={!channel.hidden} onChange={event => void act('hide', () => api.setChannelHidden(channel.id, !event.target.checked))} />
                <strong>{channel.number}</strong> {channel.name}
              </label>
            ))}
          </div>
        </Section>
      )}
    </>
  );
}
