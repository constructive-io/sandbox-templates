import { verifyEmail } from '@/lib/auth/auth-api';
import { useSession } from '@/lib/auth/session';
import { useAppSearchParams } from '@/components/router-adapter';
import { VerifyEmailPanel } from '@/components/ui/auth-pages';

export default function VerifyEmailPage() {
	const params = useAppSearchParams();
	const session = useSession();
	const emailId = params.get('email_id');
	const token = params.get('verification_token');
	return (
		<VerifyEmailPanel
			links={{ signIn: '/sign-in', continue: session.status === 'authenticated' ? '/' : '/sign-in' }}
			onVerify={({ password }) =>
				emailId && token
					? verifyEmail({ emailId, token, password })
					: { ok: false, message: 'This verification link is incomplete. Open the link from the email again.' }
			}
		/>
	);
}
