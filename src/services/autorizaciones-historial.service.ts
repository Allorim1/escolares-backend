import { Filter } from 'mongodb';
import { database } from '../config/database';
import { nombreTienda } from './autorizaciones-tiendas.service';

/**
 * Lo que queda guardado para la app de supervisores (ion/escolares-pro), a diferencia de
 * las solicitudes en curso (en memoria, ver autorizaciones-solicitudes.service.ts):
 *
 *  - historial: cada autorización con clave de supervisor ya resuelta, con todos los
 *    detalles que mandó sellhub (montos, productos, cliente...). Incluye las autorizadas
 *    con el PIN en la misma caja (origen 'caja'), no solo las respondidas desde el celular.
 *  - eventos: notificaciones de lo que pasa en el programa (inicios de sesión, intentos
 *    fallidos, "Solicitar supervisor"...).
 *
 * Quién ve cada registro lo decide sellhub al mandarlo: `destinatarios` son los usuarios
 * que en ese momento lo tenían marcado (Seguridad → Usuarios). Se guarda 1 año (índice TTL).
 *
 * Multitienda: cada registro es de una tienda (`tiendaId`) y sus destinatarios son ids
 * internos `tienda:usuario`. Una cuenta vinculada en varias tiendas ve lo de todas.
 */

/** Dato suelto de la acción tal como lo muestra sellhub ("Total" → "$ 120,50"). */
export interface DetalleAccion {
  etiqueta: string;
  valor: string;
  /** El dato principal (normalmente el monto): se muestra en la lista del historial. */
  destacado?: boolean;
}

export interface RegistroHistorial {
  _id: string;
  tiendaId: string;
  accion: string;
  titulo: string;
  subtitulo: string | null;
  motivo: string | null;
  cajero: string;
  equipo: string;
  detalles: DetalleAccion[];
  /** 'celular': respondida desde la app; 'caja': autorizada con el PIN en la propia caja. */
  origen: 'celular' | 'caja';
  estado: string;
  /** Quien autorizó (nombre que devolvió la validación del PIN en sellhub). */
  supervisor: string | null;
  /** Usuario de sellhub que respondió desde el celular (aprobó o rechazó). */
  respondidoPorNombre: string | null;
  mensaje: string | null;
  intentosFallidos: number;
  creadaEn: Date;
  resueltaEn: Date;
  destinatarios: string[];
}

/**
 * Además de sesiones y "Solicitar supervisor", el registro de actividad de sellhub manda
 * un tipo por categoría (ver src/services/registroActividad.ts de sellhub).
 */
export const TIPOS_EVENTO = [
  'sesion_inicio',
  'sesion_fallida',
  'sesion_cierre',
  'asistencia',
  'factura_emitida',
  'facturacion',
  'caja',
  'inventario',
  'cliente_guardado',
  'clientes',
  'seguridad',
  'configuracion',
  // Alertas por umbral para los admins (descuento alto, devolución grande, cuadre con diferencia...).
  'alerta',
  // Cierre del día para los admins (ver autorizaciones-panel.service.ts).
  'reporte',
  // Producto sugerido desde la app (ver autorizaciones-sugerencias.service.ts).
  'sugerencia',
  // Respuesta (aceptar/rechazar) del root en sellhub a esa sugerencia.
  'sugerencia_respuesta',
] as const;
export type TipoEvento = (typeof TIPOS_EVENTO)[number];

export interface Evento {
  _id: string;
  tiendaId: string;
  tipo: TipoEvento;
  titulo: string;
  cuerpo: string;
  /** Usuario de sellhub al que se refiere el evento (quien inició sesión, quien pidió ayuda...). */
  usuario: string | null;
  equipo: string | null;
  detalles: DetalleAccion[];
  creadoEn: Date;
  destinatarios: string[];
}

const UN_ANIO_S = 365 * 24 * 60 * 60;
const LIMITE_PAGINA = 30;

let indicesListos: Promise<void> | null = null;
function asegurarIndices(): Promise<void> {
  indicesListos ??= Promise.all([
    database.getCollection('autorizaciones_historial').createIndex({ destinatarios: 1, creadaEn: -1 }),
    database.getCollection('autorizaciones_historial').createIndex({ creadaEn: 1 }, { expireAfterSeconds: UN_ANIO_S }),
    database.getCollection('autorizaciones_eventos').createIndex({ destinatarios: 1, creadoEn: -1 }),
    database.getCollection('autorizaciones_eventos').createIndex({ creadoEn: 1 }, { expireAfterSeconds: UN_ANIO_S }),
  ]).then(() => undefined);
  return indicesListos;
}

async function historial() {
  await asegurarIndices();
  return database.getCollection<RegistroHistorial>('autorizaciones_historial');
}

async function eventos() {
  await asegurarIndices();
  return database.getCollection<Evento>('autorizaciones_eventos');
}

/**
 * "Limpiar" las notificaciones no borra nada (otros usuarios ven los mismos
 * eventos): guarda hasta cuándo limpió cada usuario. La lista sin filtros
 * muestra solo lo posterior; con cualquier filtro se ve todo.
 */
interface LimpiezaEventos {
  _id: string;
  hasta: Date;
}

const limpiezas = () => database.getCollection<LimpiezaEventos>('autorizaciones_eventos_limpiados');

// ---------------------------------------------------------------- validación de entrada

export const texto = (valor: unknown, max: number): string | null =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : null;

export const listaIds = (valor: unknown): string[] =>
  Array.isArray(valor) ? [...new Set(valor.map(String).filter(Boolean))].slice(0, 500) : [];

export function limpiarDetalles(valor: unknown): DetalleAccion[] {
  if (!Array.isArray(valor)) return [];
  return valor
    .slice(0, 40)
    .map((d) => ({
      etiqueta: texto(d?.etiqueta, 60) ?? '',
      valor: texto(d?.valor, 400) ?? '',
      ...(d?.destacado === true ? { destacado: true } : {}),
    }))
    .filter((d) => d.etiqueta && d.valor);
}

// ---------------------------------------------------------------- filtros de las listas

export interface FiltrosLista {
  desde?: Date;
  hasta?: Date;
  /** Paginación: registros anteriores a esta fecha. */
  antes?: Date;
  q?: string;
  limite: number;
}

const fecha = (valor: unknown): Date | undefined => {
  if (typeof valor !== 'string' || !valor) return undefined;
  const f = new Date(valor);
  return Number.isNaN(f.getTime()) ? undefined : f;
};

const lista = (valor: unknown): string[] =>
  typeof valor === 'string' && valor ? valor.split(',').map((v) => v.trim()).filter(Boolean).slice(0, 20) : [];

const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function leerFiltros(query: Record<string, unknown>): FiltrosLista {
  const limite = Math.min(Math.max(Number(query.limite) || LIMITE_PAGINA, 1), 100);
  return {
    desde: fecha(query.desde),
    hasta: fecha(query.hasta),
    antes: fecha(query.antes),
    q: texto(query.q, 80) ?? undefined,
    limite,
  };
}

function rangoFechas(f: FiltrosLista): Record<string, Date> | undefined {
  const rango: Record<string, Date> = {};
  if (f.desde) rango.$gte = f.desde;
  if (f.hasta) rango.$lte = f.hasta;
  if (f.antes && (!f.hasta || f.antes < f.hasta)) rango.$lt = f.antes;
  return Object.keys(rango).length ? rango : undefined;
}

const busqueda = (q: string | undefined, campos: string[]) =>
  q ? { $or: campos.map((c) => ({ [c]: { $regex: escaparRegex(q), $options: 'i' } })) } : {};

// ---------------------------------------------------------------- historial

export async function guardarHistorial(registro: RegistroHistorial): Promise<void> {
  await (await historial()).updateOne({ _id: registro._id }, { $set: registro }, { upsert: true });
}

/** Lo que ve el celular: sin la lista de destinatarios, con el nombre de la tienda. */
export function vistaHistorial(r: RegistroHistorial) {
  const { destinatarios: _dest, ...vista } = r;
  return { ...vista, tiendaNombre: nombreTienda(r.tiendaId) };
}

/** `usuarios`: ids internos de los vínculos de la cuenta; `query.tienda` filtra por una. */
export async function listarHistorial(usuarios: string[], query: Record<string, unknown>) {
  const f = leerFiltros(query);
  const estados = lista(query.estado);
  const acciones = lista(query.accion);
  const origen = query.origen === 'caja' || query.origen === 'celular' ? query.origen : undefined;
  const rango = rangoFechas(f);

  const tienda = texto(query.tienda, 60);
  const filtro: Filter<RegistroHistorial> = {
    destinatarios: { $in: usuarios },
    ...(tienda ? { tiendaId: tienda } : {}),
    ...(rango ? { creadaEn: rango } : {}),
    ...(estados.length ? { estado: { $in: estados } } : {}),
    ...(acciones.length ? { accion: { $in: acciones } } : {}),
    ...(origen ? { origen } : {}),
    ...busqueda(f.q, ['titulo', 'cajero', 'equipo', 'supervisor', 'respondidoPorNombre', 'motivo', 'detalles.valor']),
  };
  const filas = await (await historial()).find(filtro).sort({ creadaEn: -1 }).limit(f.limite + 1).toArray();
  return { registros: filas.slice(0, f.limite).map(vistaHistorial), hayMas: filas.length > f.limite };
}

export async function obtenerHistorial(usuarios: string[], id: string) {
  const r = await (await historial()).findOne({ _id: id, destinatarios: { $in: usuarios } });
  return r ? vistaHistorial(r) : null;
}

// ---------------------------------------------------------------- eventos

export async function guardarEvento(evento: Evento): Promise<void> {
  await (await eventos()).insertOne(evento);
}

export function vistaEvento(e: Evento) {
  const { destinatarios: _dest, ...vista } = e;
  return { ...vista, tiendaNombre: nombreTienda(e.tiendaId) };
}

/** "Limpiar notificaciones" es de la cuenta: vale para todas sus tiendas. */
const claveLimpieza = (escolaresUserId: string) => `cuenta:${escolaresUserId}`;

/** `usuarios`: ids internos de los vínculos de la cuenta; `query.tienda` filtra por una. */
export async function listarEventos(usuarios: string[], escolaresUserId: string, query: Record<string, unknown>) {
  const f = leerFiltros(query);
  const tipos = lista(query.tipo).filter((t): t is TipoEvento => (TIPOS_EVENTO as readonly string[]).includes(t));
  const rango = rangoFechas(f) ?? {};

  const tienda = texto(query.tienda, 60);
  const conFiltros = !!(f.desde || f.hasta || f.q || tipos.length);
  const limpiadoHasta = (await limpiezas().findOne({ _id: claveLimpieza(escolaresUserId) }))?.hasta ?? null;
  if (limpiadoHasta && !conFiltros) rango.$gt = limpiadoHasta;

  const filtro: Filter<Evento> = {
    destinatarios: { $in: usuarios },
    ...(tienda ? { tiendaId: tienda } : {}),
    ...(Object.keys(rango).length ? { creadoEn: rango } : {}),
    ...(tipos.length ? { tipo: { $in: tipos } } : {}),
    ...busqueda(f.q, ['titulo', 'cuerpo', 'usuario', 'equipo', 'detalles.valor']),
  };
  const filas = await (await eventos()).find(filtro).sort({ creadoEn: -1 }).limit(f.limite + 1).toArray();
  return { eventos: filas.slice(0, f.limite).map(vistaEvento), hayMas: filas.length > f.limite, limpiadoHasta };
}

/** Oculta de la lista sin filtros todo lo recibido hasta ahora. */
export async function limpiarEventos(escolaresUserId: string): Promise<{ limpiadoHasta: Date }> {
  const hasta = new Date();
  await limpiezas().updateOne({ _id: claveLimpieza(escolaresUserId) }, { $set: { hasta } }, { upsert: true });
  return { limpiadoHasta: hasta };
}
