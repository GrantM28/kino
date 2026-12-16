/**
 * Settings → Notifications: push notifications on this device, for a
 * finished recording or a new episode of a show you're watching. They need
 * the installed app (on iPhone and iPad) or a browser that supports push, and
 * a secure page: HTTPS, or localhost.
 */
import { useEffect, useState } from 'react';
import { api, type PushTopic } from '../../api';
import { Row, Section, Switch } from '../../components/Sheet';

const TOPICS: { id: PushTopic; label: string; note: string }[] = [
  { id: 'episodes', label: 'New episodes', note: 'When an episode arrives of a show you have been watching.' },
  { id: 'recordings', label: 'Recordings', note: 'When a Live TV recording finishes.' },
];

/** The server's key in the form the browser's PushManager wants. */
function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

type State = { kind: 'loading' } | { kind: 'unsupported'; reason: string } | { kind: 'ready'; subscription: PushSubscription | null; topics: PushTopic[] };

export function NotificationSettings() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!window.isSecureContext) return setState({ kind: 'unsupported', reason: 'Browsers only allow notifications on a secure page. Open Kino over HTTPS (for example through a tunnel or reverse proxy) to use them.' });
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return setState({ kind: 'unsupported', reason: /iPhone|iPad/.test(navigator.userAgent) ? 'On iPhone and iPad, add Kino to your Home Screen first (Share, then Add to Home Screen), and open it from there.' : "This browser doesn't support push notifications." });
    }
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        const topics = subscription ? (await api.pushStatus(subscription.endpoint)).topics : null;
        setState({ kind: 'ready', subscription: topics ? subscription : null, topics: topics ?? TOPICS.map(topic => topic.id) });
      } catch (caught) {
        setState({ kind: 'unsupported', reason: (caught as Error).message });
      }
    })();
  }, []);

  if (state.kind === 'loading') return <div className="spinner" />;
  if (state.kind === 'unsupported') return <p className="notice">{state.reason}</p>;

  const turnOn = async (topics: PushTopic[]) => {
    setBusy(true);
    setError('');
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for Kino in this browser. Allow them in the site settings, then try again.');
      const { publicKey } = await api.pushKey();
      const registration = await navigator.serviceWorker.ready;
      const subscription = (await registration.pushManager.getSubscription()) ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
      await api.pushSubscribe(subscription.toJSON(), topics);
      setState({ kind: 'ready', subscription, topics });
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    if (!state.subscription) return;
    setBusy(true);
    try {
      await api.pushUnsubscribe(state.subscription.endpoint);
      await state.subscription.unsubscribe();
      setState({ ...state, subscription: null });
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleTopic = (topic: PushTopic, on: boolean) => {
    const topics = on ? [...new Set([...state.topics, topic])] : state.topics.filter(entry => entry !== topic);
    if (state.subscription) void turnOn(topics);
    else setState({ ...state, topics });
  };

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      <Section title="This device">
        <Row label="Notifications" note={state.subscription ? 'On for this browser or app. Each device is set up on its own.' : 'Off for this browser or app.'}>
          <Switch checked={!!state.subscription} disabled={busy} label="Notifications on this device" onChange={on => void (on ? turnOn(state.topics) : turnOff())} />
        </Row>
        {TOPICS.map(topic => (
          <Row key={topic.id} label={topic.label} note={topic.note}>
            <Switch checked={state.topics.includes(topic.id)} disabled={busy} label={topic.label} onChange={on => toggleTopic(topic.id, on)} />
          </Row>
        ))}
        {state.subscription && (
          <Row label="">
            <span className="status-line">
              <button disabled={busy} onClick={() => void api.pushTest().then(result => setMessage(result.sent ? 'Sent. It should show in a moment.' : "It couldn't be delivered; try turning notifications off and on again."), caught => setError((caught as Error).message))}>Send a test</button>
              {message && <span className="muted">{message}</span>}
            </span>
          </Row>
        )}
      </Section>
    </div>
  );
}
