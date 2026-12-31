import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/nunito/wght.css';
import './styles.css';
import './mobile.css';
import { setUpNativeApp } from './native-app';
import { startTheme } from './theme';

startTheme();
setUpNativeApp();
class ErrorBoundary extends React.Component<
  React.PropsWithChildren,
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main className="fatal">
        <h1>Back on Track</h1>
        <p>
          Die Ansicht konnte nicht geladen werden. Deine gespeicherten Daten
          bleiben erhalten.
        </p>
        <button onClick={() => location.reload()}>Neu laden</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);

// A clicked notification shows its page here, without loading the app again.
navigator.serviceWorker?.addEventListener('message', ({ data }) => {
  const hash = (data as { openHash?: unknown } | null)?.openHash;
  if (typeof hash === 'string') location.hash = hash;
});
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => {
        document.documentElement.dataset.pushRegistration = 'failed';
      });
  });
}
