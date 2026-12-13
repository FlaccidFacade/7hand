import './app/offline/storage-shim';
import { bootstrapApplication } from '@angular/platform-browser';
import { offlineAppConfig } from './app/app.config.offline';
import { App } from './app/app';

bootstrapApplication(App, offlineAppConfig)
  .catch((err) => console.error(err));
