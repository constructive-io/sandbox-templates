import type { GraphQLSDKConfigTarget } from '@constructive-io/graphql-codegen';
import { createEndpointRegistry } from '@constructive-io/graphql-codegen/endpoint-registry';

import { resolveBuildEndpoints } from './endpoints-source';

// Typed SDKs for the two planes the app talks to:
//   auth  users, emails, sign-in        → src/graphql/sdk/auth
//   app   the database's own tables     → src/graphql/sdk/app
//
// The endpoints come from the project store and the app's network context in the
// shared store, read at config load. CODEGEN_{AUTH,APP}_SCHEMA_FILE generates from a
// saved SDL file instead, with no server (CI uses this). `endpoints: true` on
// auth writes the app's typed endpoint reader beside the SDKs.

const endpoints = createEndpointRegistry(['auth', 'app'], resolveBuildEndpoints().data);

function target(name: 'auth' | 'app', output: string): GraphQLSDKConfigTarget {
	const endpoint = endpoints.endpoint(name);
	const schemaFile = process.env[`CODEGEN_${name.toUpperCase()}_SCHEMA_FILE`];
	const endpointOptions = name === 'auth' ? { endpoints: true } : {};
	if (schemaFile) return { schemaFile, output, orm: true, reactQuery: true, ...endpointOptions };
	return { endpoint, output, orm: true, reactQuery: true, ...endpointOptions };
}

const config: Record<string, GraphQLSDKConfigTarget> = {
	auth: target('auth', './src/graphql/sdk/auth'),
	app: target('app', './src/graphql/sdk/app'),
};

export default config;
