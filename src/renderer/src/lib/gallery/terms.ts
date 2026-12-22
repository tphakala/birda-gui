import { agreementKeys, type ModelTerms } from '$shared/model-terms';

/** What a user accepts before installing from a family: its license, and each required document in the revision shown. */
export const termsKeys = ({ id, license, documents }: ModelTerms): string[] => [
  `${id}:${license.type}`,
  ...agreementKeys(documents).map((key) => `${id}:doc:${key}`),
];

/** Whether something in a family's terms has not been accepted yet, or has changed since. */
export const termsPending = (terms: ModelTerms, accepted: ReadonlySet<string>): boolean =>
  termsKeys(terms).some((key) => !accepted.has(key));

export type TextBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string }
  | { kind: 'verbatim'; text: string };

// Emphasis marks, and links reduced to their text with the address after it. A link's parts exclude
// the character a link starts with, so the search does not run to the end of the text from each one.
const plain = (text: string): string =>
  text
    .replace(/\[([^[\]]+)\]\(([^)\s[]+)\)/g, (_, label: string, url: string) =>
      label === url ? label : `${label} (${url})`,
    )
    .replace(/<(https?:[^<>\s]+)>/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .trim();

/** Splits a simple Markdown document into headings, lists, paragraphs and fenced text, all as plain text. */
export function readDocument(markdown: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let paragraph: string[] = [];
  let fenced: string[] | null = null;
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: plain(paragraph.join(' ')) });
    paragraph = [];
  };
  let previous = '';
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^\s*[-*]\s+(.+)$/.exec(line);
    if (line.startsWith('```')) {
      flush();
      if (fenced) blocks.push({ kind: 'verbatim', text: fenced.join('\n') });
      fenced = fenced ? null : [];
    } else if (fenced) {
      fenced.push(line);
    } else if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1].length, text: plain(heading[2]) });
    } else if (item) {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === 'list' && previous !== '') last.items.push(plain(item[1]));
      else blocks.push({ kind: 'list', items: [plain(item[1])] });
    } else if (line.trim() === '') {
      flush();
    } else {
      const last = blocks.at(-1);
      if (last?.kind === 'list' && previous !== '' && paragraph.length === 0 && /^\s/.test(line)) {
        // A list item that runs over to the next line.
        last.items.push(`${last.items.pop() ?? ''} ${plain(line)}`);
      } else {
        paragraph.push(line.trim());
      }
    }
    previous = line.trim();
  }
  flush();
  // A fence that is never closed still holds text the user has to see.
  if (fenced) blocks.push({ kind: 'verbatim', text: fenced.join('\n') });
  return blocks;
}
