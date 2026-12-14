import * as React from 'react';

export type Theme = 'light' | 'dark' | 'system';

type ThemeContextValue = {
	theme: Theme;
	setTheme: (theme: Theme) => void;
};

const ThemeContext = React.createContext<ThemeContextValue>({
	theme: 'system',
	setTheme: () => {},
});

const STORAGE_KEY = 'theme';

function readStoredTheme(): Theme {
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
	} catch {
		// Ignore storage access errors.
	}
	return 'system';
}

function applyTheme(theme: Theme) {
	const dark =
		theme === 'dark' ||
		(theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
	document.documentElement.classList.toggle('dark', dark);
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
	const [theme, setThemeState] = React.useState<Theme>(() =>
		typeof window === 'undefined' ? 'system' : readStoredTheme(),
	);

	React.useEffect(() => {
		applyTheme(theme);
		if (theme !== 'system') return;
		const media = window.matchMedia('(prefers-color-scheme: dark)');
		const onChange = () => applyTheme('system');
		media.addEventListener('change', onChange);
		return () => media.removeEventListener('change', onChange);
	}, [theme]);

	const setTheme = React.useCallback((next: Theme) => {
		setThemeState(next);
		try {
			window.localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// Ignore storage access errors.
		}
		applyTheme(next);
	}, []);

	const value = React.useMemo(() => ({ theme, setTheme }), [theme, setTheme]);
	return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
	return React.useContext(ThemeContext);
}
