# 🧾 Haushaltskasse

Gemeinsame Ausgaben aufschreiben, aufteilen und ausgleichen – ähnlich wie Tricount, aber als Haushalt mit **Bereichen**.

- **Bereiche** (z. B. Allgemein, Camper, Vanlife) mit eigenen **Kategorien** und Emoji-Symbolen, beliebig erweiterbar
- **Personen** werden Bereichen zugeordnet und tragen dort automatisch die Kosten mit. So kann man jemanden nur zu „Vanlife“ einladen, auch wenn die Person selbst einen eigenen Haushalt hat (oder keinen)
- **Schnell eintragen**: Betrag + Kategorie genügt. Name optional, Zahler ist automatisch, wer einträgt (änderbar)
- **Aufteilung** gleich, in **Prozent** oder als **Betrag**: einzelne Werte eintragen, der Rest wird auf die übrigen verteilt
- **Fremdwährungen** mit aktuellem Kurs in Euro umgerechnet (EZB-Kurse über frankfurter.dev, Ersatz open.er-api.com). Der Kurs wird beim Eintragen gespeichert und ist änderbar. Ist kein Kurs erreichbar, warnt die App und man trägt den Kurs oder den Euro-Betrag selbst ein
- **Auf Monate verteilen** (z. B. Jahresversicherung je 1/12 pro Monat in der Statistik)
- **Wiederkehrende Kosten**: monatlich, alle 4 Wochen, wöchentlich, jährlich oder eigener Turnus, optional mit Enddatum
- **Salden** gesamt und je Bereich, mit möglichst wenigen Ausgleichszahlungen und Knopf zum **virtuellen Ausgleichen**
- **Statistik** je Bereich, je Kategorie, je Person und Monat, wahlweise Gesamtausgaben oder „mein Anteil“
- Läuft als **Web-App** (am Handy „Zum Startbildschirm hinzufügen“), funktioniert auch offline
- **Wartung** (z. B. Camper): TÜV, Reifen, Gasprüfung und weitere typische Intervalle, Ausgaben zuordnen, Fristen verlängern, Erinnerung einen Monat vorher (in der App, als Benachrichtigung und per Kalenderdatei). Ausgaben der Kategorie „Reparatur“ mit Verteilzeitraum erscheinen automatisch
- **Tanken** mit Liter und Kilometerstand, Statistik **Verbrauch** (l/100 km, €/100 km). Tankungen ohne km-Stand zählen bis zum nächsten km-Stand mit
- **Suche** (🔍) in den Ausgaben nach Name, Kategorie, Person, Betrag oder Datum
- **Tricount-Import** (CSV-Export je Bereich, Personen und Kategorien werden zugeordnet, Duplikate übersprungen)
- Export / Import als JSON

## Betrieb

Die App ist eine statische Seite ohne Build-Schritt. Sie läuft über GitHub Pages:
**Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**.

### Modus 1: nur lokal (Standard)
Ohne weitere Einrichtung speichert die App alles im Browser des jeweiligen Geräts. Unter *Einstellungen → Ich bin* wählt man, wer auf diesem Gerät einträgt.

### Modus 2: gemeinsam über mehrere Geräte (Supabase, kostenlos)
Die Tabellen liegen im eigenen Schema `haushalt`. Deshalb kann man auch ein **bestehendes** Supabase-Projekt mitbenutzen, ohne dass es mit anderen Apps kollidiert.

1. Auf [supabase.com](https://supabase.com/dashboard) ein Projekt öffnen (oder ein neues anlegen, Region z. B. Frankfurt).
2. **SQL Editor → New query**, den Inhalt von [`supabase/schema.sql`](supabase/schema.sql) einfügen und **Run** klicken. Das Skript kann gefahrlos mehrfach laufen.
3. **Project Settings → Data API → Exposed schemas**: `haushalt` hinzufügen und speichern.
4. **Authentication → URL Configuration → Redirect URLs**: `https://salamandercreator.github.io/Haushaltskasse/**` hinzufügen. Die *Site URL* nur ändern, wenn das Projekt sonst von keiner anderen App benutzt wird.
5. Optional, damit die Anmeldung auch in der installierten App gut klappt: **Authentication → Email Templates → Magic Link** um `Code: {{ .Token }}` ergänzen. Dann kann man den Code direkt in der App eintippen. (Gilt für alle Apps dieses Projekts, schadet aber nicht.)
6. **Project Settings → API**: *Project URL* und den *anon public* Key (bzw. *publishable key*) in [`config.js`](config.js) eintragen und committen.

Danach meldet man sich per E-Mail an. Personen lädt man unter *Einstellungen → Personen → Einladungslink* ein: Person anlegen, Bereiche anhaken, Link schicken. Wer nur zu einem Bereich gehört, sieht auch nur dessen Ausgaben. Admins sehen alles.

**Update für die Wartung:** Wer die Datenbank schon vorher eingerichtet hat, führt einmal [`supabase/update-wartung.sql`](supabase/update-wartung.sql) im SQL Editor aus.

**Update für Tanken (Liter/km):** einmal [`supabase/update-tanken.sql`](supabase/update-tanken.sql) ausführen.

**Push-Erinnerungen für die Wartung** (optional, kommen auch bei geschlossener App):
1. SQL Editor: [`supabase/update-push.sql`](supabase/update-push.sql) ausführen.
2. **Edge Functions → Deploy a new function → Via Editor**, Name `wartung-push`, Inhalt von [`supabase/functions/wartung-push/index.ts`](supabase/functions/wartung-push/index.ts) einfügen, **Deploy**. Danach in den Einstellungen der Funktion *Verify JWT* ausschalten.
3. SQL Editor: [`supabase/cron-push.sql`](supabase/cron-push.sql) ausführen (prüft täglich um 8 Uhr).
4. In der App unter *Wartung → Push-Erinnerung* auf jedem Gerät einschalten (iPhone: nur in der zum Home-Bildschirm hinzugefügten App).

Daten aus dem lokalen Modus lassen sich per Export/Import in den gemeinsamen Haushalt übernehmen.

## Entwicklung

```bash
npm start      # lokaler Server auf http://localhost:8080
npm test       # Tests der Rechenlogik (Aufteilung, Salden, Wiederholungen)
```

| Datei | Inhalt |
|---|---|
| `calc.js` | Aufteilung, Salden, Ausgleichsvorschläge, Wiederholungstermine |
| `fx.js` | Wechselkurse |
| `fuel.js` | Tanken: Verbrauch aus Litern und Kilometerstand |
| `maint.js` | Wartungsintervalle, Fälligkeiten, Kalenderdatei |
| `store.js` | Datenhaltung lokal bzw. Supabase |
| `app.js` | Oberfläche |
| `supabase/schema.sql` | Tabellen, Zugriffsrechte, Einladungen |
