import { HttpErrorResponse, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { of, switchMap, throwError, timer } from 'rxjs';
import { OfflineBackend } from './offline-backend';

/** Answers every /api request from the device instead of a server. */
export const offlineApiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/')) {
    return next(req);
  }
  const { status, body } = inject(OfflineBackend).handle(req.method, req.url, req.body);
  // Real requests never answer synchronously, and components rely on that
  return timer(0).pipe(
    switchMap(() =>
      status < 400
        ? of(new HttpResponse({ status, body, url: req.url }))
        : throwError(() => new HttpErrorResponse({ status, error: body, url: req.url }))
    )
  );
};
