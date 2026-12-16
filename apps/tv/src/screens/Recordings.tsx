/**
 * The Recordings tab: what's been recorded (OK plays it, holding OK offers
 * marking it watched or deleting it), what's coming up, and the series being
 * recorded, each with its padding and how many episodes it keeps.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useBack, useNav } from '../../App';
import { api, type LiveRecording, type LiveRule } from '../api';
import { Focusable } from '../components/Focusable';
import { ScrollView } from '../components/Scroll';
import { ChoiceList, Loading, Problem, Sheet, type Choice } from '../components/ui';
import { accentColor, colors, edge, s, type } from '../theme';

/** Choices for how early a series starts and how late it ends, in minutes. */
const PADDING = [0, 1, 2, 5, 10, 15, 30, 60];
/** Choices for how many recordings a series keeps (0: all). */
const KEEP = [0, 1, 3, 5, 10, 20];

type Panel =
  | { kind: 'recording'; recording: LiveRecording }
  | { kind: 'confirm'; recording: LiveRecording }
  | { kind: 'rule'; rule: LiveRule }
  | { kind: 'ruleSetting'; rule: LiveRule; setting: 'keep' | 'startEarly' | 'endLate' };

function when(recording: LiveRecording): string {
  const date = new Date(recording.start);
  const today = new Date();
  const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  const dayName = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${dayName} ${date.getHours() % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${date.getHours() < 12 ? 'AM' : 'PM'}`;
}

function episodeOf(recording: LiveRecording): string {
  const numbers = recording.season != null && recording.episode != null ? `S${recording.season} E${recording.episode}` : recording.episode != null ? `Episode ${recording.episode}` : '';
  return [numbers, recording.subtitle].filter(Boolean).join(' · ');
}

const minutesLabel = (minutes: number, word: string) => (minutes ? `${minutes} min ${word}` : 'On time');

export function RecordingsTab({ active }: { active: boolean }) {
  const nav = useNav();
  const [data, setData] = useState<{ recordings: LiveRecording[]; rules: LiveRule[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    api.recordings().then(next => { setData(next); setError(null); }, problem => setError(problem.message));
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [active, load]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  useBack(() => {
    setPanel(null);
    return true;
  }, panel !== null);

  const act = (work: Promise<unknown>, done: string) => {
    setPanel(null);
    work.then(() => { setNotice(done); load(); }, problem => setNotice(`That didn't work: ${problem.message}`));
  };

  if (error && !data) return <Problem message={error} onRetry={load} />;
  if (!data) return <Loading />;

  const recorded = data.recordings.filter(recording => recording.status === 'done' || recording.status === 'recording' || recording.status === 'failed');
  const upcoming = data.recordings.filter(recording => recording.status === 'scheduled').sort((a, b) => a.start - b.start);
  const play = (recording: LiveRecording) => nav.push({ name: 'recordingPlayer', recording });

  const recordingChoices = (recording: LiveRecording): Choice[] => [
    ...(recording.status === 'done' || recording.status === 'recording' ? [{ key: 'play', label: 'Play', icon: 'play' as const }] : []),
    ...(recording.status === 'done' && !recording.watched ? [{ key: 'watched', label: 'Mark watched', icon: 'check' as const }] : []),
    recording.status === 'scheduled' ? { key: 'cancel', label: "Don't record", icon: 'close' as const }
      : recording.status === 'recording' ? { key: 'stop', label: 'Stop recording', note: "What's recorded is kept", icon: 'close' as const }
        : { key: 'delete', label: 'Delete recording', icon: 'close' as const },
  ];

  const ruleChoices = (rule: LiveRule): Choice[] => [
    { key: 'keep', label: 'Keep', note: rule.keep ? `Newest ${rule.keep}` : 'All' },
    { key: 'deleteWatched', label: 'Delete once watched', note: rule.deleteWatched ? 'On' : 'Off' },
    { key: 'startEarly', label: 'Start', note: minutesLabel(rule.startEarly ?? 1, 'early') },
    { key: 'endLate', label: 'End', note: minutesLabel(rule.endLate ?? 2, 'late') },
    { key: 'remove', label: 'Stop recording this series', note: 'Recorded episodes stay', icon: 'close' },
  ];

  const empty = !recorded.length && !upcoming.length && !data.rules.length;

  return (
    <View style={{ flex: 1 }}>
      {notice ? <Text style={[styles.notice, { color: accentColor() }]}>{notice}</Text> : null}
      {empty ? (
        <View style={styles.empty}>
          <Text style={type.heading}>Nothing recorded yet</Text>
          <Text style={[type.body, { marginTop: s(6) }]}>In the Live TV guide, pick something coming up to record it, or hold OK to record every episode.</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {recorded.length ? <Text style={styles.heading}>Recorded</Text> : null}
          {recorded.map((recording, index) => (
            <RecordingRow
              key={recording.id}
              recording={recording}
              preferred={index === 0}
              onPress={() => (recording.status === 'failed' ? setPanel({ kind: 'recording', recording }) : play(recording))}
              onLongPress={() => setPanel({ kind: 'recording', recording })}
            />
          ))}
          {upcoming.length ? <Text style={styles.heading}>Coming up</Text> : null}
          {upcoming.map((recording, index) => (
            <RecordingRow key={recording.id} recording={recording} preferred={!recorded.length && index === 0} onPress={() => setPanel({ kind: 'recording', recording })} onLongPress={() => setPanel({ kind: 'recording', recording })} />
          ))}
          {data.rules.length ? <Text style={styles.heading}>Series</Text> : null}
          {data.rules.map((rule, index) => (
            <Focusable key={rule.id} preferred={!recorded.length && !upcoming.length && index === 0} onPress={() => setPanel({ kind: 'rule', rule })} style={styles.row} focusedStyle={{ backgroundColor: colors.text }} grow={false}>
              {focused => (
                <>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.title, focused && { color: colors.background }]} numberOfLines={1}>{rule.title}</Text>
                    <Text style={[styles.meta, focused && { color: colors.raised }]} numberOfLines={1}>
                      {[rule.channelName ?? 'Any channel', rule.newOnly ? 'New episodes' : 'Every episode', rule.keep ? `Keeps ${rule.keep}` : null, rule.deleteWatched ? 'Deletes once watched' : null].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <Text style={[styles.status, focused && { color: colors.background }]}>{rule.upcoming} coming up</Text>
                </>
              )}
            </Focusable>
          ))}
        </ScrollView>
      )}

      {panel?.kind === 'recording' ? (
        <Sheet title={panel.recording.title}>
          <Text style={[type.small, { marginTop: -s(6), marginBottom: s(12) }]}>{[panel.recording.channelName, when(panel.recording), episodeOf(panel.recording)].filter(Boolean).join(' · ')}</Text>
          {panel.recording.error ? <Text style={[type.small, { color: colors.danger, marginBottom: s(10) }]}>{panel.recording.error}</Text> : null}
          <ChoiceList
            options={recordingChoices(panel.recording)}
            onChoose={key => {
              const recording = panel.recording;
              if (key === 'play') { setPanel(null); play(recording); }
              else if (key === 'watched') act(api.markRecordingWatched(recording.id), `${recording.title} is marked watched.`);
              else if (key === 'cancel') act(api.cancelRecording(recording.id), `${recording.title} won't be recorded.`);
              else if (key === 'stop') act(api.cancelRecording(recording.id), `Stopped recording ${recording.title}.`);
              else setPanel({ kind: 'confirm', recording });
            }}
          />
        </Sheet>
      ) : null}
      {panel?.kind === 'confirm' ? (
        <Sheet title={`Delete ${panel.recording.title}?`}>
          <Text style={[type.small, { marginTop: -s(6), marginBottom: s(12) }]}>The recording is deleted from the server.</Text>
          <ChoiceList
            options={[{ key: 'keep', label: 'Keep it' }, { key: 'delete', label: 'Delete', icon: 'close' }]}
            onChoose={key => (key === 'delete' ? act(api.cancelRecording(panel.recording.id), `Deleted ${panel.recording.title}.`) : setPanel(null))}
          />
        </Sheet>
      ) : null}
      {panel?.kind === 'rule' ? (
        <Sheet title={panel.rule.title}>
          <ChoiceList
            options={ruleChoices(panel.rule)}
            onChoose={key => {
              const rule = panel.rule;
              if (key === 'remove') act(api.removeRule(rule.id), `${rule.title} won't be recorded any more.`);
              else if (key === 'deleteWatched') act(api.updateRule(rule.id, { deleteWatched: !rule.deleteWatched }), rule.deleteWatched ? `${rule.title} keeps watched episodes.` : `${rule.title} deletes episodes a day after they're watched.`);
              else setPanel({ kind: 'ruleSetting', rule, setting: key as 'keep' | 'startEarly' | 'endLate' });
            }}
          />
        </Sheet>
      ) : null}
      {panel?.kind === 'ruleSetting' ? (
        <Sheet title={panel.setting === 'keep' ? 'Keep' : panel.setting === 'startEarly' ? 'Start early' : 'End late'}>
          <ChoiceList
            options={(panel.setting === 'keep' ? KEEP : PADDING).map(value => ({
              key: String(value),
              label: panel.setting === 'keep' ? (value ? `The newest ${value}` : 'All of them') : minutesLabel(value, panel.setting === 'startEarly' ? 'early' : 'late'),
            }))}
            chosen={String(panel.setting === 'keep' ? panel.rule.keep ?? 0 : panel.setting === 'startEarly' ? panel.rule.startEarly ?? 1 : panel.rule.endLate ?? 2)}
            onChoose={key => {
              const value = Number(key);
              const { rule, setting } = panel;
              act(api.updateRule(rule.id, setting === 'keep' ? { keep: value || null } : { [setting]: value }), `${rule.title} is updated.`);
            }}
          />
        </Sheet>
      ) : null}
    </View>
  );
}

function RecordingRow({ recording, preferred, onPress, onLongPress }: { recording: LiveRecording; preferred: boolean; onPress: () => void; onLongPress: () => void }) {
  const status = recording.status === 'recording' ? '● RECORDING' : recording.status === 'failed' ? 'FAILED' : recording.status === 'scheduled' ? '' : recording.watched ? 'WATCHED' : '';
  return (
    <Focusable preferred={preferred} onPress={onPress} onLongPress={onLongPress} style={styles.row} focusedStyle={{ backgroundColor: colors.text }} grow={false}>
      {focused => (
        <>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, focused && { color: colors.background }]} numberOfLines={1}>{recording.title}</Text>
            <Text style={[styles.meta, focused && { color: colors.raised }]} numberOfLines={1}>{[when(recording), recording.channelName, episodeOf(recording)].filter(Boolean).join(' · ')}</Text>
          </View>
          {status ? <Text style={[styles.status, recording.status === 'recording' || recording.status === 'failed' ? { color: colors.danger } : null, focused && { color: colors.background }]}>{status}</Text> : null}
        </>
      )}
    </Focusable>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: edge.horizontal, paddingBottom: s(40) },
  heading: { color: colors.text, fontSize: s(13), fontWeight: '800', marginTop: s(16), marginBottom: s(6) },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: s(12), paddingVertical: s(8), marginBottom: s(2), backgroundColor: colors.surface },
  title: { color: colors.text, fontSize: s(13), fontWeight: '700' },
  meta: { color: colors.muted, fontSize: s(10), marginTop: s(2) },
  status: { color: colors.soft, fontSize: s(10), fontWeight: '800', letterSpacing: s(0.8), marginLeft: s(12) },
  notice: { paddingHorizontal: edge.horizontal, fontSize: s(11), fontWeight: '700', marginTop: s(4) },
  empty: { paddingHorizontal: edge.horizontal, paddingTop: s(40), maxWidth: s(520) },
});
