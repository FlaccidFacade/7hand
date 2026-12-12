import { TestBed } from '@angular/core/testing';
import { TableColorSettingService } from './table-color-setting.service';

describe('TableColorSettingService', () => {
  beforeEach(() => {
    localStorage.removeItem('setting.tableColor');
    TestBed.resetTestingModule();
  });

  it('should apply a changed value to the document and persist it', () => {
    const service = TestBed.inject(TableColorSettingService);
    service.setValue('#1f5fd1');
    expect(document.documentElement.style.getPropertyValue('--table-color')).toBe('#1f5fd1');
    expect(localStorage.getItem('setting.tableColor')).toBe('#1f5fd1');
  });

  it('should restore the saved value on startup', () => {
    localStorage.setItem('setting.tableColor', '#1f5fd1');
    expect(TestBed.inject(TableColorSettingService).value).toBe('#1f5fd1');
  });

  it('should ignore values that are not hex colors', () => {
    const service = TestBed.inject(TableColorSettingService);
    service.setValue('red');
    expect(service.value).toBe('#2e7d32');
  });
});
