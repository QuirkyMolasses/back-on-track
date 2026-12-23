import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'node_modules/**',
      'playwright-report/**',
      'test-results/**',
      'coverage/**',
      '.wrangler/**',
      '.test-artifacts/**',
      '.test-auth/**',
      'supabase/.temp/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: { ...hooks.configs.recommended.rules },
  },
  // The teams' access rules, checked before anything runs. The clients they
  // are built with enforce them at run time.
  {
    files: [
      'apps/web/src/teams/internal-team.ts',
      'apps/worker/src/teams/local.ts',
      'packages/domain/src/internal-team.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/external*', '**/*external'],
              message: 'The internal team must not reach external models.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'apps/web/src/teams/external-*.ts',
      'apps/worker/src/teams/external.ts',
      'packages/domain/src/external-*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/agent-memory',
                '**/assistant-store',
                '**/assistant-api',
                '**/course-context',
                '**/private-vault*',
                '**/private-content*',
                '**/internal-team',
              ],
              message: 'The external team must not reach local memory.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
    },
  },
);
