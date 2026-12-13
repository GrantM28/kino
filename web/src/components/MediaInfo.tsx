/**
 * The "Media info" panel on a title page: the file behind a movie or
 * episode, its format, video, audio and subtitle tracks. Admins also see
 * where the file lives on the server.
 */
import { useEffect, useState } from 'react';
import { api, clock, type MediaInfo, qualityClass } from '../api';
import { Icon } from './Icon';

const VIDEO_CODECS: Record<string, string> = { h264: 'H.264 (AVC)', hevc: 'H.265 (HEVC)', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', vc1: 'VC-1' };

function bytes(size: number | null): string {
  if (!size) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function date(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function MediaInfoDialog({ itemId, title, onClose }: { itemId: number; title: string; onClose: () => void }) {
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.mediaInfo(itemId).then(setInfo, caught => setError((caught as Error).message));
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [itemId, onClose]);

  const copyPath = () => {
    if (!info?.path) return;
    void navigator.clipboard?.writeText(info.path).then(() => setCopied(true), () => {});
  };

  const video = info?.video;
  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className="modal media-info" role="dialog" aria-modal="true" aria-labelledby="media-info-title">
        <div className="panel-head">
          <h2 id="media-info-title">Media info · {title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        {error && <p className="error">{error}</p>}
        {!info && !error && <div className="spinner" />}
        {info && (
          <>
            <section>
              <h3>File</h3>
              <dl className="info-list">
                <Field label="Name"><span className="mono">{info.fileName}</span></Field>
                {info.path && (
                  <Field label="Location">
                    <span className="mono">{info.path}</span>{' '}
                    <button className="link-button" onClick={copyPath}>{copied ? 'Copied' : 'Copy'}</button>
                  </Field>
                )}
                <Field label="Library">{info.library}</Field>
                <Field label="Size">{bytes(info.size)}</Field>
                <Field label="Format">{info.container ? info.container.split(',')[0]!.toUpperCase() : '—'}</Field>
                <Field label="Length">{info.duration ? clock(info.duration) : '—'}</Field>
                <Field label="Bitrate">{info.bitrate ? `${(info.bitrate / 1_000_000).toFixed(1)} Mbps` : '—'}</Field>
                <Field label="Added">{date(info.addedAt)}</Field>
                <Field label="File changed">{date(info.modifiedAt)}</Field>
                <Field label="Matched with">{info.metadata ? `${info.metadata.source}${info.metadata.id ? ` · ${info.metadata.id}` : ''}` : 'Not matched'}</Field>
              </dl>
              {!info.probed && <p className="muted small">Kino couldn't read this file's streams (ffprobe missing or the file is damaged), so only file details are shown.</p>}
            </section>

            {video && (
              <section>
                <h3>Video</h3>
                <dl className="info-list">
                  <Field label="Quality">{qualityClass(video.width, video.height)} · {video.width}×{video.height}</Field>
                  <Field label="Codec">{VIDEO_CODECS[video.codec] ?? video.codec.toUpperCase()}{video.profile ? ` · ${video.profile}` : ''}</Field>
                  <Field label="Color">{video.hdr ? 'HDR' : 'SDR'} · {video.bitDepth}-bit{video.pixelFormat ? ` · ${video.pixelFormat}` : ''}</Field>
                </dl>
              </section>
            )}

            {info.audio.length > 0 && (
              <section>
                <h3>Audio</h3>
                <ul className="track-list">
                  {info.audio.map((track, index) => (
                    <li key={index}>{track.label}{track.isDefault && <span className="pill">Default</span>}</li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3>Subtitles</h3>
              {info.subtitles.length ? (
                <ul className="track-list">
                  {info.subtitles.map((track, index) => (
                    <li key={index}>
                      {track.label} <span className="muted small">{track.kind === 'file' ? 'File' : 'In the video'} · {track.codec.toUpperCase()}</span>
                      {!track.playable && <span className="pill" title="Picture-based subtitles can't be shown in the browser yet">Can't show</span>}
                      {track.path && <div className="mono muted small">{track.path}</div>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">None.</p>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
