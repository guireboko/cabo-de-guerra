import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import './ui/styles.css';
import { render } from 'preact';
import { App } from './ui/App.tsx';

const root = document.getElementById('app');
if (root) render(<App />, root);
