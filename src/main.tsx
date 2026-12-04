import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <ErrorBoundary sectionName="Wheel of Words" onReset={() => window.location.reload()}>
      <App />
    </ErrorBoundary>,
  );
}
