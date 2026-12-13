// Packs the output of `ng build --configuration offline` into one HTML file that can be copied to a phone and opened there.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(frontend, 'dist', 'offline', 'browser');
const outFile = join(frontend, 'dist', '7hand-offline.html');

const used = new Set(['index.html']);
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const isLocal = ref => !!ref && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
const file = name => {
  used.add(name);
  return readFileSync(join(buildDir, name));
};

// A script ends at the first "</script", and "<!--" can switch the HTML parser into a mode that swallows it
const safeScript = code => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const mimeTypes = { '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };

const html = readFileSync(join(buildDir, 'index.html'), 'utf8')
  .replace(/<link\b[^>]*\srel="stylesheet"[^>]*>/g, tag => {
    const href = attr(tag, 'href');
    return isLocal(href) ? `<style>${file(href).toString('utf8')}</style>` : tag;
  })
  .replace(/<script\b[^>]*><\/script>/g, tag => {
    const src = attr(tag, 'src');
    if (!isLocal(src)) {
      return tag;
    }
    const code = safeScript(file(src).toString('utf8'));
    return tag.replace(/\ssrc="[^"]*"/, '').replace('></script>', () => `>${code}</script>`);
  })
  .replace(/<link\b[^>]*\srel="icon"[^>]*>/g, tag => {
    const href = attr(tag, 'href');
    const type = mimeTypes[extname(href ?? '')];
    return isLocal(href) && type ? tag.replace(href, () => `data:${type};base64,${file(href).toString('base64')}`) : tag;
  });

const stray = readdirSync(buildDir, { recursive: true }).filter(name => /\.(js|css)$/.test(name) && !used.has(name));
if (stray.length > 0) {
  throw new Error(`These build files are not referenced by index.html and cannot be packed: ${stray.join(', ')}`);
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html);
console.log(`Wrote ${outFile} (${Math.round(statSync(outFile).size / 1024)} kB)`);
