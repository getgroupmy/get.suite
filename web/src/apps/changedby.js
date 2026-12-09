// Who changed a file since you last opened it, in words: the people the server names (latest first), or the last
// person to change it when it names none.

/** "Kim Park", "Kim Park and Ava Lee", "Kim Park, Ava Lee and 2 others"; "Someone" when nobody is known. */
export function changedByWords(f) {
  const names = [...new Set((Array.isArray(f?.changed_by_names) ? f.changed_by_names : []).filter((n) => typeof n === 'string' && n.trim()))];
  if (!names.length) return f?.updated_by_name || 'Someone';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  const more = names.length - 2;
  return `${names[0]}, ${names[1]} and ${more} other${more === 1 ? '' : 's'}`;
}
