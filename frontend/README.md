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
