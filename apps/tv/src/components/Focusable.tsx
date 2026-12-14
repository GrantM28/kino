/**
 * Something the remote can move to and press. It grows a little and gets an
 * outline while focused, and tells its screen it was focused last so the
 * screen can put focus back there when you come back to it.
 */
import React, { createContext, forwardRef, useContext, useRef, useState, type ReactNode } from 'react';
import { Pressable, type PressableProps, type StyleProp, type View, type ViewStyle } from 'react-native';
import { s } from '../theme';

/** The last focused thing on a screen; set by every Focusable inside it. */
export const FocusMemory = createContext<{ current: View | null }>({ current: null });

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
  const own = useRef<View | null>(null);
  return (
    <Pressable
      ref={node => {
        own.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      hasTVPreferredFocus={preferred}
      onFocus={event => {
        setFocused(true);
        memory.current = own.current;
        onFocus?.(event);
      }}
      onBlur={event => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={[style, focused && focusedStyle, focused && grow && { transform: [{ scale: 1.06 }] }]}
      {...rest}
    >
      {typeof children === 'function' ? children(focused) : children}
    </Pressable>
  );
});

export const outline = (color: string): ViewStyle => ({ borderColor: color, borderWidth: s(2) });
