import type { RouteComponent } from '@tanstack/react-router';

export type CustomPage = { path: string; component: RouteComponent };

/**
 * Your pages inside the signed-in shell, each with a `customNav` entry in
 * `src/config/nav.ts`. Write each path as a string literal (`'/upcoming'`):
 * the build and the desktop read the paths from this file.
 */
export const customPages: CustomPage[] = [];
