# CardGameFrontend

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 20.0.2.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Karma](https://karma-runner.github.io) test runner, use the following command:

```bash
ng test
```

### Available Test Scripts

- `npm test` - Run all tests (including health service tests)
- `npm run test:unit` - Run unit tests excluding health service tests
- `npm run test:ci` - Run tests in CI mode with ChromeHeadlessCI configuration

### CI Testing Configuration

For CI environments, the project uses a custom Chrome launcher (`ChromeHeadlessCI`) that includes browser flags to prevent external network calls:

- Disables background networking and telemetry
- Prevents external service connections (Google APIs, update services)
- Optimized for containerized CI environments
- Includes `--no-sandbox` and `--disable-dev-shm-usage` for Docker compatibility

The CI configuration is defined in `karma.conf.js` and ensures reliable test execution in environments with network restrictions.

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.

## Adding a setting

`npm run add-setting -- "Reduce motion" --type toggle` (also `--type range --min 50 --max 150 --step 5 --default 100 [--percent]` and `--type choice --options a,b,c`) scaffolds a localStorage-backed setting service with a spec, adds its control to the settings modal and loads it at startup. Run `python3 scripts/add_setting.py --help` for details, and add `--dry-run` to preview.

## Phone build (single file)

`npm run build:offline` writes `dist/7hand-offline.html`: the whole game in one file that can be copied to a phone and opened from its file manager, with no server or internet. It plays against the computer players; games with other people need the online version.

- The build uses the `offline` configuration in `angular.json` (`src/main.offline.ts`, `src/index.offline.html`) and `scripts/inline-offline.mjs` to pack the output into one page.
- `src/app/offline/` replaces the server: accounts, lobbies and the bot-game deal live in the phone's storage, and the game resumes where it left off when the file is opened again.
- The first launch signs in a local player named "Player"; use Logout to register another name.

## Android app (APK)

`npm run build:apk` wraps that page in a small full-screen Android app (`dist/7hand.apk`): no address bar, locked to landscape, and the game ships inside the app so it needs no network. Run `npm run build:offline` first. The first run needs `npm run build:apk -- --accept-sdk-license`, which downloads the Android SDK pieces (about 430 MB, into `~/.cache/7hand-android`) and accepts their license for you; it also needs a JDK 17+.

- The app is a thin WebView shell in `android/` (`MainActivity.java`, manifest, icon). To show a hosted copy of the site later, change `START_URL` there and add the `INTERNET` permission.
- It is signed with `~/.android/7hand.keystore` (created on first use). Keep that file to update an installed app in place; with a different key, uninstall the old app first, which also clears its saved games.
- A phone held sideways (short, touch, landscape) uses the phone layout with the controls beside the cards, and draws the cards 25% larger.

