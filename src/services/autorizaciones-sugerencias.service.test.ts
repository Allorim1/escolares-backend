import { administradoresDeTienda } from './autorizaciones-panel.service';
import { crearEvento } from './autorizaciones-solicitudes.service';
import {
  crearSugerencia,
  listarSugerencias,
  listarSugerenciasParaCaja,
  resolverSugerencia,
} from './autorizaciones-sugerencias.service';

const mockDocs: any[] = [];

jest.mock('../config/database', () => ({
  database: {
    getCollection: () => ({
      createIndex: async () => undefined,
      insertOne: async (doc: any) => { mockDocs.push(doc); },
      findOne: async (f: any) =>
        mockDocs.find((d) => String(d._id) === String(f._id) && d.tiendaId === f.tiendaId) ?? null,
      updateOne: async (f: any, u: any) => {
        const doc = mockDocs.find((d) => String(d._id) === String(f._id) && d.tiendaId === f.tiendaId);
        if (!doc) return { modifiedCount: 0 };
        const pendiente = Array.isArray(f.$or)
          ? f.$or.some((cond: any) =>
              cond.estado?.$exists === false ? doc.estado === undefined : doc.estado === cond.estado,
            )
          : true;
        if (!pendiente) return { modifiedCount: 0 };
        Object.assign(doc, u.$set);
        return { modifiedCount: 1 };
      },
      find: (f: any) => {
        const cumple = (d: any) => {
          if (d.tiendaId !== f.tiendaId) return false;
          if (Array.isArray(f.$or)) {
            return f.$or.some((cond: any) =>
              cond.estado?.$exists === false ? d.estado === undefined : d.estado === cond.estado,
            );
          }
          if (Array.isArray(f.estado?.$in)) return f.estado.$in.includes(d.estado ?? null);
          return f.estado === undefined || d.estado === f.estado;
        };
        const consulta: any = {
          sort: () => consulta,
          limit: () => consulta,
          toArray: async () => mockDocs.filter(cumple),
        };
        return consulta;
      },
    }),
  },
}));
jest.mock('./autorizaciones-tiendas.service', () => ({
  nombreTienda: (id: string) => `Tienda ${id}`,
  idSellhub: (u: string) => u.slice(u.indexOf(':') + 1),
}));
jest.mock('./autorizaciones-panel.service', () => ({ administradoresDeTienda: jest.fn(async () => ['u1', 'u2']) }));
jest.mock('./autorizaciones-solicitudes.service', () => ({ crearEvento: jest.fn(async () => ({ id: 'e1', enviados: 1 })) }));
jest.mock('./autorizaciones-vinculos.service', () => {
  class ErrorAutorizaciones extends Error {
    constructor(public status: number, message: string) { super(message); }
  }
  return { ErrorAutorizaciones };
});

const supervisor = { _id: 't1:u1', sellhubUsuarioId: 'u1', tiendaId: 't1', sellhubNombre: 'Ana' } as any;

beforeEach(() => {
  mockDocs.length = 0;
  jest.clearAllMocks();
});

describe('productos sugeridos', () => {
  it('guarda la sugerencia pendiente y avisa a los root (menos a quien la envió)', async () => {
    const sugerencia = await crearSugerencia(supervisor, { nombre: '  Cuaderno A4  ', descripcion: '  Paquete de 10  ' });

    expect(sugerencia).toEqual(expect.objectContaining({
      nombre: 'Cuaderno A4',
      descripcion: 'Paquete de 10',
      usuarioNombre: 'Ana',
      tiendaId: 't1',
      tiendaNombre: 'Tienda t1',
      estado: 'pendiente',
    }));
    expect(await listarSugerencias('t1')).toEqual([expect.objectContaining({ nombre: 'Cuaderno A4' })]);
    expect(administradoresDeTienda).toHaveBeenCalledWith('t1');
    expect(crearEvento).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({
        tipo: 'sugerencia',
        cuerpo: 'Cuaderno A4',
        detalles: [{ etiqueta: 'Descripción', valor: 'Paquete de 10' }],
        destinatarios: ['u2'],
      }),
    );
  });

  it('una tienda no ve las sugerencias de otra', async () => {
    await crearSugerencia(supervisor, { nombre: 'Lápiz', descripcion: '' });
    expect(await listarSugerencias('t2')).toEqual([]);
    expect(await listarSugerenciasParaCaja('t2')).toEqual([]);
  });

  it('exige el nombre del producto', async () => {
    await expect(crearSugerencia(supervisor, { nombre: '   ', descripcion: 'Sin nombre' })).rejects.toThrow('nombre del producto');
  });

  it('al aceptarla en sellhub sale de Recibidas, queda en el historial y avisa al que envió', async () => {
    const { _id } = await crearSugerencia(supervisor, { nombre: 'Cuaderno A4', descripcion: 'Paquete de 10' });
    (crearEvento as jest.Mock).mockClear();

    const resuelta = await resolverSugerencia('t1', _id, {
      aceptar: true,
      mensaje: '  Se agregó al catálogo  ',
      usuarioId: 9,
      usuarioNombre: '  Luis  ',
    });

    expect(resuelta).toEqual(expect.objectContaining({
      estado: 'aceptada',
      respuesta: 'Se agregó al catálogo',
      resueltaPorNombre: 'Luis',
    }));
    expect(await listarSugerencias('t1')).toEqual([]);
    expect(await listarSugerenciasParaCaja('t1')).toEqual([
      expect.objectContaining({ _id, estado: 'aceptada', respuesta: 'Se agregó al catálogo' }),
    ]);
    expect(crearEvento).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({
        tipo: 'sugerencia_respuesta',
        titulo: 'Tu sugerencia fue aceptada',
        cuerpo: 'Cuaderno A4',
        destinatarios: ['u1'],
        detalles: [
          { etiqueta: 'Resultado', valor: 'Aceptada', destacado: true },
          { etiqueta: 'Mensaje', valor: 'Se agregó al catálogo' },
        ],
      }),
    );
  });

  it('rechazar guarda el motivo, y una segunda decisión se rechaza', async () => {
    const { _id } = await crearSugerencia(supervisor, { nombre: 'Cuaderno A4', descripcion: '' });
    await resolverSugerencia('t1', _id, { aceptar: false, mensaje: 'No hay proveedor', usuarioNombre: 'Luis' });

    expect(await listarSugerenciasParaCaja('t1')).toEqual([
      expect.objectContaining({ estado: 'rechazada', respuesta: 'No hay proveedor' }),
    ]);
    await expect(resolverSugerencia('t1', _id, { aceptar: true })).rejects.toThrow('ya fue respondida');
  });
});
