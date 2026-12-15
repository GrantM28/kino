/**
 * The launch animation, played over Kino while it starts.
 *
 * The Kino logo slides in, the letters of KINO tumble in one by one, and once
 * the first screen is ready behind it the logo pops and grows until it fills
 * the screen, then fades away. The same animation as the first Android TV app.
 */
import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { colors, s } from '../theme';

/** The intro plays in full, and the finished logo holds a moment, before it opens out. */
const INTRO_MS = 3000;
/** If the first screen takes longer than this, the splash gets out of the way anyway. */
const LONGEST_MS = 12000;
const LETTERS = ['K', 'I', 'N', 'O'];
const LOGO = s(110);

const overshoot = (tension: number) => Easing.out(Easing.back(tension));

export function Splash({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const logoX = useRef(new Animated.Value(-s(700))).current;
  const logoScale = useRef(new Animated.Value(1)).current;
  const playOpacity = useRef(new Animated.Value(1)).current;
  const letters = useRef(LETTERS.map(() => new Animated.Value(0))).current;
  const lettersOut = useRef(new Animated.Value(0)).current;
  const curtain = useRef(new Animated.Value(1)).current;
  const [filled, setFilled] = useState(false);
  const [introDone, setIntroDone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [still, setStill] = useState(false);
  const leaving = useRef(false);

  useEffect(() => {
    let cancelled = false;
    // "Remove animations" in the system's accessibility settings skips straight to the end.
    AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
      if (cancelled) return;
      if (reduce) {
        setStill(true);
        logoX.setValue(0);
        letters.forEach(letter => letter.setValue(1));
        setIntroDone(true);
        return;
      }
      Animated.parallel([
        Animated.timing(logoX, { toValue: 0, duration: 1000, easing: overshoot(1), useNativeDriver: true }),
        ...letters.map((letter, index) =>
          Animated.timing(letter, { toValue: 1, duration: 800, delay: 800 + index * 220, easing: overshoot(1.6), useNativeDriver: true })),
      ]).start();
    });
    const intro = setTimeout(() => setIntroDone(true), INTRO_MS);
    const longest = setTimeout(() => setTimedOut(true), LONGEST_MS);
    return () => {
      cancelled = true;
      clearTimeout(intro);
      clearTimeout(longest);
    };
  }, [letters, logoX]);

  useEffect(() => {
    if (!introDone || !(ready || timedOut) || leaving.current) return;
    leaving.current = true;
    if (still) {
      onDone();
      return;
    }
    Animated.parallel([
      // The letters and the play mark get out of the way…
      Animated.timing(lettersOut, { toValue: 1, duration: 300, useNativeDriver: true }),
      Animated.timing(playOpacity, { toValue: 0, duration: 280, useNativeDriver: true }),
      // …the logo pops, then grows until it covers the whole screen…
      Animated.sequence([
        Animated.timing(logoScale, { toValue: 0.86, duration: 220, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(logoScale, { toValue: 22, duration: 900, easing: Easing.in(Easing.poly(2.4)), useNativeDriver: true }),
      ]),
    ]).start(() => {
      // …and the accent-coloured screen fades into Kino.
      setFilled(true);
      Animated.timing(curtain, { toValue: 0, duration: 500, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(onDone);
    });
  }, [introDone, ready, timedOut, still, onDone, curtain, lettersOut, logoScale, playOpacity]);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.screen, { opacity: curtain }, filled && { backgroundColor: colors.accent }]} pointerEvents="auto">
      {!filled ? (
        <View style={styles.row}>
          <Animated.View style={[styles.logo, { transform: [{ translateX: logoX }, { scale: logoScale }] }]}>
            <Animated.View style={[styles.play, { opacity: playOpacity }]} />
          </Animated.View>
          <Animated.View style={[styles.word, { opacity: Animated.subtract(1, lettersOut), transform: [{ translateX: Animated.multiply(lettersOut, s(20)) }] }]}>
            {LETTERS.map((letter, index) => {
              const progress = letters[index];
              return (
                <Animated.View
                  key={letter}
                  style={{
                    opacity: progress.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 1, 1] }),
                    transform: [
                      { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-s(120), 0] }) },
                      { rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ['-220deg', '0deg'] }) },
                    ],
                  }}
                >
                  <Text style={styles.letter}>{letter}</Text>
                </Animated.View>
              );
            })}
          </Animated.View>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center', zIndex: 100, elevation: 100 },
  row: { flexDirection: 'row', alignItems: 'center' },
  logo: { width: LOGO, height: LOGO, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  // The dark play triangle on the logo, as in Kino's icon: a triangle drawn with borders.
  play: {
    width: 0,
    height: 0,
    marginLeft: LOGO * 0.08,
    borderTopWidth: LOGO * 0.22,
    borderBottomWidth: LOGO * 0.22,
    borderLeftWidth: LOGO * 0.345,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: '#0d0f14',
  },
  word: { flexDirection: 'row', marginLeft: s(28) },
  letter: { color: colors.text, fontSize: LOGO * 0.78, fontWeight: '900', includeFontPadding: false },
});
