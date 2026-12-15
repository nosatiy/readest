import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BlobReader,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
  BlobWriter,
} from '@zip.js/zip.js';
import { configureZip } from '@/utils/zip';
import { translateEpub } from '@/services/translators/translateEpub';
import { clearCache, storeInCache } from '@/services/translators/cache';

const { translate } = vi.hoisted(() => ({ translate: vi.fn() }));
vi.mock('@/services/translators/providers/byok', () => ({
  getByokProvider: async () => ({ getCacheKey: () => 'byok#test', translate }),
  ByokError: class extends Error {},
}));

const book = { title: 'Example', author: 'Author', hash: '0123456789abcdef0123456789abcdef' };
const opf = `<package version="3.0" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Example</dc:title><dc:identifier id="uid">original</dc:identifier>
  <dc:creator>Author</dc:creator><dc:language>en</dc:language>
  <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata>
  <manifest><item id="a" href="Text/part%201.xhtml" media-type="application/xhtml+xml"/>
  <item id="b" href="next.xhtml" media-type="application/xhtml+xml"/>
  <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
  <item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  <item id="img" href="cover.svg" media-type="image/svg+xml"/></manifest>
  <spine toc="toc"><itemref idref="a"/><itemref idref="b"/></spine></package>`;
const html = (body: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><head><title>Chapter</title></head><body>${body}</body></html>`;
async function fixture(extra: Record<string, string> = {}) {
  await configureZip();
  const writer = new ZipWriter(new BlobWriter());
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>',
    'OPS/package.opf': opf,
    'OPS/Text/part 1.xhtml': html(
      '<h1 id="first">Chapter</h1><p>Hello <em>world</em>!</p><p>Again</p><img src="../cover.svg"/><code>let x</code>',
    ),
    'OPS/next.xhtml': html('<p>Again</p><p>Last</p>'),
    'OPS/nav.xhtml': html('<nav><a href="Text/part%201.xhtml#first">Chapter</a></nav>'),
    'OPS/toc.ncx':
      '<ncx><head><meta name="dtb:uid" content="original"/></head><navMap><navPoint><navLabel><text>Chapter</text></navLabel></navPoint></navMap></ncx>',
    'OPS/cover.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    ...extra,
  };
  for (const [path, data] of Object.entries(files)) await writer.add(path, new TextReader(data));
  return writer.close();
}
async function unpack(blob: Blob) {
  const zip = new ZipReader(new BlobReader(blob));
  const entries = await zip.getEntries();
  expect(entries[0]).toMatchObject({ filename: 'mimetype', compressionMethod: 0 });
  const result = new Map<string, string>();
  for (const entry of entries)
    if (!entry.directory)
      result.set(entry.filename, await entry.getData(new TextWriter(), { checkSignature: true }));
  await zip.close();
  return result;
}
const run = (blob: Blob, controller = new AbortController()) =>
  translateEpub(blob, book, 'ru', controller.signal, vi.fn());
describe('translated EPUB copy', () => {
  beforeEach(async () => {
    await clearCache();
    translate
      .mockReset()
      .mockImplementation(async ([text]: string[]) => [
        text!
          .replace('Chapter', 'Глава')
          .replace('Hello', 'Привет')
          .replace('world', 'мир')
          .replace('Again', 'Снова')
          .replace('Last', '<script> & конец'),
      ]);
  });

  it('creates an independent, parseable book with the original structure and safe text', async () => {
    const source = await fixture();
    const before = await source.arrayBuffer();
    const file = await run(source);
    expect(file.name).toMatch(/\.epub$/);
    expect(file.type).toBe('application/epub+zip');
    expect(await source.arrayBuffer()).toEqual(before);
    const files = await unpack(file);
    const xml = (name: string) =>
      new DOMParser().parseFromString(files.get('OPS/' + name)!, 'application/xml');
    const pkg = xml('package.opf');
    expect(pkg.getElementsByTagNameNS('*', 'language')[0]?.textContent).toBe('ru');
    expect(pkg.getElementsByTagNameNS('*', 'title')[0]?.textContent).not.toBe('Example');
    expect(pkg.getElementsByTagNameNS('*', 'identifier')[0]?.textContent).not.toBe('original');
    expect(pkg.getElementsByTagNameNS('*', 'creator')[0]?.textContent).toBe('Author');
    const chapter = xml('Text/part 1.xhtml');
    expect(chapter.querySelector('#first')?.textContent).toBe('Глава');
    expect(chapter.querySelector('p')?.textContent).toBe('Привет мир!');
    expect(chapter.querySelector('em')?.textContent).toBe('мир');
    expect(chapter.querySelector('img')?.getAttribute('src')).toBe('../cover.svg');
    expect(chapter.querySelector('code')?.textContent).toBe('let x');
    expect(xml('next.xhtml').querySelector('script')).toBeNull();
    expect(xml('next.xhtml').documentElement.textContent).toContain('<script> & конец');
    expect(xml('nav.xhtml').querySelector('a')?.getAttribute('href')).toBe(
      'Text/part%201.xhtml#first',
    );
    expect(xml('nav.xhtml').querySelector('a')?.textContent).toBe('Глава');
    expect(xml('toc.ncx').querySelector('text')?.textContent).toBe('Глава');
    expect(files.get('OPS/cover.svg')).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(translate.mock.calls.filter((call) => call[0][0] === 'Again')).toHaveLength(1);
    translate.mockClear();
    await run(source);
    expect(translate).not.toHaveBeenCalled();
  });

  it('reuses reader translations, stops on cancellation and resumes from saved fragments', async () => {
    await storeInCache('Chapter', 'Глава', 'AUTO', 'ru', 'byok#test');
    const controller = new AbortController();
    translate.mockImplementationOnce(async ([text]: string[]) => {
      controller.abort();
      return [text];
    });
    const source = await fixture();
    await expect(run(source, controller)).rejects.toMatchObject({ name: 'AbortError' });
    expect(translate).toHaveBeenCalledTimes(1);
    const first = translate.mock.calls[0]![0][0];
    translate.mockClear();
    await run(source);
    expect(translate.mock.calls.map((call) => call[0][0])).not.toContain(first);
  });

  it('keeps links when a model drops inline markers and reads wrapped XHTML text', async () => {
    const source = await fixture({
      'OPS/next.xhtml': html('<p>First\nline&nbsp;<a href="#here">Again</a></p>'),
    });
    translate.mockImplementation(async ([text]: string[]) => [
      text!.includes('⟦')
        ? 'unusable'
        : text!.replace('First line', 'Первая строка').replace('Again', 'Снова'),
    ]);
    const files = await unpack(await run(source));
    const xml = new DOMParser().parseFromString(files.get('OPS/next.xhtml')!, 'application/xml');
    expect(xml.querySelector('p')?.textContent).toBe('Первая строка\u00a0Снова');
    expect(xml.querySelector('a')?.textContent).toBe('Снова');
  });

  it('fails before sending protected content to the provider', async () => {
    await expect(
      run(await fixture({ 'META-INF/encryption.xml': '<encryption/>' })),
    ).rejects.toThrow();
    expect(translate).not.toHaveBeenCalled();
  });
});
