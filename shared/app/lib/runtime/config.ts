// GraphQL endpoints for the running app, from the endpoints file bundled into
// the build. A file that lacks a target fails the build here, not at the first
// request. The admin endpoint carries memberships, invitations and profiles.

import data from '@constructive/endpoints-data';

import { runtimeConfigFromEndpoints } from './config-core';
import { defineEndpoints } from './endpoints';

const endpoints = defineEndpoints(data);

export type { RuntimeConfig } from './config-core';

export const runtimeConfig = runtimeConfigFromEndpoints(endpoints);
