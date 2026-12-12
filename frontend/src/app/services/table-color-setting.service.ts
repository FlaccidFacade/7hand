import { Injectable } from '@angular/core';

export type TableColorValue = string;
const STORAGE_KEY = 'setting.tableColor';
export const DEFAULT_TABLE_COLOR = '#2e7d32';
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

@Injectable({ providedIn: 'root' })
export class TableColorSettingService {
  private current: TableColorValue = this.load();

  constructor() {
    this.apply();
  }

  get value(): TableColorValue {
    return this.current;
  }

  setValue(value: TableColorValue): void {
    if (!HEX_COLOR.test(value)) {
      return;
    }
    this.current = value;
    try {
      localStorage.setItem(STORAGE_KEY, this.current);
    } catch {
      // Storage unavailable; the choice just won't persist
    }
    this.apply();
  }

  private load(): TableColorValue {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return HEX_COLOR.test(saved ?? '') ? saved! : DEFAULT_TABLE_COLOR;
    } catch {
      return DEFAULT_TABLE_COLOR;
    }
  }

  private apply(): void {
    document.documentElement.style.setProperty('--table-color', this.current);
  }
}
