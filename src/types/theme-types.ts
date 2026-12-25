export interface ThemeDefinition {
  name: ThemeName;
  cssVariables: Record<string, string>;
  styleSheet: string;
}

export const THEME_NAMES = {
  CLOUDLIGHT: 'cloudlight',
  DAWN_DUSK: 'dawn-dusk',
  NIGHTFALL: 'nightfall',
} as const;

export type ThemeName = (typeof THEME_NAMES)[keyof typeof THEME_NAMES];
