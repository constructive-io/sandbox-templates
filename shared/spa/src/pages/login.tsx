import * as React from 'react';

import { useAppNavigate } from '@/components/router-adapter';

// The database's emails link to `/login`; forward to `/sign-in`, keeping `?next=`.
export default function LoginPage() {
	const router = useAppNavigate();

	React.useEffect(() => {
		router.replace(`/sign-in${window.location.search}`);
	}, [router]);

	return null;
}
