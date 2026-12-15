/**
 * A movie or show: artwork, what it is, Play or Resume, My list, Favorite and watched,
 * then a show's seasons and episodes and titles like it.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { FlatList, ScrollView } from '../components/Scroll';
import { useBack, useNav } from '../../App';
import { absolute, api, clock, episodeCode, runtime, type Item, type ItemDetail, type MediaInfo, type OnlineSubtitle } from '../api';
import { Focusable } from '../components/Focusable';
import { Button, Card, ChoiceList, Fade, IconButton, Loading, Problem, Row, RowScroller, Sheet, WIDE_WIDTH } from '../components/ui';
import { initials } from './Person';
import { accentColor, colors, edge, s, type } from '../theme';

/** Where Play starts: the first unwatched episode, or the one in progress. */
function upNext(detail: ItemDetail): Item | null {
  if (detail.item.kind !== 'show') return detail.item;
  const episodes = detail.episodes ?? [];
  return episodes.find(episode => episode.progress && !episode.progress.watched && episode.progress.position > 30)
    ?? episodes.find(episode => !episode.progress?.watched)
    ?? episodes[0]
    ?? null;
}

function resumeAt(item: Item): number {
  const progress = item.progress;
  return progress && !progress.watched && progress.position > 30 ? progress.position : 0;
}

export function TitleScreen({ id, active }: { id: number; active: boolean }) {
  const nav = useNav();
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [panel, setPanel] = useState<'menu' | 'info' | 'subtitles' | null>(null);
  const wasActive = useRef(active);

  useBack(() => {
    setPanel(current => (current === 'menu' ? null : 'menu'));
    return true;
  }, active && panel !== null);

  const load = useCallback(() => {
    api.item(id).then(data => { setDetail(data); setError(null); }, problem => setError(problem.message));
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => {
    // Back from the player: the progress changed.
    if (active && !wasActive.current) load();
    wasActive.current = active;
  }, [active, load]);

  const seasons = useMemo(() => [...new Set((detail?.episodes ?? []).map(episode => episode.season ?? 0))].sort((a, b) => a - b), [detail]);
  const next = detail ? upNext(detail) : null;
  useEffect(() => {
    if (season === null && detail?.item.kind === 'show' && seasons.length) setSeason(next?.season ?? seasons[0]);
  }, [detail, seasons, next, season]);

  if (error) return <Problem message={error} onRetry={load} />;
  if (!detail) return <Loading />;

  const item = detail.item;
  const play = (target: Item, start: number) => nav.push({ name: 'player', id: target.id, start });
  const at = next ? resumeAt(next) : 0;
  const playLabel = item.kind === 'show' && next
    ? `${at ? 'Resume' : 'Play'} S${next.season} E${next.episode}`
    : at ? `Resume from ${clock(at)}` : 'Play';
  // My list and Favorite change at once on screen; the server is told after, and a failure puts it back.
  const toggle = (key: 'inList' | 'favorite', save: (id: number, on: boolean) => Promise<unknown>) => {
    const on = !item[key];
    const set = (value: boolean) => setDetail(current => current && current.item.id === item.id ? { ...current, item: { ...current.item, [key]: value } } : current);
    set(on);
    save(item.id, on).catch(() => set(!on));
  };
  const watched = item.kind === 'show' ? (item.unwatched ?? 1) === 0 : !!item.progress?.watched;
  const facts = [
    item.year ? String(item.year) : null,
    item.contentRating,
    item.kind === 'show' ? `${seasons.length} season${seasons.length === 1 ? '' : 's'}` : runtime(item.duration),
    item.rating ? `★ ${item.rating.toFixed(1)}` : null,
    detail.media ? quality(detail.media) : null,
  ].filter(Boolean).join('   ');
  const episodes = (detail.episodes ?? []).filter(episode => (episode.season ?? 0) === season);

  return (
    <View style={styles.screen}>
      {item.backdrop ? <Image source={{ uri: absolute(item.backdrop) }} style={styles.backdrop} resizeMode="cover" resizeMethod="resize" /> : null}
      <Fade from="left" style={styles.backdrop} />
      <Fade from="bottom" style={styles.backdrop} />
      <RowScroller>
        <View style={styles.head}>
          {item.logo ? <Image source={{ uri: absolute(item.logo) }} style={styles.logo} resizeMode="contain" /> : <Text style={type.hero} numberOfLines={2}>{item.title}</Text>}
          <Text style={[type.small, { color: colors.soft, marginTop: s(8) }]}>{facts}</Text>
          {item.genres.length ? <Text style={[type.small, { marginTop: s(4) }]}>{item.genres.slice(0, 4).join(' · ')}</Text> : null}
          {detail.tagline ? <Text style={[type.body, { marginTop: s(10), fontStyle: 'italic' }]}>{detail.tagline}</Text> : null}
          {item.overview ? <Text style={[type.body, { marginTop: s(8), maxWidth: s(500) }]} numberOfLines={4}>{item.overview}</Text> : null}
          <View style={styles.actions}>
            {next ? <Button label={playLabel} icon="play" onPress={() => play(next, at)} preferred primary /> : null}
            {next && at ? <Button label="Start over" onPress={() => play(next, 0)} /> : null}
            <Button
              label={item.inList ? 'In my list' : 'My list'}
              icon={item.inList ? 'check' : 'plus'}
              onPress={() => toggle('inList', api.setInList)}
            />
            <Button
              label={item.favorite ? 'Favorite' : 'Add to favorites'}
              icon={item.favorite ? 'heartFilled' : 'heart'}
              onPress={() => toggle('favorite', api.setFavorite)}
            />
            <Button
              label={watched ? 'Watched' : 'Mark watched'}
              icon={watched ? 'check' : undefined}
              onPress={() => api.setWatched(item.id, !watched).then(load, () => {})}
            />
            {next ? <IconButton icon="more" label="More" size={34} onPress={() => setPanel('menu')} /> : null}
          </View>
        </View>

        {item.kind === 'show' ? (
          <View style={{ marginTop: s(16) }}>
            <FlatList
              horizontal
              data={seasons}
              keyExtractor={number => String(number)}
              contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingBottom: s(8) }}
              renderItem={({ item: number }) => (
                <Focusable onPress={() => setSeason(number)} onFocus={() => setSeason(number)} grow={false} style={styles.season} focusedStyle={{ backgroundColor: colors.text }}>
                  {focused => <Text style={[styles.seasonText, number === season && { color: colors.text }, focused && { color: colors.background }]}>{number === 0 ? 'Specials' : `Season ${number}`}</Text>}
                </Focusable>
              )}
            />
            <FlatList
              horizontal
              data={episodes}
              keyExtractor={episode => String(episode.id)}
              contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingVertical: s(8) }}
              renderItem={({ item: episode }) => <Episode episode={episode} onPress={() => play(episode, resumeAt(episode))} />}
            />
          </View>
        ) : null}

        {detail.cast.length ? (
          <View style={{ marginTop: s(10) }}>
            <Text style={[type.heading, { marginLeft: edge.horizontal, marginBottom: s(8) }]}>Cast</Text>
            <FlatList
              horizontal
              data={detail.cast.slice(0, 20)}
              keyExtractor={(member, index) => `${member.id ?? member.name}-${index}`}
              contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingVertical: s(6) }}
              renderItem={({ item: member }) => (
                <View style={styles.member}>
                  <Focusable
                    onPress={() => member.id && nav.push({ name: 'person', id: member.id })}
                    style={styles.memberPhoto}
                    focusedStyle={{ borderColor: colors.text }}
                  >
                    {member.photo
                      ? <Image source={{ uri: absolute(member.photo) }} style={StyleSheet.absoluteFill} resizeMode="cover" resizeMethod="resize" />
                      : <Text style={[type.heading, { color: colors.soft }]}>{initials(member.name)}</Text>}
                  </Focusable>
                  <Text style={styles.memberName} numberOfLines={1}>{member.name}</Text>
                  {member.character ? <Text style={styles.memberRole} numberOfLines={1}>{member.character}</Text> : null}
                </View>
              )}
            />
          </View>
        ) : null}

        {detail.similar?.length ? (
          <View style={{ marginTop: s(16) }}>
            <Row title="More like this" items={detail.similar} onOpen={other => nav.push({ name: 'title', id: other.id })} />
          </View>
        ) : null}
      </RowScroller>

      {panel === 'menu' && next ? (
        <Sheet title={item.kind === 'show' ? `${episodeCode(next)} · ${next.title}` : item.title}>
          <ChoiceList
            options={[
              { key: 'info', label: 'Media info', icon: 'info' },
              { key: 'subtitles', label: 'Subtitles', icon: 'subtitles' },
            ]}
            onChoose={key => setPanel(key as 'info' | 'subtitles')}
          />
        </Sheet>
      ) : null}
      {panel === 'info' && next ? <MediaInfoSheet id={next.id} /> : null}
      {panel === 'subtitles' && next ? <SubtitlesSheet id={next.id} language={nav.session.preferences.subtitleLanguage} /> : null}
    </View>
  );
}

function bytes(size: number | null): string {
  if (!size) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

/** The ⋯ menu's Media info: the file, its picture, and its audio and subtitle tracks. */
function MediaInfoSheet({ id }: { id: number }) {
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.mediaInfo(id).then(setInfo, problem => setError(problem.message));
  }, [id]);
  const video = info?.video;
  return (
    <Sheet title="Media info" wide>
      {error ? <Text style={type.body}>{error}</Text> : !info ? <Loading /> : (
        <ScrollView>
          {/* Focusable, so the remote can scroll a long list of tracks. */}
          <Focusable preferred grow={false} onPress={() => {}} focusedStyle={{ opacity: 1 }}>
            <View>
              <Fact label="File" value={info.fileName} />
              <Fact label="Library" value={info.library} />
              <Fact label="Size" value={bytes(info.size)} />
              <Fact label="Length" value={info.duration ? clock(info.duration) : '—'} />
              <Fact label="Format" value={info.container ? info.container.split(',')[0].toUpperCase() : '—'} />
              <Fact label="Bitrate" value={info.bitrate ? `${(info.bitrate / 1_000_000).toFixed(1)} Mbps` : '—'} />
              {video ? <Fact label="Video" value={`${video.width}×${video.height} · ${video.codec.toUpperCase()}${video.profile ? ` ${video.profile}` : ''} · ${video.hdr ? 'HDR' : 'SDR'} · ${video.bitDepth}-bit`} /> : null}
            </View>
          </Focusable>
          {info.audio.map((track, index) => (
            <Focusable key={`a${index}`} grow={false} onPress={() => {}} focusedStyle={{ backgroundColor: colors.raised }}>
              <Fact label={index === 0 ? 'Audio' : ''} value={`${track.label}${track.isDefault ? ' · Default' : ''}`} />
            </Focusable>
          ))}
          {info.subtitles.map((track, index) => (
            <Focusable key={`s${index}`} grow={false} onPress={() => {}} focusedStyle={{ backgroundColor: colors.raised }}>
              <Fact label={index === 0 ? 'Subtitles' : ''} value={`${track.label} · ${track.kind === 'file' ? 'File' : 'In the video'}${track.playable ? '' : " · can't show"}`} />
            </Focusable>
          ))}
          {!info.subtitles.length ? <Fact label="Subtitles" value="None" /> : null}
        </ScrollView>
      )}
    </Sheet>
  );
}

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', da: 'Danish', no: 'Norwegian', fi: 'Finnish', pl: 'Polish', ru: 'Russian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', ar: 'Arabic', hi: 'Hindi', tr: 'Turkish' };

/**
 * The ⋯ menu's Subtitles: the tracks there already, and subtitles found online
 * in the profile's subtitle language (English when none is set), to add one.
 */
function SubtitlesSheet({ id, language: preferred }: { id: number; language: string }) {
  const language = (preferred || 'en').split('-')[0];
  const [tracks, setTracks] = useState<{ id: number | string; label: string }[] | null>(null);
  const [found, setFound] = useState<OnlineSubtitle[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.item(id).then(loaded => setTracks(loaded.subtitles ?? []), () => setTracks([]));
  }, [id]);

  const search = () => {
    setBusy(true);
    setMessage('Searching…');
    api.searchSubtitles(id, language).then(results => {
      setFound(results);
      setMessage(results.length ? null : `No ${LANGUAGE_NAMES[language] ?? language} subtitles found online.`);
    }, problem => setMessage(problem.message)).finally(() => setBusy(false));
  };

  const download = (fileId: number) => {
    setBusy(true);
    setMessage('Downloading…');
    api.downloadSubtitles(id, fileId, language).then(async () => {
      const loaded = await api.item(id);
      setTracks(loaded.subtitles ?? []);
      setFound(null);
      setMessage("Added. Choose it in the player's Subtitles.");
    }, problem => setMessage(problem.message)).finally(() => setBusy(false));
  };

  return (
    <Sheet title="Subtitles" wide>
      {message ? <Text style={[type.body, { marginBottom: s(10) }]}>{message}</Text> : null}
      {found?.length ? (
        <ChoiceList
          options={found.slice(0, 30).map(result => ({
            key: String(result.fileId),
            label: result.release || 'Subtitles',
            note: [result.exactMatch ? 'Matches this file' : null, result.hearingImpaired ? 'SDH' : null, `${result.downloads.toLocaleString()} downloads`].filter(Boolean).join(' · '),
            icon: 'download' as const,
          }))}
          onChoose={key => !busy && download(Number(key))}
        />
      ) : (
        <>
          <ChoiceList
            options={[{ key: 'search', label: `Find ${LANGUAGE_NAMES[language] ?? language} subtitles online`, icon: 'download' as const }]}
            onChoose={() => !busy && search()}
          />
          <Text style={[type.small, { marginTop: s(14), marginBottom: s(6) }]}>On this title now</Text>
          {!tracks ? <Loading /> : tracks.length ? tracks.map(track => <Text key={String(track.id)} style={[type.body, { paddingVertical: s(3) }]}>{track.label}</Text>) : <Text style={type.body}>None yet.</Text>}
        </>
      )}
    </Sheet>
  );
}

function quality(media: NonNullable<ItemDetail['media']>): string {
  const label = media.width >= 3200 || media.height >= 1800 ? '4K' : media.width >= 1800 || media.height >= 1000 ? 'HD' : media.height >= 700 ? '720p' : 'SD';
  return media.hdr ? `${label} HDR` : label;
}

function Episode({ episode, onPress }: { episode: Item; onPress: () => void }) {
  return (
    <View style={{ width: WIDE_WIDTH + s(14), paddingRight: s(14) }}>
      <Card item={episode} wide onPress={onPress} caption={`${episode.episode}. ${episode.title}`} />
      {episode.overview ? <Text style={[type.small, { marginTop: s(2) }]} numberOfLines={2}>{episode.overview}</Text> : null}
      {episode.duration ? <Text style={[type.small, { marginTop: s(2), color: accentColor() }]}>{runtime(episode.duration)}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  backdrop: { position: 'absolute', top: 0, right: 0, width: '72%', height: s(400) },
  head: { paddingHorizontal: edge.horizontal, paddingTop: s(60), minHeight: s(300) },
  logo: { width: s(300), height: s(90), alignSelf: 'flex-start' },
  actions: { flexDirection: 'row', marginTop: s(18) },
  season: { paddingHorizontal: s(12), paddingVertical: s(5), borderRadius: s(14), marginRight: s(6) },
  seasonText: { color: colors.muted, fontSize: s(13), fontWeight: '700' },
  member: { width: s(84), marginRight: s(12), alignItems: 'center' },
  memberPhoto: { width: s(68), height: s(68), borderRadius: s(34), overflow: 'hidden', backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', borderWidth: s(2), borderColor: 'transparent' },
  memberName: { ...type.small, color: colors.text, marginTop: s(6), textAlign: 'center' },
  memberRole: { ...type.small, textAlign: 'center' },
  fact: { flexDirection: 'row', paddingVertical: s(6), paddingHorizontal: s(4), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.raised },
  factLabel: { color: colors.muted, fontSize: s(11), width: s(80) },
  factValue: { color: colors.text, fontSize: s(12), flex: 1 },
});
