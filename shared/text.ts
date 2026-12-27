/** Characters nobody can see (direction marks, zero-width spaces). Copying from a chat or a contact card adds them. */
const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

export const stripInvisible = (text: string): string => text.replace(INVISIBLE, '');
