// Downloads the public sample invoices into corpus/ (git-ignored). Files are data only; nothing in them is executed.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SETS = [
  { name: 'development', repo: 'ZUGFeRD/corpus', commit: '031269e9c4f15dc1ce79da7e4b3f7dd5d294f059', pattern: /\.pdf$/i },
  { name: 'test', repo: 'ZUGFeRD/mustangproject', commit: '15b7a0b2cdd2d494dbb32f723d553a01d236a513', pattern: /ZF252_Beispiele\/.*_fx\.pdf$/ },
];

for (const { name, repo, commit, pattern } of SETS) {
  const folder = new URL(`../corpus/${name}/`, import.meta.url);
  await mkdir(folder, { recursive: true });
  const { tree } = await (await fetch(`https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`)).json();
  const pdfs = tree.filter((entry) => pattern.test(entry.path));
  for (const { path: source, sha } of pdfs) {
    const target = new URL(encodeURIComponent(path.posix.basename(source)), folder);
    const isIntact = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === sha;
    if (await readFile(target).then(isIntact, () => false)) continue;
    const response = await fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${source.split('/').map(encodeURIComponent).join('/')}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!isIntact(bytes)) throw new Error(`Download differs from the repository: ${source}`);
    await writeFile(target, bytes);
  }
  console.log(`${name}: ${pdfs.length} PDFs from ${repo}`);
}
