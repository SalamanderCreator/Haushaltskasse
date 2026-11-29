# 🧾 Haushaltskasse

Gemeinsame Ausgaben aufschreiben, aufteilen und ausgleichen – ähnlich wie Tricount, aber als Haushalt mit **Bereichen**.

- **Bereiche** (z. B. Allgemein, Camper, Vanlife) mit eigenen **Kategorien** und Emoji-Symbolen, beliebig erweiterbar
- **Personen** werden Bereichen zugeordnet und tragen dort automatisch die Kosten mit. So kann man jemanden nur zu „Vanlife“ einladen, auch wenn die Person selbst einen eigenen Haushalt hat (oder keinen)
- **Schnell eintragen**: Betrag + Kategorie genügt. Name optional, Zahler ist automatisch, wer einträgt (änderbar)
- **Aufteilung** gleich, in **Prozent** oder als **Betrag**: einzelne Werte eintragen, der Rest wird auf die übrigen verteilt
- **Fremdwährungen** mit aktuellem Kurs in Euro umgerechnet (EZB-Kurse über frankfurter.dev, Ersatz open.er-api.com). Der Kurs wird beim Eintragen gespeichert und ist änderbar
- **Wiederkehrende Kosten**: monatlich, alle 4 Wochen, wöchentlich, jährlich oder eigener Turnus, optional mit Enddatum
- **Salden** gesamt und je Bereich, mit möglichst wenigen Ausgleichszahlungen und Knopf zum **virtuellen Ausgleichen**
- **Statistik** je Bereich, je Kategorie, je Person und Monat, wahlweise Gesamtausgaben oder „mein Anteil“
- Läuft als **Web-App** (am Handy „Zum Startbildschirm hinzufügen“), funktioniert auch offline
- Export / Import als JSON

## Betrieb

Die App ist eine statische Seite ohne Build-Schritt. Sie läuft über GitHub Pages:
**Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**.

### Modus 1: nur lokal (Standard)
Ohne weitere Einrichtung speichert die App alles im Browser des jeweiligen Geräts. Unter *Einstellungen → Ich bin* wählt man, wer auf diesem Gerät einträgt.

### Modus 2: gemeinsam über mehrere Geräte (Supabase, kostenlos)
1. Auf [supabase.com](https://supabase.com) ein kostenloses Konto und ein neues Projekt anlegen (Region z. B. Frankfurt).
2. Im Projekt **SQL Editor → New query**, den Inhalt von [`supabase/schema.sql`](supabase/schema.sql) einfügen und **Run** klicken.
3. **Authentication → URL Configuration**: als *Site URL* die GitHub-Pages-Adresse eintragen (z. B. `https://<name>.github.io/haushaltskasse/`) und dieselbe Adresse unter *Redirect URLs* hinzufügen.
4. Optional, damit die Anmeldung auch in der installierten App gut klappt: **Authentication → Email Templates → Magic Link** um `Code: {{ .Token }}` ergänzen. Dann kann man den Code direkt in der App eintippen.
5. **Project Settings → API**: *Project URL* und den *anon public* Key in [`config.js`](config.js) eintragen und committen.

Danach meldet man sich per E-Mail an. Personen lädt man unter *Einstellungen → Personen → Einladungslink* ein: Person anlegen, Bereiche anhaken, Link schicken. Wer nur zu einem Bereich gehört, sieht auch nur dessen Ausgaben. Admins sehen alles.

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
| `store.js` | Datenhaltung lokal bzw. Supabase |
| `app.js` | Oberfläche |
| `supabase/schema.sql` | Tabellen, Zugriffsrechte, Einladungen |
