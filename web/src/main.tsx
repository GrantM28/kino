import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setUpInstall } from './install';
import { applyPreferences, cachedPreferences } from './prefs';
import { setUpRemote } from './remote';
import './styles.css';

applyPreferences(cachedPreferences());
setUpInstall();
setUpRemote();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
