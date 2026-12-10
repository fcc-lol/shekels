import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/chango/400.css';
import '@fontsource/jost/500.css';
import '@fontsource/jost/700.css';
import './index.css';
import App from './App.jsx';

// iOS ignores the viewport zoom limits, so stop pinch and double-tap zoom here.
document.addEventListener('gesturestart', (event) => event.preventDefault());

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
