import { createTheme, type CSSVariablesResolver } from '@mantine/core';

// Mantine's defaults with the brand colour blue and three changes so that WCAG AA contrast holds:
// a darker primary shade (blue.8 gives 5.0:1 with white text, the default shade 3.7:1), darker
// dimmed text, and a darker error colour.
export const theme = createTheme({
  primaryColor: 'blue',
  primaryShade: { light: 8, dark: 8 },
});

export const cssVariablesResolver: CSSVariablesResolver = (current) => ({
  variables: {},
  light: {
    '--mantine-color-dimmed': current.colors['gray']?.[7] ?? '#495057',
    '--mantine-color-error': current.colors['red']?.[9] ?? '#c92a2a',
  },
  dark: {
    '--mantine-color-dimmed': current.colors['dark']?.[1] ?? '#b8b8b8',
  },
});
