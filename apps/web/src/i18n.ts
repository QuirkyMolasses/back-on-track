import { de, type MessageKey } from './i18n/de';
import { en } from './i18n/en';

export { de, type MessageKey };
export function translator(locale: 'de' | 'en') {
  return (key: MessageKey): string => (locale === 'de' ? de : en)[key];
}
