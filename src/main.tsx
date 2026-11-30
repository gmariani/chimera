import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import './styles.css';
import { App } from './App';
import { startServiceWorker } from './lib/service-worker';
// The Trusted Types policy, before anything loads a script.
import './engine/trusted-types';

createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
        <App />
    </StrictMode>
);

// The built site keeps itself for working with no network, and can be installed as an app (vite.config.ts).
if (import.meta.env.PROD) startServiceWorker();
