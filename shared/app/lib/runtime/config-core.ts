export type RuntimeConfig = {
	authEndpoint: string;
	appEndpoint: string;
	adminEndpoint: string;
	storageEndpoint: string;
};

type RuntimeEndpoints = {
	endpoint(target: 'auth' | 'app'): string;
	one(query: { name: 'admin' | 'storage' }): { endpoint: string };
};

export function runtimeConfigFromEndpoints(endpoints: RuntimeEndpoints): RuntimeConfig {
	return {
		authEndpoint: endpoints.endpoint('auth'),
		appEndpoint: endpoints.endpoint('app'),
		adminEndpoint: endpoints.one({ name: 'admin' }).endpoint,
		storageEndpoint: endpoints.one({ name: 'storage' }).endpoint,
	};
}
