// Dependency-light fallback build: bundles the React app into dist/ WITHOUT Vite/esbuild.
// Normal workflow is `npm run build` (Vite). Use this only where Vite can't be installed.
// Needs `typescript`, `react` and `react-dom` resolvable (client/node_modules or global).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const src = path.join(root, 'src');
const out = path.join(root, 'dist');

const searchRoots = [path.join(root, 'node_modules')];
try { searchRoots.push(execSync('npm root -g', { encoding: 'utf8' }).trim()); } catch { /* no npm */ }
searchRoots.push('/opt/npm-tools/node_modules');

function findPackage(name) {
  for (const r of searchRoots) {
    const p = path.join(r, name);
    if (fs.existsSync(path.join(p, 'package.json'))) return p;
  }
  return null;
}
const tsDir = findPackage('typescript');
if (!tsDir) throw new Error('typescript not found');
const ts = createRequire(import.meta.url)(tsDir);

// Production CommonJS entry points, mapped explicitly so process.env.NODE_ENV checks disappear.
const reactDir = findPackage('react');
const reactDomDir = findPackage('react-dom');
const schedulerDir = findPackage('scheduler') || (reactDomDir && path.join(path.dirname(reactDomDir), 'scheduler'));
if (!reactDir || !reactDomDir || !schedulerDir) throw new Error('react / react-dom / scheduler not found');
const EXTERNAL = {
  react: path.join(reactDir, 'cjs/react.production.js'),
  'react/jsx-runtime': path.join(reactDir, 'cjs/react-jsx-runtime.production.js'),
  'react-dom': path.join(reactDomDir, 'cjs/react-dom.production.js'),
  'react-dom/client': path.join(reactDomDir, 'cjs/react-dom-client.production.js'),
  scheduler: path.join(schedulerDir, 'cjs/scheduler.production.js'),
};

const modules = new Map(); // absolute path -> code
const order = [];

function addFile(file) {
  if (modules.has(file)) return;
  modules.set(file, null);
  let code = fs.readFileSync(file, 'utf8');
  if (/\.[jt]sx?$/.test(file) && file.startsWith(src)) {
    code = code.replace(/^import\s+['"]\.\/styles\.css['"];?\s*$/m, '');
    code = ts.transpileModule(code, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
  }
  modules.set(file, code);
  order.push(file);
  for (const m of code.matchAll(/require\((['"])([^'"]+)\1\)/g)) resolve(m[2], file);
}

function resolve(spec, from) {
  if (EXTERNAL[spec]) { addFile(EXTERNAL[spec]); return EXTERNAL[spec]; }
  if (spec.startsWith('.')) {
    const base = path.resolve(path.dirname(from), spec);
    for (const c of [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js')]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) { addFile(c); return c; }
    }
    throw new Error(`Cannot resolve ${spec} from ${from}`);
  }
  throw new Error(`Unmapped dependency "${spec}" imported by ${from}`);
}

addFile(path.join(src, 'main.jsx'));

// Build the lookup tables used by the tiny runtime.
const ids = new Map([...modules.keys()].map((f, i) => [f, i]));
const table = {};
for (const [file, code] of modules) {
  const map = {};
  for (const m of code.matchAll(/require\((['"])([^'"]+)\1\)/g)) map[m[2]] = ids.get(resolve(m[2], file));
  table[ids.get(file)] = { map, fn: `function(module,exports,require){${code}\n}` };
}

const bundle = `(function(){
var process={env:{NODE_ENV:'production'}};
var defs={${Object.entries(table).map(([id, t]) => `${id}:[${t.fn},${JSON.stringify(t.map)}]`).join(',')}};
var cache={};
function load(id){
  if(cache[id])return cache[id].exports;
  var m=cache[id]={exports:{}};var d=defs[id];
  d[0].call(m.exports,m,m.exports,function(s){return load(d[1][s]);});
  return m.exports;
}
load(${ids.get(path.join(src, 'main.jsx'))});
})();`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
fs.writeFileSync(path.join(out, 'assets', 'app.js'), bundle);
fs.copyFileSync(path.join(src, 'styles.css'), path.join(out, 'assets', 'app.css'));
fs.copyFileSync(path.join(root, 'public', 'favicon.svg'), path.join(out, 'favicon.svg'));
fs.writeFileSync(
  path.join(out, 'index.html'),
  fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    .replace('</head>', '    <link rel="stylesheet" href="/assets/app.css" />\n  </head>')
    .replace('<script type="module" src="/src/main.jsx"></script>', '<script defer src="/assets/app.js"></script>')
);
console.log(`Built ${modules.size} modules -> ${path.relative(process.cwd(), out)} (${(bundle.length / 1024).toFixed(0)} KB)`);
