import consoleLogger from '@/utils/logger';
import {
  dbmlLanguageConfig,
  dbmlMonarchTokensProvider,
} from '@dbml/parse';
import * as monaco from 'monaco-editor';

const DBML_LANGUAGE_CONFIG = dbmlLanguageConfig as monaco.languages.LanguageConfiguration;

const DBML_TOKEN_PROVIDER = dbmlMonarchTokensProvider as monaco.languages.IMonarchLanguage;

const DBML_THEME: monaco.editor.IStandaloneThemeData = {
  base: 'vs',
  inherit: true,
  rules: [
    // Override default rules to add DBML-specific styling
    {
      token: 'keyword',
      foreground: '0000ff',
      fontStyle: 'bold',
    },
    {
      token: 'type',
      foreground: '008000',
      fontStyle: 'bold',
    },
    {
      token: 'string',
      foreground: 'a31515',
    },
    {
      token: 'string.backtick',
      foreground: 'a31515',
      fontStyle: 'italic',
    },
    {
      token: 'comment',
      foreground: '008000',
      fontStyle: 'italic',
    },
    {
      token: 'number',
      foreground: '098658',
    },
    {
      token: 'number.hex',
      foreground: '3030c0',
    },
    {
      token: 'operator',
      foreground: '000000',
    },
    {
      token: 'delimiter',
      foreground: '000000',
    },
    {
      token: 'annotation',
      foreground: '808080',
    },
    {
      token: 'identifier',
      foreground: '000000',
    },

    // Ensure JSON tokens also use consistent styling
    {
      token: 'string.key.json',
      foreground: '0451a5',
    },
    {
      token: 'string.value.json',
      foreground: 'a31515',
    },
    {
      token: 'number.json',
      foreground: '098658',
    },
    {
      token: 'keyword.json',
      foreground: '0000ff',
    },
  ],
  colors: {
    'editorInfo.foreground': '#64A0DC80',
  },
};

/**
 * Allow registration of DBML language services to monaco editor
 */
export class DBMLLanguageService {
  private static readonly LANGUAGE_ID = 'dbml';
  private static readonly THEME_NAME = 'dbml-theme';
  private static isRegistered = false;

  // Safe to call multiple times
  public static registerLanguage (): void {
    if (this.isRegistered) {
      return;
    }

    try {
      // Register the language
      monaco.languages.register({
        id: this.LANGUAGE_ID,
      });

      // Set token provider for syntax highlighting
      monaco.languages.setMonarchTokensProvider(this.LANGUAGE_ID, DBML_TOKEN_PROVIDER);

      // Set language configuration
      monaco.languages.setLanguageConfiguration(this.LANGUAGE_ID, DBML_LANGUAGE_CONFIG);

      // Define DBML theme
      // dbml.db: build the editor theme from the Profullstack tokens, and again
      // when the system switches between light and dark.
      this.applyTheme();
      window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => this.applyTheme());

      this.isRegistered = true;
    } catch (error) {
      consoleLogger.warn('Failed to register DBML language:', error);
    }
  }

  /**
   * Get the DBML language identifier
   */
  public static getLanguageId (): string {
    return this.LANGUAGE_ID;
  }

  /**
   * Get the DBML theme name
   */
  private static applyTheme (): void {
    const css = getComputedStyle(document.documentElement);
    // Monaco takes #rrggbb only: expand #rgb, and fall back on anything else.
    const tok = (name: string, fallback: string) => {
      let v = css.getPropertyValue(name).trim().toLowerCase();
      if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + [...v.slice(1)].map((c) => c + c).join('');
      return /^#[0-9a-f]{6}$/.test(v) ? v : fallback;
    };
    const hex = (v: string) => v.replace(/^#/, '');
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches
      && document.documentElement.dataset.theme !== 'light';
    const ink = tok('--pf-color-ink', '#14212b');
    const muted = tok('--pf-color-ink-muted', '#53616c');
    const primary = tok('--pf-color-primary', '#126b55');
    const info = tok('--pf-color-info', '#175f9b');
    const accent = tok('--pf-color-accent', '#f0a54a');
    const danger = tok('--pf-color-danger', '#b42332');
    const success = tok('--pf-color-success', '#176b45');
    const color = (token: string) => {
      if (token.startsWith('keyword')) return primary;
      if (token === 'type') return info;
      if (token.startsWith('string')) return dark ? accent : danger;
      if (token === 'comment') return muted;
      if (token.startsWith('number')) return success;
      if (token === 'annotation') return muted;
      return ink;
    };
    monaco.editor.defineTheme(this.THEME_NAME, {
      ...DBML_THEME,
      base: dark ? 'vs-dark' : 'vs',
      rules: DBML_THEME.rules.map((r) => ({
        ...r,
        foreground: hex(color(r.token)),
      })),
      colors: {
        ...DBML_THEME.colors,
        'editor.background': tok('--pf-color-surface', dark ? '#172123' : '#ffffff'),
        'editor.foreground': ink,
        'editorLineNumber.foreground': muted,
        'editorCursor.foreground': primary,
        'editor.selectionBackground': `${primary}40`,
        'editorGutter.background': tok('--pf-color-surface', dark ? '#172123' : '#ffffff'),
      },
    });
    monaco.editor.setTheme(this.THEME_NAME);
  }

  public static getThemeName (): string {
    return this.THEME_NAME;
  }

  /**
   * Check if DBML language is registered
   */
  public static isLanguageRegistered (): boolean {
    return this.isRegistered;
  }
}
