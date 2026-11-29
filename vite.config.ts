/// <reference types="vitest" />

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type PluginOption } from 'vite';
import { coverageConfigDefaults } from 'vitest/config';

const path = fileURLToPath(new URL('package.json', import.meta.url));
const pkg = JSON.parse(readFileSync(path, 'utf8'));

const changelogPath = fileURLToPath(new URL('CHANGELOG.md', import.meta.url));
const changelog = readFileSync(changelogPath, 'utf8');

export default defineConfig((env) => {
	const plugins: PluginOption[] = [
		sveltekit({
			preprocess: vitePreprocess(),
			compilerOptions: {
				warningFilter: (warning) => {
					// Seeding state with an initial value is very common, so this warning is just annoying.
					// I'd rather not put `untrack(() => INITIAL)` everywhere at the moment, but
					// this filtering does not make IDE warnings go away, so maybe I will one day...
					return warning.code !== 'state_referenced_locally';
				},
			},
			adapter: adapter({
				// Where the final node build that uses the vite build goes.
				// This is the code that gets deployed to prod.
				out: 'dist',
			}),
			files: {
				hooks: {
					server: 'src/lib/server/hooks.server.ts',
				},
			},
			version: { name: pkg.version },
			// Where the optimized vite build output goes.
			outDir: 'build',
		}),
	];

	// When running `vite dev`
	if (env.command === 'serve') {
		// Useful to test certain APIs like `navigator.share` which are only available on HTTPS.
		// Running `pnpm run start:https` will automatically use this flag
		if (process.env.DEV_HTTPS) {
			plugins.push(basicSsl());
		}
	}

	if (env.mode === 'test') {
		// Prevent tests reaching the real Clash of Clans API.
		// If any tests need a token for testing purposes they pass one in themselves, but should generally aim to disable the API with other means (e.g. via options).
		process.env.COC_API_TOKEN = '';
		// Likewise for YouTube
		process.env.YOUTUBE_API_KEY = '';
	}

	return {
		test: {
			include: ['tests/app/**/*.ts'],
			globalSetup: ['tests/globalSetup.ts'],
			coverage: {
				exclude: ['build/**', 'scripts/**', 'discord/**', 'svelte.config.js', ...coverageConfigDefaults.exclude],
			},
			fileParallelism: false,
		},
		plugins,
		define: {
			__CHANGELOG__: JSON.stringify(changelog),
		},
	};
});
