/**
 * The app's building blocks: buttons, cards, rows of cards, text fields and
 * the loading and error states every screen shares.
 */
import React, { Children, forwardRef, memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { FlatList, ScrollView } from './Scroll';
import { absolute, type Item } from '../api';
import { accentColor, colors, edge, s, type } from '../theme';
import { Focusable, RowFocus } from './Focusable';
import { Icon, type IconName } from './Icon';

export function Button({ label, onPress, primary, preferred, disabled, icon }: { label: string; onPress: () => void; primary?: boolean; preferred?: boolean; disabled?: boolean; icon?: IconName }) {
  return (
    <Focusable
      onPress={disabled ? undefined : onPress}
      preferred={preferred}
      style={[styles.button, primary && { backgroundColor: colors.raised }, disabled && { opacity: 0.4 }]}
      focusedStyle={{ backgroundColor: colors.text }}
    >
      {focused => (
        <View style={styles.buttonInner}>
          {icon ? <View style={{ marginRight: s(7) }}><Icon name={icon} size={s(14)} color={focused ? colors.background : colors.text} /></View> : null}
          <Text style={[styles.buttonText, focused && { color: colors.background }]}>{label}</Text>
        </View>
      )}
    </Focusable>
  );
}

/** A round button with just an icon, as in the player; its label shows elsewhere while it's focused. */
export function IconButton({ icon, onPress, onFocus, preferred, on, size = 40, label }: { icon: IconName; onPress: () => void; onFocus?: () => void; preferred?: boolean; on?: boolean; size?: number; label: string }) {
  return (
    <Focusable
      onPress={onPress}
      onFocus={onFocus}
      preferred={preferred}
      accessibilityLabel={label}
      style={[styles.iconButton, { width: s(size), height: s(size), borderRadius: s(size / 2) }, on && { borderColor: colors.soft }]}
      focusedStyle={{ backgroundColor: colors.text, borderColor: colors.text }}
    >
      {focused => <Icon name={icon} size={s(size * 0.48)} color={focused ? colors.background : colors.text} />}
    </Focusable>
  );
}

/**
 * A panel down the right side of the screen, over what's there: menus in the
 * player and on a title's page. Back closes it (the screen handles that).
 */
export function Sheet({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <View style={[styles.sheet, wide && { width: s(400) }]}>
      <Text style={[type.title, { marginBottom: s(12) }]}>{title}</Text>
      {children}
    </View>
  );
}

export type Choice = { key: string; label: string; note?: string; icon?: IconName };

/** A list to pick one from, in a Sheet: the current choice is ticked and focused first. */
export function ChoiceList({ options, chosen, onChoose }: { options: Choice[]; chosen?: string; onChoose: (key: string) => void }) {
  const first = Math.max(0, options.findIndex(option => option.key === chosen));
  return (
    <FlatList
      data={options}
      keyExtractor={option => option.key}
      initialScrollIndex={first > 6 ? first : undefined}
      getItemLayout={(_, index) => ({ length: s(40), offset: s(40) * index, index })}
      renderItem={({ item: option, index }) => (
        <Focusable onPress={() => onChoose(option.key)} preferred={index === first} grow={false} style={styles.choice} focusedStyle={{ backgroundColor: colors.text }}>
          {focused => (
            <View style={styles.choiceInner}>
              <View style={{ width: s(22) }}>
                {option.key === chosen ? <Icon name="check" size={s(14)} color={focused ? colors.background : accentColor()} /> : option.icon ? <Icon name={option.icon} size={s(14)} color={focused ? colors.background : colors.soft} /> : null}
              </View>
              <Text style={[styles.choiceText, focused && { color: colors.background }]} numberOfLines={1}>{option.label}</Text>
              {option.note ? <Text style={[styles.choiceNote, focused && { color: colors.background }]} numberOfLines={1}>{option.note}</Text> : null}
            </View>
          )}
        </Focusable>
      )}
    />
  );
}

export const Field = forwardRef<TextInput, TextInputProps & { label: string }>(function FieldView({ label, style, ...rest }, ref) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.fieldBox}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        ref={ref}
        placeholderTextColor={colors.muted}
        style={[styles.field, focused && { borderColor: accentColor() }, style]}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        autoCapitalize="none"
        autoCorrect={false}
        {...rest}
      />
    </View>
  );
});

export function Loading({ label }: { label?: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={accentColor()} />
      {label ? <Text style={[type.body, { marginTop: s(12) }]}>{label}</Text> : null}
    </View>
  );
}

export function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.center}>
      <Text style={[type.heading, { textAlign: 'center', maxWidth: s(520) }]}>{message}</Text>
      {onRetry ? (
        <View style={{ marginTop: s(20) }}>
          <Button label="Try again" onPress={onRetry} preferred />
        </View>
      ) : null}
    </View>
  );
}

/** How far into a title someone is, as a fraction, for the bar under its card. */
function watchedPart(item: Item): number | null {
  const progress = item.progress;
  if (!progress || progress.watched || !progress.duration || progress.position < 30) return null;
  return Math.min(1, progress.position / progress.duration);
}

export const POSTER_WIDTH = s(104);
export const WIDE_WIDTH = s(200);
/** How much bigger cards are on a kids profile's Home. */
export const BIG = 1.45;

/** A title as a poster, or as a wide still for episodes and Continue watching. */
export function Card({ item, wide, big, onPress, onFocus, preferred, caption: shown }: { item: Item; wide?: boolean; big?: boolean; onPress: () => void; onFocus?: () => void; preferred?: boolean; caption?: string }) {
  const image = wide ? item.backdrop ?? item.poster : item.poster ?? item.backdrop;
  const width = Math.round((wide ? WIDE_WIDTH : POSTER_WIDTH) * (big ? BIG : 1));
  const height = wide ? Math.round(width * 9 / 16) : Math.round(width * 1.5);
  const part = watchedPart(item);
  const caption = shown ?? (item.kind === 'episode' && wide
    ? `${item.showTitle ?? ''} · S${item.season} E${item.episode}`
    : item.title);
  return (
    <View style={{ width, marginRight: s(14) }}>
      <Focusable
        onPress={onPress}
        onFocus={onFocus}
        preferred={preferred}
        style={[styles.card, { width, height }]}
        focusedStyle={{ borderColor: colors.text }}
      >
        {/* resizeMethod: decode artwork at the card's size, not the full-size file the server keeps. */}
        {image ? <Image source={{ uri: absolute(image) }} style={StyleSheet.absoluteFill} resizeMode="cover" resizeMethod="resize" fadeDuration={120} /> : (
          <View style={styles.cardBlank}>
            <Text style={[type.small, { textAlign: 'center', color: colors.soft }]} numberOfLines={3}>{item.title}</Text>
          </View>
        )}
        {part !== null ? (
          <View style={styles.track}>
            <View style={[styles.trackFill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} />
          </View>
        ) : null}
        {item.progress?.watched && item.kind !== 'show' ? <View style={[styles.watched, { backgroundColor: accentColor() }]}><Text style={styles.watchedMark}>✓</Text></View> : null}
        {item.newEpisodes ? <View style={[styles.newDot, { backgroundColor: accentColor() }]} /> : null}
        {item.kind === 'show' && item.unwatched ? <View style={[styles.watched, { backgroundColor: accentColor() }]}><Text style={styles.watchedMark}>{item.unwatched}</Text></View> : null}
      </Focusable>
      <Text style={styles.caption} numberOfLines={1}>{caption}</Text>
    </View>
  );
}

/**
 * A card in a row or grid. Memoised, with the item passed to stable callbacks,
 * so moving focus re-renders the two cards involved and nothing else.
 */
export const ItemCard = memo(function ItemCardView({ item, wide, big, onOpen, onFocusItem }: { item: Item; wide?: boolean; big?: boolean; onOpen: (item: Item) => void; onFocusItem?: (item: Item) => void }) {
  return <Card item={item} wide={wide} big={big} onPress={() => onOpen(item)} onFocus={onFocusItem ? () => onFocusItem(item) : undefined} />;
});

const itemKey = (item: Item) => String(item.id);

export const Row = memo(function RowView({ title, note, items, wide, big, onOpen, onFocusItem, more }: { title: string; note?: string; items: Item[]; wide?: boolean; big?: boolean; onOpen: (item: Item) => void; onFocusItem?: (item: Item) => void; more?: { label: string; onPress: () => void } }) {
  const renderItem = useCallback(({ item }: { item: Item }) => <ItemCard item={item} wide={wide} big={big} onOpen={onOpen} onFocusItem={onFocusItem} />, [wide, big, onOpen, onFocusItem]);
  // Every card in a row is the same width, so the list never has to measure one to know where it goes.
  const getItemLayout = useCallback((_: unknown, index: number) => {
    const length = Math.round((wide ? WIDE_WIDTH : POSTER_WIDTH) * (big ? BIG : 1)) + s(14);
    return { length, offset: edge.horizontal + length * index, index };
  }, [wide, big]);
  if (!items.length) return null;
  return (
    <View style={{ marginBottom: s(18) }}>
      <Text style={[type.heading, { marginLeft: edge.horizontal, marginBottom: note ? s(2) : s(8) }]}>{title}</Text>
      {note ? <Text style={[type.small, { marginLeft: edge.horizontal, marginBottom: s(6) }]}>{note}</Text> : null}
      <FlatList
        horizontal
        data={items}
        keyExtractor={itemKey}
        renderItem={renderItem}
        getItemLayout={getItemLayout}
        contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingVertical: s(8) }}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={5}
        removeClippedSubviews={false}
        ListFooterComponent={more ? (
          <Focusable onPress={more.onPress} style={[styles.more, wide ? { width: WIDE_WIDTH * 0.6, height: Math.round(WIDE_WIDTH * 9 / 16) } : { width: POSTER_WIDTH, height: Math.round(POSTER_WIDTH * 1.5) }]} focusedStyle={{ borderColor: colors.text }}>
            <Text style={[type.heading, { textAlign: 'center' }]}>{more.label}</Text>
          </Focusable>
        ) : null}
      />
    </View>
  );
});

/**
 * A vertical list of rows that keeps the focused row whole: when focus moves
 * to another row, the list scrolls so that row sits at the top. (Android on
 * its own scrolls only as far as the focused card, which cuts rows in half.)
 */
export function RowScroller({ children, bottom = s(40) }: { children: ReactNode; bottom?: number }) {
  const scroll = useRef<ScrollView>(null);
  const tops = useRef<number[]>([]);
  const current = useRef(-1);
  const slots = Children.toArray(children).filter(Boolean);
  const focusers = useMemo(() => slots.map((_, index) => () => {
    if (current.current === index) return;
    current.current = index;
    // The first row (or a title's header) scrolls the list back to the very top.
    const y = index === 0 ? 0 : Math.max(0, (tops.current[index] ?? 0) - s(6));
    scroll.current?.scrollTo({ y, animated: true });
  }), [slots.length]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: bottom }}>
      {slots.map((child, index) => (
        <View key={index} onLayout={event => { tops.current[index] = event.nativeEvent.layout.y; }}>
          <RowFocus.Provider value={focusers[index] ?? (() => {})}>{child}</RowFocus.Provider>
        </View>
      ))}
    </ScrollView>
  );
}

export function AvatarBadge({ color, emoji, name, size = 40 }: { color: string; emoji: string | null; name: string; size?: number }) {
  return (
    <View style={{ width: s(size), height: s(size), borderRadius: s(size / 2), backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: s(size * 0.48), color: '#fff', fontWeight: '700' }}>{emoji ?? name.slice(0, 1).toUpperCase()}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    paddingHorizontal: s(18),
    paddingVertical: s(9),
    borderRadius: s(6),
    backgroundColor: colors.surface,
    marginRight: s(12),
    borderWidth: s(1),
    borderColor: 'transparent',
  },
  buttonText: { color: colors.text, fontSize: s(13), fontWeight: '700' },
  buttonInner: { flexDirection: 'row', alignItems: 'center' },
  iconButton: { alignItems: 'center', justifyContent: 'center', marginRight: s(10), backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: s(1.5), borderColor: 'transparent' },
  sheet: { position: 'absolute', top: 0, bottom: 0, right: 0, width: s(320), backgroundColor: 'rgba(15,15,17,0.97)', paddingHorizontal: s(20), paddingTop: edge.vertical, paddingBottom: s(16), zIndex: 10, elevation: 10 },
  choice: { height: s(36), justifyContent: 'center', paddingHorizontal: s(10), borderRadius: s(6), marginBottom: s(4) },
  choiceInner: { flexDirection: 'row', alignItems: 'center' },
  choiceText: { color: colors.text, fontSize: s(13), flexShrink: 1 },
  choiceNote: { color: colors.muted, fontSize: s(11), marginLeft: 'auto', paddingLeft: s(10) },
  fieldBox: { marginBottom: s(14), width: s(420) },
  fieldLabel: { ...type.small, marginBottom: s(5), color: colors.soft },
  field: {
    backgroundColor: colors.surface,
    color: colors.text,
    fontSize: s(14),
    paddingHorizontal: s(12),
    paddingVertical: s(8),
    borderRadius: s(6),
    borderWidth: s(2),
    borderColor: colors.raised,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: s(40) },
  card: {
    borderRadius: s(6),
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderWidth: s(2),
    borderColor: 'transparent',
  },
  more: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: s(2), borderColor: 'transparent', borderRadius: s(6) },
  cardBlank: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: s(8) },
  caption: { ...type.small, color: colors.soft, marginTop: s(6) },
  track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: s(3), backgroundColor: 'rgba(0,0,0,0.6)' },
  trackFill: { height: '100%' },
  newDot: { position: 'absolute', top: s(8), left: s(8), width: s(12), height: s(12), borderRadius: s(6), borderWidth: s(2), borderColor: colors.background },
  watched: { position: 'absolute', top: s(5), right: s(5), minWidth: s(16), height: s(16), borderRadius: s(8), alignItems: 'center', justifyContent: 'center', paddingHorizontal: s(3) },
  watchedMark: { color: '#000', fontSize: s(9), fontWeight: '800' },
});

/** Stops of an eased fade, so it has no visible edge where it ends. */
const FADE_STOPS = [[1, 0], [0.86, 12], [0.62, 28], [0.38, 46], [0.18, 64], [0.06, 82], [0, 100]]
  .map(([alpha, at]) => `rgba(11, 11, 12, ${alpha}) ${at}%`)
  .join(', ');

/** A smooth fade into the background colour: from the left edge, or up from the bottom. */
export function Fade({ from, style }: { from: 'left' | 'bottom'; style?: object }) {
  return (
    <View
      pointerEvents="none"
      style={[{ position: 'absolute', experimental_backgroundImage: `linear-gradient(${from === 'left' ? 'to right' : 'to top'}, ${FADE_STOPS})` }, style]}
    />
  );
}
