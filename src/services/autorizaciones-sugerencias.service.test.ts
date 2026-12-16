import { administradoresDeTienda } from './autorizaciones-panel.service';
import { crearEvento } from './autorizaciones-solicitudes.service';
import { crearSugerencia, listarSugerencias } from './autorizaciones-sugerencias.service';

jest.mock('../config/database', () => {
  const docs: any[] = [];
  return {
    __docs: docs,
    database: {
      getCollection: () => ({
        createIndex: async () => undefined,
        insertOne: async (doc: any) => { docs.push(doc); },
        find: (filtro: { tiendaId: string }) => {
          const consulta: any = {
            sort: () => consulta,
            limit: () => consulta,
            toArray: async () => docs.filter((d) => d.tiendaId === filtro.tiendaId),
          };
          return consulta;
        },
      }),
    },
  };
});
jest.mock('./autorizaciones-tiendas.service', () => ({ nombreTienda: (id: string) => `Tienda ${id}` }));
jest.mock('./autorizaciones-panel.service', () => ({ administradoresDeTienda: jest.fn(async () => ['u1', 'u2']) }));
jest.mock('./autorizaciones-solicitudes.service', () => ({ crearEvento: jest.fn(async () => ({ id: 'e1', enviados: 2 })) }));
jest.mock('./autorizaciones-vinculos.service', () => {
  class ErrorAutorizaciones extends Error {
    constructor(public status: number, message: string) { super(message); }
  }
  return { ErrorAutorizaciones };
});

const supervisor = { _id: 't1:u1', sellhubUsuarioId: 'u1', tiendaId: 't1', sellhubNombre: 'Ana' } as any;

describe('productos sugeridos', () => {
  it('guarda la sugerencia con la tienda y quien la envió, y la lista el root', async () => {
    await crearSugerencia(supervisor, { nombre: '  Cuaderno A4  ', descripcion: '  Paquete de 10  ' });
    expect(await listarSugerencias('t1')).toEqual([
      expect.objectContaining({
        nombre: 'Cuaderno A4',
        descripcion: 'Paquete de 10',
        usuarioNombre: 'Ana',
        tiendaId: 't1',
        tiendaNombre: 'Tienda t1',
      }),
    ]);
    // Aviso a los root (menos a quien la envió), con el mismo evento que los demás avisos.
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
  });

  it('exige el nombre del producto', async () => {
    await expect(crearSugerencia(supervisor, { nombre: '   ', descripcion: 'Sin nombre' })).rejects.toThrow('nombre del producto');
  });
});
