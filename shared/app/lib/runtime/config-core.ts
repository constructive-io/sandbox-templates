export type RuntimeConfig = {
	authEndpoint: string;
	appEndpoint: string;
	adminEndpoint: string;
	storageEndpoint: string;
	agenticEndpoint: string;
};

type RuntimeEndpoints = {
	endpoint(target: 'auth' | 'app'): string;
	one(query: { name: 'admin' | 'storage' }): { endpoint: string };
	filter?: (query?: { name?: string }) => Array<{ endpoint: string }>;
};

export function runtimeConfigFromEndpoints(endpoints: RuntimeEndpoints): RuntimeConfig {
	const appEndpoint = endpoints.endpoint('app');
	const explicitAgentic = endpoints.filter?.({ name: 'agentic' })[0]?.endpoint;
	return {
		authEndpoint: endpoints.endpoint('auth'),
		appEndpoint,
		adminEndpoint: endpoints.one({ name: 'admin' }).endpoint,
		storageEndpoint: endpoints.one({ name: 'storage' }).endpoint,
		agenticEndpoint: (explicitAgentic ?? appEndpoint.replace(/\/graphql\/?$/, '')).replace(/\/+$/, ''),
	};
}

/**
 * The database id the build writes beside the endpoint data (`metadata.databaseId` in the
 * `@constructive/endpoints-data` cache). Returns null instead of throwing when the data has no
 * usable metadata, so the app can omit the pointer rather than invent a database id.
 */
export function endpointDatabaseId(data: unknown): string | null {
	if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
	const metadata = (data as { metadata?: unknown }).metadata;
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
	const databaseId = (metadata as { databaseId?: unknown }).databaseId;
	if (typeof databaseId !== 'string') return null;
	const trimmed = databaseId.trim();
	return trimmed.length > 0 ? trimmed : null;
}
