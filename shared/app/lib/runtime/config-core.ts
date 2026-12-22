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
