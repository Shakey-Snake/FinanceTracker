import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import App from './App';
import { registerServiceWorker } from './lib/pwa';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

registerServiceWorker();

// After an update, a page that was already open can ask for an old build's page code, which no
// longer exists. Reload once to pick up the new build instead of showing an error.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'finance-tracker.reloaded-for-update';
  if (sessionStorage.getItem(key)) return; // already tried: let the error show
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});
window.addEventListener('load', () => {
  // Allow another reload later if this load got everything it needed.
  setTimeout(() => sessionStorage.removeItem('finance-tracker.reloaded-for-update'), 10_000);
});
