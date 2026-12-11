import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { Zugang } from './Zugang';
import { serverClient } from './supabaseClient';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Eigener Server: erst anmelden. Supabase-Betrieb: wie bisher direkt in die App. */}
    {serverClient ? <Zugang client={serverClient}><App /></Zugang> : <App />}
  </StrictMode>,
);
