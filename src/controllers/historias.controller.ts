import { Request, Response } from 'express';
import { database } from '../config/database';
import fs from 'fs';
import path from 'path';

export interface Historia {
  id: string;
  titulo: string;
  mediaUrl: string;
  mediaTipo: 'image' | 'video';
  posterUrl?: string;
  link?: string;
  linkLabel?: string;
  bg?: string;
  orden: number;
  activa: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const crearRegistro = async (accion: string, modulo: string, descripcion: string, datos: any, usuario: string) => {
  const db = database.db;
  if (!db) return;
  let registrosCollection = db.collection('registros');
  const exists = await db.listCollections().toArray();
  const names = exists.map((c: any) => c.name);
  if (!names.includes('registros')) {
    await db.createCollection('registros');
    registrosCollection = db.collection('registros');
  }
  await registrosCollection.insertOne({ accion, modulo, descripcion, datos, usuario, fecha: new Date() });
};

function resolveUploadPath(url?: string): string | null {
  if (!url) return null;
  // accept /uploads/... or full url containing /uploads/
  const m = url.match(/\/uploads\/(.+)$/);
  if (!m) return null;
  const uploadsRoot = process.env.UPLOADS_PATH ? path.resolve(process.env.UPLOADS_PATH) : path.resolve(process.cwd(), 'uploads');
  return path.join(uploadsRoot, m[1].replace(/^\/+/, ''));
}

function tryDeleteFile(url?: string) {
  const p = resolveUploadPath(url);
  if (!p) return;
  try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) { console.error('No se pudo borrar archivo historia:', e); }
}

export class HistoriasController {
  async getAll(_req: Request, res: Response): Promise<void> {
    try {
      const historias = await database
        .getCollection<Historia>('historias')
        .find({ activa: true })
        .sort({ orden: 1, createdAt: -1 })
        .toArray();
      res.json(historias);
    } catch (error) {
      console.error('Error al obtener historias:', error);
      res.status(500).json({ error: 'Error al obtener historias' });
    }
  }

  async getAllAdmin(_req: Request, res: Response): Promise<void> {
    try {
      const historias = await database
        .getCollection<Historia>('historias')
        .find({})
        .sort({ orden: 1, createdAt: -1 })
        .toArray();
      res.json(historias);
    } catch (error) {
      console.error('Error al obtener historias:', error);
      res.status(500).json({ error: 'Error al obtener historias' });
    }
  }

  async create(req: Request, res: Response): Promise<void> {
    try {
      const usuario = (req as any).user?.nombre || (req as any).user?.username || (req as any).user?.email || 'Sistema';
      const { titulo, mediaUrl, mediaTipo, posterUrl, link, linkLabel, bg, orden, activa } = req.body;

      if (!titulo || !String(titulo).trim()) { res.status(400).json({ error: 'El título es requerido' }); return; }
      if (!mediaUrl || !String(mediaUrl).trim()) { res.status(400).json({ error: 'El archivo (imagen o video) es requerido' }); return; }
      const tipo = mediaTipo === 'video' ? 'video' : 'image';

      const now = new Date();
      const historia: Historia = {
        id: `historia-${Date.now()}`,
        titulo: String(titulo).trim(),
        mediaUrl: String(mediaUrl).trim(),
        mediaTipo: tipo,
        posterUrl: posterUrl ? String(posterUrl).trim() : undefined,
        link: link ? String(link).trim() : undefined,
        linkLabel: linkLabel ? String(linkLabel).trim() : undefined,
        bg: bg ? String(bg).trim() : undefined,
        orden: typeof orden === 'number' ? orden : Number(orden) || 0,
        activa: activa !== false,
        createdAt: now,
        updatedAt: now,
      };

      await database.getCollection<Historia>('historias').insertOne(historia);
      await crearRegistro('Creación', 'Historias', `Historia creada: ${historia.titulo}`, { historia }, usuario);
      res.status(201).json(historia);
    } catch (error) {
      console.error('Error al crear historia:', error);
      res.status(500).json({ error: 'Error al crear historia' });
    }
  }

  async update(req: Request, res: Response): Promise<void> {
    try {
      const usuario = (req as any).user?.nombre || (req as any).user?.username || (req as any).user?.email || 'Sistema';
      const idParam = req.params.id;
      const id = Array.isArray(idParam) ? idParam[0] : idParam;
      const anterior = await database.getCollection<Historia>('historias').findOne({ id });
      if (!anterior) { res.status(404).json({ error: 'Historia no encontrada' }); return; }

      const { titulo, mediaUrl, mediaTipo, posterUrl, link, linkLabel, bg, orden, activa } = req.body;
      const updateData: Partial<Historia> & { updatedAt: Date } = { updatedAt: new Date() };

      if (titulo !== undefined) updateData.titulo = String(titulo).trim();
      if (mediaUrl !== undefined) updateData.mediaUrl = String(mediaUrl).trim();
      if (mediaTipo !== undefined) updateData.mediaTipo = mediaTipo === 'video' ? 'video' : 'image';
      if (posterUrl !== undefined) updateData.posterUrl = posterUrl ? String(posterUrl).trim() : undefined;
      if (link !== undefined) updateData.link = link ? String(link).trim() : undefined;
      if (linkLabel !== undefined) updateData.linkLabel = linkLabel ? String(linkLabel).trim() : undefined;
      if (bg !== undefined) updateData.bg = bg ? String(bg).trim() : undefined;
      if (orden !== undefined) updateData.orden = typeof orden === 'number' ? orden : Number(orden) || 0;
      if (activa !== undefined) updateData.activa = !!activa;

      // si cambió el archivo/poster, borrar los viejos
      if (updateData.mediaUrl && updateData.mediaUrl !== anterior.mediaUrl) tryDeleteFile(anterior.mediaUrl);
      if (updateData.posterUrl !== undefined && updateData.posterUrl !== anterior.posterUrl) tryDeleteFile(anterior.posterUrl);

      const result = await database
        .getCollection<Historia>('historias')
        .findOneAndUpdate({ id }, { $set: updateData }, { returnDocument: 'after' });
      const actualizada = (result as any)?.value || result;
      if (!actualizada) { res.status(404).json({ error: 'Historia no encontrada' }); return; }

      await crearRegistro('Modificación', 'Historias', `Historia modificada: ${actualizada.titulo || anterior.titulo}`, { anterior, actualizada }, usuario);
      res.json(actualizada);
    } catch (error) {
      console.error('Error al actualizar historia:', error);
      res.status(500).json({ error: 'Error al actualizar historia' });
    }
  }

  async delete(req: Request, res: Response): Promise<void> {
    try {
      const usuario = (req as any).user?.nombre || (req as any).user?.username || (req as any).user?.email || 'Sistema';
      const idParam = req.params.id;
      const id = Array.isArray(idParam) ? idParam[0] : idParam;
      const historia = await database.getCollection<Historia>('historias').findOne({ id });
      const result = await database.getCollection<Historia>('historias').deleteOne({ id });
      if (result.deletedCount === 0) { res.status(404).json({ error: 'Historia no encontrada' }); return; }

      if (historia) {
        tryDeleteFile(historia.mediaUrl);
        tryDeleteFile(historia.posterUrl);
        await crearRegistro('Eliminación', 'Historias', `Historia eliminada: ${historia.titulo}`, { historia }, usuario);
      }
      res.json({ message: 'Historia eliminada correctamente' });
    } catch (error) {
      console.error('Error al eliminar historia:', error);
      res.status(500).json({ error: 'Error al eliminar historia' });
    }
  }
}

export const historiasController = new HistoriasController();
