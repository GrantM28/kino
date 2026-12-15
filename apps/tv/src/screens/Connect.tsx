/**
 * The first screen: where the Kino server is. Also the screens for a server
 * that doesn't answer and one that hasn't been set up yet.
 */
import React, { useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { APP_VERSION, normalizeAddress, type Status } from '../api';
import { Focusable } from '../components/Focusable';
import { useRemoteKeys } from '../remoteKeys';
import { Button } from '../components/ui';
import { accentColor, colors, s, type } from '../theme';

function Brand() {
  return (
    <View style={styles.brand}>
      <View style={[styles.logo, { backgroundColor: accentColor() }]}>
        <Text style={styles.logoMark}>▶</Text>
      </View>
      <Text style={styles.brandName}>Kino</Text>
    </View>
  );
}

type Scheme = 'http' | 'https';

/** Splits a saved address into its scheme and the rest, for the pad. */
function splitAddress(address: string | null): { scheme: Scheme; host: string } {
  const match = /^(https?):\/\/(.*)$/i.exec(address ?? '');
  return match ? { scheme: match[1].toLowerCase() as Scheme, host: match[2] } : { scheme: 'http', host: address ?? '' };
}

const KEYS = [
  ['1', '2', '3', '.'],
  ['4', '5', '6', ':'],
  ['7', '8', '9', '/'],
];
const SHORTCUTS = ['192.168.', '10.0.0.', '.local', ':8092'];

/** One key of the address pad. */
function Key({ label, onPress, wide, preferred, muted }: { label: string; onPress: () => void; wide?: boolean; preferred?: boolean; muted?: boolean }) {
  return (
    <Focusable onPress={onPress} preferred={preferred} grow={false} style={[styles.key, wide && styles.keyWide]} focusedStyle={{ backgroundColor: colors.text, borderColor: colors.text }}>
      {focused => <Text style={[styles.keyText, muted && { color: colors.soft, fontSize: s(12) }, focused && { color: colors.background }]}>{label}</Text>}
    </Focusable>
  );
}

export function ConnectScreen({ current, check, onConnected }: { current: string | null; check: (address: string) => Promise<Status>; onConnected: (address: string) => void }) {
  const initial = splitAddress(current);
  const [scheme, setScheme] = useState<Scheme>(initial.scheme);
  const [host, setHost] = useState(initial.host);
  const [typing, setTyping] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<TextInput>(null);

  const add = (text: string) => {
    setMessage(null);
    setHost(value => {
      // A shortcut that starts an address replaces a half-typed one only when nothing's there yet.
      if (text === ':8092' && value.includes(':')) return value.replace(/:\d*$/, ':8092');
      return (value + text).slice(0, 120);
    });
  };

  // The remote's own number buttons type too (not while the system keyboard is up: it has them itself).
  useRemoteKeys(key => {
    if (key === 'delete') setHost(value => value.slice(0, -1));
    else add(key);
  }, !typing);

  const connect = async () => {
    const address = normalizeAddress(/^https?:\/\//i.test(host) ? host : `${scheme}://${host}`);
    if (!host.trim() || !address) {
      setMessage('Enter the address you open Kino at, like 192.168.1.20:8092.');
      return;
    }
    setBusy(true);
    setMessage('Checking…');
    try {
      await check(address);
      onConnected(address);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };

  // Typed with the system keyboard: a pasted or typed scheme moves into the switch.
  const typed = (text: string) => {
    const parts = /^(https?):\/\/(.*)$/i.exec(text);
    if (parts) {
      setScheme(parts[1].toLowerCase() as Scheme);
      setHost(parts[2]);
    } else setHost(text);
  };

  return (
    <View style={styles.connect}>
      <View style={styles.intro}>
        <Brand />
        <Text style={[type.title, { marginBottom: s(6) }]}>Connect to your Kino server</Text>
        <Text style={[type.body, { maxWidth: s(320) }]}>
          Enter the address you open Kino at in a browser. It's shown in Kino's settings under this server. Your remote's number buttons type too.
        </Text>
        {message ? <Text style={[type.body, styles.message]}>{message}</Text> : null}
        <Text style={styles.version}>Kino for TV {APP_VERSION}</Text>
      </View>

      <View style={styles.pad}>
        <View style={styles.schemes}>
          {(['http', 'https'] as Scheme[]).map(option => (
            <Focusable key={option} onPress={() => setScheme(option)} grow={false} style={[styles.scheme, scheme === option && styles.schemeOn]} focusedStyle={{ backgroundColor: colors.text, borderColor: colors.text }}>
              {focused => <Text style={[styles.schemeText, scheme === option && { color: colors.text }, focused && { color: colors.background }]}>{option}://</Text>}
            </Focusable>
          ))}
        </View>

        {typing ? (
          <TextInput
            ref={field}
            value={host}
            onChangeText={typed}
            autoFocus
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={() => { setTyping(false); connect(); }}
            onBlur={() => setTyping(false)}
            placeholder="kino.example.com"
            placeholderTextColor={colors.muted}
            style={[styles.display, styles.displayText, { borderColor: accentColor() }]}
          />
        ) : (
          <View style={styles.display}>
            <Text style={styles.displayText} numberOfLines={1}>
              <Text style={{ color: colors.muted }}>{scheme}://</Text>
              {host || <Text style={{ color: colors.muted }}>192.168.1.20:8092</Text>}
            </Text>
          </View>
        )}

        {KEYS.map((row, index) => (
          <View key={index} style={styles.keyRow}>
            {row.map(key => <Key key={key} label={key} onPress={() => add(key)} preferred={!current && key === '1'} />)}
          </View>
        ))}
        <View style={styles.keyRow}>
          <Key label="⌫" onPress={() => setHost(value => value.slice(0, -1))} />
          <Key label="0" onPress={() => add('0')} />
          <Key label="Clear" onPress={() => setHost('')} wide muted />
        </View>
        <View style={styles.keyRow}>
          {SHORTCUTS.map(shortcut => <Key key={shortcut} label={shortcut} onPress={() => add(shortcut)} muted />)}
        </View>
        <View style={[styles.keyRow, { marginTop: s(8) }]}>
          <Button label={busy ? 'Checking…' : 'Connect'} onPress={connect} disabled={busy} preferred={!!current} primary />
          <Button label="Type a name" onPress={() => setTyping(true)} />
        </View>
      </View>
    </View>
  );
}

export function OfflineScreen({ address, message, onRetry, onChange }: { address: string; message: string; onRetry: () => void; onChange: () => void }) {
  return (
    <View style={styles.screen}>
      <Brand />
      <Text style={[type.title, { marginBottom: s(6) }]}>Kino isn't answering</Text>
      <Text style={[type.body, { marginBottom: s(4) }]}>{address}</Text>
      <Text style={[type.small, { marginBottom: s(22), maxWidth: s(460) }]}>{message}</Text>
      <View style={styles.actions}>
        <Button label="Try again" onPress={onRetry} preferred primary />
        <Button label="Change server" onPress={onChange} />
      </View>
    </View>
  );
}

export function SetupNeededScreen({ address, onRetry, onChange }: { address: string; onRetry: () => void; onChange: () => void }) {
  return (
    <View style={styles.screen}>
      <Brand />
      <Text style={[type.title, { marginBottom: s(6) }]}>Finish setting up Kino first</Text>
      <Text style={[type.body, { marginBottom: s(22), maxWidth: s(480) }]}>
        This server hasn't been set up yet. Open {address} in a browser to create the first account, then come back.
      </Text>
      <View style={styles.actions}>
        <Button label="It's done" onPress={onRetry} preferred primary />
        <Button label="Change server" onPress={onChange} />
      </View>
    </View>
  );
}

export const screenStyles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'center', paddingHorizontal: s(96), backgroundColor: colors.background },
});

const styles = StyleSheet.create({
  screen: screenStyles.screen,
  brand: { flexDirection: 'row', alignItems: 'center', marginBottom: s(28) },
  logo: { width: s(34), height: s(34), borderRadius: s(8), alignItems: 'center', justifyContent: 'center', marginRight: s(10) },
  logoMark: { color: '#000', fontSize: s(15), fontWeight: '900' },
  brandName: { color: colors.text, fontSize: s(26), fontWeight: '800', letterSpacing: s(1) },
  actions: { flexDirection: 'row', marginTop: s(4) },
  message: { marginTop: s(16), maxWidth: s(520) },
  version: { ...type.small, position: 'absolute', bottom: s(24), left: 0 },
  connect: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: s(72), backgroundColor: colors.background },
  intro: { flex: 1, alignSelf: 'stretch', justifyContent: 'center', paddingRight: s(32) },
  pad: { width: s(400) },
  schemes: { flexDirection: 'row', marginBottom: s(8) },
  scheme: { paddingHorizontal: s(12), paddingVertical: s(6), marginRight: s(6), borderWidth: s(1), borderColor: colors.raised },
  schemeOn: { borderColor: colors.soft },
  schemeText: { color: colors.muted, fontSize: s(12), fontWeight: '700' },
  display: { height: s(40), justifyContent: 'center', paddingHorizontal: s(12), marginBottom: s(10), backgroundColor: colors.surface, borderWidth: s(2), borderColor: colors.raised },
  displayText: { color: colors.text, fontSize: s(17), fontWeight: '600', padding: 0 },
  keyRow: { flexDirection: 'row', marginBottom: s(6) },
  key: { flex: 1, height: s(34), marginRight: s(6), alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: s(1), borderColor: colors.raised },
  keyWide: { flex: 2 },
  keyText: { color: colors.text, fontSize: s(15), fontWeight: '700' },
});
