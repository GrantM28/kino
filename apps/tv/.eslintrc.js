module.exports = {
  root: true,
  extends: '@react-native',
  rules: {
    // Small one-off layout styles read better where they're used.
    'react-native/no-inline-styles': 'off',
    // Lists come from src/components/Scroll, which turns scroll bars off: a TV shows none.
    'no-restricted-imports': ['error', {
      paths: [{
        name: 'react-native',
        importNames: ['FlatList', 'ScrollView', 'SectionList', 'VirtualizedList'],
        message: 'Use FlatList and ScrollView from src/components/Scroll: they hide scroll bars.',
      }],
    }],
  },
};
