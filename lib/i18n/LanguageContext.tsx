'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { Language, TRANSLATIONS, TranslationDictionary } from './translations';

export const LANG_STORAGE_KEY = 'printforge_lang';
export const LANG_CHANGE_EVENT = 'pf_lang_change';

interface LanguageContextValue {
  lang: Language;
  t: TranslationDictionary;
  setLanguage: (next: Language) => void;
  toggleLanguage: () => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function normalizeLanguage(raw: string | null | undefined): Language {
  return raw === 'en' ? 'en' : 'it';
}

function readStoredLanguage(): Language {
  if (typeof window === 'undefined') return 'it';
  try {
    const stored = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (stored === 'en' || stored === 'it') return stored;
    const htmlLang = document.documentElement.lang;
    return normalizeLanguage(htmlLang);
  } catch {
    return 'it';
  }
}

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>('it');

  useEffect(() => {
    setLangState(readStoredLanguage());

    const handleStorage = (e: StorageEvent) => {
      if (e.key === LANG_STORAGE_KEY) {
        setLangState(normalizeLanguage(e.newValue));
      }
    };

    const handleCustomLangChange = (e: Event) => {
      const detailLang = (e as CustomEvent<{ lang?: string }>).detail?.lang;
      setLangState(normalizeLanguage(detailLang || readStoredLanguage()));
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(LANG_CHANGE_EVENT, handleCustomLangChange);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(LANG_CHANGE_EVENT, handleCustomLangChange);
    };
  }, []);

  const setLanguage = useCallback((next: Language) => {
    const normalized = normalizeLanguage(next);
    setLangState(normalized);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, normalized);
        document.documentElement.lang = normalized;
        window.dispatchEvent(new CustomEvent(LANG_CHANGE_EVENT, { detail: { lang: normalized } }));
        const bridge = (window as unknown as { setLanguage?: (l: string, userTriggered?: boolean) => void }).setLanguage;
        if (typeof bridge === 'function') {
          bridge(normalized, false);
        }
      } catch {
        // Ignore storage errors in restricted environments
      }
    }
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguage(lang === 'it' ? 'en' : 'it');
  }, [lang, setLanguage]);

  const value = useMemo<LanguageContextValue>(
    () => ({
      lang,
      t: TRANSLATIONS[lang],
      setLanguage,
      toggleLanguage,
    }),
    [lang, setLanguage, toggleLanguage]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  const [fallbackLang, setFallbackLang] = useState<Language>('it');

  useEffect(() => {
    if (ctx) return;
    setFallbackLang(readStoredLanguage());
    const sync = (e: Event) => {
      const detailLang = (e as CustomEvent<{ lang?: string }>).detail?.lang;
      setFallbackLang(normalizeLanguage(detailLang || readStoredLanguage()));
    };
    window.addEventListener(LANG_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(LANG_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, [ctx]);

  const setFallbackLanguage = useCallback((next: Language) => {
    const normalized = normalizeLanguage(next);
    setFallbackLang(normalized);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, normalized);
        document.documentElement.lang = normalized;
        window.dispatchEvent(new CustomEvent(LANG_CHANGE_EVENT, { detail: { lang: normalized } }));
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  const toggleFallbackLanguage = useCallback(() => {
    setFallbackLanguage(fallbackLang === 'it' ? 'en' : 'it');
  }, [fallbackLang, setFallbackLanguage]);

  if (ctx) return ctx;

  return {
    lang: fallbackLang,
    t: TRANSLATIONS[fallbackLang],
    setLanguage: setFallbackLanguage,
    toggleLanguage: toggleFallbackLanguage,
  };
}
