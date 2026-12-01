import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import reportWebVitals from './reportWebVitals';
import { restoreSession } from './solidSession';
import { markSafariBrowser } from './browserCompatibility';
import { resolveInitialLanguageSource } from './i18n';

markSafariBrowser();

const rootElement = document.getElementById('root');

if (rootElement) {
  const root = ReactDOM.createRoot(rootElement);
  async function start() {
    try {
      await restoreSession();
      root.render(<React.StrictMode><App /></React.StrictMode>);
    } catch {
      const de = resolveInitialLanguageSource().language === 'de';
      root.render(<main className="loading-screen"><section className="loading-card" role="alert">
        <h2>{de ? 'Sitzung konnte nicht geladen werden' : 'Could not restore your session'}</h2>
        <button type="button" onClick={() => window.location.reload()}>{de ? 'Erneut versuchen' : 'Try again'}</button>
      </section></main>);
    }
  }
  start();
}

reportWebVitals();
