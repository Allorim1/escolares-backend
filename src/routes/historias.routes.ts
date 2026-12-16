import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { historiasController } from '../controllers/historias.controller';
import { authenticateToken } from '../middlewares/auth.middleware';

const router = Router();

const uploadsRoot = process.env.UPLOADS_PATH
  ? path.resolve(process.env.UPLOADS_PATH)
  : path.resolve(process.cwd(), 'uploads');
const historiasUploadPath = path.join(uploadsRoot, 'historias');
if (!fs.existsSync(historiasUploadPath)) {
  fs.mkdirSync(historiasUploadPath, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, historiasUploadPath),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '';
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30MB (videos cortos)
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
      'video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v',
    ];
    if (allowed.includes(file.mimetype)) return cb(null, true);
    cb(new Error('Tipo de archivo no permitido. Usa imagen (jpg/png/webp) o video (mp4/webm).'));
  },
});

router.get('/', (req: Request, res: Response) => historiasController.getAll(req, res));
router.get('/admin', authenticateToken, (req: Request, res: Response) => historiasController.getAllAdmin(req, res));

router.post('/upload', authenticateToken, (req: Request, res: Response) => {
  const single = upload.single('file');
  single(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'El archivo supera el límite de 30MB.' });
      }
      return res.status(400).json({ error: err.message || 'Error al subir archivo' });
    }
    if (!req.file) return res.status(400).json({ error: 'No se recibió ningún archivo' });

    const mediaTipo = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    const url = `/api/uploads/historias/${req.file.filename}`;
    res.json({
      url,
      mediaTipo,
      filename: req.file.filename,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      size: req.file.size,
    });
  });
});

router.post('/', authenticateToken, (req: Request, res: Response) => historiasController.create(req, res));
router.put('/:id', authenticateToken, (req: Request, res: Response) => historiasController.update(req, res));
router.delete('/:id', authenticateToken, (req: Request, res: Response) => historiasController.delete(req, res));

export default router;
