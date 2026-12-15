/**
 * Number buttons on a remote. React Native's TV events leave them out, so the
 * Android side sends them as "KinoKey" events: "0"–"9", "." and "delete".
 * (Apple TV remotes have none.)
 */
import { useEffect, useRef } from 'react';
import { DeviceEventEmitter } from 'react-native';

export function useRemoteKeys(handler: (key: string) => void, enabled = true): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!enabled) return undefined;
    const subscription = DeviceEventEmitter.addListener('KinoKey', (key: string) => latest.current(key));
    return () => subscription.remove();
  }, [enabled]);
}
