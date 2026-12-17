// Leer los PDF de una carpeta de la PC (Chrome/Edge, también el Chrome 109 de
// la oficina). La carpeta se elige una vez y queda recordada en este
// navegador; después solo pide confirmar el permiso.
// Usa la misma base del navegador que carpetaLocal.ts.

type Permiso = 'granted' | 'denied' | 'prompt';
interface Entrada { kind: 'file' | 'directory'; name: string }
interface Archivo extends Entrada { kind: 'file'; getFile(): Promise<File> }
interface Carpeta extends Entrada {
  kind: 'directory';
  queryPermission(o: { mode: 'read' }): Promise<Permiso>;
  requestPermission(o: { mode: 'read' }): Promise<Permiso>;
  values(): AsyncIterable<Archivo | Carpeta>;
}
type ConSelector = Window & {
  showDirectoryPicker?: (o: { id?: string; mode: 'read'; startIn?: string }) => Promise<Carpeta>;
};

const BASE = 'femavi-carpetas';
const TABLA = 'carpetas';

function abrir(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(BASE, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(TABLA);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function leer(clave: string): Promise<Carpeta | null> {
  try {
    const db = await abrir();
    return await new Promise(res => {
      const r = db.transaction(TABLA).objectStore(TABLA).get(clave);
      r.onsuccess = () => res((r.result as Carpeta) ?? null);
      r.onerror = () => res(null);
    });
  } catch {
    return null;
  }
}

async function recordar(clave: string, c: Carpeta) {
  try {
    const db = await abrir();
    db.transaction(TABLA, 'readwrite').objectStore(TABLA).put(c, clave);
  } catch { /* la próxima vez la vuelve a pedir */ }
}

export const sePuedeLeerCarpeta = () => typeof (window as ConSelector).showDirectoryPicker === 'function';

/** Nombre de la carpeta recordada, o null si todavía no se eligió. */
export async function carpetaRecordada(clave: string): Promise<string | null> {
  return (await leer(clave))?.name ?? null;
}

export type Revision =
  | { carpeta: string; archivos: File[]; salteadas: string[] }
  | { cancelado: true };

/**
 * Trae los PDF de la carpeta recordada y de sus subcarpetas. `saltear` deja
 * afuera subcarpetas por nombre (por ejemplo, la de lo ya cobrado).
 * `otra` pide elegir la carpeta de nuevo.
 */
export async function pdfsDeCarpeta(clave: string, saltear: (nombre: string) => boolean, otra = false): Promise<Revision> {
  let carpeta = otra ? null : await leer(clave);
  if (carpeta && (await carpeta.queryPermission({ mode: 'read' })) !== 'granted'
      && (await carpeta.requestPermission({ mode: 'read' })) !== 'granted') {
    carpeta = null;
  }
  if (!carpeta) {
    try {
      carpeta = await (window as ConSelector).showDirectoryPicker!({ id: clave, mode: 'read', startIn: 'desktop' });
    } catch {
      return { cancelado: true };
    }
    await recordar(clave, carpeta);
  }

  const archivos: File[] = [];
  const salteadas: string[] = [];
  const recorrer = async (c: Carpeta, profundidad: number) => {
    for await (const e of c.values()) {
      if (e.kind === 'file') {
        if (/\.pdf$/i.test(e.name)) archivos.push(await e.getFile());
      } else if (saltear(e.name)) {
        salteadas.push(e.name);
      } else if (profundidad < 3) {
        await recorrer(e, profundidad + 1);
      }
    }
  };
  await recorrer(carpeta, 0);
  return { carpeta: carpeta.name, archivos, salteadas };
}
