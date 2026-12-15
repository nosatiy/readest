import type { FileEntry } from '@zip.js/zip.js';
import { v4 as uuid } from 'uuid';
import type { Book } from '@/types/book';
import { makeSafeFilename, stubTranslation as _ } from '@/utils/misc';
import { configureZip } from '@/utils/zip';
import { getFromCache, storeInCache } from './cache';
import { preprocess } from './preprocess';
import { ByokError, getByokProvider } from './providers/byok';
import { splitTextIntoChunks } from './utils';

const dc = 'http://purl.org/dc/elements/1.1/';
const xml = 'http://www.w3.org/XML/1998/namespace';
const mime = 'application/epub+zip';
const invalid = () => new ByokError(_('Cannot read this EPUB. Check the book format and files.'));
const elements = (doc: Document, name: string) => Array.from(doc.getElementsByTagNameNS('*', name));

function parse(source: string) {
  const parser = new DOMParser();
  let doc = parser.parseFromString(source, 'application/xml');
  // Older XHTML often uses named entities from an external DTD. Resolve
  // only entity names, never pass arbitrary book markup to an HTML parser.
  if (elements(doc, 'parsererror').length && /&[a-z]+;/i.test(source)) {
    const fixed = source.replace(/&[a-z][a-z0-9]*;/gi, (name) => {
      const value = parser.parseFromString(name, 'text/html').body.textContent;
      if (!value || value === name) return name;
      return Array.from(value, (ch) => '&#' + ch.codePointAt(0) + ';').join('');
    });
    doc = parser.parseFromString(fixed, 'application/xml');
  }
  if (elements(doc, 'parsererror').length) throw invalid();
  return doc;
}

function resolvePath(opf: string, href: string) {
  const base = new URL(opf.split('/').map(encodeURIComponent).join('/'), 'https://epub.invalid/');
  const url = new URL(href, base);
  if (url.origin !== base.origin) throw invalid();
  return decodeURIComponent(url.pathname.slice(1));
}

const blocks = new Set(
  'body div p section article aside nav li h1 h2 h3 h4 h5 h6 blockquote figcaption caption td th dt dd hr br header footer address'.split(
    ' ',
  ),
);
const excluded = new Set(
  'script style noscript pre code kbd samp svg math rt rp audio video'.split(' '),
);

// Keep the original nodes, links and formatting. Group inline text within a
// paragraph so the model sees the sentence around emphasis and links.
function runs(root: Element) {
  const groups: Text[][] = [];
  let current: Text[] = [];
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (/\p{L}/u.test(node.textContent ?? '')) {
        if (!current.length) groups.push(current);
        current.push(node as Text);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const name = element.localName.toLowerCase();
    if (
      excluded.has(name) ||
      element.hasAttribute('hidden') ||
      element.getAttribute('translate') === 'no'
    ) {
      current = [];
      return;
    }
    if (blocks.has(name)) current = [];
    element.childNodes.forEach(visit);
    if (blocks.has(name)) current = [];
  }
  visit(root);
  return groups;
}

export type EpubProgress = { section: number; total: number; fragments: number };
type SourceBook = Pick<Book, 'title' | 'author'>;

export async function translateEpub(
  source: Blob,
  book: SourceBook,
  target: string,
  signal: AbortSignal,
  onProgress: (progress: EpubProgress) => void,
): Promise<File> {
  signal.throwIfAborted();
  const provider = await getByokProvider();
  const context = { bookTitle: book.title, bookAuthor: book.author };
  const namespace = provider.getCacheKey!('AUTO', target, context);
  let fragments = 0;
  let section = 0;
  let total = 0;

  async function translate(text: string) {
    const parts: string[] = [];
    for (const part of splitTextIntoChunks(text, 3000)) {
      signal.throwIfAborted();
      const input = preprocess([part.trim()])[0]!;
      if (!input) continue;
      let value = await getFromCache(input, 'AUTO', target, namespace);
      if (!value) {
        signal.throwIfAborted();
        const [answer] = await provider.translate(
          [input],
          'AUTO',
          target,
          null,
          false,
          undefined,
          context,
        );
        if (!answer?.trim()) throw invalid();
        value = answer;
        // A stop finishes and saves the current paid request before exiting.
        await storeInCache(input, value, 'AUTO', target, namespace);
      }
      parts.push(value);
      fragments++;
      onProgress({ section, total, fragments });
      signal.throwIfAborted();
    }
    return parts.join(' ');
  }

  async function translateRun(nodes: Text[]) {
    const originals = nodes.map((node) => node.data.trim().replace(/\s+/g, ' '));
    const joined = originals.map((text, i) => (i ? ` ⟦${i}⟧ ${text}` : text)).join('');
    let translations: string[] = [];
    if (nodes.length === 1) translations = [await translate(originals[0]!)];
    else if (joined.length <= 3000 && originals.every((text) => !text.includes('⟦'))) {
      const result = await translate(joined);
      const pieces = result.split(/⟦(\d+)⟧/);
      if (
        pieces.length === nodes.length * 2 - 1 &&
        pieces.every((v, i) => (i % 2 ? Number(v) === (i + 1) / 2 : v.trim()))
      ) {
        translations = pieces.filter((_, i) => i % 2 === 0);
      }
    }
    // A provider can drop delimiters. Never guess which words belong inside
    // a link, or import model-produced HTML into the EPUB.
    for (const [i, node] of nodes.entries()) {
      const value = translations[i]?.trim() || (await translate(originals[i]!));
      node.data = node.data.replace(/\S[\s\S]*\S|\S/, () => value);
    }
  }

  await configureZip();
  const { ZipReader, ZipWriter, BlobReader, BlobWriter, TextReader, TextWriter } = await import(
    '@zip.js/zip.js'
  );
  const zip = new ZipReader(new BlobReader(source));
  try {
    const files = new Map<string, FileEntry>();
    for (const entry of await zip.getEntries()) {
      if (entry.directory) continue;
      const path = entry.filename;
      if (
        entry.encrypted ||
        path === 'META-INF/encryption.xml' ||
        path === 'META-INF/signatures.xml'
      ) {
        throw new ByokError(_('Encrypted or signed EPUBs cannot be translated.'));
      }
      if (
        files.has(path) ||
        path.startsWith('/') ||
        path.includes('\\') ||
        path.split('/').includes('..')
      )
        throw invalid();
      files.set(path, entry);
    }
    const readXml = async (path: string) => {
      const entry = files.get(path);
      if (!entry || entry.uncompressedSize > 32 * 1024 * 1024) throw invalid();
      return parse(await entry.getData(new TextWriter(), { checkSignature: true }));
    };
    const container = await readXml('META-INF/container.xml');
    const roots = elements(container, 'rootfile');
    const opf = roots[0]?.getAttribute('full-path');
    if (!opf || roots.length !== 1) throw invalid();
    const pkg = await readXml(opf);
    const documents = new Map<string, boolean>();
    for (const item of elements(pkg, 'item')) {
      const type = item.getAttribute('media-type');
      const ncx = type === 'application/x-dtbncx+xml';
      if (!ncx && type !== 'application/xhtml+xml' && type !== 'text/html') continue;
      const path = resolvePath(opf, item.getAttribute('href') || '');
      if (!files.has(path)) throw invalid();
      documents.set(path, ncx);
    }
    total = documents.size;
    const title = book.title + ' [' + target.toUpperCase() + ']';
    const titles = Array.from(pkg.getElementsByTagNameNS(dc, 'title'));
    const languages = Array.from(pkg.getElementsByTagNameNS(dc, 'language'));
    const uid = Array.from(pkg.getElementsByTagNameNS(dc, 'identifier')).find(
      (el) => el.id === pkg.documentElement.getAttribute('unique-identifier'),
    );
    if (!total || !titles.length || !languages.length || !uid) throw invalid();
    for (const element of titles)
      element.textContent = (element.textContent || book.title) + ' [' + target.toUpperCase() + ']';
    for (const element of languages) element.textContent = target;
    const identifier = 'urn:uuid:' + uuid();
    uid.textContent = identifier;
    uid.removeAttributeNS('http://www.idpf.org/2007/opf', 'scheme');
    for (const meta of elements(pkg, 'meta')) {
      if (meta.getAttribute('property') === 'dcterms:modified')
        meta.textContent = new Date().toISOString().slice(0, 19) + 'Z';
    }
    const out = new ZipWriter(new BlobWriter(mime), { extendedTimestamp: false });
    await out.add('mimetype', new TextReader(mime), { level: 0, dataDescriptor: false });
    const addXml = async (path: string, doc: Document) => {
      const serialized = new XMLSerializer().serializeToString(doc);
      parse(serialized);
      await out.add(path, new TextReader(serialized));
    };
    // Place changed metadata first so Readest's partial file hash differs
    // even for image-heavy books with large unchanged resources.
    await addXml(opf, pkg);
    let hasText = false;
    for (const [path, ncx] of documents) {
      signal.throwIfAborted();
      section++;
      onProgress({ section, total, fragments });
      const doc = await readXml(path);
      doc.documentElement.setAttributeNS(xml, 'xml:lang', target);
      if (ncx) {
        for (const meta of elements(doc, 'meta'))
          if (meta.getAttribute('name') === 'dtb:uid') meta.setAttribute('content', identifier);
        for (const label of elements(doc, 'navLabel'))
          for (const run of runs(label)) await translateRun(run);
        const heading = elements(doc, 'docTitle')[0]?.getElementsByTagNameNS('*', 'text')[0];
        if (heading) heading.textContent = title;
      } else {
        doc.documentElement.setAttribute('lang', target);
        const body = elements(doc, 'body')[0];
        if (!body) throw invalid();
        for (const run of runs(body)) {
          hasText = true;
          await translateRun(run);
        }
        const heading = elements(doc, 'title')[0];
        if (heading && heading.parentElement?.localName === 'head') heading.textContent = title;
      }
      await addXml(path, doc);
    }
    if (!hasText) throw new ByokError(_('No translatable text found in this EPUB.'));
    for (const [path, entry] of files) {
      signal.throwIfAborted();
      if (path === 'mimetype' || path === opf || documents.has(path)) continue;
      const raw = await entry.getData(new BlobWriter(), { passThrough: true });
      const { compressionMethod, uncompressedSize, signature } = entry;
      await out.add(path, new BlobReader(raw), {
        passThrough: true,
        compressionMethod,
        uncompressedSize,
        signature,
      });
    }
    const blob = await out.close();
    signal.throwIfAborted();
    return new File([blob], makeSafeFilename(title) + '.epub', { type: mime });
  } finally {
    await zip.close();
  }
}
