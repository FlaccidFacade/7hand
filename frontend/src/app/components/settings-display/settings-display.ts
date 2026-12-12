import { Component, inject } from '@angular/core';
import { ReduceMotionSettingService } from '../../services/reduce-motion-setting.service';
import { TableColorSettingService } from '../../services/table-color-setting.service';
// settings:imports
import { DisplayMode, DisplayModeService, MAX_CARD_SIZE, MIN_CARD_SIZE } from '../../services/display-mode.service';

@Component({
  imports: [],
  selector: 'app-settings-display',
  styleUrl: './settings-display.css',
  template: `
    <fieldset class="display-setting">
      <legend>Display</legend>
      @for (option of options; track option.value) {
        <label>
          <input
            type="radio"
            name="displayMode"
            [value]="option.value"
            [checked]="displayMode.mode === option.value"
            (change)="displayMode.setMode(option.value)"
          />
          {{ option.label }}
        </label>
      }
    </fieldset>
    <div class="card-size-setting">
      <label for="cardSize">Card size: {{ displayMode.cardSize }}%</label>
      <input
        id="cardSize"
        type="range"
        step="5"
        [min]="minSize"
        [max]="maxSize"
        [value]="displayMode.cardSize"
        (input)="displayMode.setCardSize(+$any($event.target).value)"
      />
      <button type="button" (click)="displayMode.setCardSize(100)">Reset</button>
    </div>
    <div class="reduce-motion-setting">
      <label class="setting-row">Reduce Motion</label> 
      <input type="checkbox" [checked]="reduceMotionSetting.value" (change)="reduceMotionSetting.setValue($any($event.target).checked)" />
    </div>
    <div class="setting-row">
      <label for="tableColor">Table color</label>
      <input
        id="tableColor"
        type="color"
        [value]="tableColorSetting.value"
        (input)="tableColorSetting.setValue($any($event.target).value)"
      />
    </div>
    <!-- settings:controls -->
  `,
})
export class SettingsDisplay {
  protected reduceMotionSetting = inject(ReduceMotionSettingService);
  protected tableColorSetting = inject(TableColorSettingService);
  // settings:members
  protected displayMode = inject(DisplayModeService);
  protected minSize = MIN_CARD_SIZE;
  protected maxSize = MAX_CARD_SIZE;
  protected options: { value: DisplayMode; label: string }[] = [
    { value: 'auto', label: 'Automatic (match this device)' },
    { value: 'phone', label: 'Phone' },
    { value: 'computer', label: 'Computer' },
  ];
}
