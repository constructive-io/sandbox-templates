import { SearchXIcon } from 'lucide-react';

import { RouterLink } from '@/components/router-adapter';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/workspace-kit';

export default function NotFoundPage() {
	return (
		<main className='grid min-h-dvh place-items-center bg-background p-4'>
			<div data-app-error='not-found' className='w-full max-w-md'>
				<EmptyState
					className='rounded-xl bg-card shadow-card'
					icon={SearchXIcon}
					title='Page not found'
					description='This page doesn’t exist, or its table is no longer in the database.'
					action={
						<Button size='sm' variant='outline' asChild>
							<RouterLink href='/'>Go to home</RouterLink>
						</Button>
					}
				/>
			</div>
		</main>
	);
}
