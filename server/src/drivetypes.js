// Drive storage by type (the Storage window): which sort of file each one is, from its kind, type and name.

export const FILE_TYPES = {
  workspace: 'Docs, Sheets and Slides', pictures: 'Pictures', videos: 'Videos', audio: 'Audio', pdf: 'PDFs',
  documents: 'Text and office files', archives: 'Archives', other: 'Other files',
};

const ARCHIVE = /^application\/(zip|x-zip-compressed|gzip|x-gzip|x-tar|x-7z-compressed|x-rar-compressed|vnd\.rar|x-bzip2)$/;
const DOCUMENT = /^(text\/|application\/(msword|vnd\.openxmlformats-officedocument|vnd\.ms-|vnd\.oasis\.opendocument|rtf|json|xml))/;
const EXT = { pictures: /\.(png|jpe?g|gif|webp|heic|bmp|tiff?|svg)$/i, videos: /\.(mp4|mov|avi|mkv|webm)$/i, audio: /\.(mp3|wav|m4a|ogg|flac|aac)$/i,
  pdf: /\.pdf$/i, archives: /\.(zip|gz|tgz|tar|7z|rar|bz2)$/i, documents: /\.(docx?|xlsx?|pptx?|od[tsp]|rtf|txt|csv|md|json|xml)$/i };

/** 'pictures', 'pdf', … for a file (not folders): Workspace's own files first, then by type, then by name. */
export function typeOfFile(kind, mime, name) {
  if (kind === 'doc' || kind === 'sheet' || kind === 'slides') return 'workspace';
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (m.startsWith('image/')) return 'pictures';
  if (m.startsWith('video/')) return 'videos';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf';
  if (ARCHIVE.test(m)) return 'archives';
  if (DOCUMENT.test(m)) return 'documents';
  for (const [type, re] of Object.entries(EXT)) if (re.test(String(name || ''))) return type;
  return 'other';
}

/** Sizes and counts by type, largest first, leaving out types with nothing in them. */
export function storageByType(files) {
  const by = new Map();
  for (const f of files) {
    const t = typeOfFile(f.kind, f.mime, f.name);
    const cur = by.get(t) || { type: t, label: FILE_TYPES[t], size: 0, count: 0 };
    cur.size += f.size || 0;
    cur.count += 1;
    by.set(t, cur);
  }
  return [...by.values()].sort((a, b) => b.size - a.size || b.count - a.count);
}
