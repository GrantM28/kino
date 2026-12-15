/**
 * Who's watching: the profiles signed in on this TV, and signing in with a
 * username and password (and a two-factor code when the account has one).
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { FlatList } from '../components/Scroll';
import { api, type Profile } from '../api';
import { Focusable } from '../components/Focusable';
import { AvatarBadge, Button, Field, Loading, Problem } from '../components/ui';
import { colors, s, type } from '../theme';
import { screenStyles } from './Connect';

export function SignInScreen({ onSignedIn, onBack, onChangeServer }: { onSignedIn: () => void; onBack?: () => void; onChangeServer: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (ticket) {
        await api.loginTwoFactor(ticket, code.trim());
        onSignedIn();
        return;
      }
      const result = await api.login(username.trim(), password);
      if (result.twoFactorRequired) {
        setTicket(result.ticket);
        setBusy(false);
        return;
      }
      onSignedIn();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };

  return (
    <View style={screenStyles.screen}>
      <Text style={[type.title, { marginBottom: s(20) }]}>{ticket ? 'Enter your two-factor code' : 'Sign in to Kino'}</Text>
      {ticket ? (
        <Field label="Code from your authenticator app, or a recovery code" value={code} onChangeText={setCode} keyboardType="number-pad" returnKeyType="go" onSubmitEditing={submit} />
      ) : (
        <>
          <Field label="Username" value={username} onChangeText={setUsername} returnKeyType="next" textContentType="username" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry returnKeyType="go" onSubmitEditing={submit} textContentType="password" />
        </>
      )}
      <View style={{ flexDirection: 'row', marginTop: s(4) }}>
        <Button label={busy ? 'Signing in…' : ticket ? 'Continue' : 'Sign in'} onPress={submit} disabled={busy} primary />
        {onBack ? <Button label="Back" onPress={onBack} /> : null}
        {ticket ? <Button label="Cancel" onPress={() => { setTicket(null); setCode(''); }} /> : <Button label="Change server" onPress={onChangeServer} />}
      </View>
      {message ? <Text style={[type.body, { marginTop: s(16), color: colors.danger }]}>{message}</Text> : null}
    </View>
  );
}

export function ProfilesScreen({ onChosen, onAdd, onChangeServer }: { onChosen: () => void; onAdd: () => void; onChangeServer: () => void }) {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Profile | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api.profiles().then(setProfiles, problem => setError(problem.message));
  };
  useEffect(load, []);

  const choose = async (profile: Profile, typedPin?: string) => {
    setMessage(null);
    try {
      await api.switchProfile(profile.id, typedPin);
      onChosen();
    } catch (problem) {
      const text = problem instanceof Error ? problem.message : String(problem);
      if (profile.pin && !profile.active && typedPin === undefined) {
        setAsking(profile);
        setPin('');
        return;
      }
      setMessage(text);
      load();
    }
  };

  if (error) return <Problem message={error} onRetry={load} />;
  if (!profiles) return <Loading />;

  if (asking) {
    return (
      <View style={screenStyles.screen}>
        <Text style={[type.title, { marginBottom: s(20) }]}>Enter {asking.username}'s PIN</Text>
        <Field label="PIN" value={pin} onChangeText={setPin} keyboardType="number-pad" secureTextEntry returnKeyType="go" onSubmitEditing={() => choose(asking, pin)} autoFocus />
        <View style={{ flexDirection: 'row' }}>
          <Button label="Continue" onPress={() => choose(asking, pin)} primary />
          <Button label="Back" onPress={() => { setAsking(null); setMessage(null); }} />
        </View>
        {message ? <Text style={[type.body, { marginTop: s(16), color: colors.danger }]}>{message}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[screenStyles.screen, { alignItems: 'center' }]}>
      <Text style={[type.hero, { marginBottom: s(30) }]}>Who's watching?</Text>
      <FlatList
        horizontal
        style={{ flexGrow: 0 }}
        data={profiles}
        keyExtractor={profile => String(profile.id)}
        renderItem={({ item, index }) => (
          <Focusable onPress={() => choose(item)} preferred={index === 0} style={styles.profile} focusedStyle={{ backgroundColor: colors.raised }}>
            <AvatarBadge color={item.avatar.color} emoji={item.avatar.emoji} name={item.username} size={72} />
            <Text style={[type.heading, { marginTop: s(10) }]}>{item.username}</Text>
            {item.pin ? <Text style={type.small}>PIN</Text> : null}
          </Focusable>
        )}
        ListFooterComponent={
          <Focusable onPress={onAdd} style={styles.profile} focusedStyle={{ backgroundColor: colors.raised }}>
            <View style={styles.add}><Text style={{ color: colors.text, fontSize: s(34) }}>+</Text></View>
            <Text style={[type.heading, { marginTop: s(10) }]}>Add profile</Text>
          </Focusable>
        }
      />
      {message ? <Text style={[type.body, { marginTop: s(16), color: colors.danger }]}>{message}</Text> : null}
      <View style={{ marginTop: s(36) }}>
        <Button label="Change server" onPress={onChangeServer} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  profile: { alignItems: 'center', padding: s(14), borderRadius: s(10), marginHorizontal: s(8), width: s(120) },
  add: { width: s(72), height: s(72), borderRadius: s(36), borderWidth: s(2), borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
});
