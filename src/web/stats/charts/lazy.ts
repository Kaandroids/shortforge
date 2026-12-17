import { lazy } from 'react';

// The chart code is one chunk, loaded when the first chart is drawn; both pages share it.
export const ClicksChart = lazy(() => import('./ClicksChart.js'));
export const BreakdownChart = lazy(() => import('./BreakdownChart.js'));
