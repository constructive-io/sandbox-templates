import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

import { ENDPOINTS_CACHE_FILE, resolveBuildEndpoints } from './endpoints-source';

// Build output, dependencies, and files that a build or a type-check rewrites.
const NOT_SOURCES = new Set(['node_modules', '.next', 'out', '.git', 'next-env.d.ts', 'tsconfig.tsbuildinfo']);

/** A hash of every source file of the app, by path and content digest. */
function sourceHash(root: string): string {
	const hash = createHash('sha256');
	const walk = (dir: string) => {
		const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const file = path.join(dir, entry.name);
			const relative = path.relative(root, file);
			if (NOT_SOURCES.has(relative)) continue;
			if (entry.isDirectory()) walk(file);
			else if (entry.isFile()) hash.update(relative).update('\0').update(createHash('sha256').update(readFileSync(file)).digest());
		}
	};
	walk(root);
	return hash.digest('hex').slice(0, 20);
}

// The endpoints the project store and network context resolve, written to build output for the app to import.
const endpoints = resolveBuildEndpoints();

const nextConfig: NextConfig = {
	// The app ships as a static single-page app: `next build` writes `out/`, which the
	// desktop's Deploy uploads to a static site. So no route renders on a server; a
	// record page reads its id from the query string (`/<resource>/view/?id=`).
	output: 'export',
	// Every route is a folder with an index.html, which any static host serves.
	trailingSlash: true,
	// A static host runs no image optimizer.
	images: { unoptimized: true },
	// Next writes the build id into most files of `out/`, so a random one makes a redeploy of
	// an unchanged app upload most files again.
	generateBuildId: () => sourceHash(process.cwd()),
	// The desktop's Preview may open the dev server on 127.0.0.1 rather than localhost.
	allowedDevOrigins: ['127.0.0.1', 'localhost'],
	// AGENTS.md is curated for this app; keep `next dev` from rewriting it.
	agentRules: false,
	// The app runs inside the desktop's Preview; keep the dev overlay badge out of it.
	devIndicators: false,
	// The endpoints are build output, resolved from the shared store at config load. Turbopack
	// resolves files under `node_modules` but not an absolute alias, so it gets a root-relative path.
	webpack(config) {
		config.resolve = {
			...config.resolve,
			alias: { ...config.resolve?.alias, '@constructive/endpoints-data': endpoints.cachePath },
		};
		return config;
	},
	turbopack: {
		resolveAlias: { '@constructive/endpoints-data': `./${ENDPOINTS_CACHE_FILE}` },
	},
};

export default nextConfig;
