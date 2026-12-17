import { BrowserRouter } from 'react-router';
import { AppRoutes } from './App.js';

/** The root of every path under `/admin`: the shell and the screens, routed below `/admin`. */
export default function AdminRoot() {
  return (
    <BrowserRouter basename="/admin">
      <AppRoutes />
    </BrowserRouter>
  );
}
