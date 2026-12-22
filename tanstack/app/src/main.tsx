import './index.css';

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { type AnyRoute, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';

import { AppErrorBoundary } from '@/components/error-boundary';
import { Providers } from '@/components/providers';
import { orgRouted } from '@/components/router-adapter';
import { AppLayout } from '@/layouts/app-layout';
import { AuthGroupLayout } from '@/layouts/auth-layout';
import AccessPage from '@/pages/access';
import AccountPage from '@/pages/account';
import CheckEmailPage from '@/pages/check-email';
import DashboardPage from '@/pages/dashboard';
import ForgotPasswordPage from '@/pages/forgot-password';
import LoginPage from '@/pages/login';
import NotFoundPage from '@/pages/not-found';
import RegisterPage from '@/pages/register';
import ResetPasswordPage from '@/pages/reset-password';
import SignInPage from '@/pages/sign-in';
import SignUpPage from '@/pages/sign-up';
import VerifyEmailPage from '@/pages/verify-email';
import { customPages } from '@/routes.custom';
import { createResourceRoutes } from '@/routes.generated';

const rootRoute = createRootRoute({
	component: () => (
		<AppErrorBoundary fullScreen>
			<Providers>
				<Outlet />
			</Providers>
		</AppErrorBoundary>
	),
	notFoundComponent: NotFoundPage,
});

const authLayoutRoute = createRoute({
	getParentRoute: () => rootRoute,
	id: 'auth-layout',
	component: () => (
		<AuthGroupLayout>
			<Outlet />
		</AuthGroupLayout>
	),
});

const signInRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/sign-in', component: SignInPage });
const signUpRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/sign-up', component: SignUpPage });
const checkEmailRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/check-email', component: CheckEmailPage });
const verifyEmailRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/verify-email', component: VerifyEmailPage });
const forgotPasswordRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/forgot-password', component: ForgotPasswordPage });
const resetPasswordRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/reset-password', component: ResetPasswordPage });
const registerRoute = createRoute({ getParentRoute: () => authLayoutRoute, path: '/register', component: RegisterPage });

const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage });

const AppLayoutOutlet = () => (
	<AppLayout>
		<Outlet />
	</AppLayout>
);

// With a workspace switcher, every signed-in page lives under the organization it shows
// (`/$orgId/deals`). A path without one, `/` included, renders the layout alone, which
// sends it to the last organization the user had; a page missing under an organization
// shows inside the shell.
const appLayoutRoute: AnyRoute = orgRouted
	? createRoute({ getParentRoute: () => rootRoute, path: '$orgId', component: AppLayoutOutlet, notFoundComponent: NotFoundPage })
	: createRoute({ getParentRoute: () => rootRoute, id: 'app-layout', component: AppLayoutOutlet });
const orgRedirectRoutes = orgRouted
	? [createRoute({ getParentRoute: () => rootRoute, path: '/', component: AppLayoutOutlet })]
	: [];

const indexRoute = createRoute({ getParentRoute: () => appLayoutRoute, path: '/', component: DashboardPage });
const accessRoute = createRoute({ getParentRoute: () => appLayoutRoute, path: '/access', component: AccessPage });
const accountRoute = createRoute({ getParentRoute: () => appLayoutRoute, path: '/account', component: AccountPage });
const customRoutes = customPages.map((page) =>
	createRoute({ getParentRoute: () => appLayoutRoute, path: page.path, component: page.component }),
);

const routeTree = rootRoute.addChildren([
	authLayoutRoute.addChildren([
		signInRoute,
		signUpRoute,
		checkEmailRoute,
		verifyEmailRoute,
		forgotPasswordRoute,
		resetPasswordRoute,
		registerRoute,
	]),
	loginRoute,
	...orgRedirectRoutes,
	appLayoutRoute.addChildren([
		indexRoute,
		accessRoute,
		accountRoute,
		...customRoutes,
		...createResourceRoutes(appLayoutRoute),
	]),
]);

const router = createRouter({
	routeTree,
	trailingSlash: 'preserve',
	defaultNotFoundComponent: NotFoundPage,
});

createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		<RouterProvider router={router} />
	</React.StrictMode>,
);
