import type { GraphQLSDKConfigTarget } from '@constructive-io/graphql-codegen';

import { endpointTarget, readEndpointsFile } from './endpoints-file';

// Typed SDKs for the two planes the app talks to:
//   auth  users, emails, sign-in        → src/graphql/sdk/auth
//   app   the database's own tables     → src/graphql/sdk/app
//
// The endpoints come from .constructive/endpoints/<env>.json, written when the
// database is bound. CODEGEN_{AUTH,APP}_SCHEMA_FILE generates from a saved SDL
// file instead, with no server (CI uses this). `endpoints: true` on auth writes
// the app's typed endpoint reader beside the SDKs.

const file = readEndpointsFile();

function target(name: 'auth' | 'app', output: string): GraphQLSDKConfigTarget {
	const endpoint = endpointTarget(file, name);
	const schemaFile = process.env[`CODEGEN_${name.toUpperCase()}_SCHEMA_FILE`];
	const endpoints = name === 'auth' ? { endpoints: true } : {};
	if (schemaFile) return { schemaFile, output, orm: true, reactQuery: true, ...endpoints };
	return { endpoint, output, orm: true, reactQuery: true, ...endpoints };
}

const config: Record<string, GraphQLSDKConfigTarget> = {
	auth: target('auth', './src/graphql/sdk/auth'),
	app: target('app', './src/graphql/sdk/app'),
};

export default config;
