# CrewRoster – virtual pilot roster

Plan and log virtual airline flights. Runs in the browser (GitHub Pages) and as a Windows desktop app;
both use the same accounts and the same data, synced through the cloud (Firebase).

- **Accounts & roles**: sign in with username and password.
  - **Pilot**: sees and edits their own roster.
  - **OCC**: views and edits every roster (flights and duties), picks the roster from the top bar.
  - **ADMIN**: everything – all rosters and their settings, plus the **Admin** tab for accounts (create, role, disable, delete).
  - The first start creates the **ADMIN** and **OCC** accounts; pilot accounts are created by the admin.
- **Sync**: changes appear on every signed-in device within seconds. Each device keeps a local copy, so the app also works
  offline and syncs when the connection is back.
- **Calendar** (main screen): month, week and list views; next flight, month totals, flights awaiting actual times.
- **Roster duties** like an airline roster: `OFF`, `HP` (holiday), `SICK` (all-day), `STBY` and `RSVR` (with times).
  Click a day for one-click codes, drag across days to set several, or press **D**.
- **Actual times**: off-block, takeoff, landing, on-block with "Now" buttons and automatic day change; landing rate, fuel, remarks.
- **Delay codes** (IATA AHM 730, e.g. `93/RA`): required when off-block is more than 5 minutes after STD.
  Several codes can share the delay; their minutes must add up to it. Shown in the logbook, CSV export and Summary.
- **Fleet database** (*Fleet* tab): airlines by IATA/ICAO code and one shared aircraft list (registration, ICAO type, name).
  An aircraft can fly for several airlines (e.g. one operator under different codes). OCC and administrators maintain it
  (a list can be pasted, one aircraft per line); everyone signed in can view it. A pilot can fly for several airlines: they tick
  them in *Settings → Pilot profile*. The flight form always shows a **Registration** list (the airline's aircraft; AOG
  aircraft are shown but cannot be chosen, aircraft out of service are hidden; "Other registration" allows any).
- **Defects** (ATA 100 chapter, component, description): reported by pilots from the flight window or the *Fleet* tab.
  OCC is notified, closes defects with a comment, sets an aircraft **AOG** or takes it **out of service**.
- **Notifications** (bell in the top bar): OCC gets defect reports and submitted flight reports; pilots get roster changes
  made by OCC, the publication of their monthly roster and the result of the flight report review.
- **Flight reports**: after a flight the pilot submits the report to OCC; OCC accepts it (the logged times are then locked)
  or rejects it with a comment, and the pilot must write an explanation to resubmit.
- **Monthly planning** (*OCC* tab): OCC starts planning a month; flights and duties OCC adds in that month are drafts the
  pilot cannot see until OCC publishes the month (each pilot is notified).
- **Duty blocks**: flights less than 1:30 apart (STA to next STD) form a block. The calendar (week and list views),
  the flight window and the next-flight card show **check-in** 1:00 before the first STD, the **turnaround** time between
  the flights of a block and **check-out** 0:15 after the last STA. Flights can be moved by dragging them in the week view; drag a block's check-in frame (or Shift+drag one of its flights) to move the whole block.
- **Deadhead crew (DHC)**: a flight can be marked as DHC (the crew travels as passengers). It belongs to the duty block,
  but has no times to log, no flight report and does not count in block hours or flight statistics.
- **Diversions**: with the actual times the pilot reports a diversion (airport, reason, details). Calendar, logbook, map and
  CSV use the airport the flight landed at, and OCC is notified.
- **ACARS**: OCC sends text messages (uplinks, optionally urgent and about a flight) to a pilot; the pilot answers WILCO /
  ROGER / UNABLE or sends a message back to OCC. Unread messages show on the ACARS button in the top bar.
- **Network**: every flight is flown on `VATSIM` or `OFFLINE` (default in the pilot profile); shown in the logbook, CSV and Summary.
- **Route map** on OpenStreetMap or Protomaps, **Summary** with statistics and logbook, **SimBrief** OFP import.

## Setup

### 1. Firebase project (once, free "Spark" plan)

1. Open <https://console.firebase.google.com>, **Create a project** (Google Analytics not needed).
2. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable** (leave "Email link" off).
3. **Build → Firestore Database → Create database** (production mode, a location near you, e.g. `eur3`).
4. **Firestore → Rules**: replace everything with the contents of [`firestore.rules`](firestore.rules) and **Publish**.
5. **Project settings (⚙) → Your apps → Web (`</>`)**: register an app (no hosting), copy the `firebaseConfig` values
   into [`public/js/firebase-config.js`](public/js/firebase-config.js).
6. **Authentication → Settings → Authorized domains**: add `<your-github-name>.github.io`.

Usernames are stored in Firebase Authentication as `<username>@crewroster.local` (no e-mails are ever sent).

### 2. Website on GitHub Pages

1. Put this folder in a GitHub repository (branch `main`).
2. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Every push to `main` builds and publishes the site
   ([`.github/workflows/pages.yml`](.github/workflows/pages.yml)) at `https://<your-github-name>.github.io/<repository>/`.

If you use your own Protomaps API key, allow the `github.io` address for it in the Protomaps dashboard.

### 3. Desktop app

```powershell
npm install
npm run dist
```

creates `dist\CrewRoster-Setup-2.0.0.exe` (installer) and `dist\CrewRoster-Portable-2.0.0.exe`.
The installers are not code-signed, so Windows SmartScreen may warn on first start: *More info → Run anyway*.
On a computer with a roster from CrewRoster 1.x, the pilot is offered to import it into their account after signing in
(also available in *Settings → Data*).

## Passwords

Users change their own password in *Settings → Account*. A forgotten password cannot be reset from the app
(Firebase allows that only with server access): delete the login in the Firebase console (*Authentication → Users*),
delete the account in the Admin tab and create it again.

## Development

```powershell
npm install
npm start               # desktop app from source (bundles Firebase and the airport database first)
npm run build:site      # static website into site\
npm run emulators       # local Firebase emulators (needs Java 21); open the app with ?emulator on localhost
npm run dist            # Windows installer and portable exe into dist\
```

The desktop app serves the web app on `http://localhost:47810` (only reachable from this computer).
