/**
 * The profile tab: who's signed in, and settings. Sections down the left
 * (moving onto one shows it), their rows on the right. A row opens a list to
 * pick from, or flips On and Off.
 *
 * Appearance, Playback and Subtitles are the Kino account's preferences, the
 * same ones the web app's settings change. This TV is kept on the device.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View, type TextInput } from 'react-native';
import { useBack, useNav } from '../../App';
import { api, server, type Capabilities, type Preferences, type Quality } from '../api';
import { capabilities } from '../device';
import { loadDeviceSettings, saveDeviceSettings, type DeviceSettings } from '../deviceSettings';
import { Focusable } from '../components/Focusable';
import { Icon, type IconName } from '../components/Icon';
import { AvatarBadge, Button, ChoiceList, Field, Sheet, type Choice } from '../components/ui';
import { accentColor, colors, edge, s, type } from '../theme';
import { APP_BUILD, APP_COMMIT, APP_VERSION } from '../version';

type Section = 'profile' | 'appearance' | 'playback' | 'subtitles' | 'device' | 'about';

const SECTIONS: { key: Section; label: string; icon: IconName }[] = [
  { key: 'profile', label: 'Profile', icon: 'user' },
  { key: 'appearance', label: 'Appearance', icon: 'palette' },
  { key: 'playback', label: 'Playback', icon: 'play' },
  { key: 'subtitles', label: 'Subtitles', icon: 'subtitles' },
  { key: 'device', label: 'This TV', icon: 'tv' },
  { key: 'about', label: 'About', icon: 'info' },
];

const ACCENTS: { key: string; label: string }[] = [
  { key: '#f5a300', label: 'Amber' },
  { key: '#ff3b30', label: 'Red' },
  { key: '#ff6a00', label: 'Orange' },
  { key: '#e8e8e8', label: 'White' },
  { key: '#00c46a', label: 'Green' },
  { key: '#00a3ff', label: 'Blue' },
  { key: '#3d5afe', label: 'Indigo' },
  { key: '#e0007a', label: 'Pink' },
];

const QUALITIES: { key: Quality; label: string; note?: string }[] = [
  { key: 'auto', label: 'Auto', note: 'The original when this TV plays it' },
  { key: 'original', label: 'Original' },
  { key: '1080p', label: '1080p' },
  { key: '720p', label: '720p' },
  { key: '480p', label: '480p' },
];

const LANGUAGES: [string, string][] = [
  ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'],
  ['nl', 'Dutch'], ['sv', 'Swedish'], ['da', 'Danish'], ['no', 'Norwegian'], ['fi', 'Finnish'], ['pl', 'Polish'],
  ['ru', 'Russian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['tr', 'Turkish'],
];

const SIZES: { key: Preferences['subtitleSize']; label: string }[] = [
  { key: 'small', label: 'Small' },
  { key: 'medium', label: 'Medium' },
  { key: 'large', label: 'Large' },
  { key: 'xlarge', label: 'Extra large' },
];

const FORMAT_NAMES: Record<string, string> = {
  h264: 'H.264', hevc: 'HEVC', vp8: 'VP8', vp9: 'VP9', av1: 'AV1',
  aac: 'AAC', mp3: 'MP3', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', truehd: 'Dolby TrueHD', dts: 'DTS', flac: 'FLAC', opus: 'Opus', vorbis: 'Vorbis', alac: 'ALAC',
  mp4: 'MP4', mkv: 'MKV', webm: 'WebM',
};

function languageName(code: string, none: string): string {
  if (!code) return none;
  return LANGUAGES.find(([key]) => key === code.split('-')[0])?.[1] ?? code;
}

/** Choices for when the screensaver comes on, in minutes (0: never). */
const SCREENSAVER = [0, 2, 5, 10, 15, 30];

type Picking = { title: string; options: Choice[]; chosen: string; onChoose: (key: string) => void };

export function AccountTab() {
  const nav = useNav();
  const user = nav.session.user;
  const preferences = nav.session.preferences;
  const [section, setSection] = useState<Section>('profile');
  const [picking, setPicking] = useState<Picking | null>(null);
  const [problem, setProblem] = useState('');
  const [hasPin, setHasPin] = useState(user.pin);
  const [editingPin, setEditingPin] = useState(false);

  useBack(() => {
    setPicking(null);
    return true;
  }, picking !== null);
  useBack(() => {
    setEditingPin(false);
    return true;
  }, editingPin);

  const save = (changes: Partial<Preferences>) => {
    setProblem('');
    nav.savePreferences(changes).catch(error => setProblem(`Couldn't save that: ${(error as Error).message}`));
  };
  const pick = (title: string, options: Choice[], chosen: string, onChoose: (key: string) => void) =>
    setPicking({ title, options, chosen, onChoose: key => { setPicking(null); onChoose(key); } });

  return (
    <View style={styles.tab}>
      <View style={styles.sections}>
        <View style={styles.who}>
          <AvatarBadge color={user.avatar.color} emoji={user.avatar.emoji} name={user.username} size={40} />
          <View style={{ marginLeft: s(12), flex: 1 }}>
            <Text style={type.heading} numberOfLines={1}>{user.username}</Text>
            <Text style={type.small} numberOfLines={1}>{server()}</Text>
          </View>
        </View>
        {SECTIONS.map((entry, index) => {
          const selected = entry.key === section;
          return (
            <Focusable
              key={entry.key}
              preferred={index === 0}
              grow={false}
              onFocus={() => setSection(entry.key)}
              onPress={() => setSection(entry.key)}
              style={[styles.section, selected && styles.sectionSelected, selected && { borderLeftColor: accentColor() }]}
              focusedStyle={{ backgroundColor: colors.text }}
            >
              {focused => (
                <View style={styles.sectionInner}>
                  <Icon name={entry.icon} size={s(15)} color={focused ? colors.background : selected ? accentColor() : colors.muted} />
                  <Text style={[styles.sectionText, selected && { color: colors.text }, focused && { color: colors.background }]}>{entry.label}</Text>
                </View>
              )}
            </Focusable>
          );
        })}
      </View>

      <View style={styles.rows}>
        {section === 'profile' ? (
          <>
            <Heading title="Profile" note="Everyone who has signed in on this TV can switch to their profile here." />
            <Action label="Switch profile" icon="users" onPress={nav.switchProfile} />
            <Setting label="PIN" note="Asked for when switching to your profile, on this TV and everywhere else." value={hasPin ? 'On' : 'Off'} onPress={() => setEditingPin(true)} />
            <Action label="Sign out" icon="logout" onPress={nav.signOut} />
            <Action label="Change server" icon="server" note={server()} onPress={nav.changeServer} />
          </>
        ) : null}

        {section === 'appearance' ? (
          <>
            <Heading title="Appearance" note="Saved to your Kino account." />
            <Setting
              label="Accent color"
              value={ACCENTS.find(accent => accent.key === preferences.accent.toLowerCase())?.label ?? preferences.accent.toUpperCase()}
              swatch={preferences.accent}
              onPress={() => pick('Accent color', ACCENTS.map(accent => ({ key: accent.key, label: accent.label })), preferences.accent.toLowerCase(), accent => save({ accent }))}
            />
            <Toggle label="Featured banner" note="The backdrop and title above Home's rows." on={preferences.showHero !== false} onChange={showHero => save({ showHero })} />
            <Toggle label="Reduce motion" note="Focused posters and buttons stay still instead of growing." on={preferences.reduceMotion} onChange={reduceMotion => save({ reduceMotion })} />
          </>
        ) : null}

        {section === 'playback' ? (
          <>
            <Heading title="Playback" note="Saved to your Kino account." />
            <Setting
              label="Quality"
              note="Auto plays the original file when this TV can, and converts it when it can't."
              value={QUALITIES.find(quality => quality.key === preferences.quality)?.label ?? preferences.quality}
              onPress={() => pick('Quality', QUALITIES, preferences.quality, quality => save({ quality: quality as Quality }))}
            />
            <Toggle label="Skip intros automatically" note="Otherwise Skip intro shows while one plays." on={preferences.skipIntros} onChange={skipIntros => save({ skipIntros })} />
            <Toggle label="Autoplay next episode" note="The next episode starts when one ends." on={preferences.autoplayNext} onChange={autoplayNext => save({ autoplayNext })} />
            <Setting
              label="Audio language"
              note="For files with several audio tracks."
              value={languageName(preferences.audioLanguage, "The file's default")}
              onPress={() => pick('Audio language', [{ key: '', label: "The file's default" }, ...LANGUAGES.map(([key, label]) => ({ key, label }))], preferences.audioLanguage.split('-')[0], audioLanguage => save({ audioLanguage }))}
            />
          </>
        ) : null}

        {section === 'subtitles' ? (
          <>
            <Heading title="Subtitles" note="Saved to your Kino account." />
            <Setting
              label="Subtitles"
              note="On when a track in this language exists."
              value={languageName(preferences.subtitleLanguage, 'Off')}
              onPress={() => pick('Subtitles', [{ key: '', label: 'Off' }, ...LANGUAGES.map(([key, label]) => ({ key, label }))], preferences.subtitleLanguage.split('-')[0], subtitleLanguage => save({ subtitleLanguage }))}
            />
            <Setting
              label="Size"
              value={SIZES.find(size => size.key === preferences.subtitleSize)?.label ?? 'Medium'}
              onPress={() => pick('Subtitle size', SIZES, preferences.subtitleSize, subtitleSize => save({ subtitleSize: subtitleSize as Preferences['subtitleSize'] }))}
            />
            <Setting
              label="Position"
              note="Raised keeps them clear of the TV's own captions and the player's controls."
              value={preferences.subtitlePosition === 'raised' ? 'Raised' : 'Bottom'}
              onPress={() => pick('Subtitle position', [{ key: 'bottom', label: 'Bottom' }, { key: 'raised', label: 'Raised' }], preferences.subtitlePosition ?? 'bottom', subtitlePosition => save({ subtitlePosition: subtitlePosition as Preferences['subtitlePosition'] }))}
            />
          </>
        ) : null}

        {section === 'device' ? <DeviceSection /> : null}

        {section === 'about' ? (
          <>
            <Heading title="About" />
            <Info label="App" value={`Kino for TV ${APP_VERSION}`} />
            <Info label="Build" value={APP_BUILD ? `${APP_BUILD}${APP_COMMIT ? ` · ${APP_COMMIT}` : ''}` : 'Local build'} />
            <Info label="Server" value={server()} />
            <Info label="Platform" value={Platform.OS === 'ios' ? 'Apple TV' : 'Android TV'} />
          </>
        ) : null}

        {problem ? <Text style={[type.small, { color: colors.danger, marginTop: s(10) }]}>{problem}</Text> : null}
      </View>

      {editingPin ? <PinSheet hasPin={hasPin} onDone={pin => { setHasPin(pin); setEditingPin(false); }} /> : null}
      {picking ? (
        <Sheet title={picking.title}>
          <ChoiceList options={picking.options} chosen={picking.chosen} onChoose={picking.onChoose} />
        </Sheet>
      ) : null}
    </View>
  );
}

/** Sets, changes or removes the profile's PIN; the account password confirms it. */
function PinSheet({ hasPin, onDone }: { hasPin: boolean; onDone: (hasPin: boolean) => void }) {
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pinField = useRef<TextInput>(null);
  const submit = (next: string | null) => {
    if (!password) return setMessage('Enter your password first.');
    if (next !== null && !/^\d{4,8}$/.test(next)) return setMessage('A PIN is 4 to 8 digits.');
    setBusy(true);
    setMessage('');
    api.setPin(password, next).then(updated => onDone(updated.pin), problem => {
      setMessage(problem.message);
      setBusy(false);
    });
  };
  return (
    <Sheet title={hasPin ? 'Change or remove your PIN' : 'Set a PIN'}>
      <Field label="Your password" value={password} onChangeText={setPassword} secureTextEntry returnKeyType="next" onSubmitEditing={() => pinField.current?.focus()} hasTVPreferredFocus />
      <Field ref={pinField} label={hasPin ? 'New PIN' : 'PIN (4 to 8 digits)'} value={pin} onChangeText={text => setPin(text.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" secureTextEntry onSubmitEditing={() => submit(pin)} />
      {message ? <Text style={[type.small, { color: colors.danger, marginBottom: s(8) }]}>{message}</Text> : null}
      <View style={{ flexDirection: 'row', marginTop: s(6) }}>
        <Button label={hasPin ? 'Change PIN' : 'Set PIN'} primary disabled={busy} onPress={() => submit(pin)} />
        {hasPin ? <Button label="Remove PIN" disabled={busy} onPress={() => submit(null)} /> : null}
      </View>
    </Sheet>
  );
}

/** This TV's own settings, and what it can play without the server converting. */
function DeviceSection() {
  const [settings, setSettings] = useState<DeviceSettings | null>(null);
  const [plays, setPlays] = useState<Capabilities | null>(null);
  const [picking, setPicking] = useState(false);
  useBack(() => {
    setPicking(false);
    return true;
  }, picking);
  useEffect(() => {
    loadDeviceSettings().then(setSettings);
    capabilities().then(setPlays, () => {});
  }, []);
  const change = (changes: Partial<DeviceSettings>) => {
    if (!settings) return;
    const next = { ...settings, ...changes };
    setSettings(next);
    saveDeviceSettings(next).catch(() => {});
  };
  const names = (list: string[] | undefined) => (list?.length ? list.map(entry => FORMAT_NAMES[entry] ?? entry.toUpperCase()).join(', ') : '…');
  return (
    <>
      <Heading title="This TV" note="Kept on this TV only." />
      <Toggle label="Launch animation" note="The Kino logo when the app opens." on={settings?.launchAnimation ?? true} onChange={launchAnimation => change({ launchAnimation })} />
      <Setting
        label="Screensaver"
        note="Artwork from your library drifts across the screen when no button has been pressed for a while. Never while something plays."
        value={settings ? (settings.screensaverMinutes ? `After ${settings.screensaverMinutes} min` : 'Off') : '…'}
        onPress={() => setPicking(true)}
      />
      {picking && settings ? (
        <Sheet title="Screensaver">
          <ChoiceList
            options={SCREENSAVER.map(minutes => ({ key: String(minutes), label: minutes ? `After ${minutes} minutes` : 'Off' }))}
            chosen={String(settings.screensaverMinutes)}
            onChoose={key => { setPicking(false); change({ screensaverMinutes: Number(key) }); }}
          />
        </Sheet>
      ) : null}
      <Text style={[styles.subheading, { marginTop: s(18) }]}>PLAYS WITHOUT CONVERTING</Text>
      <Info label="Video" value={names(plays?.videoCodecs)} />
      <Info label="Audio" value={names(plays?.audioCodecs)} />
      <Info label="Files" value={names(plays?.containers)} />
      <Info label="10-bit and HDR" value={plays ? (plays.tenBit ? 'Yes' : 'No') : '…'} />
    </>
  );
}

function Heading({ title, note }: { title: string; note?: string }) {
  return (
    <View style={styles.heading}>
      <Text style={type.title}>{title}</Text>
      {note ? <Text style={[type.small, { marginTop: s(3) }]}>{note}</Text> : null}
    </View>
  );
}

function Setting({ label, note, value, swatch, onPress }: { label: string; note?: string; value: string; swatch?: string; onPress: () => void }) {
  return (
    <Focusable onPress={onPress} grow={false} style={styles.row} focusedStyle={{ backgroundColor: colors.text }}>
      {focused => (
        <>
          <View style={{ flex: 1 }}>
            <Text style={[styles.rowLabel, focused && { color: colors.background }]}>{label}</Text>
            {note ? <Text style={[styles.rowNote, focused && { color: colors.raised }]} numberOfLines={2}>{note}</Text> : null}
          </View>
          {swatch ? <View style={[styles.swatch, { backgroundColor: swatch }]} /> : null}
          <Text style={[styles.rowValue, focused && { color: colors.background }]}>{value}</Text>
          <Icon name="forward" size={s(13)} color={focused ? colors.background : colors.muted} />
        </>
      )}
    </Focusable>
  );
}

function Toggle({ label, note, on, onChange }: { label: string; note?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Focusable onPress={() => onChange(!on)} grow={false} style={styles.row} focusedStyle={{ backgroundColor: colors.text }}>
      {focused => (
        <>
          <View style={{ flex: 1 }}>
            <Text style={[styles.rowLabel, focused && { color: colors.background }]}>{label}</Text>
            {note ? <Text style={[styles.rowNote, focused && { color: colors.raised }]} numberOfLines={2}>{note}</Text> : null}
          </View>
          <View style={[styles.switch, on && { backgroundColor: accentColor(), borderColor: accentColor() }]}>
            <View style={[styles.knob, on ? { alignSelf: 'flex-end', backgroundColor: colors.background } : { backgroundColor: colors.muted }]} />
          </View>
        </>
      )}
    </Focusable>
  );
}

function Action({ label, note, icon, onPress }: { label: string; note?: string; icon: IconName; onPress: () => void }) {
  return (
    <Focusable onPress={onPress} grow={false} style={styles.row} focusedStyle={{ backgroundColor: colors.text }}>
      {focused => (
        <>
          <Icon name={icon} size={s(15)} color={focused ? colors.background : colors.soft} />
          <View style={{ flex: 1, marginLeft: s(12) }}>
            <Text style={[styles.rowLabel, focused && { color: colors.background }]}>{label}</Text>
            {note ? <Text style={[styles.rowNote, focused && { color: colors.raised }]} numberOfLines={1}>{note}</Text> : null}
          </View>
          <Icon name="forward" size={s(13)} color={focused ? colors.background : colors.muted} />
        </>
      )}
    </Focusable>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.info}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tab: { flex: 1, flexDirection: 'row', paddingLeft: edge.horizontal, paddingTop: s(16) },
  sections: { width: s(210), marginRight: s(28) },
  who: { flexDirection: 'row', alignItems: 'center', marginBottom: s(16), paddingRight: s(8) },
  section: { paddingHorizontal: s(12), paddingVertical: s(8), marginBottom: s(2), borderLeftWidth: s(3), borderLeftColor: 'transparent' },
  sectionSelected: { backgroundColor: colors.surface },
  sectionInner: { flexDirection: 'row', alignItems: 'center' },
  sectionText: { marginLeft: s(10), color: colors.muted, fontSize: s(13), fontWeight: '700' },
  rows: { flex: 1, paddingRight: edge.horizontal },
  heading: { marginBottom: s(12), paddingBottom: s(10), borderBottomWidth: s(1.5), borderBottomColor: colors.text },
  subheading: { color: colors.muted, fontSize: s(9), fontWeight: '800', letterSpacing: s(1.2), marginBottom: s(4) },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: s(46), paddingHorizontal: s(12), paddingVertical: s(8), borderBottomWidth: s(1), borderBottomColor: colors.raised },
  rowLabel: { color: colors.text, fontSize: s(13), fontWeight: '700' },
  rowNote: { color: colors.muted, fontSize: s(10), marginTop: s(2) },
  rowValue: { color: colors.soft, fontSize: s(12), fontWeight: '600', marginLeft: s(12), marginRight: s(8) },
  swatch: { width: s(14), height: s(14), borderWidth: s(1), borderColor: 'rgba(255,255,255,0.3)' },
  switch: { width: s(34), height: s(18), borderWidth: s(1.5), borderColor: colors.muted, padding: s(2), justifyContent: 'center' },
  knob: { width: s(11), height: s(11) },
  info: { flexDirection: 'row', paddingVertical: s(9), paddingHorizontal: s(12), borderBottomWidth: s(1), borderBottomColor: colors.raised },
  infoLabel: { width: s(140), color: colors.muted, fontSize: s(12), fontWeight: '700' },
  infoValue: { flex: 1, color: colors.text, fontSize: s(12) },
});
