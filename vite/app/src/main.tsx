import './index.css';

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Outlet, Route, Routes } from 'react-router';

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
import { resourceRoutes } from '@/routes.generated';

function AppLayoutRoute() {
	return (
		<AppLayout>
			<Outlet />
		</AppLayout>
	);
}

function AuthLayoutRoute() {
	return (
		<AuthGroupLayout>
			<Outlet />
		</AuthGroupLayout>
	);
}

function App() {
	return (
		<AppErrorBoundary fullScreen>
			<Providers>
				<BrowserRouter>
					<Routes>
						<Route element={<AuthLayoutRoute />}>
							<Route path='sign-in' element={<SignInPage />} />
							<Route path='sign-up' element={<SignUpPage />} />
							<Route path='check-email' element={<CheckEmailPage />} />
							<Route path='verify-email' element={<VerifyEmailPage />} />
							<Route path='forgot-password' element={<ForgotPasswordPage />} />
							<Route path='reset-password' element={<ResetPasswordPage />} />
							<Route path='register' element={<RegisterPage />} />
						</Route>
						<Route path='login' element={<LoginPage />} />
						{/* With a workspace switcher, every signed-in page lives under the organization it
						    shows (`/:orgId/deals`). A path without one, `/` included, renders the layout
						    alone, which sends it to the last organization the user had. */}
						{orgRouted ? <Route index element={<AppLayoutRoute />} /> : null}
						<Route path={orgRouted ? ':orgId' : undefined} element={<AppLayoutRoute />}>
							<Route index element={<DashboardPage />} />
							<Route path='access' element={<AccessPage />} />
							<Route path='account' element={<AccountPage />} />
							{resourceRoutes}
							{orgRouted ? <Route path='*' element={<NotFoundPage />} /> : null}
						</Route>
						<Route path='*' element={<NotFoundPage />} />
					</Routes>
				</BrowserRouter>
			</Providers>
		</AppErrorBoundary>
	);
}

createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		<App />
	</React.StrictMode>,
);
