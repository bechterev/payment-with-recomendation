/**
 * A profile is only a display name. It exists so that the person paying can check WHO is about to
 * receive the money ("confirmation of payee") before confirming. Others only ever see a masked form.
 */

const MAX_NAME = 60;
// Letters and marks (any script), spaces, and inside the name: . ' ’ -. It must start with a letter.
const NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;

/** Trimmed and with single spaces, or undefined when the text is not an acceptable name. */
export const parseDisplayName = (input: string): string | undefined => {
  const name = input.trim().replace(/ {2,}/g, ' ');
  if (name.length === 0 || name.length > MAX_NAME) return undefined;
  return NAME.test(name) ? name : undefined;
};

const firstLetter = (word: string): string => Array.from(word)[0] ?? '';

/** "Bob Keller" -> "Bob K.", "Bob" -> "B***". Enough to recognise the person, not to identify them. */
export const maskName = (displayName: string): string => {
  const words = displayName.split(' ').filter((w) => w.length > 0);
  const first = words[0] ?? '';
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return last === undefined ? `${firstLetter(first)}***` : `${first} ${firstLetter(last)}.`;
};
