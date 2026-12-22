import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

import { resolveBuildEndpoints } from './endpoints-source.ts';

const SHELL_STATIC_ROUTES = [
	'/access',
	'/account',
	'/sign-in',
	'/sign-up',
	'/check-email',
	'/verify-email',
	'/forgot-password',
	'/reset-password',
	'/register',
	'/login',
];

function readGeneratedStaticRoutes(root: string): string[] {
	const routes = new Set<string>(SHELL_STATIC_ROUTES);
	const generatedPath = path.join(root, 'src', 'routes.generated.tsx');
	if (existsSync(generatedPath)) {
		const content = readFileSync(generatedPath, 'utf8');
		const match = /STATIC_ROUTES[^=]*=\s*\[([\s\S]*?)\]/.exec(content);
		if (match) {
			for (const token of match[1].matchAll(/['"](\/[a-zA-Z0-9/_-]*)['"]/g)) {
				if (token[1] && token[1] !== '/') routes.add(token[1]);
			}
		}
	}
	// The hand-written pages, `path: '/<slug>'` in `customPages`.
	const customPath = path.join(root, 'src', 'routes.custom.tsx');
	if (existsSync(customPath)) {
		for (const token of readFileSync(customPath, 'utf8').matchAll(/\bpath:\s*['"](\/[a-zA-Z0-9/_-]*)['"]/g)) {
			if (token[1] && token[1] !== '/') routes.add(token[1]);
		}
	}
	return [...routes].sort();
}

/**
 * Writes per-route `<route>/index.html` and `404.html` copies of the built SPA
 * entry into `dist/`, so every static route (including `/<resource>/` and
 * `/<resource>/view/`) responds with HTTP 200 on Constructive static hosting.
 */
function constructiveStaticRoutesPlugin(root: string): Plugin {
	let outDir = path.join(root, 'dist');
	return {
		name: 'constructive-static-routes',
		apply: 'build',
		configResolved(config) {
			outDir = path.resolve(root, config.build.outDir);
		},
		closeBundle() {
			const indexPath = path.join(outDir, 'index.html');
			if (!existsSync(indexPath)) return;
			const html = readFileSync(indexPath, 'utf8');
			writeFileSync(path.join(outDir, '404.html'), html);
			for (const route of readGeneratedStaticRoutes(root)) {
				const clean = route.replace(/^\/+|\/+$/g, '');
				if (!clean) continue;
				const dest = path.join(outDir, clean, 'index.html');
				mkdirSync(path.dirname(dest), { recursive: true });
				writeFileSync(dest, html);
			}
		},
	};
}

// Resolve endpoints from the shared project store at build/dev config load.
const endpoints = resolveBuildEndpoints();
const rootDir = process.cwd();

export default defineConfig({
	plugins: [react(), tailwindcss(), constructiveStaticRoutesPlugin(rootDir)],
	resolve: {
		alias: {
			'@': path.resolve(rootDir, 'src'),
			'@sdk/auth': path.resolve(rootDir, 'src/graphql/sdk/auth'),
			'@sdk/app': path.resolve(rootDir, 'src/graphql/sdk/app'),
			'@constructive/endpoints-data': endpoints.cachePath,
		},
	},
	server: {
		host: '127.0.0.1',
		// The desktop picks the port and passes it as PORT.
		...(process.env.PORT ? { port: Number(process.env.PORT), strictPort: true } : {}),
		allowedHosts: true,
	},
	build: {
		outDir: 'dist',
		emptyOutDir: true,
	},
});
