// App entry point: loads global styles and mounts React.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import SwUpdateToast from './components/SwUpdateToast.jsx';
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      <SwUpdateToast />
    </ErrorBoundary>
  </StrictMode>
);
