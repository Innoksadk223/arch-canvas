import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/nav.css';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<App />);
