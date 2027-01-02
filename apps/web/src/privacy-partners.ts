// Who outside this app receives something, and what they can read. Every row
// describes what the code does; change it together with the code.
export type Partner = {
  name: string;
  purpose: string;
  /** What they can read. */
  sees: string;
  /** What they get only encrypted, or not at all. */
  hidden: string;
  /** Only for those who use this feature. */
  optional?: true;
};
type Texts = {
  title: string;
  intro: string;
  columns: { name: string; purpose: string; sees: string; hidden: string };
  optional: string;
  note: string;
  partners: Partner[];
};

export const privacyPartners: Record<'de' | 'en', Texts> = {
  en: {
    title: 'Companies and what they can see',
    intro:
      'Everyone outside your devices who receives something. Each of them also sees your IP address when your device contacts them directly.',
    columns: {
      name: 'Company',
      purpose: 'What for',
      sees: 'Can read',
      hidden: 'Cannot read',
    },
    optional: 'only if you use it',
    note: '“Cannot read” assumes that your account content is encrypted. Without encryption, Cloudflare and Supabase can read your courses, projects and other content. Companies named here may use service providers of their own.',
    partners: [
      {
        name: 'Cloudflare',
        purpose:
          'Delivers the app; passes on sync, account checks and reminders',
        sees: 'Your email address and login token, when and how much you save, connected devices and extensions, the time and time zone of your daily reminder. With the assistant’s mailbox also which mail provider your device contacts, when, and how much data flows. With Canva also the texts and PDFs of the designs used and the access to your Canva account, while they pass through; they are not stored',
        hidden:
          'Questions to the AI and its answers, AI keys, your encrypted content, emails and the mailbox password, your passwords for this app',
      },
      {
        name: 'Supabase',
        purpose: 'Sign-in and database',
        sees: 'Your email address, sign-in times, when and how much you save, connected devices and extensions, notification addresses, the time and time zone of your daily reminder',
        hidden:
          'Your encrypted content (courses, projects, chats, documents, keys) and your encryption password',
      },
      {
        name: 'KIT (KI-Toolbox)',
        purpose: 'AI models, voice input and reading aloud',
        sees: 'Your questions and what is sent with them: chosen memories, documents, project data, texts of your Canva designs, emails to offices and their answers, web pages read, photos you add, voice recordings, and texts read aloud. Your KIT key, so KIT can tell that it is you.',
        hidden: 'Everything not sent with a question',
        optional: true,
      },
      {
        name: 'Microsoft Azure and Google Cloud (through KIT)',
        purpose: 'Models of other companies, only in the external agent',
        sees: 'The questions in the external agent for which you picked such a model or the agent chose one, with what is sent along',
        hidden: 'Other chats: the app does not offer these models there',
        optional: true,
      },
      {
        name: 'Edgeless Systems (Privatemode)',
        purpose: 'Encrypted AI models, only if you pick one',
        sees: 'Your Privatemode key, the time, the model and the approximate length of a request',
        hidden:
          'Questions and answers: they are encrypted on your device and, according to Privatemode, readable only inside protected hardware, which your device checks first',
        optional: true,
      },
      {
        name: 'Other APIs you enter',
        purpose:
          'AI models, and voice input or reading aloud if you enter a model for it',
        sees: 'The same as KIT, each for the questions its models answer, and the key you entered',
        hidden: 'The rest of your account',
        optional: true,
      },
      {
        name: 'DuckDuckGo',
        purpose: 'Web search of the assistant',
        sees: 'The search words',
        hidden: 'Your account and the rest of the chat',
        optional: true,
      },
      {
        name: 'Websites the assistant opens',
        purpose: 'Reading pages; applications you approve',
        sees: 'That the page was opened, without your logins. In an application: what is filled in and attached.',
        hidden: 'Your account and your chats',
        optional: true,
      },
      {
        name: 'Your mail provider',
        purpose: 'Mailbox of the assistant',
        sees: 'The emails you send and receive with it, like any mail provider',
        hidden: 'Your other content',
        optional: true,
      },
      {
        name: 'Canva',
        purpose: 'Documents for applications from your own designs',
        sees: 'Your designs, the copies made for applications with their new texts and the name of the company, and when the assistant works on them',
        hidden:
          'The posting, your answers in the form, your chats and your other content',
        optional: true,
      },
      {
        name: 'Google, Mozilla, Apple or Microsoft',
        purpose: 'Deliver notifications to your browser',
        sees: 'That and when your device gets a notification',
        hidden: 'The text of the notification, which is encrypted',
        optional: true,
      },
      {
        name: 'KIT ILIAS and GitHub',
        purpose: 'Import of course material by the extension',
        sees: 'Which pages your browser opens, on ILIAS with your login there',
        hidden: 'Your account and content in this app',
        optional: true,
      },
      {
        name: 'Hugging Face and GitHub',
        purpose: 'Download of the local AI for the extension',
        sees: 'Which model is downloaded',
        hidden: 'What the local AI works on: it stays on your computer',
        optional: true,
      },
    ],
  },
  de: {
    title: 'Firmen und was sie sehen können',
    intro:
      'Alle außerhalb deiner Geräte, die etwas bekommen. Wer direkt von deinem Gerät angesprochen wird, sieht auch deine IP-Adresse.',
    columns: {
      name: 'Firma',
      purpose: 'Wofür',
      sees: 'Kann lesen',
      hidden: 'Kann nicht lesen',
    },
    optional: 'nur wenn du es benutzt',
    note: '„Kann nicht lesen“ setzt voraus, dass deine Inhalte verschlüsselt sind. Ohne Verschlüsselung können Cloudflare und Supabase deine Kurse, Projekte und anderen Inhalte lesen. Die genannten Firmen können eigene Dienstleister haben.',
    partners: [
      {
        name: 'Cloudflare',
        purpose:
          'Liefert die App aus; leitet Synchronisierung, Kontoprüfung und Erinnerungen weiter',
        sees: 'Deine E-Mail-Adresse und dein Anmelde-Token, wann und wie viel du speicherst, verbundene Geräte und Erweiterungen, Uhrzeit und Zeitzone der täglichen Erinnerung. Mit dem Postfach des Assistenten auch, welchen E-Mail-Anbieter dein Gerät wann kontaktiert und wie viele Daten fließen. Mit Canva auch die Texte und PDFs der benutzten Designs und den Zugang zu deinem Canva-Konto, während sie durchlaufen; gespeichert werden sie nicht',
        hidden:
          'Fragen an die KI und ihre Antworten, KI-Schlüssel, deine verschlüsselten Inhalte, E-Mails und das Postfach-Passwort, deine Passwörter für diese App',
      },
      {
        name: 'Supabase',
        purpose: 'Anmeldung und Datenbank',
        sees: 'Deine E-Mail-Adresse, Anmeldezeiten, wann und wie viel du speicherst, verbundene Geräte und Erweiterungen, Adressen für Benachrichtigungen, Uhrzeit und Zeitzone der täglichen Erinnerung',
        hidden:
          'Deine verschlüsselten Inhalte (Kurse, Projekte, Chats, Dokumente, Schlüssel) und dein Verschlüsselungspasswort',
      },
      {
        name: 'KIT (KI-Toolbox)',
        purpose: 'KI-Modelle, Spracheingabe und Vorlesen',
        sees: 'Deine Fragen und was mit ihnen gesendet wird: ausgewählte Erinnerungen, Dokumente, Projektdaten, Texte deiner Canva-Designs, E-Mails an Behörden und deren Antworten, gelesene Webseiten, eingefügte Fotos, Sprachaufnahmen und vorgelesene Texte. Deinen KIT-Schlüssel; KIT kann also erkennen, dass du es bist.',
        hidden: 'Alles, was nicht mit einer Frage gesendet wird',
        optional: true,
      },
      {
        name: 'Microsoft Azure und Google Cloud (über KIT)',
        purpose: 'Modelle anderer Firmen, nur im externen Agenten',
        sees: 'Die Fragen im externen Agenten, für die du ein solches Modell gewählt hast oder der Agent eines nahm, samt dem, was mitgesendet wird',
        hidden: 'Andere Chats: dort bietet die App diese Modelle nicht an',
        optional: true,
      },
      {
        name: 'Edgeless Systems (Privatemode)',
        purpose: 'Verschlüsselte KI-Modelle, nur wenn du eines auswählst',
        sees: 'Deinen Privatemode-Schlüssel, die Zeit, das Modell und die ungefähre Länge einer Anfrage',
        hidden:
          'Fragen und Antworten: Sie werden auf deinem Gerät verschlüsselt und sind laut Privatemode nur in geschützter Hardware lesbar, die dein Gerät vorher prüft',
        optional: true,
      },
      {
        name: 'Weitere APIs, die du einträgst',
        purpose:
          'KI-Modelle, und Spracheingabe oder Vorlesen, wenn du dafür ein Modell einträgst',
        sees: 'Dasselbe wie KIT, jede für die Fragen, die ihre Modelle beantworten, und den eingetragenen Schlüssel',
        hidden: 'Den Rest deines Kontos',
        optional: true,
      },
      {
        name: 'DuckDuckGo',
        purpose: 'Websuche des Assistenten',
        sees: 'Die Suchwörter',
        hidden: 'Dein Konto und den Rest des Chats',
        optional: true,
      },
      {
        name: 'Websites, die der Assistent öffnet',
        purpose: 'Seiten lesen; Bewerbungen, die du freigibst',
        sees: 'Dass die Seite geöffnet wurde, ohne deine Logins. Bei einer Bewerbung: was eingetragen und angehängt wird.',
        hidden: 'Dein Konto und deine Chats',
        optional: true,
      },
      {
        name: 'Dein E-Mail-Anbieter',
        purpose: 'Postfach des Assistenten',
        sees: 'Die E-Mails, die du damit sendest und empfängst, wie jeder E-Mail-Anbieter',
        hidden: 'Deine anderen Inhalte',
        optional: true,
      },
      {
        name: 'Canva',
        purpose: 'Dokumente für Bewerbungen aus deinen eigenen Designs',
        sees: 'Deine Designs, die Kopien für Bewerbungen mit ihren neuen Texten und dem Namen der Firma, und wann der Assistent daran arbeitet',
        hidden:
          'Die Ausschreibung, deine Angaben im Formular, deine Chats und deine anderen Inhalte',
        optional: true,
      },
      {
        name: 'Google, Mozilla, Apple oder Microsoft',
        purpose: 'Stellen Benachrichtigungen an deinen Browser zu',
        sees: 'Dass und wann dein Gerät eine Benachrichtigung bekommt',
        hidden: 'Den Text der Benachrichtigung; er ist verschlüsselt',
        optional: true,
      },
      {
        name: 'KIT ILIAS und GitHub',
        purpose: 'Import von Kursmaterial durch die Erweiterung',
        sees: 'Welche Seiten dein Browser öffnet, bei ILIAS mit deinem Login dort',
        hidden: 'Dein Konto und deine Inhalte in dieser App',
        optional: true,
      },
      {
        name: 'Hugging Face und GitHub',
        purpose: 'Download der lokalen KI für die Erweiterung',
        sees: 'Welches Modell geladen wird',
        hidden: 'Woran die lokale KI arbeitet: Das bleibt auf deinem Computer',
        optional: true,
      },
    ],
  },
};
