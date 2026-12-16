import { ObjectId } from 'mongodb';
import { database } from '../config/database';
import { administradoresDeTienda } from './autorizaciones-panel.service';
import { crearEvento } from './autorizaciones-solicitudes.service';
import { nombreTienda } from './autorizaciones-tiendas.service';
import { ErrorAutorizaciones, VinculoAutorizaciones } from './autorizaciones-vinculos.service';

/**
 * Productos sugeridos desde la app de supervisores (ion/escolares-pro). Cualquier supervisor
 * vinculado puede enviar nombre + descripción; la sugerencia queda guardada en Mongo, en la
 * tienda desde la que se envió, y solo los root de esa tienda pueden consultarlas.
 *
 * A diferencia de las consultas (autorizaciones-consultas.service.ts), no la contesta una PC:
 * se guarda para que el root la vea cuando abra la app, aunque la caja esté apagada.
 */
export interface SugerenciaProducto {
  _id: ObjectId;
  tiendaId: string;
  /** Vínculo (`tienda:usuario`) de quien la envió; no se expone al celular. */
  usuarioId: string;
  usuarioNombre: string;
  nombre: string;
  descripcion: string;
  creadaEn: Date;
}

const MAX_NOMBRE = 120;
const MAX_DESCRIPCION = 1000;
const LIMITE_LISTA = 200;

let indiceListo: Promise<void> | null = null;
async function coleccion() {
  const col = database.getCollection<SugerenciaProducto>('autorizaciones_sugerencias');
  indiceListo ??= col.createIndex({ tiendaId: 1, creadaEn: -1 }, { name: 'tienda_fecha' }).then(() => undefined);
  await indiceListo;
  return col;
}

const texto = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Lo que ve la app (sin el vínculo interno de quien envió). */
export function vistaSugerencia(d: SugerenciaProducto) {
  return {
    _id: d._id.toString(),
    tiendaId: d.tiendaId,
    tiendaNombre: nombreTienda(d.tiendaId),
    nombre: d.nombre,
    descripcion: d.descripcion,
    usuarioNombre: d.usuarioNombre,
    creadaEn: d.creadaEn.toISOString(),
  };
}

/**
 * Aviso a los root de la tienda: entra en la misma lista de notificaciones que el resto de
 * eventos (socket + push), así que llega aunque la app esté cerrada. Se excluye a quien envió
 * la sugerencia (ya recibió la confirmación en pantalla).
 */
async function avisarRoot(v: VinculoAutorizaciones, nombre: string, descripcion: string): Promise<void> {
  const destinatarios = (await administradoresDeTienda(v.tiendaId)).filter((id) => id !== v.sellhubUsuarioId);
  if (!destinatarios.length) return;
  try {
    await crearEvento(v.tiendaId, {
      tipo: 'sugerencia',
      titulo: `${v.sellhubNombre} sugirió un producto`,
      cuerpo: nombre,
      usuario: v.sellhubNombre,
      detalles: descripcion ? [{ etiqueta: 'Descripción', valor: descripcion }] : [],
      destinatarios,
    });
  } catch (error) {
    // La sugerencia ya quedó guardada: que fallar el aviso no la haga desaparecer.
    console.error('Sugerencias: no se pudo avisar a los root:', error);
  }
}

/** `v` es el vínculo de la tienda elegida por la app (o la primera, si no dijo ninguna). */
export async function crearSugerencia(v: VinculoAutorizaciones, input: Record<string, unknown>) {
  const nombre = texto(input?.nombre, MAX_NOMBRE);
  const descripcion = texto(input?.descripcion, MAX_DESCRIPCION);
  if (!nombre) throw new ErrorAutorizaciones(400, 'Escribe el nombre del producto');
  const doc: SugerenciaProducto = {
    _id: new ObjectId(),
    tiendaId: v.tiendaId,
    usuarioId: v._id,
    usuarioNombre: v.sellhubNombre,
    nombre,
    descripcion,
    creadaEn: new Date(),
  };
  await (await coleccion()).insertOne(doc);
  await avisarRoot(v, nombre, descripcion);
  return vistaSugerencia(doc);
}

/** Sugerencias de una tienda, de más reciente a más vieja (solo root). */
export async function listarSugerencias(tiendaId: string) {
  const docs = await (await coleccion()).find({ tiendaId }).sort({ creadaEn: -1 }).limit(LIMITE_LISTA).toArray();
  return docs.map(vistaSugerencia);
}
