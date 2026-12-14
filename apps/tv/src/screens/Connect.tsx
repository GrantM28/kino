/**
 * The first screen: where the Kino server is. Also the screens for a server
 * that doesn't answer and one that hasn't been set up yet.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { APP_VERSION, normalizeAddress, type Status } from '../api';
import { Button, Field } from '../components/ui';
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

export function ConnectScreen({ current, check, onConnected }: { current: string | null; check: (address: string) => Promise<Status>; onConnected: (address: string) => void }) {
  const [typed, setTyped] = useState(current ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connect = async () => {
    const address = normalizeAddress(typed);
    if (!address) {
      setMessage('Enter the address you open Kino at, like 192.168.1.20:8080.');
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

  return (
    <View style={styles.screen}>
      <Brand />
      <Text style={[type.title, { marginBottom: s(6) }]}>Connect to your Kino server</Text>
      <Text style={[type.body, { marginBottom: s(22), maxWidth: s(460) }]}>
        Enter the address you open Kino at in a browser. It's shown in Kino's settings under this server.
      </Text>
      <Field
        label="Server address"
        value={typed}
        onChangeText={setTyped}
        placeholder="192.168.1.20:8080"
        keyboardType="url"
        returnKeyType="go"
        onSubmitEditing={connect}
      />
      <View style={styles.actions}>
        <Button label={busy ? 'Checking…' : 'Connect'} onPress={connect} disabled={busy} preferred={!!current} primary />
      </View>
      {message ? <Text style={[type.body, styles.message]}>{message}</Text> : null}
      <Text style={styles.version}>Kino for TV {APP_VERSION}</Text>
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
  version: { ...type.small, position: 'absolute', bottom: s(24), left: s(96) },
});
