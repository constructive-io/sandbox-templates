// GraphQL endpoints for the running app, from the endpoints file bundled into
// the build. A file that lacks a target fails the build here, not at the first
// request. The admin endpoint carries memberships, invitations and profiles.

import data from '@constructive/endpoints-data';

import { defineEndpoints } from '@/graphql/sdk/endpoints';

const endpoints = defineEndpoints(data);

export type RuntimeConfig = {
	authEndpoint: string;
	appEndpoint: string;
	adminEndpoint: string;
	storageEndpoint: string;
};

export const runtimeConfig: RuntimeConfig = {
	authEndpoint: endpoints.endpoint('auth'),
	appEndpoint: endpoints.endpoint('app'),
	adminEndpoint: endpoints.one({ tags: ['role:admin'] }).endpoint,
	storageEndpoint: endpoints.one({ tags: ['role:storage'] }).endpoint,
};
