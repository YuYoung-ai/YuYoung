// A page can contain 50 distinct requests. Both adapters cap getMany at ten keys.
export async function queueEntries(kv, keys) {
  if (!kv.getMany) return Promise.all(keys.map(key => kv.get(key)));
  const entries = [];
  for (let i = 0; i < keys.length; i += 10) {
    entries.push(...await kv.getMany(keys.slice(i, i + 10)));
  }
  return entries;
}

// Keep the generated Worker identical across LF and CRLF checkouts.
export const queueEntriesSource = queueEntries.toString().replace(/\r\n/g, '\n');
