// Registry of interface languages other than English and Russian (those two live in ../i18n.ts).
// To add a language: create ./<id>.ts exporting a full `Record<MessageKey, string>` and list it here.
import type { MessageKey } from '../i18n';
import bg from './bg';
import cs from './cs';
import da from './da';
import de from './de';
import el from './el';
import es from './es';
import fi from './fi';
import fr from './fr';
import hu from './hu';
import it from './it';
import lt from './lt';
import nb from './nb';
import nl from './nl';
import pl from './pl';
import pt from './pt';
import ro from './ro';
import sk from './sk';
import sv from './sv';
import tr from './tr';
import uk from './uk';

export interface Locale {
  /** BCP 47 language tag, e.g. "de" or "pt". */
  id: string;
  /** The language's own name, shown in the language list. */
  label: string;
  /** A key that is not translated yet falls back to English. */
  messages: Partial<Record<MessageKey, string>>;
}

export const LOCALES: Locale[] = [
  { id: 'bg', label: 'Български', messages: bg },
  { id: 'cs', label: 'Čeština', messages: cs },
  { id: 'da', label: 'Dansk', messages: da },
  { id: 'de', label: 'Deutsch', messages: de },
  { id: 'el', label: 'Ελληνικά', messages: el },
  { id: 'es', label: 'Español', messages: es },
  { id: 'fi', label: 'Suomi', messages: fi },
  { id: 'fr', label: 'Français', messages: fr },
  { id: 'hu', label: 'Magyar', messages: hu },
  { id: 'it', label: 'Italiano', messages: it },
  { id: 'lt', label: 'Lietuvių', messages: lt },
  { id: 'nb', label: 'Norsk bokmål', messages: nb },
  { id: 'nl', label: 'Nederlands', messages: nl },
  { id: 'pl', label: 'Polski', messages: pl },
  { id: 'pt', label: 'Português', messages: pt },
  { id: 'ro', label: 'Română', messages: ro },
  { id: 'sk', label: 'Slovenčina', messages: sk },
  { id: 'sv', label: 'Svenska', messages: sv },
  { id: 'tr', label: 'Türkçe', messages: tr },
  { id: 'uk', label: 'Українська', messages: uk },
];
