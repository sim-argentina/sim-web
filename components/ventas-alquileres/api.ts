// Cliente HTTP de las pantallas de Ventas y alquileres. Distingue un error conocido (el
// servidor respondió y dijo por qué) de un resultado INCIERTO (sin respuesta o 5xx): en ese
// caso no se sabe si la escritura llegó, y la pantalla reintenta con la MISMA clave.

export type Respuesta<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; codigo?: string; campo?: string; incierto: boolean };

export async function pedir<T>(url: string, init?: RequestInit): Promise<Respuesta<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      cache: "no-store",
      ...init,
      headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(init?.headers ?? {}) },
    });
  } catch {
    return { ok: false, status: 0, error: "No hay conexión con el servidor. Revisá la conexión y reintentá.", incierto: true };
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; codigo?: string; campo?: string }) | null;
  if (res.ok) return { ok: true, status: res.status, data: data as T };
  if (res.status === 401) return { ok: false, status: 401, error: "La sesión venció. Volvé a ingresar al panel.", incierto: false };
  return {
    ok: false, status: res.status, error: data?.error ?? "No se pudo completar la acción.", codigo: data?.codigo, campo: data?.campo,
    incierto: res.status >= 500,
  };
}

export const enviar = <T,>(url: string, metodo: "POST" | "PUT", cuerpo: unknown) => pedir<T>(url, { method: metodo, body: JSON.stringify(cuerpo) });

/** Clave de idempotencia nueva (una por intento lógico: se reusa en los reintentos). */
export const nuevaClave = () => crypto.randomUUID();
