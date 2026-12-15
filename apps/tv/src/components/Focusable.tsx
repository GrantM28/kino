/**
 * Something the remote can move to and press. It grows a little and gets an
 * outline while focused, and tells its screen it was focused last so the
 * screen can put focus back there when you come back to it.
 */
import React, { createContext, forwardRef, useContext, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Pressable, type PressableProps, type StyleProp, type View, type ViewStyle } from 'react-native';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
import { motionReduced, s } from '../theme';

/** The last focused thing on a screen; set by every Focusable inside it. */
export const FocusMemory = createContext<{ current: View | null }>({ current: null });

/** Set by a RowScroller's slot: called when anything in that row gets focus, so the list can bring the row into view. */
export const RowFocus = createContext<() => void>(() => {});

type Props = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  focusedStyle?: StyleProp<ViewStyle>;
  /** Grows on focus; off for wide rows like list entries. */
  grow?: boolean;
  preferred?: boolean;
  children: ReactNode | ((focused: boolean) => ReactNode);
};

export const Focusable = forwardRef<View, Props>(function FocusableView({ style, focusedStyle, grow = true, preferred, children, onFocus, onBlur, ...rest }, ref) {
  const [focused, setFocused] = useState(false);
  const memory = useContext(FocusMemory);
  const rowFocus = useContext(RowFocus);
  const own = useRef<View | null>(null);
  const scale = useRef(new Animated.Value(1)).current;
  // Growing on focus eases in on the native thread, so it stays smooth while the JavaScript side is busy.
  const growTo = (value: number) => {
    if (!grow) return;
    if (motionReduced()) return scale.setValue(1);
    Animated.timing(scale, { toValue: value, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  };
  return (
    <AnimatedPressable
      ref={(node: View | null) => {
        own.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      hasTVPreferredFocus={preferred}
      onFocus={event => {
        setFocused(true);
        growTo(1.06);
        memory.current = own.current;
        rowFocus();
        onFocus?.(event);
      }}
      onBlur={event => {
        setFocused(false);
        growTo(1);
        onBlur?.(event);
      }}
      style={[style, focused && focusedStyle, grow && { transform: [{ scale }] }]}
      {...rest}
    >
      {typeof children === 'function' ? children(focused) : children}
    </AnimatedPressable>
  );
});

export const outline = (color: string): ViewStyle => ({ borderColor: color, borderWidth: s(2) });
