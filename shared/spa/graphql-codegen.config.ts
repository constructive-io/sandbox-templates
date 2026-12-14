import type { GraphQLSDKConfigTarget } from '@constructive-io/graphql-codegen';

import { resolveBuildEndpoints } from './endpoints-source';

// Typed SDKs for the two planes the app talks to:
//   auth  users, emails, sign-in        → src/graphql/sdk/auth
//   app   the database's own tables     → src/graphql/sdk/app
//
// The endpoints come from the project entry in the shared store, read at config
// load. CODEGEN_{AUTH,APP}_SCHEMA_FILE generates from a saved SDL file instead,
// with no server (CI uses this). The app owns its endpoint reader
// (`src/lib/runtime/endpoints.ts`), so codegen writes only the SDKs.

const endpoints = resolveBuildEndpoints().data;

function target(name: 'auth' | 'app', output: string): GraphQLSDKConfigTarget {
	const endpoint = endpoints.targets[name].endpoint;
	const schemaFile = process.env[`CODEGEN_${name.toUpperCase()}_SCHEMA_FILE`];
	if (schemaFile) return { schemaFile, output, orm: true, reactQuery: true };
	return { endpoint, output, orm: true, reactQuery: true };
}

const config: Record<string, GraphQLSDKConfigTarget> = {
	auth: target('auth', './src/graphql/sdk/auth'),
	app: target('app', './src/graphql/sdk/app'),
};

export default config;
