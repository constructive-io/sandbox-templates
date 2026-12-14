import * as React from 'react';

import { AppErrorState } from '@/components/app-error';

type ErrorBoundaryProps = {
	children: React.ReactNode;
	fullScreen?: boolean;
};

type ErrorBoundaryState = {
	error: unknown;
};

export class AppErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
	override state: ErrorBoundaryState = { error: null };

	static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
		return { error };
	}

	override render() {
		if (this.state.error) {
			const reset = () => this.setState({ error: null });
			if (this.props.fullScreen) {
				return (
					<main className='grid min-h-dvh place-items-center bg-background p-4'>
						<AppErrorState className='w-full max-w-md' error={this.state.error} retry={reset} />
					</main>
				);
			}
			return (
				<div className='p-6'>
					<AppErrorState error={this.state.error} retry={reset} />
				</div>
			);
		}
		return this.props.children;
	}
}
