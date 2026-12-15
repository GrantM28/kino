/**
 * Someone from a title's cast: their photo and biography, and what they're in
 * that's in this Kino.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useNav } from '../../App';
import { absolute, api, type Item, type Person } from '../api';
import { Focusable } from '../components/Focusable';
import { Loading, Problem, Row, RowScroller } from '../components/ui';
import { colors, edge, s, type } from '../theme';

export function PersonScreen({ id }: { id: number }) {
  const nav = useNav();
  const [person, setPerson] = useState<Person | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.person(id).then(setPerson, problem => setError(problem.message));
  }, [id]);
  useEffect(load, [load]);
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);

  if (error) return <Problem message={error} onRetry={load} />;
  if (!person) return <Loading />;
  const facts = [person.birthDate ? `Born ${person.birthDate}` : null, person.birthplace].filter(Boolean).join(' · ');
  return (
    <View style={styles.screen}>
      <RowScroller>
        <View style={styles.head}>
          {person.photo ? <Image source={{ uri: absolute(person.photo) }} style={styles.photo} resizeMethod="resize" /> : <View style={[styles.photo, styles.initials]}><Text style={type.title}>{initials(person.name)}</Text></View>}
          <View style={{ flex: 1, marginLeft: s(24) }}>
            <Text style={type.hero} numberOfLines={1}>{person.name}</Text>
            {facts ? <Text style={[type.small, { color: colors.soft, marginTop: s(6) }]}>{facts}</Text> : null}
            {person.bio ? <Text style={[type.body, { marginTop: s(10), maxWidth: s(560) }]} numberOfLines={7}>{person.bio}</Text> : null}
            {/* Something to land on, so the remote can reach this part when coming back up. */}
            <Focusable preferred grow={false} onPress={() => nav.pop()} style={styles.back} focusedStyle={{ backgroundColor: colors.text }}>
              {focused => <Text style={[styles.backText, focused && { color: colors.background }]}>‹ Back</Text>}
            </Focusable>
          </View>
        </View>
        <Row title={`In your library (${person.inLibrary.length})`} items={person.inLibrary} onOpen={open} />
      </RowScroller>
    </View>
  );
}

export function initials(name: string): string {
  return name.split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase();
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  head: { flexDirection: 'row', paddingHorizontal: edge.horizontal, paddingTop: s(50), paddingBottom: s(24) },
  photo: { width: s(140), height: s(140), borderRadius: s(70), backgroundColor: colors.surface },
  initials: { alignItems: 'center', justifyContent: 'center' },
  back: { alignSelf: 'flex-start', marginTop: s(16), paddingHorizontal: s(14), paddingVertical: s(6), borderRadius: s(14), backgroundColor: colors.surface },
  backText: { color: colors.text, fontSize: s(12), fontWeight: '700' },
});
