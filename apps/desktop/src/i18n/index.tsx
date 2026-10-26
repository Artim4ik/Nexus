import React, { createContext, useContext, useState, useEffect, useMemo } from 'react'
import type { Language, TranslationDictionary } from './types.js'
import { en } from './locales/en.js'
import { ru } from './locales/ru.js'

interface I18nContextType {
  language: Language
  setLanguage: (lang: Language) => void
  t: TranslationDictionary
}

const I18nContext = createContext<I18nContextType | null>(null)

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const saved = localStorage.getItem('nexus.lang')
    if (saved === 'ru' || saved === 'en') return saved
    // Default based on browser/system language
    return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en'
  })

  const setLanguage = (lang: Language) => {
    setLanguageState(lang)
    localStorage.setItem('nexus.lang', lang)
  }

  const t = useMemo(() => (language === 'ru' ? ru : en), [language])

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  )
}

export function useI18n(): I18nContextType {
  const ctx = useContext(I18nContext)
  if (!ctx) {
    // Graceful fallback if used outside provider
    return {
      language: 'en',
      setLanguage: () => {},
      t: en,
    }
  }
  return ctx
}

export type { Language, TranslationDictionary }
