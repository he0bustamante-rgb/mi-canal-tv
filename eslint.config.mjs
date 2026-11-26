import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'data/**/*', 'node_modules/**/*', 'panel/dist/**/*', 'engine/dist/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
