import { TestBed } from '@angular/core/testing';
import { ReduceMotionSettingService } from './reduce-motion-setting.service';

describe('ReduceMotionSettingService', () => {
  beforeEach(() => {
    localStorage.removeItem('setting.reduceMotion');
    TestBed.resetTestingModule();
  });

  it('should apply a changed value to the document and persist it', () => {
    const service = TestBed.inject(ReduceMotionSettingService);
    service.setValue(true);
    expect(document.documentElement.classList.contains('setting-reduce-motion')).toBeTrue();
    expect(localStorage.getItem('setting.reduceMotion')).toBe('true');
  });

  it('should restore the saved value on startup', () => {
    localStorage.setItem('setting.reduceMotion', 'true');
    expect(TestBed.inject(ReduceMotionSettingService).value).toBe(true);
  });
});
