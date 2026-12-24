// What the video worker remembers about one customer: how they like their films
// and which films they have. One file per customer; nothing is ever looked up
// across customers.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The only way a customer's folder name is made; anything odd is refused. */
export function customerKey(tenant, project) {
  const clean = [tenant, project].map((value) => String(value ?? '').trim());
  if (clean.some((value) => !/^[\w-]{1,64}$/.test(value))) throw new Error('customer_not_identified');
  // The lengths keep "a-b"+"c" apart from "a"+"b-c".
  return `t${clean[0].length}_${clean[0]}-p${clean[1]}`;
}

export function memoryOf(root, customer) {
  if (!/^t\d+_[\w-]+$/.test(customer)) throw new Error('customer_not_identified');
  const file = path.join(root, `${customer}.json`);
  const read = async () => {
    let saved = null;
    try { saved = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (saved && saved.customer !== customer) throw new Error('memory_of_another_customer');
    return { customer, preferences: [], films: [], shop: null, ...saved };
  };
  const save = async (memory) => {
    await mkdir(root, { recursive: true });
    await writeFile(`${file}.new`, JSON.stringify(memory, null, 1));
    await rename(`${file}.new`, file);
  };
  return {
    read,
    /** Lines the writer sees for the next film, newest wish first. */
    async preferences() {
      const { preferences, films } = await read();
      const last = films.at(-1);
      return [...preferences.map((item) => item.text).reverse(),
        ...(last?.presenter ? [`Usual presenter: copy this text word for word into "presenter" unless the customer asks for someone else: ${last.presenter}`] : []),
        ...(last?.style ? [`Last film's style: ${last.style}`] : []),
        ...films.slice(-3).filter((film) => film.hook).map((film) => `Opening line already used, write a different one: ${film.hook}`)];
    },
    async film(job) { return job ? (await read()).films.find((film) => film.job === job) ?? null : null; },
    /** Own photos and clips of the shop; the newest 12 stay, the same file only once. */
    async shop(items) {
      const memory = await read();
      if (items?.length) { memory.shop = [...(memory.shop ?? []).filter((old) => !items.some((item) => item.mark === old.mark)), ...items].slice(-12); await save(memory); }
      return memory.shop ?? [];
    },
    /** Her picture and description from this customer's last film. */
    async host() { const last = (await read()).films.at(-1); return last?.presenter ? { picture: path.join(last.folder, 'host.jpg'), presenter: last.presenter } : null; },
    async remember({ job, folder, plan, points, lasting = [], request = null }) {
      const memory = await read();
      for (const text of lasting) {
        memory.preferences = memory.preferences.filter((item) => item.text !== text);
        memory.preferences.push({ text, from: request, at: new Date().toISOString() });
      }
      memory.preferences = memory.preferences.slice(-20);
      memory.films = memory.films.filter((film) => film.job !== job);
      memory.films.push({ job, folder, points, presenter: plan?.presenter ?? null, style: plan?.style ?? null, hook: plan?.segments?.[0]?.line ?? null, at: new Date().toISOString() });
      memory.films = memory.films.slice(-50);
      await save(memory);
    },
  };
}
