import { Injectable } from '@angular/core';

export type DisplayMode = 'auto' | 'phone' | 'computer';

const STORAGE_KEY = 'displayMode';
const SIZE_KEY = 'cardSizePercent';
export const MIN_CARD_SIZE = 50;
export const MAX_CARD_SIZE = 150;
// A phone is narrow held upright and short held sideways; only touch screens count for the latter,
// so a short desktop window keeps the desktop layout
const PHONE_QUERY = '(max-width: 480px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
const SIDEWAYS_QUERY = '(orientation: landscape) and (max-height: 500px)';
// Sideways there is spare height once the controls sit beside the cards, so the cards are drawn larger
export const SIDEWAYS_CARD_SCALE = 1.25;

@Injectable({ providedIn: 'root' })
export class DisplayModeService {
  private readonly phoneQuery = window.matchMedia(PHONE_QUERY);
  private readonly sidewaysQuery = window.matchMedia(SIDEWAYS_QUERY);
  private current: DisplayMode = this.load();
  private size = this.loadSize();

  constructor() {
    this.phoneQuery.addEventListener('change', () => this.apply());
    this.sidewaysQuery.addEventListener('change', () => this.apply());
    this.apply();
  }

  get cardSize(): number {
    return this.size;
  }

  setCardSize(percent: number): void {
    this.size = Math.min(MAX_CARD_SIZE, Math.max(MIN_CARD_SIZE, Math.round(percent) || 100));
    try {
      localStorage.setItem(SIZE_KEY, String(this.size));
    } catch {
      // Storage unavailable; the choice just won't persist
    }
    this.applySize();
  }

  get mode(): DisplayMode {
    return this.current;
  }

  setMode(mode: DisplayMode): void {
    this.current = mode;
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Storage unavailable; the choice just won't persist
    }
    this.apply();
  }

  private load(): DisplayMode {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved === 'phone' || saved === 'computer' ? saved : 'auto';
    } catch {
      return 'auto';
    }
  }

  private loadSize(): number {
    try {
      const saved = Number(localStorage.getItem(SIZE_KEY));
      return saved >= MIN_CARD_SIZE && saved <= MAX_CARD_SIZE ? saved : 100;
    } catch {
      return 100;
    }
  }

  private applySize(): void {
    const sideways = document.documentElement.classList.contains('phone-landscape');
    const factor = sideways ? SIDEWAYS_CARD_SCALE : 1;
    document.documentElement.style.setProperty('--setting-card-size', String((this.size / 100) * factor));
  }

  private apply(): void {
    const phone = this.current === 'phone' || (this.current === 'auto' && this.phoneQuery.matches);
    const root = document.documentElement;
    root.classList.toggle('phone-mode', phone);
    root.classList.toggle('phone-landscape', phone && this.sidewaysQuery.matches);
    this.applySize();
  }
}
