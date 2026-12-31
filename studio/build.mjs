import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import standalone from 'ajv/dist/standalone/index.js';
import { materials, schema as loadSchema } from './materials.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
await Promise.all(['build', 'dist'].map(dir => mkdir(dir, { recursive: true })));

// Precompile the shared v1 schemas so the browser does not need eval or a CDN.
await materials();
const sources = '../protocols/extensions/';
const definitions = {};
const release = JSON.parse(await readFile('../contracts/v1/lab-catalog.json', 'utf8'));
for (const name of release.extensions) {
  const item = JSON.parse(await readFile(sources + name + '.json', 'utf8'));
  if (item.id !== name || !release.entries[name] || item.layer !== release.layers[name]) {
    throw new Error('协议实现与发布目录不一致 · ' + name);
  }
  for (const version of item.programs) {
    version.source = (await readFile(sources + version.id + '.py', 'utf8')).replace(/\r\n?/g, '\n');
  }
  definitions[name] = item;
}
await writeFile('build/extensions.json', JSON.stringify(definitions));
for (const name of ['project', 'message', 'protocols', 'experiment', 'reference', 'interface']) {
  const raw = JSON.stringify(await loadSchema(name));
  const schema = JSON.parse(raw, (key, value) => {
    // Ajv derives the mapping from literal tags, rather than OpenAPI's mapping table.
    if (key === 'discriminator') return { propertyName: value.propertyName };
    return value;
  });
  const ajv = new Ajv({
    discriminator: true, strictTypes: false, ownProperties: true,
    code: { source: true }, inlineRefs: false,
  });
  const check = ajv.compile(schema);
  await writeFile(`build/${name}.cjs`, standalone(ajv, check));
}

const common = {
  absWorkingDir: process.cwd(),
  bundle: true, format: 'iife', target: 'es2022', minify: true, legalComments: 'inline',
  logLevel: 'info', outdir: 'dist',
};
// A Windows checkout and a source archive may use different line endings.
const readText = async file => (await readFile(file, 'utf8')).replace(/\r\n?/g, '\n');
const asset = async file => writeFile('dist/' + file, await readText(file));
await Promise.all([
  build({ ...common, entryPoints: ['src/app.js', 'src/studio.css'] }),
  build({ ...common, entryPoints: ['src/codemirror.js'], globalName: 'StudioPython' }),
  asset('index.html'),
  asset('mark.svg'),
]);

// Keep dependency notices in the offline bundle, including transitive modules.
const packages = JSON.parse(await readFile('package-lock.json', 'utf8')).packages;
const notices = ['# 前端依赖许可'];
for (const [dir, entry] of Object.entries(packages)) {
  if (!dir || dir.startsWith('node_modules/@esbuild/') || /\/(esbuild|playwright-core)$/.test(dir)) continue;
  const name = dir.slice('node_modules/'.length);
  const path = name === 'jsonc-parser' ? 'LICENSE.md' : name === 'require-from-string' ? 'license' : 'LICENSE';
  const license = await readText(dir + '/' + path);
  notices.push('## ' + name + ' ' + entry.version, license.trim());
}
await writeFile('dist/THIRD_PARTY.md', notices.join('\n\n') + '\n');
