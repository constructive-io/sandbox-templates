import { useAppSearchParams } from '@/components/router-adapter';
import { CheckEmailPanel } from '@/components/ui/auth-pages';

export default function CheckEmailPage() {
	const params = useAppSearchParams();
	return <CheckEmailPanel email={params.get('email') ?? undefined} links={{ signIn: '/sign-in' }} />;
}
