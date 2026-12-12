import { Injectable } from '@angular/core';

const STORAGE_KEY = 'setting.reduceMotion';
const DEFAULT: boolean = false;

@Injectable({ providedIn: 'root' })
export class ReduceMotionSettingService {
  private current: boolean = this.load();

  constructor() {
    this.apply();
  }

  get value(): boolean {
    return this.current;
  }

  setValue(value: boolean): void {
    this.current = value;
    try {
      localStorage.setItem(STORAGE_KEY, String(this.current));
    } catch {
      // Storage unavailable; the choice just won't persist
    }
    this.apply();
  }

  private load(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'true' ? true : DEFAULT;
    } catch {
      return DEFAULT;
    }
  }

  private apply(): void {
    document.documentElement.classList.toggle('setting-reduce-motion', this.current);
  }
}
