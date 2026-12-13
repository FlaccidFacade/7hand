import { DisplayModeService, SIDEWAYS_CARD_SCALE } from './display-mode.service';

describe('DisplayModeService', () => {
  const root = document.documentElement;

  // Pretends the screen is narrow and/or short, held sideways, with or without a touch screen
  const stubScreen = (screen: { narrow?: boolean; sideways?: boolean; touch?: boolean }) => {
    spyOn(window, 'matchMedia').and.callFake(
      (query: string) =>
        ({
          // The phone query is the only one that mentions the pointer
          matches: query.includes('pointer')
            ? !!screen.narrow || (!!screen.sideways && !!screen.touch)
            : !!screen.sideways,
          addEventListener: () => undefined
        }) as unknown as MediaQueryList
    );
  };

  beforeEach(() => {
    localStorage.removeItem('displayMode');
    localStorage.removeItem('cardSizePercent');
  });

  afterEach(() => {
    root.classList.remove('phone-mode', 'phone-landscape');
    root.style.removeProperty('--setting-card-size');
    localStorage.removeItem('displayMode');
    localStorage.removeItem('cardSizePercent');
  });

  it('should treat a touch screen held sideways as a phone and draw larger cards', () => {
    stubScreen({ sideways: true, touch: true });
    new DisplayModeService();
    expect(root.classList.contains('phone-mode')).toBeTrue();
    expect(root.classList.contains('phone-landscape')).toBeTrue();
    expect(Number(root.style.getPropertyValue('--setting-card-size'))).toBeCloseTo(SIDEWAYS_CARD_SCALE);
  });

  it('should keep an upright phone at the normal card size', () => {
    stubScreen({ narrow: true });
    new DisplayModeService();
    expect(root.classList.contains('phone-mode')).toBeTrue();
    expect(root.classList.contains('phone-landscape')).toBeFalse();
    expect(Number(root.style.getPropertyValue('--setting-card-size'))).toBe(1);
  });

  it('should not turn a short desktop window into a phone', () => {
    stubScreen({ sideways: true, touch: false });
    new DisplayModeService();
    expect(root.classList.contains('phone-mode')).toBeFalse();
    expect(root.classList.contains('phone-landscape')).toBeFalse();
  });

  it('should apply the chosen card size on top of the sideways scale', () => {
    stubScreen({ sideways: true, touch: true });
    const service = new DisplayModeService();
    service.setCardSize(80);
    expect(Number(root.style.getPropertyValue('--setting-card-size'))).toBeCloseTo(0.8 * SIDEWAYS_CARD_SCALE);
  });

  it('should drop the sideways layout when the player picks the computer display', () => {
    stubScreen({ sideways: true, touch: true });
    const service = new DisplayModeService();
    service.setMode('computer');
    expect(root.classList.contains('phone-mode')).toBeFalse();
    expect(root.classList.contains('phone-landscape')).toBeFalse();
    expect(Number(root.style.getPropertyValue('--setting-card-size'))).toBe(1);
  });
});
