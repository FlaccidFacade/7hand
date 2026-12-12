#!/usr/bin/env python3
"""
Scaffold a new user setting for the Angular frontend.

Usage (from frontend/):
    python3 scripts/add_setting.py "Reduce motion" --type toggle
    python3 scripts/add_setting.py "Hand spacing" --type range --min 50 --max 150 --step 5 --default 100
    python3 scripts/add_setting.py "Table color" --type choice --options green,blue,red
    npm run add-setting -- "Reduce motion" --type toggle

What it does:
  * creates src/app/services/<name>-setting.service.ts: a localStorage-backed service that
    applies the value to <html> as it loads and whenever it changes
  * creates a matching spec file
  * injects the service and its control into settings-display.ts (at the "settings:" markers)
  * injects the service into app.ts so the saved value is applied at startup

How the value reaches your CSS:
  toggle  -> class "setting-<name>" on <html>        e.g. :host-context(.setting-reduce-motion) .x {}
  range   -> CSS variable "--<name>" on <html>        e.g. width: calc(100px * var(--hand-spacing, 1))
  choice  -> attribute "data-<name>" on <html>        e.g. :host-context([data-table-color='blue']) .x {}
  For range settings, --percent stores 5..150 style numbers but exposes value/100 to CSS.

Use --dry-run to print what would change without writing anything.
"""

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / 'src' / 'app'
SERVICES = APP / 'services'
SETTINGS_COMPONENT = APP / 'components' / 'settings-display' / 'settings-display.ts'
APP_TS = APP / 'app.ts'


def words(name: str) -> list[str]:
    spaced = re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', name)
    parts = re.findall(r'[A-Za-z0-9]+', spaced)
    if not parts:
        sys.exit('Setting name must contain letters or digits')
    return [p.lower() for p in parts]


def kebab(parts): return '-'.join(parts)
def camel(parts): return parts[0] + ''.join(p.capitalize() for p in parts[1:])
def pascal(parts): return ''.join(p.capitalize() for p in parts)


def service_source(a) -> str:
    cls, key, v = a.cls, a.storage_key, a.value_type
    if a.type == 'toggle':
        types = ''
        default = 'false'
        load = f"      return localStorage.getItem(STORAGE_KEY) === 'true' ? true : DEFAULT;"
        save = 'String(this.current)'
        apply = f"    document.documentElement.classList.toggle('setting-{a.kebab}', this.current);"
        setter = 'setValue(value: boolean): void {\n    this.current = value;'
    elif a.type == 'range':
        types = (f'export const MIN_{a.const} = {a.min};\n'
                 f'export const MAX_{a.const} = {a.max};\n')
        default = str(a.default)
        load = (f"      const saved = Number(localStorage.getItem(STORAGE_KEY));\n"
                f"      return saved >= MIN_{a.const} && saved <= MAX_{a.const} ? saved : DEFAULT;")
        save = 'String(this.current)'
        scale = ' / 100' if a.percent else ''
        apply = f"    document.documentElement.style.setProperty('--{a.kebab}', String(this.current{scale}));"
        setter = (f'setValue(value: number): void {{\n'
                  f'    this.current = Math.min(MAX_{a.const}, Math.max(MIN_{a.const}, Math.round(value) || DEFAULT));')
    else:
        opts = ', '.join(f"'{o}'" for o in a.options)
        types = f"export const {a.const}_OPTIONS = [{opts}] as const;\nexport type {cls}Value = (typeof {a.const}_OPTIONS)[number];\n"
        default = f"'{a.default}'"
        load = (f"      const saved = localStorage.getItem(STORAGE_KEY);\n"
                f"      return ({a.const}_OPTIONS as readonly string[]).includes(saved ?? '') ? (saved as {cls}Value) : DEFAULT;")
        save = 'this.current'
        apply = f"    document.documentElement.setAttribute('data-{a.kebab}', this.current);"
        setter = f'setValue(value: {cls}Value): void {{\n    this.current = value;'

    return f"""import {{ Injectable }} from '@angular/core';

{types}const STORAGE_KEY = '{key}';
const DEFAULT: {v} = {default};

@Injectable({{ providedIn: 'root' }})
export class {cls}SettingService {{
  private current: {v} = this.load();

  constructor() {{
    this.apply();
  }}

  get value(): {v} {{
    return this.current;
  }}

  {setter}
    try {{
      localStorage.setItem(STORAGE_KEY, {save});
    }} catch {{
      // Storage unavailable; the choice just won't persist
    }}
    this.apply();
  }}

  private load(): {v} {{
    try {{
{load}
    }} catch {{
      return DEFAULT;
    }}
  }}

  private apply(): void {{
{apply}
  }}
}}
"""


def spec_source(a) -> str:
    cls = a.cls
    if a.type == 'toggle':
        change, expected = 'service.setValue(true);', "expect(document.documentElement.classList.contains('setting-%s')).toBeTrue();" % a.kebab
        stored = "'true'"
        val = 'true'
    elif a.type == 'range':
        mid = a.max if a.default != a.max else a.min
        change = f'service.setValue({mid});'
        scale = ' / 100' if a.percent else ''
        expected = f"expect(document.documentElement.style.getPropertyValue('--{a.kebab}')).toBe(String({mid}{scale}));"
        stored = f"'{mid}'"
        val = str(mid)
    else:
        other = next((o for o in a.options if o != a.default), a.default)
        change = f"service.setValue('{other}');"
        expected = f"expect(document.documentElement.getAttribute('data-{a.kebab}')).toBe('{other}');"
        stored = f"'{other}'"
        val = f"'{other}'"
    return f"""import {{ TestBed }} from '@angular/core/testing';
import {{ {cls}SettingService }} from './{a.kebab}-setting.service';

describe('{cls}SettingService', () => {{
  beforeEach(() => {{
    localStorage.removeItem('{a.storage_key}');
    TestBed.resetTestingModule();
  }});

  it('should apply a changed value to the document and persist it', () => {{
    const service = TestBed.inject({cls}SettingService);
    {change}
    {expected}
    expect(localStorage.getItem('{a.storage_key}')).toBe({stored});
  }});

  it('should restore the saved value on startup', () => {{
    localStorage.setItem('{a.storage_key}', {stored});
    expect(TestBed.inject({cls}SettingService).value).toBe({val});
  }});
}});
"""


def control_markup(a) -> str:
    svc, label = a.member, a.label
    if a.type == 'toggle':
        return f"""    <label class="setting-row">
      <input type="checkbox" [checked]="{svc}.value" (change)="{svc}.setValue($any($event.target).checked)" />
      {label}
    </label>
"""
    if a.type == 'range':
        return f"""    <div class="setting-row">
      <label for="{a.camel}">{label}: {{{{ {svc}.value }}}}</label>
      <input
        id="{a.camel}"
        type="range"
        step="{a.step}"
        min="{a.min}"
        max="{a.max}"
        [value]="{svc}.value"
        (input)="{svc}.setValue(+$any($event.target).value)"
      />
    </div>
"""
    return f"""    <fieldset class="setting-row">
      <legend>{label}</legend>
      @for (option of {a.camel}Options; track option) {{
        <label>
          <input
            type="radio"
            name="{a.camel}"
            [value]="option"
            [checked]="{svc}.value === option"
            (change)="{svc}.setValue(option)"
          />
          {{{{ option }}}}
        </label>
      }}
    </fieldset>
"""


def insert_before(text: str, marker_re: str, addition: str, path: Path) -> str:
    match = re.search(marker_re, text, re.M)
    if not match:
        sys.exit(f'Marker not found in {path.relative_to(ROOT)}: {marker_re}')
    return text[:match.start()] + addition + text[match.start():]


def main() -> None:
    ap = argparse.ArgumentParser(description='Scaffold a new frontend setting')
    ap.add_argument('name', help='Setting name, e.g. "Reduce motion"')
    ap.add_argument('--type', choices=['toggle', 'range', 'choice'], default='toggle')
    ap.add_argument('--label', help='Text shown in the settings modal (default: the name)')
    ap.add_argument('--min', type=int, default=0)
    ap.add_argument('--max', type=int, default=100)
    ap.add_argument('--step', type=int, default=1)
    ap.add_argument('--default', help='Default value (range: number, choice: one of the options)')
    ap.add_argument('--percent', action='store_true', help='range: expose value/100 to CSS')
    ap.add_argument('--options', help='choice: comma-separated options')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    parts = words(a.name)
    a.kebab, a.camel, a.cls = kebab(parts), camel(parts), pascal(parts)
    a.const = '_'.join(parts).upper()
    a.member = a.camel + 'Setting'
    a.storage_key = 'setting.' + a.camel
    a.label = a.label or a.name[:1].upper() + a.name[1:]

    if a.type == 'choice':
        a.options = [o.strip() for o in (a.options or '').split(',') if o.strip()]
        if len(a.options) < 2:
            sys.exit('--options needs at least two comma-separated values')
        a.default = a.default or a.options[0]
        if a.default not in a.options:
            sys.exit('--default must be one of --options')
        a.value_type = a.cls + 'Value'
    elif a.type == 'range':
        if a.min >= a.max:
            sys.exit('--min must be less than --max')
        a.default = int(a.default) if a.default is not None else a.min
        if not a.min <= a.default <= a.max:
            sys.exit('--default must be between --min and --max')
        a.value_type = 'number'
    else:
        a.value_type = 'boolean'

    service_path = SERVICES / f'{a.kebab}-setting.service.ts'
    spec_path = SERVICES / f'{a.kebab}-setting.service.spec.ts'
    if service_path.exists():
        sys.exit(f'{service_path.relative_to(ROOT)} already exists')

    service_file = f'../../services/{a.kebab}-setting.service'
    names = [f'{a.cls}SettingService']
    if a.type == 'range':
        names += [f'MAX_{a.const}', f'MIN_{a.const}']
    members = f'  protected {a.member} = inject({a.cls}SettingService);\n'
    if a.type == 'choice':
        names.append(f'{a.const}_OPTIONS')
        members += f'  protected {a.camel}Options = {a.const}_OPTIONS;\n'

    settings = SETTINGS_COMPONENT.read_text()
    settings = insert_before(settings, r'^// settings:imports',
                             f"import {{ {', '.join(names)} }} from '{service_file}';\n", SETTINGS_COMPONENT)
    settings = insert_before(settings, r'^\s*<!-- settings:controls -->', control_markup(a), SETTINGS_COMPONENT)
    settings = insert_before(settings, r'^\s*// settings:members', members, SETTINGS_COMPONENT)

    app = APP_TS.read_text()
    app = insert_before(app, r'^// settings:imports',
                        f"import {{ {a.cls}SettingService }} from './services/{a.kebab}-setting.service';\n", APP_TS)
    app = insert_before(app, r'^\s*// settings:services',
                        f'  protected {a.member} = inject({a.cls}SettingService);\n', APP_TS)

    outputs = {service_path: service_source(a), spec_path: spec_source(a),
               SETTINGS_COMPONENT: settings, APP_TS: app}
    for path, content in outputs.items():
        print(('would write ' if a.dry_run else 'wrote ') + str(path.relative_to(ROOT)))
        if not a.dry_run:
            path.write_text(content)
    print('\nNext: style it with the hook shown in the script header, then run `npm run test:unit`.')


if __name__ == '__main__':
    main()
