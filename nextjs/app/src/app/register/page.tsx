'use client';

import * as React from 'react';
import { CheckCircle2Icon, MailIcon, UserRoundPlusIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';

import { signUp, submitAppInviteCode, submitOrgInviteCode, type AuthResult } from '@/lib/auth/auth-api';
import { useSession } from '@/lib/auth/session';
import { AuthLayout, EmailInput, PasswordInput } from '@/components/ui/auth-pages';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { appConfig } from '@/config/app';

type InviteType = 'app' | 'org';

function InviteCard({ icon: Icon, title, description, error }: { icon: typeof MailIcon; title: string; description: string; error?: string }) {
	return (
		<Card className='w-full max-w-sm gap-0 border-0 py-0 shadow-card' variant='flat'>
			<CardHeader className='gap-1 px-6 pt-6 pb-4'>
				<div className='mb-3 grid size-9 place-items-center rounded-[10px] bg-primary/10 text-primary ring-1 ring-primary/20 ring-inset'>
					<Icon aria-hidden='true' className='size-4' />
				</div>
				<CardTitle><h1 className='text-lg font-medium tracking-tight'>{title}</h1></CardTitle>
				<CardDescription className='text-pretty text-[13px]'>{description}</CardDescription>
			</CardHeader>
			{error ? <CardContent className='px-6 pb-6'><Alert role='alert' variant='destructive'><AlertDescription>{error}</AlertDescription></Alert></CardContent> : null}
		</Card>
	);
}

function RegisterContent() {
	const router = useRouter();
	const searchParams = useSearchParams();
	const session = useSession();
	const inviteToken = searchParams.get('invite_token') ?? '';
	const email = searchParams.get('email') ?? '';
	const inviteType: InviteType = searchParams.get('type') === 'org' ? 'org' : 'app';
	const [signUpEmail, setSignUpEmail] = React.useState(email);
	const [password, setPassword] = React.useState('');
	const [pending, setPending] = React.useState(false);
	const [result, setResult] = React.useState<AuthResult>();
	const submitted = React.useRef(false);

	React.useEffect(() => {
		if (session.status !== 'authenticated' || submitted.current) return;
		submitted.current = true;
		if (!inviteToken) {
			setResult({ ok: false, message: 'This invitation link is missing its code.' });
			return;
		}
		setPending(true);
		const submit = inviteType === 'org' ? submitOrgInviteCode : submitAppInviteCode;
		void submit(inviteToken).then((next) => {
			setResult(next);
			setPending(false);
		});
	}, [inviteToken, inviteType, session.status]);

	if (session.status === 'loading') return null;
	if (session.status === 'authenticated') {
		if (pending || !result) return <InviteCard icon={MailIcon} title='Accepting invitation' description='Please wait while we add this invitation to your account.' />;
		if (!result.ok) return <InviteCard icon={MailIcon} title='Could not accept invitation' description='The invitation was not accepted.' error={result.message} />;
		return (
			<div className='flex w-full flex-col items-center gap-4'>
				<InviteCard icon={CheckCircle2Icon} title='Invitation accepted' description='You now have access. Continue to the app.' />
				<Button className='w-full max-w-sm' onClick={() => router.replace('/')}>Continue</Button>
			</div>
		);
	}

	async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!inviteToken) {
			setResult({ ok: false, message: 'This invitation link is missing its code.' });
			return;
		}
		setPending(true);
		const next = await signUp({ email: signUpEmail.trim(), password, inviteToken });
		setResult(next);
		setPending(false);
		if (next.ok) router.push(`/check-email?email=${encodeURIComponent(signUpEmail.trim())}`);
	}

	return (
		<Card className='w-full max-w-sm gap-0 border-0 py-0 shadow-card' variant='flat'>
			<CardHeader className='gap-1 px-6 pt-6 pb-4'>
				<div className='mb-3 grid size-9 place-items-center rounded-[10px] bg-primary/10 text-primary ring-1 ring-primary/20 ring-inset'><UserRoundPlusIcon aria-hidden='true' className='size-4' /></div>
				<CardTitle><h1 className='text-lg font-medium tracking-tight'>Accept your invitation</h1></CardTitle>
				<CardDescription className='text-pretty text-[13px]'>Create an account with the invited email address.</CardDescription>
			</CardHeader>
			<CardContent className='px-6 pb-6'>
				<form className='flex flex-col gap-4' onSubmit={handleSubmit}>
					<FieldGroup>
						<Field label='Email address' required><EmailInput name='email' onChange={(event) => setSignUpEmail(event.target.value)} required value={signUpEmail} /></Field>
						<Field label='Password' required><PasswordInput autoComplete='new-password' minLength={8} name='password' onChange={(event) => setPassword(event.target.value)} required value={password} /></Field>
					</FieldGroup>
					{result && !result.ok ? <Alert role='alert' variant='destructive'><AlertDescription>{result.message}</AlertDescription></Alert> : null}
					<Button aria-busy={pending} disabled={pending || !signUpEmail.trim()} type='submit'>{pending ? <Spinner decorative /> : null}{pending ? 'Creating account…' : 'Create account'}</Button>
				</form>
			</CardContent>
		</Card>
	);
}

export default function RegisterPage() {
	return (
		<AuthLayout brand={{ name: appConfig.name, href: '/' }} footer={appConfig.tagline || undefined}>
			<React.Suspense fallback={null}><RegisterContent /></React.Suspense>
		</AuthLayout>
	);
}
