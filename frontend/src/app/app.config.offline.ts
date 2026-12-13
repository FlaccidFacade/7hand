import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, Routes, withHashLocation } from '@angular/router';
import { routes } from './app.routes';
import { LobbyService } from './services/lobby.service';
import { OfflineBackend } from './offline/offline-backend';
import { offlineApiInterceptor } from './offline/offline-api.interceptor';

// Opening the file goes straight to the table, resuming the game in progress when there is one
const offlineRoutes: Routes = routes.map(route =>
  route.path === '' ? { ...route, redirectTo: () => inject(OfflineBackend).resumePath() } : route
);

// Saves every move, so a phone that unloads the page in the background loses nothing
function persistGames(): void {
  const lobbyService = inject(LobbyService);
  const backend = inject(OfflineBackend);
  // The saved game is in place before the first screen renders, so resuming never flashes the landing page
  const saved = backend.activeLobby();
  if (saved) {
    lobbyService.updateLobby(saved);
  }
  let lobbyId: string | null = null;
  lobbyService.getCurrentLobby().subscribe(lobby => (lobbyId = lobby?.lobbyId ?? null));
  lobbyService.getGameState().subscribe(state => {
    if (lobbyId && state) {
      backend.saveGameState(lobbyId, state);
    }
  });
}

/** Configuration of the single-file build that runs on a phone with no server (see npm run build:offline). */
export const offlineAppConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(offlineRoutes, withHashLocation()),
    provideHttpClient(withInterceptors([offlineApiInterceptor])),
    provideAppInitializer(() => inject(OfflineBackend).prepareDevice()),
    provideAppInitializer(persistGames)
  ]
};
