// What the settings say about data security. Every statement describes
// something the code does; docs/security.md names the place for each. Change
// both together with the code.
type Section = { title: string; points: string[] };

export const dataSecurityTexts: Record<
  'de' | 'en',
  { sections: Section[]; advice: Section }
> = {
  de: {
    sections: [
      {
        title: 'Verschlüsselung deiner Inhalte',
        points: [
          'Kurse, Projekte, Gewohnheiten, Lernzeiten, Fitness, Dokumente, Chats und Ergebnisse der täglichen Aufgaben werden in deinem Browser verschlüsselt, bevor sie gespeichert werden (AES-256-GCM). Der Server bekommt nur den verschlüsselten Text.',
          'Der Schlüssel ist mit deinem Verschlüsselungspasswort geschützt (PBKDF2, 600.000 Runden). Das Passwort verlässt dein Gerät nie. Deshalb kann es auch niemand zurücksetzen, auch die Administration nicht.',
          'Veränderte oder fremde Daten werden beim Entschlüsseln erkannt und abgelehnt.',
        ],
      },
      {
        title: 'Was der Server trotzdem sieht',
        points: [
          'Deine E-Mail-Adresse, ob dein Konto freigegeben ist, wann und wie viel gespeichert wird und welche Erweiterungen und Geräte verbunden sind.',
          'Bei der täglichen Erinnerung: die Uhrzeit und die Zeitzone, aber nicht ihren Inhalt. Die Benachrichtigung sagt nur, dass dein Überblick bereit ist.',
          'Fehlerprotokolle enthalten die Adresse der Funktion und die Art des Fehlers, keine Inhalte.',
          'Nur wenn du Canva verbindest: Die Texte deiner dafür ausgewählten Designs, die Änderungen daran, die fertigen PDFs und der Zugang zu deinem Canva-Konto laufen lesbar durch unseren Server, weil Canva keine Anfragen direkt von Webseiten annimmt. Er leitet sie nur weiter und speichert nichts davon.',
        ],
      },
      {
        title: 'Assistent und externer Agent',
        points: [
          'Eine KI kann nur lesen, was sie unverschlüsselt bekommt. Deine Frage, die dafür ausgewählten Projektdaten, Dokumente und gemerkten Angaben, gelesene Webseiten und Formulare sowie Aufnahmen gehen deshalb direkt von deinem Gerät an den KI-Dienst: am Computer über die Browser-Erweiterung, am Handy über die Android-App. Unser Server bekommt sie nicht.',
          'Jede Text-Anfrage bittet den Dienst ausdrücklich, nichts zu speichern. Ob er sich daran hält, können wir nicht prüfen.',
          'Routinen mit Webseiten fragen den Assistenten von selbst, wenn es dort etwas Neues gibt.',
          'E-Mails an Behörden schlägt der Assistent nur vor; gesendet wird erst mit deinem Klick. Das App-Passwort des Postfachs liegt verschlüsselt im Konto. Zum Senden und Abholen verschlüsselt dein Gerät die Verbindung direkt bis zum E-Mail-Anbieter; unser Server leitet sie nur weiter und kann weder E-Mails noch Passwort lesen. Antworten liest auch der KI-Dienst.',
          'Verbindest du Canva, liegt der Zugang verschlüsselt in deinem Konto; dein Canva-Passwort sieht die App nie. Für eine Bewerbung bekommt der KI-Dienst die Texte deiner Designs. Geändert werden nur Wörter in einer Kopie, und du siehst jede Änderung, bevor du die Bewerbung abschickst. Die Kopien bleiben in deinem Canva-Konto, bis du sie dort löschst. Beim Trennen wird der Zugang zurückgegeben.',
          'Der externe Agent kann, wenn du es erlaubst, Modelle anderer Firmen benutzen. Er bekommt nichts aus deinen Kursen und Projekten, nur seine eigenen Chats und Notizen und was du ihm dort selbst gibst; das kann auch bei diesen Firmen ankommen. Kein anderer Chat kann das. Die Modelle von Privatemode kannst du in jedem Chat wählen; dafür verschlüsselt dein Gerät die Fragen selbst. Wechselt der Agent bei der Arbeit zu einem Modell von KIT oder gibt er Unteragenten eines, bekommt KIT lesbar, womit es arbeitet. Dasselbe gilt für die eigene API, falls du eine einträgst. Dein Assistent kann seine Dokumente, Notizen, Quellen, Antworten und Erinnerungen lesen; was zu deiner Frage passt, geht mit ihr an den KI-Dienst.',
        ],
      },
      {
        title: 'Browser-Erweiterung',
        points: [
          'Sie bekommt nie dein Passwort oder deinen Hauptschlüssel. Importe schickt sie verschlüsselt; öffnen kann sie nur diese App.',
          'Sucht der Assistent im Web, gehen nur Wörter an DuckDuckGo, die du selbst im Chat geschrieben hast oder die auf den dafür gelesenen öffentlichen Webseiten stehen, und das Datum dieser Tage. Was nur in deinen Dokumenten oder Erinnerungen steht, wird nicht gesucht. Der externe Agent formuliert seine Suchen selbst. Webseiten werden ohne deine Logins gelesen.',
          'Bewerbungen bereitet er in deinem eigenen Browser vor, nur nach deinem Ja: Er füllt das Formular aus und hängt deinen Lebenslauf an. Eine Website kann lesen, was in ihrem Formular steht, und manche laden eine Datei hoch, sobald sie ausgewählt ist. Abgeschickt wird die Bewerbung erst, wenn du auf „Ja, bewerben“ klickst.',
          'Verbindungen gelten 90 Tage und lassen sich jederzeit widerrufen.',
        ],
      },
      {
        title: 'Android-App',
        points: [
          'Namen und Zeiten aus Signal bleiben auf dem Telefon. Den Text der Nachrichten liest die App nicht aus.',
          'Damit das Telefon beim Lernen an einem anderen Gerät still bleibt, liegt das Ende der Lernzeit verschlüsselt auf dem Server. Lesen können es nur deine Geräte.',
          'Die App ist von Android-Backups ausgeschlossen, und Android nimmt nur Updates mit unserer Signatur an.',
        ],
      },
      {
        title: 'Zugang und Schutz der Website',
        points: [
          'Anmeldung per E-Mail-Link, jedes neue Konto muss freigegeben werden, und jedes Konto kann nur seine eigenen Daten abrufen.',
          'Alle Verbindungen laufen über HTTPS. Die Seite darf nur mit ihrem eigenen Server, ihrer eigenen Datenbank und Privatemode sprechen und lädt keine fremden Skripte.',
          'Keine Werbung, keine Analyse-Dienste, kein Tracking.',
        ],
      },
    ],
    advice: {
      title: 'Was du selbst tun kannst, und wo die Grenzen sind',
      points: [
        'Bewahre dein Verschlüsselungspasswort in einem Passwort-Manager auf. Ohne das Passwort sind deine Inhalte verloren.',
        'Solange dein Gerät entsperrt bleibt, kann jede Person deine Inhalte lesen, die dieses Browser-Profil benutzt. Sperre sie auf fremden Geräten unter „Content encryption“ oder melde dich ab.',
        'Schadsoftware auf deinem Gerät oder eine manipulierte Browser-Erweiterung können entsperrte Inhalte mitlesen.',
        'Die Verschlüsselung ist automatisch getestet, aber noch nicht von unabhängigen Fachleuten geprüft.',
      ],
    },
  },
  en: {
    sections: [
      {
        title: 'Encryption of your content',
        points: [
          'Courses, projects, habits, study times, fitness, documents, chats and results of routines are encrypted in your browser before they are stored (AES-256-GCM). The server only receives the encrypted text.',
          'The key is protected with your encryption password (PBKDF2, 600,000 rounds). The password never leaves your device. That is why nobody can reset it, not even the administrator.',
          'Changed or foreign data is noticed while decrypting and refused.',
        ],
      },
      {
        title: 'What the server still sees',
        points: [
          'Your email address, whether your account is approved, when and how much is stored, and which extensions and devices are connected.',
          'For the daily reminder: the time and the time zone, but not its content. The notification only says that your check-in is ready.',
          'Error logs contain the address of the function and the kind of error, no content.',
          'Only if you connect Canva: the texts of the designs you chose for it, the changes to them, the finished PDFs and the access to your Canva account pass through our server in readable form, because Canva takes no requests directly from web pages. It only passes them on and stores none of it.',
        ],
      },
      {
        title: 'Assistant and external agent',
        points: [
          'An AI can only read what it receives unencrypted. Your question, the project data, documents and memories chosen for it, web pages and forms it reads, and recordings therefore go straight from your device to the AI service: on a computer through the browser extension, on the phone through the Android app. Our server does not receive them.',
          'Every text request explicitly asks the service not to store anything. We cannot check whether it complies.',
          'Routines with websites ask the assistant by themselves when there is something new.',
          'The assistant only proposes emails to offices; your click sends them. The app password of the mailbox is stored encrypted in your account. For sending and fetching, your device encrypts the connection all the way to the mail provider; our server only passes it on and can read neither emails nor password. Answers are also read by the AI service.',
          'If you connect Canva, the access is stored encrypted in your account; the app never sees your Canva password. For an application the AI service receives the texts of your designs. Only words in a copy are changed, and you see every change before you send the application. The copies stay in your Canva account until you delete them there. Disconnecting gives the access back.',
          'If you allow it, the external agent can use models of other companies. It receives nothing from your courses and projects, only its own chats and notes and what you give it there yourself; that can reach those companies too. No other chat can. You can pick Privatemode’s models in every chat; for them your device encrypts the questions itself. If the agent changes to one of KIT’s models while it works, or gives one to subagents, KIT receives what it works with in readable form. The same holds for your own API, if you enter one. Your assistant can read its documents, notes, sources, answers and memory; the parts that fit your question go to the AI service with it.',
        ],
      },
      {
        title: 'Browser extension',
        points: [
          'It never receives your password or your main key. It sends imports encrypted; only this app can open them.',
          'When the assistant searches the web, only words you wrote in the chat yourself, or that are on the public pages it read for it, and the date of these days go to DuckDuckGo. What is only in your documents or memory is not searched for. The external agent words its searches itself. Web pages are read without your logins.',
          'It prepares applications in your own browser, only after your yes: it fills in the form and attaches your CV. A website can read what is in its form, and some upload a file as soon as it is chosen. The application is sent only when you click “Yes, apply”.',
          'Connections last 90 days and can be revoked at any time.',
        ],
      },
      {
        title: 'Android app',
        points: [
          'Names and times from Signal stay on the phone. The app does not read the text of messages.',
          'To keep the phone quiet while you study on another device, the end of the study time is stored on the server, encrypted. Only your devices can read it.',
          'The app is excluded from Android backups, and Android only accepts updates with our signature.',
        ],
      },
      {
        title: 'Access and protection of the website',
        points: [
          'Sign-in by email link, every new account has to be approved, and every account can only fetch its own data.',
          'All connections use HTTPS. The page may only talk to its own server, its own database and Privatemode and loads no foreign scripts.',
          'No advertising, no analytics services, no tracking.',
        ],
      },
    ],
    advice: {
      title: 'What you can do yourself, and where the limits are',
      points: [
        'Keep your encryption password in a password manager. Without the password your content is lost.',
        'While your device stays unlocked, anyone who uses this browser profile can read your content. On other people’s devices, lock it under “Content encryption” or sign out.',
        'Malware on your device or a manipulated browser extension can read unlocked content.',
        'The encryption is tested automatically, but independent experts have not reviewed it yet.',
      ],
    },
  },
};
