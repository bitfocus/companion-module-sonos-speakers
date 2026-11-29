import { generateEslintConfig } from '@companion-module/tools/eslint/config.mjs'

const baseConfig = await generateEslintConfig({
	enableTypescript: true,
})

export default [
	// Coverage reports are generated, not source
	{ ignores: ['coverage/**'] },
	...baseConfig,
	{
		files: ['src/**/__tests__/**/*.ts', 'vitest.config.mjs'],
		rules: {
			// Tests and the test runner config are never published, so importing dev dependencies is expected
			'n/no-unpublished-import': 'off',
		},
	},
]
