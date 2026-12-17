import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { SessionProvider } from './lib/session';
import { PrefsProvider } from './lib/prefs';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 10_000, refetchOnWindowFocus: false },
  },
});

// The theme and language are read from localStorage and written to <html> before React mounts,
// so the first paint is already in the right theme and direction and nothing flashes.
const stored = (() => {
  try {
    return JSON.parse(localStorage.getItem('orderflow.preferences') ?? '{}') as { theme?: string; language?: string };
  } catch {
    return {};
  }
})();
const root = document.documentElement;
root.dataset.theme = stored.theme === 'dark' ? 'dark' : 'light';
root.lang = stored.language === 'ar' ? 'ar' : 'en';
root.dir = stored.language === 'ar' ? 'rtl' : 'ltr';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <PrefsProvider>
          <SessionProvider>
            <App />
          </SessionProvider>
        </PrefsProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
