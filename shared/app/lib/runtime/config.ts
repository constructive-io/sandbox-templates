// GraphQL endpoints for the running app, from the endpoint data the build
// writes. Data that lacks a target fails when the app loads, not at the first
// request. The admin endpoint carries memberships, invitations and profiles.

import data from '@constructive/endpoints-data';

import { endpointDatabaseId, runtimeConfigFromEndpoints } from './config-core';
import { defineEndpoints } from './endpoints';

const endpoints = defineEndpoints(data);

export type { RuntimeConfig } from './config-core';

export const runtimeConfig = runtimeConfigFromEndpoints(endpoints);

/** The database id the build wrote beside the endpoints; null when the cache carries no metadata. */
export const runtimeDatabaseId = endpointDatabaseId(data);
