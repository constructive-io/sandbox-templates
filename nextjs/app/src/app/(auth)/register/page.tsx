'use client';

import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailOpenIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';

import { PendingInvites } from '@/blocks/scope-access/pending-invites';
import { fetchCurrentUser, signIn, signOut, signUp } from '@/lib/auth/auth-api';
import { useSession } from '@/lib/auth/session';
import { AppErrorState } from '@/components/app-error';
import { ScopeHostProvider } from '@/components/scope-features';
import { SignUpPanel } from '@/components/ui/auth-pages';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/workspace-kit';

function OpenApp() {
	const router = useRouter();
	React.useEffect(() => router.replace('/'), [router]);
	return null;
}

function NothingToAccept({ email }: { email: string }) {
	const session = useSession();
	const router = useRouter();
	const queryClient = useQueryClient();
	const { data: user, isPending } = useQuery({
		queryKey: ['current-user', session.userId],
		queryFn: fetchCurrentUser,
	});
	if (isPending) return null;

	const openApp = () => router.replace('/');
	if (!email || !user?.email || email.toLowerCase() === user.email.toLowerCase()) {
		return (
			<EmptyState
				icon={MailOpenIcon}
				title='This invitation was used or has expired'
				action={
					<Button size='sm' onClick={openApp}>
						Open the app
					</Button>
				}
			/>
		);
	}
	return (
		<EmptyState
			icon={MailOpenIcon}
			title='This invitation is for another account'
			description={<span className='[overflow-wrap:anywhere]'>{email}</span>}
			action={
				<div className='flex flex-wrap justify-center gap-2'>
					<Button
						size='sm'
						onClick={async () => {
							await signOut();
							queryClient.clear();
						}}
					>
						Use another account
					</Button>
					<Button size='sm' variant='outline' onClick={openApp}>
						Open the app
					</Button>
				</div>
			}
		/>
	);
}

function Register() {
	const params = useSearchParams();
	const session = useSession();
	const [joined, setJoined] = React.useState(false);
	const [error, setError] = React.useState<unknown>();
	const email = params.get('email') ?? '';

	if (session.status === 'loading') return null;

	if (session.status === 'authenticated') {
		if (error) return <AppErrorState className='w-full' error={error} retry={() => setError(undefined)} />;
		return (
			<ScopeHostProvider>
				<div className='w-full'>
					<PendingInvites
						empty={joined ? <OpenApp /> : <NothingToAccept email={email} />}
						onAccepted={() => setJoined(true)}
						onError={setError}
					/>
				</div>
			</ScopeHostProvider>
		);
	}

	const signInParams = new URLSearchParams({ email, next: `/register?${params}` });
	return (
		<SignUpPanel
			title='Accept your invitation'
			description={null}
			defaultEmail={email}
			links={{ signIn: `/sign-in?${signInParams}` }}
			onSubmit={async (values) => {
				const result = await signUp({ ...values, inviteToken: params.get('invite_token') ?? undefined });
				// An app invitation confirms the address, so the password works at once. Otherwise an email is on its way.
				if (result.ok && (await signIn({ ...values, rememberMe: false })).ok) setJoined(true);
				return result;
			}}
		/>
	);
}

export default function RegisterPage() {
	return (
		<React.Suspense>
			<Register />
		</React.Suspense>
	);
}
