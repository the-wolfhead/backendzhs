// src/routes/uploadRoutes.js
import express from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { upload } from '../middleware/upload.middleware.js';
import cloudinary from '../config/cloudinary.js';
import prisma from '../prismaClient.js';
import multer from 'multer';

const router = express.Router();
const resultUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 }, fileFilter: (_req, file, cb) => cb(null, ['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)) });

// Folders are an allowlist, not a free-form client-supplied path — prevents
// someone from passing an arbitrary/malicious folder string.
const ALLOWED_FOLDERS = {
  'profile-photos': 'zhs/profile-photos',
  'doctor-photos': 'zhs/doctor-photos',
  'medical-documents': 'zhs/medical-documents',
  'lab-results': 'zhs/lab-results',
  'hospital-reports': 'zhs/hospital-reports',
  'doctor-credentials': 'zhs/doctor-credentials',
};

function uploadBufferToCloudinary(buffer, folder) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'image',
        // Keeps images from being absurdly large/heavy while still sharp
        // on a phone screen — Cloudinary handles the resize server-side.
        transformation: [{ width: 1200, height: 1200, crop: 'limit', quality: 'auto' }],
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

router.post('/image', authenticateToken, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided (expected field name "image")' });
    }

    const folderKey = req.body.folder || 'profile-photos';
    const folder = ALLOWED_FOLDERS[folderKey];
    if (!folder) {
      return res.status(400).json({
        error: `Invalid folder. Must be one of: ${Object.keys(ALLOWED_FOLDERS).join(', ')}`,
      });
    }

    if (!process.env.CLOUDINARY_CLOUD_NAME) {
      console.error('Cloudinary is not configured — missing CLOUDINARY_CLOUD_NAME');
      return res.status(500).json({ error: 'Image upload is not configured on the server yet' });
    }

    const result = await uploadBufferToCloudinary(req.file.buffer, folder);

    res.json({
      url: result.secure_url,
      publicId: result.public_id,
    });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Failed to upload image' });
  }
});


router.post('/lab-results', authenticateToken, resultUpload.single('file'), async (req, res) => {
  try {
    if (req.user.role !== 'LAB') return res.status(403).json({ error: 'Laboratory accounts only' });
    if (!req.file) return res.status(400).json({ error: 'Choose a PDF, JPG, or PNG result file (15MB max)' });
    if (!process.env.CLOUDINARY_CLOUD_NAME) return res.status(500).json({ error: 'File storage is not configured' });
    const appointmentId = Number(req.body.appointmentId);
    const lab = await prisma.lab.findUnique({ where: { staffUserId: req.user.id } });
    const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
    if (!lab || !appointment || appointment.labId !== lab.id) return res.status(404).json({ error: 'Lab appointment not found' });
    const uploaded = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({ folder: 'zhs/lab-results', resource_type: 'auto', use_filename: true, unique_filename: true }, (error, result) => error ? reject(error) : resolve(result));
      stream.end(req.file.buffer);
    });
    return res.json({ url: uploaded.secure_url, publicId: uploaded.public_id, fileName: req.file.originalname });
  } catch (err) {
    console.error('Lab result upload failed:', err);
    return res.status(500).json({ error: 'Failed to upload lab result' });
  }
});

// Multer errors (file too large, wrong type) throw before reaching the route
// handler above — this catches those and turns them into clean JSON 400s
// instead of an unhandled error / default Express HTML error page.
router.use((err, req, res, next) => {
  if (err instanceof Error && (err.message?.includes('File too large') || err.message?.includes('Unsupported file type'))) {
    return res.status(400).json({ error: err.message });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Image is too large — max size is 5MB' });
  }
  next(err);
});

export default router;
