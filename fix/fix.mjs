// "Fix it" in the repository (4 Dec 2026): what Calque cannot write as text, made with fixed commands and no AI, then
// one pull request. Calque decided what to run when the user clicked (web/lib/fixes.ts `workflowItems`):
// - { kind: 'dep', pkg, version, transitive, dir }: the package raised to its fixed version, with npm or pnpm,
//   lockfile only, no install scripts; a package another one brings in gets an override;
// - { kind: 'image', path, src, width, webp }: one of the site's own pictures resized to `width` when wider, and
//   converted to WebP (a new file next to the old one, its address changed wherever the code writes it whole), or
//   compressed in place when it stays in its format. A picture whose address is written another way is left alone.
// The pull request body carries "Calque-Request: <id>", so Calque follows it to production.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const API = (process.env.CALQUE_API_URL || 'https://getcalque.com').replace(/\/$/, '');
const REQ = process.env.CALQUE_REQUEST || '';
const auth = { authorization: `Bearer ${process.env.CALQUE_TOKEN}` };
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts });
const report = (made, note) => fetch(`${API}/api/fixes?request=${REQ}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ made, note }) }).catch(() => {});

if (!/^[0-9a-f-]{36}$/i.test(REQ)) { console.log('No Calque request given.'); process.exit(0); }
const res = await fetch(`${API}/api/fixes?request=${REQ}`, { headers: auth });
if (!res.ok) { console.log(`Calque gave nothing to fix (${res.status}): ${await res.text()}`); process.exit(0); }
const { items = [] } = await res.json();
const made = [], left = [];
const kb = (n) => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);

// ---------- dependencies ----------
const newer = (a, b) => { const x = String(a).split(/[.+-]/).map(Number), y = String(b).split(/[.+-]/).map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return true; };
for (const it of items.filter((x) => x.kind === 'dep')) {
  const dir = path.resolve(it.dir || '.'), pj = path.join(dir, 'package.json');
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(it.pkg) || !/^\d[\w.+-]*$/.test(it.version) || !fs.existsSync(pj)) { left.push(`${it.pkg}: no package.json found`); continue; }
  const before = fs.readFileSync(pj, 'utf8'), j = JSON.parse(before);
  const npm = fs.existsSync(path.join(dir, 'package-lock.json')), pnpm = fs.existsSync(path.join(dir, 'pnpm-lock.yaml'));
  const want = `^${it.version}`, dev = !!j.devDependencies?.[it.pkg], direct = !!(j.dependencies?.[it.pkg] || dev);
  try {
    if (npm) {
      if (direct && !it.transitive) sh('npm', ['install', `${it.pkg}@${want}`, dev ? '--save-dev' : '--save', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir });
      else { j.overrides = { ...(j.overrides || {}), [it.pkg]: want }; fs.writeFileSync(pj, JSON.stringify(j, null, 2) + '\n'); sh('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir }); }
      const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
      const versions = Object.entries(lock.packages || {}).filter(([k]) => k.endsWith(`node_modules/${it.pkg}`)).map(([, v]) => v.version);
      if (!versions.length || versions.some((v) => !newer(v, it.version))) throw new Error(`still ${versions.join(', ') || 'missing'} in package-lock.json`);
    } else if (pnpm) {
      try { sh('corepack', ['enable']); } catch {}
      if (direct && !it.transitive) sh('pnpm', ['add', `${it.pkg}@${want}`, ...(dev ? ['-D'] : []), '--lockfile-only', '--ignore-scripts'], { cwd: dir });
      else { j.pnpm = { ...(j.pnpm || {}), overrides: { ...(j.pnpm?.overrides || {}), [it.pkg]: want } }; fs.writeFileSync(pj, JSON.stringify(j, null, 2) + '\n'); sh('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], { cwd: dir }); }
    } else { left.push(`${it.pkg}: only npm and pnpm lockfiles are updated by Calque`); continue; }
    made.push(`${it.pkg} raised to ${it.version}${direct && !it.transitive ? '' : ' (override)'}`);
  } catch (e) {
    fs.writeFileSync(pj, before); try { sh('git', ['checkout', '--', dir]); } catch {}
    left.push(`${it.pkg}: ${String(e.stderr || e.message).split('\n').filter(Boolean).slice(-1)[0] || 'the install failed'}`);
  }
}

// ---------- pictures ----------
const imgs = items.filter((x) => x.kind === 'image');
if (imgs.length) {
  const tmp = path.join(process.env.RUNNER_TEMP || '/tmp', 'calque-sharp');
  try { sh('npm', ['install', '--prefix', tmp, 'sharp@0.33.5', '--no-save', '--no-audit', '--no-fund']); } catch (e) { left.push(...imgs.map((x) => `${x.src}: the image tool did not install`)); }
  let sharp = null; try { sharp = createRequire(path.join(tmp, 'x.js'))('sharp'); } catch {}
  // code and content files that may write a picture's address
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (/^(node_modules|\.git|\.next|dist|out|build|\.vercel|public)$/.test(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(tsx|jsx|ts|js|mjs|mdx|md|html|astro|vue|svelte|css|scss|json|ya?ml|toml)$/.test(e.name) && fs.statSync(p).size < 2_000_000) files.push(p); } };
  if (sharp) walk('.');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const it of sharp ? imgs : []) {
    const file = it.path;
    if (!fs.existsSync(file) || file.includes('..')) { left.push(`${it.src}: not in the repository`); continue; }
    try {
      const old = fs.statSync(file).size, meta = await sharp(file).metadata();
      let pipe = sharp(file).rotate();
      if (it.width && meta.width > it.width) pipe = pipe.resize({ width: it.width });
      if (it.webp) {
        const out = file.replace(/\.(png|jpe?g)$/i, '.webp'), src2 = it.src.replace(/\.(png|jpe?g)$/i, '.webp');
        if (fs.existsSync(out)) { left.push(`${it.src}: ${src2} already exists`); continue; }
        // every place the address is written whole: in quotes, url( ) or Markdown ( ); any other way, leave it
        const re = new RegExp(`(['"(])${esc(it.src)}(['")])`, 'g'), edits = [];
        let other = false;
        for (const f of files) { const t = fs.readFileSync(f, 'utf8'); if (!t.includes(it.src)) continue; const n = t.replace(re, (_, a, b) => `${a}${src2}${b}`); if (n.includes(it.src)) { other = true; break; } edits.push([f, n]); }
        if (other || !edits.length) { left.push(`${it.src}: ${other ? 'its address is written in a way Calque cannot change for sure' : 'its address is not written in the code'}`); continue; }
        await pipe.webp({ quality: 80 }).toFile(out);
        for (const [f, n] of edits) fs.writeFileSync(f, n);
        made.push(`${it.src} → ${src2} (${kb(old)} → ${kb(fs.statSync(out).size)}, ${edits.length} file${edits.length > 1 ? 's' : ''} updated; the old file stays)`);
      } else {
        const fmt = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : 'jpeg';
        const buf = await (fmt === 'png' ? pipe.png({ compressionLevel: 9, palette: true }) : fmt === 'webp' ? pipe.webp({ quality: 78 }) : pipe.jpeg({ quality: 80, mozjpeg: true })).toBuffer();
        if (buf.length >= old) { left.push(`${it.src}: already as small as Calque can make it`); continue; }
        fs.writeFileSync(file, buf);
        made.push(`${it.src}${it.width && meta.width > it.width ? ` resized to ${it.width}px wide,` : ''} ${kb(old)} → ${kb(buf.length)}`);
      }
    } catch (e) { left.push(`${it.src}: ${e.message}`); }
  }
}

// ---------- the pull request ----------
const changed = sh('git', ['status', '--porcelain']).trim();
if (!made.length || !changed) {
  console.log(`Nothing made.\n${left.map((x) => `- ${x}`).join('\n')}`);
  await report(false, left.join('; ').slice(0, 480) || 'nothing to change');
  process.exit(0);
}
const branch = `calque/edits-direct-fix-${process.env.GITHUB_RUN_ID || Date.now()}`;
sh('git', ['config', 'user.name', 'github-actions[bot]']);
sh('git', ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
sh('git', ['checkout', '-b', branch]);
sh('git', ['add', '-A']);
sh('git', ['commit', '-m', `Fixes from Calque\n\n${made.map((x) => `- ${x}`).join('\n')}\n\nCalque-Request: ${REQ}`]);
sh('git', ['push', 'origin', branch]);
const body = `Issues Calque found on the site, fixed by the repository's own workflow, without AI:\n\n${made.map((x) => `- ${x}`).join('\n')}${left.length ? `\n\nLeft for your agent:\n\n${left.map((x) => `- ${x}`).join('\n')}` : ''}\n\nMerge it when the preview looks right; the next production scan checks it.\n\nCalque-Request: ${REQ}`;
const url = sh('gh', ['pr', 'create', '--head', branch, '--title', `Fixes from Calque (${made.length})`, '--body', body]).trim();
console.log(`Opened ${url}\n${made.map((x) => `- ${x}`).join('\n')}`);
await report(true, left.join('; ').slice(0, 480));
