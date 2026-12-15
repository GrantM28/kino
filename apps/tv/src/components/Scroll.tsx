/**
 * The app's lists and scrolling views: React Native's own, with the scroll
 * bars off. A TV is driven with a remote, so a scroll bar is only clutter.
 * Lint stops anything importing FlatList or ScrollView from react-native.
 */
import React, { forwardRef } from 'react';
// eslint-disable-next-line no-restricted-imports
import { FlatList as NativeFlatList, ScrollView as NativeScrollView, type ScrollViewProps } from 'react-native';

export class FlatList<T> extends NativeFlatList<T> {
  static defaultProps = { showsVerticalScrollIndicator: false, showsHorizontalScrollIndicator: false };
}

export type ScrollView = NativeScrollView;

export const ScrollView = forwardRef<NativeScrollView, ScrollViewProps & { children?: React.ReactNode }>(function ScrollViewWithoutBars(props, ref) {
  return <NativeScrollView ref={ref} showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} {...props} />;
});
