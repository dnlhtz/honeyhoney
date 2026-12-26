import '@fontsource-variable/hanken-grotesk/index.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { start } from './data.ts';

start();
createRoot(document.getElementById('root')!).render(<App />);
