import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['src/**/*.spec.ts'],
		environment: 'node',
		coverage: {
			provider: 'v8',
			include: ['src/**/*.ts'],
			// Type declarations only
			exclude: ['src/**/__tests__/**', 'src/types.ts'],
			reporter: ['text'],
		},
	},
})
