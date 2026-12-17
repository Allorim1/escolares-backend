import { ObjectId } from 'mongodb';
import { database } from '../config/database';
import { administradoresDeTienda } from './autorizaciones-panel.service';
import { crearEvento } from './autorizaciones-solicitudes.service';
import { idSellhub, nombreTienda } from './autorizaciones-tiendas.service';
import { ErrorAutorizaciones, VinculoAutorizaciones } from './autorizaciones-vinculos.service';

/**
 * Productos sugeridos desde la app de supervisores (ion/escolares-pro) y resueltos en sellhub
 * (app de Electron). Cualquier supervisor vinculado puede enviar nombre + descripción; queda
 * guardado en Mongo en su tienda. Los root reciben el aviso y lo deciden en sellhub:
 *
 *   pendiente ──(root acepta/rechaza + mensaje en sellhub)──▶ aceptada / rechazada
 *
 * Al resolverse, la sugerencia sale de «Recibidas» en la APK (esa lista solo trae pendientes),
 * se conserva en el historial de sellhub (esta misma colección, con el estado y la respuesta)
 * y se le avisa al supervisor que la envió con el resultado y su mensaje.
 */
export type EstadoSugerencia = 'pendiente' | 'aceptada' | 'rechazada';

export interface SugerenciaProducto {
  _id: ObjectId;
  tiendaId: string;
  /** Vínculo (`tienda:usuario`) de quien la envió; no se expone tal cual al celular. */
  usuarioId: string;
  usuarioNombre: string;
  nombre: string;
  descripcion: string;
  creadaEn: Date;
  /** Los documentos creados antes de añadir este campo se tratan como pendientes. */
  estado?: EstadoSugerencia;
  respuesta?: string;
  resueltaPor?: string;
  resueltaPorNombre?: string;
  resueltaEn?: Date;
}

const MAX_NOMBRE = 120;
const MAX_DESCRIPCION = 1000;
const MAX_MENSAJE = 300;
const LIMITE_LISTA = 200;

let indiceListo: Promise<void> | null = null;
async function coleccion() {
  const col = database.getCollection<SugerenciaProducto>('autorizaciones_sugerencias');
  indiceListo ??= col.createIndex({ tiendaId: 1, creadaEn: -1 }, { name: 'tienda_fecha' }).then(() => undefined);
  await indiceListo;
  return col;
}

const texto = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Lo que ven la app y sellhub (sin el vínculo interno de quien envió). */
export function vistaSugerencia(d: SugerenciaProducto) {
  return {
    _id: d._id.toString(),
    tiendaId: d.tiendaId,
    tiendaNombre: nombreTienda(d.tiendaId),
    nombre: d.nombre,
    descripcion: d.descripcion,
    usuarioNombre: d.usuarioNombre,
    creadaEn: d.creadaEn.toISOString(),
    estado: d.estado ?? ('pendiente' as EstadoSugerencia),
    respuesta: d.respuesta ?? '',
    resueltaPorNombre: d.resueltaPorNombre ?? null,
    resueltaEn: d.resueltaEn?.toISOString() ?? null,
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
    estado: 'pendiente',
    respuesta: '',
  };
  await (await coleccion()).insertOne(doc);
  await avisarRoot(v, nombre, descripcion);
  return vistaSugerencia(doc);
}

/**
 * Lo que ve «Recibidas» en la APK: solo lo que sellhub todavía no resolvió. Las resueltas
 * siguen en Mongo para el historial de sellhub, pero ya no aparecen aquí.
 */
export async function listarSugerencias(tiendaId: string) {
  const docs = await (await coleccion())
    .find({ tiendaId, $or: [{ estado: 'pendiente' }, { estado: { $exists: false } }] })
    .sort({ creadaEn: -1 })
    .limit(LIMITE_LISTA)
    .toArray();
  return docs.map(vistaSugerencia);
}

/** Lo que ve sellhub: pendientes y resueltas, para separar en «Por decidir» e «Historial». */
export async function listarSugerenciasParaCaja(tiendaId: string) {
  const docs = await (await coleccion()).find({ tiendaId }).sort({ creadaEn: -1 }).limit(LIMITE_LISTA).toArray();
  return docs.map(vistaSugerencia);
}

/** Aviso al supervisor que envió la sugerencia, con el resultado y el mensaje del root. */
async function avisarRespuesta(d: SugerenciaProducto): Promise<void> {
  const aceptada = d.estado === 'aceptada';
  try {
    await crearEvento(d.tiendaId, {
      tipo: 'sugerencia_respuesta',
      titulo: `Tu sugerencia fue ${aceptada ? 'aceptada' : 'rechazada'}`,
      cuerpo: d.nombre,
      usuario: d.resueltaPorNombre ?? 'Supervisor root',
      detalles: [
        { etiqueta: 'Resultado', valor: aceptada ? 'Aceptada' : 'Rechazada', destacado: true },
        ...(d.respuesta ? [{ etiqueta: 'Mensaje', valor: d.respuesta }] : []),
      ],
      // Guardado como `tienda:usuario`; crearEvento espera el id simple de sellhub.
      destinatarios: [idSellhub(d.usuarioId)],
    });
  } catch (error) {
    // La decisión ya quedó guardada: que fallar el aviso no la deshace.
    console.error('Sugerencias: no se pudo avisar al que envió:', error);
  }
}

/** Decisión del root en sellhub. `input.usuarioId/Nombre` identifica quién resolvió. */
export async function resolverSugerencia(tiendaId: string, id: string, input: Record<string, unknown>) {
  if (typeof input?.aceptar !== 'boolean') {
    throw new ErrorAutorizaciones(400, 'Indica si se acepta o se rechaza la sugerencia');
  }
  let _id: ObjectId;
  try {
    _id = new ObjectId(id);
  } catch {
    throw new ErrorAutorizaciones(404, 'No existe esa sugerencia');
  }

  const col = await coleccion();
  const actual = await col.findOne({ _id, tiendaId });
  if (!actual) throw new ErrorAutorizaciones(404, 'No existe esa sugerencia');
  if (actual.estado && actual.estado !== 'pendiente') {
    throw new ErrorAutorizaciones(409, 'Esa sugerencia ya fue respondida');
  }

  const resuelta: SugerenciaProducto = {
    ...actual,
    estado: input.aceptar ? 'aceptada' : 'rechazada',
    respuesta: texto(input.mensaje, MAX_MENSAJE),
    resueltaPor: texto(input.usuarioId, 80),
    resueltaPorNombre: texto(input.usuarioNombre, 150) || 'Supervisor root',
    resueltaEn: new Date(),
  };
  // El filtro con $or hace atómica la decisión: si otro root la resolvió entre el findOne
  // y aquí, modifiedCount es 0 y nadie sobrescribe la respuesta anterior.
  const resultado = await col.updateOne(
    { _id, tiendaId, $or: [{ estado: 'pendiente' }, { estado: { $exists: false } }] },
    {
      $set: {
        estado: resuelta.estado,
        respuesta: resuelta.respuesta,
        resueltaPor: resuelta.resueltaPor,
        resueltaPorNombre: resuelta.resueltaPorNombre,
        resueltaEn: resuelta.resueltaEn,
      },
    },
  );
  if (!resultado.modifiedCount) throw new ErrorAutorizaciones(409, 'Esa sugerencia ya fue respondida');
  await avisarRespuesta(resuelta);
  return vistaSugerencia(resuelta);
}
